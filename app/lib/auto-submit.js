import { query, transaction } from '@/app/lib/db';
import redis, { isRedisReady } from '@/app/lib/redis';
import { gradeAnswers, upsertStudentAnswers } from '@/app/lib/grading';
import { archiveTempAnswers } from '@/app/lib/temp-archive';
import {
    clearAttemptAnswerBuffer,
    persistTemporaryAnswers,
    readBufferedAnswers,
} from '@/app/lib/exam-buffer';

/**
 * Grace period jaringan (detik) setelah waktu resmi ujian berakhir.
 *
 * Auto-submit sengaja menunggu selama ini agar siswa yang koneksinya putus
 * di sisa detik terakhir masih punya kesempatan menyambung kembali dan
 * mengirim snapshot jawaban terbaru. Nilainya dibuat >= grace submit agar
 * auto-submit tidak mendahului submit siswa yang baru pulih koneksinya.
 */
export const AUTO_SUBMIT_GRACE_SECONDS = Number(process.env.EXAM_SUBMIT_NETWORK_GRACE_SECONDS) || 120;

/**
 * Calculates the scheduled end timestamp (UNIX seconds) for a given attempt.
 */
function calcEndTs(settings, attempt) {
    if (settings.timer_mode === 'async') {
        return Number(attempt.start_time_ts) + (Number(settings.duration_minutes) * 60) + (Number(attempt.time_extension || 0) * 60);
    } else {
        return Number(settings.end_time_ts) + (Number(attempt.time_extension || 0) * 60);
    }
}

function isDeadlockError(error) {
    return error?.code === 'ER_LOCK_DEADLOCK'
        || error?.code === 'ER_LOCK_WAIT_TIMEOUT'
        || error?.errno === 1213
        || error?.errno === 1205;
}

async function withDeadlockRetry(fn, attempts = 3) {
    for (let i = 0; i < attempts; i++) {
        try {
            return await fn();
        } catch (error) {
            if (!isDeadlockError(error) || i >= attempts - 1) throw error;
            await new Promise((resolve) => setTimeout(resolve, 30 + Math.random() * 70));
        }
    }
    return undefined;
}

/**
 * Kumpulkan jawaban terakhir siswa.
 * Sumber: MySQL (rhs_temporary_answer) + Redis (temp:ans) sebagai pelengkap,
 * karena Redis ditulis lebih dulu dan bisa Holds jawaban yang gagal masuk MySQL.
 */
async function collectTempAnswers(userId, examId, attemptId) {
    const answersMap = {};

    const tempAnswers = await query({
        query: 'SELECT question_id, selected_option FROM rhs_temporary_answer WHERE user_id = ? AND exam_id = ?',
        values: [userId, examId],
    });

    tempAnswers.forEach(ta => {
        if (ta.selected_option !== null && ta.selected_option !== undefined && ta.selected_option !== '') {
            answersMap[String(ta.question_id)] = ta.selected_option;
        }
    });

    if (isRedisReady()) {
        const cached = await redis.hgetall(`temp:ans:${userId}:${examId}`).catch(() => ({}));
        if (cached && Object.keys(cached).length > 0) {
            Object.keys(cached).forEach(qid => {
                const val = cached[qid];
                if (val !== null && val !== undefined && val !== '') {
                    answersMap[String(qid)] = val;
                }
            });
        }
    }

    // Buffer baru (exam:ans:<attemptId>) adalah tulisan paling baru, jadi
    // menimpa hasil flush MariaDB/key legacy.
    const buffered = await readBufferedAnswers(attemptId);
    for (const [qid, val] of Object.entries(buffered)) {
        if (val !== null && val !== undefined && val !== '') {
            answersMap[String(qid)] = val;
        } else {
            delete answersMap[String(qid)];
        }
    }

    return answersMap;
}

/**
 * Auto-submits a single expired attempt inside a transaction.
 * The UPDATE is the first step — if affectedRows = 0 it means another process
 * already submitted this attempt, so we exit early (idempotent guard).
 * Returns true on success, false on error or if already submitted.
 */
