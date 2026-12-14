import { NextResponse } from 'next/server';
import { getIronSession } from 'iron-session';
import { cookies } from 'next/headers';
import { sessionOptions } from '@/app/lib/session';
import { query, transaction } from '@/app/lib/db';
import { validateUserSession } from '@/app/lib/auth';
import { generateAutoToken } from '@/app/lib/token';
import redis, { isRedisReady } from '@/app/lib/redis';
import { subscribe } from '@/app/lib/redis-pubsub';
import { getExamSettings } from '@/app/lib/exams';
import { assertActiveLicense } from '@/app/lib/license-guard';

const ACTIVE_ATTEMPT_TTL_SECONDS = 7200;
const ATTEMPT_OWNER_TTL_SECONDS = 86400;
const START_LOCK_TTL_SECONDS = 10;
const EXAM_DETAIL_TTL_SECONDS = 30;
const EXAM_DETAIL_MEMORY_MS = 10_000;
const EXAM_DETAIL_MEMORY_KEY = '__rushlessExamDetailCache';

async function getExamDetailCached(examId) {
    const now = Date.now();
    const cache = globalThis[EXAM_DETAIL_MEMORY_KEY] || (globalThis[EXAM_DETAIL_MEMORY_KEY] = new Map());
    const memory = cache.get(examId);
    if (memory && memory.expiresAt > now) return memory.value;

    if (isRedisReady()) {
        const cached = await redis.get(`exam:detail:${examId}`).catch(() => null);
        if (cached) {
            try {
                const value = JSON.parse(cached);
                cache.set(examId, { value, expiresAt: now + EXAM_DETAIL_MEMORY_MS });
                return value;
            } catch {
                // cache rusak -> fallback
            }
        }
    }

    const value = await getExamSettings(examId);
    if (value) {
        cache.set(examId, { value, expiresAt: now + EXAM_DETAIL_MEMORY_MS });
        if (isRedisReady()) {
            redis.set(`exam:detail:${examId}`, JSON.stringify(value), 'EX', EXAM_DETAIL_TTL_SECONDS).catch(() => {});
        }
    }
    return value;
}

// Invalidasi L1 detail ujian di semua worker saat admin mengubah ujian.
if (!globalThis.__rushlessExamDetailListener) {
    try {
        subscribe('exam_change', (payload) => {
            const cache = globalThis[EXAM_DETAIL_MEMORY_KEY];
            if (!cache) return;
            if (payload?.examId) cache.delete(payload.examId);
            else cache.clear();
        });
        globalThis.__rushlessExamDetailListener = true;
    } catch {
        // Redis pub/sub opsional; TTL 10 detik tetap menjadi pengaman.
    }
}

async function getSession() {
    const cookieStore = await cookies();
    return getIronSession(cookieStore, sessionOptions);
}

function delay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

// Hitung sisa waktu dari settings + attempt. Tidak ada query DB.
function calculateRemainingSeconds(settings, attempt, now_ts) {
    let examEndTime_ts;
    if (settings.timer_mode === 'async') {
        examEndTime_ts = Number(attempt.start_time_ts) + (Number(settings.duration_minutes) * 60) + ((Number(attempt.time_extension) || 0) * 60);
    } else {
        examEndTime_ts = Number(settings.end_time_ts) + ((Number(attempt.time_extension) || 0) * 60);
    }
    const remaining = Math.floor(examEndTime_ts - now_ts);
    return Number.isFinite(remaining) && remaining > 0 ? remaining : 0;
}

function toAttempt(row) {
    return {
        id: row.id,
        status: row.status || 'in_progress',
        start_time_ts: Number(row.start_time_ts) || 0,
        doubtful_questions: row.doubtful_questions ?? null,
        last_question_index: Number(row.last_question_index) || 0,
        time_extension: Number(row.time_extension) || 0,
        is_violation_locked: row.is_violation_locked ? 1 : 0,
    };
}

function buildAttemptMeta(settings, attempt) {
    return {
        ...attempt,
        timer_mode: settings.timer_mode,
        duration_minutes: settings.duration_minutes,
        end_time_ts: settings.end_time_ts ?? null,
    };
}

function activeAttemptKey(userId, examId) {
    return `exam:active-attempt:${userId}:${examId}`;
}

function attemptMetaKey(userId, examId) {
    return `exam:attempt-meta:${userId}:${examId}`;
}

function violationLockKey(attemptId) {
    return `exam:violation-lock:${attemptId}`;
}

