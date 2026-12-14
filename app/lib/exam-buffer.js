import { query } from './db';
import redis, { isRedisReady } from './redis';

/**
 * Redis write-buffering untuk jawaban sementara (autosave).
 *
 * Alur:
 *  1. POST /api/exams/temporary-answer menulis ke Redis Hash
 *     `exam:ans:<attemptId>` (TTL 24 jam) dan menandai attempt di Set
 *     `exam:dirty_attempts`. Tidak ada INSERT ke MariaDB di jalur request,
 *     jadi 1.000 siswa yang autosave bersamaan tidak membanjiri DB.
 *  2. Setiap 15 detik satu worker (Redis lock `lock:flush:exam-answers`)
 *     melakukan flush batch ke `rhs_temporary_answer`.
 *  3. GET soal/autosave dan submit menggabungkan isi MariaDB + Redis Hash,
 *     dengan Redis sebagai data terbaru.
 *  4. Submit menghapus key attempt setelah hasil akhir tersimpan.
 */

const ANSWER_KEY_PREFIX = 'exam:ans:';
const LEGACY_ANSWER_KEY_PREFIX = 'temp:ans:';
const DIRTY_SET_KEY = 'exam:dirty_attempts';
const ANSWER_TTL_SECONDS = 24 * 60 * 60;
const LEGACY_ANSWER_TTL_SECONDS = 2 * 60 * 60;
const FLUSH_INTERVAL_MS = 15_000;
const FLUSH_LOCK_KEY = 'lock:flush:exam-answers';
const FLUSH_LOCK_TTL_SECONDS = 25;
const FLUSH_BATCH_SIZE = 500;
const UPSERT_CHUNK_SIZE = 200;
const META_USER_ID = '__userId';
const META_EXAM_ID = '__examId';
const META_UPDATED_AT = '__updatedAt';

export function examAnswerKey(attemptId) {
    return `${ANSWER_KEY_PREFIX}${attemptId}`;
}

export function legacyAnswerKey(userId, examId) {
    return `${LEGACY_ANSWER_KEY_PREFIX}${userId}:${examId}`;
}

function isReservedKey(key) {
    return String(key).startsWith('__');
}

export function normalizeAnswerMap(answers) {
    const normalized = {};
    if (!answers || typeof answers !== 'object') return normalized;
    for (const [questionId, value] of Object.entries(answers)) {
        if (questionId === undefined || questionId === null || isReservedKey(questionId)) continue;
        normalized[String(questionId)] = value === null || value === undefined
            ? ''
            : (typeof value === 'object' ? JSON.stringify(value) : String(value));
    }
    return normalized;
}

/**
 * Tulis jawaban ke Redis Hash (attempt + key legacy untuk kompatibilitas
 * rolling deploy). Dipanggil di jalur request autosave.
 *
 * @returns {Promise<boolean>} true bila berhasil masuk buffer Redis.
 */
export async function bufferTemporaryAnswers({ attemptId, userId, examId, answers } = {}) {
    if (!isRedisReady() || !attemptId || !userId || !examId) return false;

    const normalized = normalizeAnswerMap(answers);
    const entries = Object.entries(normalized);
    if (entries.length === 0) return true;

    const attemptKey = examAnswerKey(attemptId);
    const legacyKey = legacyAnswerKey(userId, examId);

    try {
        const pipeline = redis.pipeline();

        for (let i = 0; i < entries.length; i += UPSERT_CHUNK_SIZE) {
            const flat = [];
            for (const [questionId, value] of entries.slice(i, i + UPSERT_CHUNK_SIZE)) {
                flat.push(questionId, value);
            }
            if (flat.length > 0) {
                pipeline.hset(attemptKey, ...flat);
                pipeline.hset(legacyKey, ...flat);
            }
        }

        pipeline.hset(attemptKey, META_USER_ID, String(userId), META_EXAM_ID, String(examId), META_UPDATED_AT, String(Date.now()));
        pipeline.expire(attemptKey, ANSWER_TTL_SECONDS);
        pipeline.expire(legacyKey, LEGACY_ANSWER_TTL_SECONDS);
        pipeline.sadd(DIRTY_SET_KEY, String(attemptId));

        await pipeline.exec();
        scheduleAnswerFlush();
        return true;
    } catch (error) {
        console.error('[ExamBuffer] Gagal buffer jawaban ke Redis:', error?.message || error);
        return false;
    }
}

/**
 * Baca jawaban terbaru dari Redis Hash milik attempt.
 * Reserved field (__userId dll.) tidak ikut dikembalikan.
 */
