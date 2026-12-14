import { query } from './db';
import redis, { isRedisReady } from './redis';

/**
 * Heartbeat presence terpusat.
 *
 * 1.000 siswa mengirim heartbeat tiap beberapa detik. Saat Redis aktif,
 * status online hanya ditulis ke Redis (SETEX 60s + Set per examId) sehingga
 * MariaDB tidak dibanjiri UPDATE. Jika Redis mati, jalur fallback tetap
 * memperbarui rhs_users agar status online tidak hilang.
 */
export const ONLINE_TTL_SECONDS = 60;
export const LAST_ACTIVITY_TTL_SECONDS = 60 * 60;

export function onlineKey(userId) {
    return `online:${userId}`;
}

export function lastActivityKey(userId) {
    return `last_activity:${userId}`;
}

export function onlineExamKey(examId) {
    return `online:exam:${examId}`;
}

/**
 * @returns {Promise<'redis'|'mysql'>} sumber yang dipakai.
 */
export async function pulsePresence({ userId, examId = null } = {}) {
    if (!userId) return 'mysql';

    if (isRedisReady()) {
        try {
            const now = Math.floor(Date.now() / 1000);
            const pipeline = redis.pipeline();
            pipeline.set(onlineKey(userId), '1', 'EX', ONLINE_TTL_SECONDS);
            pipeline.set(lastActivityKey(userId), String(now), 'EX', LAST_ACTIVITY_TTL_SECONDS);
            if (examId) {
                pipeline.sadd(onlineExamKey(examId), String(userId));
                pipeline.expire(onlineExamKey(examId), ONLINE_TTL_SECONDS * 2);
            }
            await pipeline.exec();
            return 'redis';
        } catch (error) {
            console.warn('[Presence] Redis heartbeat gagal, fallback MySQL:', error?.message || error);
        }
    }

    await query({
        query: 'UPDATE rhs_users SET last_activity = NOW(), is_online_realtime = 1 WHERE id = ?',
        values: [userId],
    }).catch(() => {});
    return 'mysql';
}

/**
 * Hapus Set presence milik ujian (dipakai saat ujian dihapus).
 */
export async function clearExamPresence(examId) {
    if (!examId || !isRedisReady()) return;
    await redis.del(onlineExamKey(examId)).catch(() => {});
}

/**
 * Hapus jejak presence user (logout / user dihapus).
 */
export async function clearPresence(userIds = [], { examId = null, clearLastActivity = false } = {}) {
    const ids = Array.from(new Set(userIds.map((id) => Number(id)).filter((id) => Number.isFinite(id) && id > 0)));
    if (ids.length === 0 || !isRedisReady()) return;

    try {
        const CHUNK = 500;
        for (let i = 0; i < ids.length; i += CHUNK) {
            const pipeline = redis.pipeline();
            for (const id of ids.slice(i, i + CHUNK)) {
                pipeline.del(onlineKey(id));
                if (clearLastActivity) pipeline.del(lastActivityKey(id));
            }
            await pipeline.exec();
        }
        if (examId) {
            await redis.srem(onlineExamKey(examId), ...ids.map(String)).catch(() => {});
        }
    } catch (error) {
        console.warn('[Presence] Gagal membersihkan presence:', error?.message || error);
    }
}