/**
 * Simpan attempt + metadata timer + owner ke Redis dalam satu pipeline.
 * Metadata inilah yang membuat resume start-attempt tidak perlu query DB.
 */
async function cacheAttempt(userId, examId, settings, attempt, { incrementCount = false } = {}) {
    if (!isRedisReady()) return;
    const meta = buildAttemptMeta(settings, attempt);
    try {
        const pipeline = redis.pipeline();
        pipeline.set(activeAttemptKey(userId, examId), attempt.id, 'EX', ACTIVE_ATTEMPT_TTL_SECONDS);
        pipeline.set(attemptMetaKey(userId, examId), JSON.stringify(meta), 'EX', ACTIVE_ATTEMPT_TTL_SECONDS);
        pipeline.set(`exam:attempt-meta:${attempt.id}`, JSON.stringify(meta), 'EX', ACTIVE_ATTEMPT_TTL_SECONDS);
        pipeline.set(`exam:attempt-owner:${attempt.id}`, userId, 'EX', ATTEMPT_OWNER_TTL_SECONDS);
        pipeline.sadd(`user:active_exams:${userId}`, examId);
        pipeline.expire(`user:active_exams:${userId}`, 14400);
        if (incrementCount) {
            const countKey = `exam:attempt-count:${userId}:${examId}`;
            pipeline.incr(countKey);
            pipeline.expire(countKey, 30 * 24 * 60 * 60);
        }
        await pipeline.exec();
    } catch (error) {
        console.warn('[StartAttempt] Gagal menyimpan cache attempt:', error?.message || error);
    }
}

async function clearAttemptCache(userId, examId, attemptId) {
    if (!isRedisReady()) return;
    try {
        const pipeline = redis.pipeline();
        pipeline.del(activeAttemptKey(userId, examId));
        pipeline.del(attemptMetaKey(userId, examId));
        if (attemptId) {
            pipeline.del(`exam:attempt-meta:${attemptId}`);
            pipeline.del(`exam:attempt-owner:${attemptId}`);
        }
        await pipeline.exec();
    } catch {
        // Cache akan kedaluwarsa sendiri; jangan gagalkan request.
    }
}

/**
 * Jalur cepat resume: baca attempt + metadata dari Redis. Tidak ada SELECT.
 * Return:
 *   { attempt }              -> resume sukses
 *   { expired: true }        -> cache basi, lanjut ke jalur DB
 *   { locked: true }         -> attempt terkunci pelanggaran
 *   null                     -> cache tidak ada
 */
async function readCachedAttempt(userId, examId, settings, now_ts) {
    if (!isRedisReady()) return null;

    try {
        const [cachedId, metaRaw] = await Promise.all([
            redis.get(activeAttemptKey(userId, examId)),
            redis.get(attemptMetaKey(userId, examId)),
        ]);
        if (!cachedId) return null;

        let meta = null;
        if (metaRaw) {
            try {
                meta = JSON.parse(metaRaw);
            } catch {
                meta = null;
            }
        }

        if (!meta || String(meta.id) !== String(cachedId)) {
            // Cache ID lama / metadata hilang: jangan tebak, fallback ke DB.
            return null;
        }

        const attempt = toAttempt(meta);

        const locked = await redis.get(violationLockKey(attempt.id)).catch(() => null);
        if (locked === '1' || attempt.is_violation_locked) {
            return { locked: true, attempt };
        }

        if (attempt.status !== 'in_progress') {
            await clearAttemptCache(userId, examId, attempt.id);
            return null;
        }

        const remaining = calculateRemainingSeconds(settings, attempt, now_ts);
        if (remaining <= 0) {
            // Biarkan jalur DB menandai attempt selesai / memproses attempt baru.
            await clearAttemptCache(userId, examId, attempt.id);
            return { expired: true, attempt };
        }

        return { attempt, remaining, fromCache: true };
    } catch {
        return null;
    }
}

async function loadActiveAttemptFromDb(userId, examId) {
    const rows = await query({
        query: `
            SELECT id, status, UNIX_TIMESTAMP(start_time) as start_time_ts,
                   doubtful_questions, last_question_index, time_extension, is_violation_locked
            FROM rhs_exam_attempts
            WHERE user_id = ? AND exam_id = ? AND status = 'in_progress'
            ORDER BY id DESC
            LIMIT 1
        `,
        values: [userId, examId],
    });
    return rows.length > 0 ? toAttempt(rows[0]) : null;
}