export async function autoSubmitAttempt(attempt) {
    let submitLockToken = null;
    const submitLockKey = `lock:submit:${attempt.id}`;

    if (isRedisReady()) {
        const token = `auto-${Date.now()}-${Math.random().toString(36).slice(2)}`;
        const acquired = await redis.set(submitLockKey, token, 'EX', 30, 'NX').catch(() => null);
        if (acquired !== 'OK') {
            // Submit manual / auto-submit lain sedang memproses attempt ini.
            return false;
        }
        submitLockToken = token;
    }

    try {
        // Jawaban terakhir siswa (MySQL + Redis legacy + buffer attempt)
        const answersMap = await collectTempAnswers(attempt.user_id, attempt.exam_id, attempt.id);

        // Pastikan arsip jawaban sementara memuat data buffer terbaru.
        await persistTemporaryAnswers({
            userId: attempt.user_id,
            examId: attempt.exam_id,
            answers: answersMap,
        }).catch(() => {});

        // Penilaian memakai helper yang SAMA dengan submit manual
        // (support PGK, essay keyword, matching, bobot poin)
        const { score, maxPoints, earnedPoints, rows } = await gradeAnswers(attempt.exam_id, answersMap);

        // Atomically claim + complete the attempt inside a transaction
        const submitted = await withDeadlockRetry(() => transaction(async (txQuery) => {
            // Step 1 (IDEMPOTENT GATE): Try to claim this attempt.
            // The WHERE clause ensures only one concurrent process can succeed.
            const updateResult = await txQuery({
                query: `UPDATE rhs_exam_attempts SET status = 'completed', end_time = NOW(), score = ? WHERE id = ? AND status = 'in_progress'`,
                values: [score, attempt.id],
            });

            // Step 2: Save permanent student answers (upsert, tidak menimpa nilai manual)
            await upsertStudentAnswers(txQuery, {
                userId: attempt.user_id,
                examId: attempt.exam_id,
                attemptId: attempt.id,
                rows,
            });

            // Step 3: Arsipkan jawaban sementara lalu bersihkan tabel live
            await archiveTempAnswers(txQuery, {
                userId: attempt.user_id,
                examId: attempt.exam_id,
                attemptId: attempt.id,
                reason: 'auto_submit'
            });

            // Step 4: Log
            await txQuery({
                query: `INSERT INTO rhs_exam_logs (attempt_id, action_type, description) VALUES (?, 'SUBMIT', 'Dikumpulkan otomatis oleh server: Waktu habis')`,
                values: [attempt.id],
            });

            // Step 5: Invalidate Redis Caches
            if (isRedisReady()) {
                await Promise.all([
                    redis.del(`exam:active-attempt:${attempt.user_id}:${attempt.exam_id}`),
                    redis.del(`exam:attempt-meta:${attempt.user_id}:${attempt.exam_id}`),
                    redis.del(`temp:ans:${attempt.user_id}:${attempt.exam_id}`),
                    redis.srem(`user:active_exams:${attempt.user_id}`, attempt.exam_id)
                ]).catch(() => {});
            }
            await clearAttemptAnswerBuffer(attempt.id, {
                userId: attempt.user_id,
                examId: attempt.exam_id,
            });

            return updateResult.affectedRows > 0;
        }));

        if (submitted) {
            if (isRedisReady()) {
                const countKey = `exam:attempt-count:${attempt.user_id}:${attempt.exam_id}`;
                const attemptCount = await redis
                    .get(countKey)
                    .then((value) => Number.parseInt(value || '1', 10) || 1)
                    .catch(() => 1);
                await redis
                    .set(
                        `exam:submitted:${attempt.user_id}:${attempt.exam_id}`,
                        JSON.stringify({ attemptId: attempt.id, score, status: 'completed', count: attemptCount }),
                        'EX',
                        7 * 24 * 60 * 60,
                    )
                    .catch(() => {});
                await redis
                    .set(
                        `exam:submitted-result:${attempt.id}`,
                        JSON.stringify({ score, show_result: null }),
                        'EX',
                        60,
                    )
                    .catch(() => {});
            }
            console.log(`[AutoSubmit] Attempt ${attempt.id} (user=${attempt.user_id}, exam=${attempt.exam_id}) auto-submitted. Score: ${score.toFixed(1)} (${earnedPoints.toFixed(1)}/${maxPoints.toFixed(1)} poin, ${Object.keys(answersMap).length} jawaban)`);
        } else {
            console.log(`[AutoSubmit] Attempt ${attempt.id} sudah selesai diproses proses lain (jawaban tetap disimpan).`);
        }
        return submitted;
    } catch (err) {
        console.error(`[AutoSubmit] Failed for attempt ${attempt.id}:`, err.message);
        return false;
    } finally {
        if (submitLockToken && isRedisReady()) {
            try {
                const current = await redis.get(submitLockKey);
                if (current === submitLockToken) await redis.del(submitLockKey);
            } catch {
                // Lock akan kedaluwarsa sendiri.
            }
        }
    }
}

// Module-level guard: prevents concurrent scans from multiple simultaneous
// HTTP requests (e.g. admin polling /control/users every second) from both
// fetching the same expired attempts and racing to submit them.
let isScanning = false;

/**
 * Finds all in_progress attempts whose timer has expired and auto-submits them.
 * Call this from any server-side polling endpoint (control/users, timer-stream etc.).
 * Returns the number of attempts auto-submitted.
 */