export async function readBufferedAnswers(attemptId) {
    if (!isRedisReady() || !attemptId) return {};
    try {
        const hash = await redis.hgetall(examAnswerKey(attemptId));
        if (!hash) return {};
        const answers = {};
        for (const [key, value] of Object.entries(hash)) {
            if (isReservedKey(key)) continue;
            answers[key] = value;
        }
        return answers;
    } catch (error) {
        console.error('[ExamBuffer] Gagal membaca buffer jawaban:', error?.message || error);
        return {};
    }
}

/**
 * Ambil jawaban sementara dari MariaDB sebagai map { questionId: value }.
 */
export async function loadPersistedTemporaryAnswers(userId, examId) {
    const rows = await query({
        query: `
            SELECT question_id, selected_option
            FROM rhs_temporary_answer
            WHERE user_id = ? AND exam_id = ?
        `,
        values: [userId, examId],
    });
    const map = {};
    for (const row of rows) {
        map[String(row.question_id)] = row.selected_option;
    }
    return map;
}

/**
 * Upsert batch jawaban ke rhs_temporary_answer (dipakai flush periodik dan
 * sebelum submit supaya arsip jawaban sementara tetap lengkap).
 */
export async function persistTemporaryAnswers({ userId, examId, answers } = {}) {
    if (!userId || !examId) return 0;
    const entries = Object.entries(normalizeAnswerMap(answers));
    if (entries.length === 0) return 0;

    let persisted = 0;
    for (let i = 0; i < entries.length; i += UPSERT_CHUNK_SIZE) {
        const chunk = entries.slice(i, i + UPSERT_CHUNK_SIZE);
        const valueTuples = chunk.map(() => '(?, ?, ?, ?)').join(', ');
        const flatValues = [];
        for (const [questionId, value] of chunk) {
            flatValues.push(userId, examId, questionId, value === '' ? null : value);
        }
        await query({
            query: `
                INSERT INTO rhs_temporary_answer (user_id, exam_id, question_id, selected_option)
                VALUES ${valueTuples}
                ON DUPLICATE KEY UPDATE selected_option = VALUES(selected_option)
            `,
            values: flatValues,
        });
        persisted += chunk.length;
    }
    return persisted;
}

/**
 * Flush attempt yang ditandai dirty. Aman multi-worker: hanya pemegang lock
 * yang bekerja. SPOP diambil lebih dulu, jadi jawaban yang masuk saat flush
 * berjalan akan menandai attempt kembali dan ikut flush berikutnya.
 */
export async function flushDirtyExamAnswers() {
    if (!isRedisReady()) return { flushedAttempts: 0, flushedAnswers: 0 };

    let lockAcquired = false;
    let flushedAttempts = 0;
    let flushedAnswers = 0;

    try {
        const lock = await redis.set(FLUSH_LOCK_KEY, '1', 'EX', FLUSH_LOCK_TTL_SECONDS, 'NX');
        if (lock !== 'OK') return { flushedAttempts, flushedAnswers };
        lockAcquired = true;

        for (let i = 0; i < FLUSH_BATCH_SIZE; i++) {
            const attemptId = await redis.spop(DIRTY_SET_KEY);
            if (!attemptId) break;

            const attemptKey = examAnswerKey(attemptId);
            let hash;
            try {
                hash = await redis.hgetall(attemptKey);
            } catch {
                await redis.sadd(DIRTY_SET_KEY, attemptId).catch(() => {});
                break;
            }

            if (!hash || Object.keys(hash).length === 0) continue;
            const userId = Number(hash[META_USER_ID]);
            const examId = Number(hash[META_EXAM_ID]);
            if (!userId || !examId) continue;

            const answers = {};
            for (const [key, value] of Object.entries(hash)) {
                if (isReservedKey(key)) continue;
                answers[key] = value;
            }
            if (Object.keys(answers).length === 0) continue;

            try {
                const count = await persistTemporaryAnswers({ userId, examId, answers });
                flushedAttempts += 1;
                flushedAnswers += count;
            } catch (error) {
                // Kembalikan tanda dirty supaya dicoba lagi setelah lock lepas.
                await redis.sadd(DIRTY_SET_KEY, attemptId).catch(() => {});
                throw error;
            }
        }

        return { flushedAttempts, flushedAnswers };
    } catch (error) {
        console.error('[ExamBuffer] Flush jawaban gagal:', error?.message || error);
        return { flushedAttempts, flushedAnswers };
    } finally {
        if (lockAcquired) {
            await redis.del(FLUSH_LOCK_KEY).catch(() => {});
        }
    }
}

/**
 * Hapus buffer satu attempt (dipakai setelah submit sukses).
 */