async function countAttempts(userId, examId) {
    const rows = await query({
        query: 'SELECT COUNT(*) AS attempt_count FROM rhs_exam_attempts WHERE user_id = ? AND exam_id = ?',
        values: [userId, examId],
    });
    return Number(rows?.[0]?.attempt_count) || 0;
}

/**
 * INSERT kondisional tanpa transaksi panjang. Kalau sudah ada attempt
 * in_progress, insert tidak terjadi (insertId = 0).
 */
async function insertAttempt(userId, examId, now_ts) {
    const result = await query({
        query: `
            INSERT INTO rhs_exam_attempts
                (user_id, exam_id, start_time, status, doubtful_questions, last_question_index, time_extension)
            SELECT ?, ?, FROM_UNIXTIME(?), 'in_progress', NULL, 0, 0
            FROM DUAL
            WHERE NOT EXISTS (
                SELECT 1 FROM rhs_exam_attempts
                WHERE user_id = ? AND exam_id = ? AND status = 'in_progress'
            )
        `,
        values: [userId, examId, now_ts, userId, examId],
    });

    if (!result.insertId) return null;

    return {
        id: result.insertId,
        status: 'in_progress',
        start_time_ts: now_ts,
        doubtful_questions: null,
        last_question_index: 0,
        time_extension: 0,
        is_violation_locked: 0,
    };
}

/**
 * Fallback saat Redis mati: serialisasi per user dengan MySQL named lock
 * (satu koneksi transaksi) supaya tidak ada dua attempt aktif / max_attempts
 * terlampaui saat dua request masuk bersamaan.
 */
async function createAttemptWithDbLock(userId, examId, now_ts, settings) {
    const lockName = `lock:start:${userId}:${examId}`;

    return transaction(async (txQuery) => {
        const lockRows = await txQuery({
            query: 'SELECT GET_LOCK(?, 5) AS locked',
            values: [lockName],
        });
        if (Number(lockRows?.[0]?.locked) !== 1) return { busy: true };

        try {
            const activeRows = await txQuery({
                query: `
                    SELECT id, status, UNIX_TIMESTAMP(start_time) as start_time_ts,
                           doubtful_questions, last_question_index, time_extension, is_violation_locked
                    FROM rhs_exam_attempts
                    WHERE user_id = ? AND exam_id = ? AND status = 'in_progress'
                    ORDER BY id DESC
                    LIMIT 1
                `,
                values: [userId, examId],
            });
            if (activeRows.length > 0) {
                return { attempt: toAttempt(activeRows[0]), resumed: true };
            }

            if (settings.max_attempts > 0) {
                const countRows = await txQuery({
                    query: 'SELECT COUNT(*) AS attempt_count FROM rhs_exam_attempts WHERE user_id = ? AND exam_id = ?',
                    values: [userId, examId],
                });
                if (Number(countRows?.[0]?.attempt_count) >= settings.max_attempts) {
                    return { exhausted: true };
                }
            }

            const insertResult = await txQuery({
                query: `
                    INSERT INTO rhs_exam_attempts
                        (user_id, exam_id, start_time, status, doubtful_questions, last_question_index, time_extension)
                    VALUES (?, ?, FROM_UNIXTIME(?), 'in_progress', NULL, 0, 0)
                `,
                values: [userId, examId, now_ts],
            });

            return {
                attempt: {
                    id: insertResult.insertId,
                    status: 'in_progress',
                    start_time_ts: now_ts,
                    doubtful_questions: null,
                    last_question_index: 0,
                    time_extension: 0,
                    is_violation_locked: 0,
                },
                created: true,
            };
        } finally {
            await txQuery({
                query: 'SELECT RELEASE_LOCK(?)',
                values: [lockName],
            }).catch(() => {});
        }
    });
}