export async function autoSubmitExpiredAttempts() {
    // If a scan is already in progress (e.g. from another concurrent request),
    // skip this call entirely — the other scan will handle it.
    if (isScanning) return 0;
    isScanning = true;
    try {
        // Find all in_progress attempts, joined with exam settings to calculate end time
        const expiredAttempts = await query({
            query: `
                SELECT
                    ea.id,
                    ea.user_id,
                    ea.exam_id,
                    ea.time_extension,
                    UNIX_TIMESTAMP(ea.start_time) as start_time_ts,
                    e.timer_mode,
                    e.duration_minutes,
                    UNIX_TIMESTAMP(s.end_time) as end_time_ts,
                    UNIX_TIMESTAMP(NOW()) as now_ts
                FROM rhs_exam_attempts ea
                JOIN rhs_exams e ON ea.exam_id = e.id
                LEFT JOIN rhs_exam_settings s ON e.id = s.exam_id
                WHERE ea.status = 'in_progress'
            `,
            values: [],
        });

        let submittedCount = 0;
        for (const attempt of expiredAttempts) {
            const endTs = calcEndTs(attempt, attempt); // settings fields are on same row
            if (attempt.now_ts >= endTs + AUTO_SUBMIT_GRACE_SECONDS) {
                const ok = await autoSubmitAttempt(attempt);
                if (ok) submittedCount++;
            }
        }
        return submittedCount;
    } catch (err) {
        console.error('[AutoSubmit] Error scanning for expired attempts:', err.message);
        return 0;
    } finally {
        isScanning = false;
    }
}

/**
 * Auto-submits a specific attempt by ID if its timer has expired.
 * Use this from timer-stream when seconds_left hits 0 for a specific user.
 */
export async function autoSubmitAttemptIfExpired(attemptId, examId, userId) {
    try {
        const rows = await query({
            query: `
                SELECT
                    ea.id,
                    ea.user_id,
                    ea.exam_id,
                    ea.time_extension,
                    UNIX_TIMESTAMP(ea.start_time) as start_time_ts,
                    e.timer_mode,
                    e.duration_minutes,
                    UNIX_TIMESTAMP(s.end_time) as end_time_ts,
                    UNIX_TIMESTAMP(NOW()) as now_ts
                FROM rhs_exam_attempts ea
                JOIN rhs_exams e ON ea.exam_id = e.id
                LEFT JOIN rhs_exam_settings s ON e.id = s.exam_id
                WHERE ea.id = ? AND ea.user_id = ? AND ea.exam_id = ? AND status = 'in_progress'
            `,
            values: [attemptId, userId, examId],
        });

        if (rows.length === 0) {
            // Attempt sudah selesai / tidak ada. Jawaban yang mungkin belum
            // tersimpan tetap diamankan agar tidak hilang.
            await safeguardAnswers(attemptId, examId, userId);
            return false;
        }

        const attempt = rows[0];
        const endTs = calcEndTs(attempt, attempt);
        // Tunggu grace period jaringan sebelum diklaim selesai oleh server.
        if (attempt.now_ts < endTs + AUTO_SUBMIT_GRACE_SECONDS) return false; // Not expired yet

        return await autoSubmitAttempt(attempt);
    } catch (err) {
        console.error('[AutoSubmit] Error in autoSubmitAttemptIfExpired:', err.message);
        return false;
    }
}

/**
 * Fallback keamanan: jika attempt sudah `completed` (mis. sudah auto-submit),
 * tetap pastikan jawaban terakhir tersimpan di rhs_student_answer.
 * Menghindari jawaban hilang saat klien menekan "Kumpulkan" bersamaan.
 */
export async function safeguardAnswers(attemptId, examId, userId) {
    try {
        const attemptRow = await query({
            query: 'SELECT id FROM rhs_exam_attempts WHERE id = ? AND user_id = ? AND exam_id = ?',
            values: [attemptId, userId, examId],
        });
        if (attemptRow.length === 0) return false;

        const answersMap = await collectTempAnswers(userId, examId, attemptId);
        if (Object.keys(answersMap).length === 0) return false;

        await persistTemporaryAnswers({ userId, examId, answers: answersMap }).catch(() => {});

        const { rows } = await gradeAnswers(examId, answersMap);

        await transaction(async (txQuery) => {
            await upsertStudentAnswers(txQuery, { userId, examId, attemptId, rows });

            // Arsipkan sebelum dihapus (tidak hilang begitu saja)
            await archiveTempAnswers(txQuery, {
                userId,
                examId,
                attemptId,
                reason: 'safeguard'
            });
        });

        if (isRedisReady()) {
            await redis.del(`temp:ans:${userId}:${examId}`).catch(() => {});
        }
        await clearAttemptAnswerBuffer(attemptId, { userId, examId });

        console.log(`[AutoSubmit] Safeguard: ${rows.length} jawaban diamankan untuk attempt ${attemptId}`);
        return true;
    } catch (err) {
        console.error('[AutoSubmit] safeguardAnswers error:', err.message);
        return false;
    }
}