export async function clearAttemptAnswerBuffer(attemptId, { userId, examId } = {}) {
    if (!isRedisReady() || !attemptId) return;
    try {
        const pipeline = redis.pipeline();
        pipeline.del(examAnswerKey(attemptId));
        pipeline.del(`exam:attempt-meta:${attemptId}`);
        pipeline.del(`exam:attempt-owner:${attemptId}`);
        pipeline.del(`exam:violation-lock:${attemptId}`);
        pipeline.srem(DIRTY_SET_KEY, String(attemptId));
        if (userId && examId) pipeline.del(legacyAnswerKey(userId, examId));
        await pipeline.exec();
    } catch (error) {
        console.error('[ExamBuffer] Gagal membersihkan buffer attempt:', error?.message || error);
    }
}

/**
 * Hapus seluruh buffer untuk ujian yang dihapus (dipakai DELETE /api/exams).
 * `attempts` = [{ id, user_id }].
 */
export async function clearExamAnswerBuffers(examId, attempts = []) {
    if (!isRedisReady()) return;
    try {
        const CHUNK = 500;
        for (let i = 0; i < attempts.length; i += CHUNK) {
            const pipeline = redis.pipeline();
            for (const attempt of attempts.slice(i, i + CHUNK)) {
                if (!attempt?.id) continue;
                pipeline.del(examAnswerKey(attempt.id));
                pipeline.del(`exam:attempt-meta:${attempt.id}`);
                pipeline.del(`exam:attempt-owner:${attempt.id}`);
                pipeline.del(`exam:violation-lock:${attempt.id}`);
                pipeline.srem(DIRTY_SET_KEY, String(attempt.id));
                pipeline.del(`exam:logs:recent:${attempt.id}`);
                if (attempt.user_id) {
                    pipeline.del(legacyAnswerKey(attempt.user_id, examId));
                    pipeline.del(`exam:active-attempt:${attempt.user_id}:${examId}`);
                    pipeline.del(`exam:attempt-meta:${attempt.user_id}:${examId}`);
                    pipeline.del(`exam:submitted:${attempt.user_id}:${examId}`);
                    pipeline.del(`exam:attempt-count:${attempt.user_id}:${examId}`);
                    pipeline.srem(`user:active_exams:${attempt.user_id}`, examId);
                }
            }
            await pipeline.exec();
        }
    } catch (error) {
        console.error('[ExamBuffer] Gagal membersihkan buffer ujian:', error?.message || error);
    }
}

/**
 * Hapus key jawaban sementara legacy milik user (dipakai saat user dihapus).
 */
export async function clearUserAnswerBuffers(userIds = [], examIds = [], attemptIds = []) {
    if (!isRedisReady() || userIds.length === 0) return;
    try {
        const CHUNK = 500;
        const pairs = [];
        for (const userId of userIds) {
            for (const examId of examIds) {
                pairs.push([userId, examId]);
            }
        }

        // Hapus key legacy per (user, exam).
        for (let i = 0; i < pairs.length; i += CHUNK) {
            const pipeline = redis.pipeline();
            for (const [userId, examId] of pairs.slice(i, i + CHUNK)) {
                pipeline.del(legacyAnswerKey(userId, examId));
            }
            await pipeline.exec();
        }

        // Hapus buffer per attempt + tanda dirty.
        for (let i = 0; i < attemptIds.length; i += CHUNK) {
            const pipeline = redis.pipeline();
            for (const attemptId of attemptIds.slice(i, i + CHUNK)) {
                if (!attemptId) continue;
                pipeline.del(examAnswerKey(attemptId));
                pipeline.del(`exam:attempt-meta:${attemptId}`);
                pipeline.del(`exam:attempt-owner:${attemptId}`);
                pipeline.del(`exam:violation-lock:${attemptId}`);
                pipeline.srem(DIRTY_SET_KEY, String(attemptId));
            }
            await pipeline.exec();
        }
    } catch (error) {
        console.error('[ExamBuffer] Gagal membersihkan buffer user:', error?.message || error);
    }
}

// Timer flush per worker. Redis lock memastikan hanya satu worker yang
// benar-benar menulis ke MariaDB pada setiap siklus.
function scheduleAnswerFlush() {
    if (typeof setInterval === 'undefined') return;
    if (globalThis.__rushlessExamAnswerFlushTimer) return;
    const timer = setInterval(() => {
        flushDirtyExamAnswers().catch(() => {});
    }, FLUSH_INTERVAL_MS);
    if (typeof timer.unref === 'function') timer.unref();
    globalThis.__rushlessExamAnswerFlushTimer = timer;
}

scheduleAnswerFlush();