// POST handler: resume dari cache Redis dulu, insert tanpa lock tabel.
export async function POST(request) {
    const session = await getSession();

    if (!session.user || !session.user.id || !await validateUserSession(session)) {
        return NextResponse.json({ message: 'Unauthorized or Session Expired' }, { status: 401 });
    }

    const licenseBlock = await assertActiveLicense();
    if (licenseBlock) return licenseBlock;

    try {
        const { examId: rawExamId, token } = await request.json();
        const examId = Number.parseInt(String(rawExamId ?? ''), 10);
        if (!Number.isInteger(examId) || examId <= 0) {
            return NextResponse.json({ message: 'Exam ID tidak valid.' }, { status: 400 });
        }

        const userId = session.user.id;
        const now_ts = Math.floor(Date.now() / 1000);
        const settings = await getExamDetailCached(examId);

        if (!settings) {
            return NextResponse.json({ message: 'Exam configuration not found.' }, { status: 404 });
        }

        // Check exam availability window
        if (settings.start_time_ts && settings.end_time_ts) {
            if (now_ts < settings.start_time_ts) {
                return NextResponse.json({ message: 'Exam has not started yet.' }, { status: 403 });
            }
            if (now_ts > settings.end_time_ts) {
                return NextResponse.json({ message: 'Exam has already ended.' }, { status: 403 });
            }
        }

        // ─── UNIFIED SECURITY VERIFICATION (Backend) ───
        const userAgent = request.headers.get('user-agent')?.toLowerCase() || '';
        const isSEB = userAgent.includes('seb');
        const isRushless = userAgent.includes('rushless');
        const isGeschool = userAgent.includes('geschool-secure') || userAgent.includes('gsms');

        const isAnySecureDetected = isSEB || isRushless || isGeschool;
        const isAnySecureRequired = settings.require_seb || settings.require_geschool || settings.require_safe_browser;

        if (isAnySecureRequired && !isAnySecureDetected) {
            return NextResponse.json({
                message: 'Ujian ini memerlukan aplikasi pengaman (SEB, Rushless Safer, atau Geschool SM).'
            }, { status: 403 });
        }

        if (isSEB && settings.require_seb) {
            const configKeyHeader = request.headers.get('x-safeexambrowser-configkeyhash') || request.headers.get('x-safeexambrowser-request-hash');
            if (settings.seb_config_key && configKeyHeader) {
                if (configKeyHeader.toLowerCase() !== settings.seb_config_key.toLowerCase()) {
                    return NextResponse.json({ message: 'Konfigurasi SEB tidak valid (Hash Mismatch). Silakan hubungi proktor.' }, { status: 403 });
                }
            }
        }

        // Token validation (only relevant for NEW attempts, but we validate here to fail fast)
        if (settings.require_token) {
            if (!token) {
                return NextResponse.json({ message: 'Token Ujian diperlukan untuk memulai ujian ini.' }, { status: 403 });
            }
            const isAuto = settings.token_type === 'auto';
            const expectedToken = isAuto ? generateAutoToken(settings.id) : (settings.current_token || '');
            if (token.toString().trim().toUpperCase() !== expectedToken.toString().trim().toUpperCase()) {
                return NextResponse.json({ message: 'Token Ujian tidak valid atau sudah kadaluarsa.' }, { status: 403 });
            }
        }

        // ─── FAST PATH: resume langsung dari Redis, tanpa SELECT ───
        const cached = await readCachedAttempt(userId, examId, settings, now_ts);
        if (cached?.locked) {
            return NextResponse.json({
                message: 'Ujian Anda terkunci karena terdeteksi meninggalkan halaman ujian. Silakan lapor pengawas/admin untuk membuka kunci.'
            }, { status: 403 });
        }
        if (cached?.attempt) {
            return NextResponse.json({
                status: 'resumed',
                attempt: cached.attempt,
                initial_seconds_left: cached.remaining,
                cached: true,
            }, { status: 200 });
        }

        // ─── SLOW PATH: per-user lock + query pendek tanpa FOR UPDATE ───
        const lockKey = `lock:start:${userId}:${examId}`;
        let lockHeld = false;
        if (isRedisReady()) {
            const lock = await redis.set(lockKey, '1', 'EX', START_LOCK_TTL_SECONDS, 'NX').catch(() => null);
            lockHeld = lock === 'OK';

            if (!lockHeld) {
                // Klik ganda/retry: tunggu attempt yang sedang dibuat request
                // lain muncul di Redis (polling 50ms, maksimal 1 detik).
                for (let i = 0; i < 20; i++) {
                    await delay(50);
                    const retryCached = await readCachedAttempt(userId, examId, settings, now_ts);
                    if (retryCached?.locked) {
                        return NextResponse.json({
                            message: 'Ujian Anda terkunci karena terdeteksi meninggalkan halaman ujian. Silakan lapor pengawas/admin untuk membuka kunci.'
                        }, { status: 403 });
                    }
                    if (retryCached?.attempt) {
                        return NextResponse.json({
                            status: 'resumed',
                            attempt: retryCached.attempt,
                            initial_seconds_left: retryCached.remaining,
                            cached: true,
                        }, { status: 200 });
                    }
                }
            }
        }

        try {
            let attempt = await loadActiveAttemptFromDb(userId, examId);

            if (attempt && attempt.is_violation_locked) {
                if (isRedisReady()) {
                    await redis.set(violationLockKey(attempt.id), '1', 'EX', ATTEMPT_OWNER_TTL_SECONDS).catch(() => {});
                }
                return NextResponse.json({
                    message: 'Ujian Anda terkunci karena terdeteksi meninggalkan halaman ujian. Silakan lapor pengawas/admin untuk membuka kunci.'
                }, { status: 403 });
            }

            // Attempt async yang sudah lewat batas waktu ditutup, lalu siswa
            // boleh memulai attempt baru (perilaku lama dipertahankan).
            if (attempt && settings.timer_mode === 'async') {
                const remaining = calculateRemainingSeconds(settings, attempt, now_ts);
                if (remaining <= 0) {
                    await query({
                        query: 'UPDATE rhs_exam_attempts SET status = ? WHERE id = ?',
                        values: ['completed', attempt.id],
                    });
                    await clearAttemptCache(userId, examId, attempt.id);
                    attempt = null;
                }
            }

            if (attempt) {
                await cacheAttempt(userId, examId, settings, attempt);
                return NextResponse.json({
                    status: 'resumed',
                    attempt,
                    initial_seconds_left: calculateRemainingSeconds(settings, attempt, now_ts),
                }, { status: 200 });
            }

            // Jika worker lain masih memegang lock, jangan insert duplikat.
            if (isRedisReady() && !lockHeld) {
                return NextResponse.json(
                    { message: 'Permintaan memulai ujian sedang diproses. Coba lagi sebentar.' },
                    { status: 409 }
                );
            }

            // Redis mati: pakai MySQL named lock agar tetap serial per user.
            if (!isRedisReady()) {
                const fallback = await createAttemptWithDbLock(userId, examId, now_ts, settings);
                if (fallback.exhausted) {
                    return NextResponse.json({
                        message: 'You have reached the maximum number of attempts for this exam.'
                    }, { status: 403 });
                }
                if (fallback.busy) {
                    return NextResponse.json(
                        { message: 'Permintaan memulai ujian sedang diproses. Coba lagi sebentar.' },
                        { status: 409 }
                    );
                }
                if (fallback.attempt) {
                    return NextResponse.json({
                        status: fallback.resumed ? 'resumed' : 'created',
                        attempt: fallback.attempt,
                        initial_seconds_left: calculateRemainingSeconds(settings, fallback.attempt, now_ts),
                    }, { status: fallback.resumed ? 200 : 201 });
                }
            }

            if (settings.max_attempts > 0) {
                const attemptCount = await countAttempts(userId, examId);
                if (attemptCount >= settings.max_attempts) {
                    return NextResponse.json({
                        message: 'You have reached the maximum number of attempts for this exam.'
                    }, { status: 403 });
                }
            }

            attempt = await insertAttempt(userId, examId, now_ts);

            // Insert kondisional tidak menulis apa pun jika attempt in_progress
            // sudah dibuat request lain. Ambil attempt tersebut dan resume.
            if (!attempt) {
                attempt = await loadActiveAttemptFromDb(userId, examId);
                if (!attempt) {
                    return NextResponse.json(
                        { message: 'Gagal membuat attempt. Coba lagi.' },
                        { status: 409 }
                    );
                }
                await cacheAttempt(userId, examId, settings, attempt);
                return NextResponse.json({
                    status: 'resumed',
                    attempt,
                    initial_seconds_left: calculateRemainingSeconds(settings, attempt, now_ts),
                }, { status: 200 });
            }

            await cacheAttempt(userId, examId, settings, attempt, { incrementCount: true });
            return NextResponse.json({
                status: 'created',
                attempt,
                initial_seconds_left: calculateRemainingSeconds(settings, attempt, now_ts),
            }, { status: 201 });
        } finally {
            if (lockHeld) {
                await redis.del(lockKey).catch(() => {});
            }
        }
    } catch (error) {
        console.error('Failed to start/resume exam attempt:', error);
        if (error.message === 'You have reached the maximum number of attempts for this exam.') {
            return NextResponse.json({ message: error.message }, { status: 403 });
        }
        if (error.message === 'VIOLATION_LOCKED') {
            return NextResponse.json({ message: 'Ujian Anda terkunci karena terdeteksi meninggalkan halaman ujian. Silakan lapor pengawas/admin untuk membuka kunci.' }, { status: 403 });
        }
        return NextResponse.json({ message: 'An error occurred', error: error.message }, { status: 500 });
    }
}
