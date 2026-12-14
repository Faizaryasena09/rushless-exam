import { query } from './db';
import { DEFAULT_TIMEZONE } from './timezone';
import redis, { isRedisReady } from './redis';
import { publish } from './redis-pubsub';
import { ensureActivityLogsSchema } from './activity-log-schema';
import { queueFallbackActivity, queueFallbackExam, flushFallbackActivity, replayFallbackFromDisk, recordInfraError } from './log-fallback';

// Ensure table + kolom baru tersedia (runs once per cold start)
async function ensureTable() {
    await ensureActivityLogsSchema();
}

/**
 * Normalize IP — strip IPv6-mapped IPv4 prefix and convert ::1 to 127.0.0.1
 */
function normalizeIP(ip) {
    if (!ip) return '127.0.0.1';
    ip = ip.trim();
    // Strip ::ffff: prefix (IPv6-mapped IPv4)
    if (ip.startsWith('::ffff:')) {
        ip = ip.slice(7);
    }
    // Convert IPv6 localhost to IPv4
    if (ip === '::1') {
        ip = '127.0.0.1';
    }
    return ip;
}

/**
 * Extract client IP address from request headers
 */
export function getClientIP(request) {
    const cfIP = request.headers.get('cf-connecting-ip');
    if (cfIP) return normalizeIP(cfIP);

    const trueClientIP = request.headers.get('true-client-ip');
    if (trueClientIP) return normalizeIP(trueClientIP);

    const forwarded = request.headers.get('x-forwarded-for');
    if (forwarded) {
        return normalizeIP(forwarded.split(',')[0]);
    }

    const realIP = request.headers.get('x-real-ip');
    if (realIP) return normalizeIP(realIP);

    return '127.0.0.1';
}

/**
 * Format Date to MySQL compatible YYYY-MM-DD HH:MM:SS
 */
export function formatMySQLDate(date = new Date()) {
    // sv-SE locale secara alami memformat jadi YYYY-MM-DD HH:MM:SS.
    // Zona waktu diambil dari satu sumber kebenaran (app/lib/timezone.js),
    // yang nilainya berasal dari env TZ / APP_TIMEZONE.
    return new Intl.DateTimeFormat('sv-SE', {
        timeZone: DEFAULT_TIMEZONE,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit'
    }).format(date).replace('T', ' ');
}

const ACTIVITY_LOG_QUEUE = 'logs:buffer:activity';
const EXAM_LOG_QUEUE     = 'exam:log_queue';

// Batas panjang antrean di Redis. Jika sudah penuh, log baru langsung diarahkan
// ke fallback MySQL/file supaya RAM Redis tidak pernah tumbuh tanpa batas.
const MAX_LOG_QUEUE = 10000;
const FLUSH_BATCH_SIZE = 100;
const FLUSH_LOCK_TTL = 12; // detik; lebih dari interval flush (15 dtk) tidak perlu

/**
 * General Activity Log (Buffered)
 */
export async function logActivity({
    userId = null,
    username = null,
    ip = null,
    action,
    level = 'info',
    details = null,
    requestId = null,
    method = null,
    path = null,
    statusCode = null,
    userAgent = null,
    errorName = null,
    stackTrace = null,
    durationMs = null
}) {
    const logEntry = {
        userId,
        username,
        ip,
        action,
        level,
        details: details && typeof details === 'object' ? JSON.stringify(details) : details,
        requestId,
        method,
        path,
        statusCode,
        userAgent,
        errorName,
        stackTrace,
        durationMs,
        timestamp: formatMySQLDate()
    };

    if (isRedisReady()) {
        try {
            const queueLength = await redis.llen(ACTIVITY_LOG_QUEUE);
            if (queueLength < MAX_LOG_QUEUE) {
                await redis.lpush(ACTIVITY_LOG_QUEUE, JSON.stringify(logEntry));
                return;
            }
            // Antrean penuh: lanjut ke fallback MySQL di bawah tanpa menambah beban Redis.
        } catch (err) {
            recordInfraError('redis-activity-buffer', err, { note: 'Fallback ke MySQL' });
        }
    }

    await ensureTable();
    query({
        query: `INSERT INTO rhs_activity_logs
            (user_id, username, ip_address, action, level, details, request_id, method, path, status_code, user_agent, error_name, stack_trace, duration_ms, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        values: [
            logEntry.userId, logEntry.username, logEntry.ip, logEntry.action, logEntry.level, logEntry.details,
            logEntry.requestId, logEntry.method, logEntry.path, logEntry.statusCode, logEntry.userAgent,
            logEntry.errorName, logEntry.stackTrace, logEntry.durationMs, logEntry.timestamp
        ]
    }).catch(err => {
        // MySQL tidak bisa menerima log (mati / max connections / pool penuh).
        // Simpan ke file JSONL + antrean memori agar tidak hilang, lalu
        // otomatis dikirim ulang ke DB saat koneksi pulih.
        recordInfraError('mysql-activity-insert', err, { note: 'Log disimpan ke fallback file' });
        queueFallbackActivity(logEntry);
    });
}

/**
 * Exam Specific Log (Buffered + Real-time Recent List)
 */
export async function logExamActivity({ attemptId, actionType, description, critical = false }) {
    const logEntry = {
        attemptId,
        actionType,
        description,
        timestamp: formatMySQLDate()
    };

    // Log kritis (pelanggaran berat / auto-submit) harus segera terlihat dan
    // tidak boleh tertunda oleh antrean Redis.
    if (critical) {
        try {
            await ensureTable();
            await query({
                query: 'INSERT INTO rhs_exam_logs (attempt_id, action_type, description, created_at) VALUES (?, ?, ?, ?)',
                values: [attemptId, actionType, description, logEntry.timestamp]
            });
            return;
        } catch (err) {
            recordInfraError('mysql-exam-insert', err, { note: 'Log ujian kritis disimpan ke fallback file' });
            queueFallbackExam(logEntry);
            return;
        }
    }

    if (isRedisReady()) {
        try {
            const queueLength = await redis.llen(EXAM_LOG_QUEUE);
            if (queueLength < MAX_LOG_QUEUE) {
                const multi = redis.multi();
                // 1. Push ke antrean global (flush batch ke MySQL tiap 15 dtk).
                multi.rpush(EXAM_LOG_QUEUE, JSON.stringify(logEntry));

                // 2. Push ke daftar "recent" per attempt (untuk tampilan admin).
                const recentKey = `exam:logs:recent:${attemptId}`;
                multi.lpush(recentKey, JSON.stringify(logEntry));
                multi.ltrim(recentKey, 0, 99); // 100 log terakhir
                multi.expire(recentKey, 7200);  // 2 jam

                await multi.exec();

                // 3. Emit event for SSE streams (Real-time No Polling)
                publish('log_added', {
                    ...logEntry,
                    id: `temp-${Date.now()}-${Math.random()}`
                });

                return;
            }
            // Antrean penuh: lanjut ke fallback MySQL di bawah.
        } catch (err) {
            recordInfraError('redis-exam-buffer', err, { note: 'Fallback ke MySQL' });
        }
    }

    await ensureTable();
    query({
        query: 'INSERT INTO rhs_exam_logs (attempt_id, action_type, description, created_at) VALUES (?, ?, ?, ?)',
        values: [attemptId, actionType, description, logEntry.timestamp]
    }).catch(err => {
        // MySQL tidak bisa menerima log -> simpan ke file + antrean memori
        recordInfraError('mysql-exam-insert', err, { note: 'Log ujian disimpan ke fallback file' });
        queueFallbackExam(logEntry);
    });
}

/**
 * Kembalikan batch yang gagal di-insert ke antrean Redis bila masih ada ruang;
 * jika tidak, simpan ke fallback file/memori agar tidak ada log yang hilang.
 */
async function requeueActivityBatch(batch) {
    if (!batch.length) return;
    try {
        if (isRedisReady()) {
            const len = await redis.llen(ACTIVITY_LOG_QUEUE);
            if (len + batch.length <= MAX_LOG_QUEUE) {
                // RPUSH terbalik agar urutan FIFO (item tertua tetap di tail) terjaga.
                for (let i = batch.length - 1; i >= 0; i--) {
                    await redis.rpush(ACTIVITY_LOG_QUEUE, JSON.stringify(batch[i]));
                }
                return;
            }
        }
    } catch {
        // Redis tidak bisa dipakai untuk requeue -> pakai fallback di bawah.
    }
    for (const log of batch) queueFallbackActivity(log);
}

async function requeueExamBatch(batch) {
    if (!batch.length) return;
    try {
        if (isRedisReady()) {
            const len = await redis.llen(EXAM_LOG_QUEUE);
            if (len + batch.length <= MAX_LOG_QUEUE) {
                // RPUSH saat enqueue + LPOP saat flush = FIFO (tertua dulu).
                // Saat requeue, kembalikan batch ke head dengan urutan semula.
                for (let i = batch.length - 1; i >= 0; i--) {
                    await redis.lpush(EXAM_LOG_QUEUE, JSON.stringify(batch[i]));
                }
                return;
            }
        }
    } catch {
        // Redis tidak bisa dipakai untuk requeue -> pakai fallback di bawah.
    }
    for (const log of batch) queueFallbackExam(log);
}

/**
 * Flush Activity Logs to MySQL
 */
export async function flushActivityLogs() {
    if (!isRedisReady()) return;
    let lockAcquired = false;
    const batch = [];
    try {
        // Distributed lock: hanya 1 worker PM2 yang boleh flush pada satu waktu.
        const lock = await redis.set('lock:flush:activity', '1', 'EX', FLUSH_LOCK_TTL, 'NX');
        if (lock !== 'OK') return;
        lockAcquired = true;

        for (let i = 0; i < FLUSH_BATCH_SIZE; i++) {
            const rawLog = await redis.rpop(ACTIVITY_LOG_QUEUE);
            if (!rawLog) break;
            try {
                batch.push(JSON.parse(rawLog));
            } catch (parseErr) {
                // Satu entri rusak tidak boleh membuang entri valid lainnya.
                recordInfraError('redis-activity-flush-parse', parseErr, { note: 'Entri rusak dilewati' });
            }
        }
        if (batch.length === 0) return;

        await ensureTable();
        const values = [];
        const placeholders = batch.map(log => {
            values.push(
                log.userId, log.username, log.ip, log.action, log.level, log.details,
                log.requestId, log.method, log.path, log.statusCode, log.userAgent,
                log.errorName, log.stackTrace, log.durationMs, log.timestamp
            );
            return '(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)';
        }).join(', ');

        await query({
            query: `INSERT INTO rhs_activity_logs
                (user_id, username, ip_address, action, level, details, request_id, method, path, status_code, user_agent, error_name, stack_trace, duration_ms, created_at)
                VALUES ${placeholders}`,
            values
        });
        console.log(`[Logger] Flushed ${batch.length} activity logs.`);
    } catch (err) {
        recordInfraError('redis-activity-flush', err, { note: 'Batch dikembalikan ke antrean/fallback' });
        // Jangan buang batch: kembalikan ke antrean atau ke fallback file/memori.
        await requeueActivityBatch(batch);
    } finally {
        if (lockAcquired) {
            await redis.del('lock:flush:activity').catch(() => {});
        }
    }
}

/**
 * Flush Exam Logs to MySQL
 */
export async function flushExamLogs() {
    if (!isRedisReady()) return;
    let lockAcquired = false;
    const batch = [];
    try {
        const lock = await redis.set('lock:flush:exam', '1', 'EX', FLUSH_LOCK_TTL, 'NX');
        if (lock !== 'OK') return;
        lockAcquired = true;

        for (let i = 0; i < FLUSH_BATCH_SIZE; i++) {
            const rawLog = await redis.lpop(EXAM_LOG_QUEUE);
            if (!rawLog) break;
            try {
                batch.push(JSON.parse(rawLog));
            } catch (parseErr) {
                recordInfraError('redis-exam-flush-parse', parseErr, { note: 'Entri rusak dilewati' });
            }
        }
        if (batch.length === 0) return;

        const values = [];
        const placeholders = batch.map(log => {
            values.push(log.attemptId, log.actionType, log.description, log.timestamp);
            return '(?, ?, ?, ?)';
        }).join(', ');

        await query({
            query: `INSERT INTO rhs_exam_logs (attempt_id, action_type, description, created_at) VALUES ${placeholders}`,
            values
        });
        console.log(`[Logger] Flushed ${batch.length} exam logs.`);
    } catch (err) {
        recordInfraError('redis-exam-flush', err, { note: 'Batch dikembalikan ke antrean/fallback' });
        // Attempt sudah dihapus (mis. cleanup benchmark) -> log tidak punya
        // induk lagi. Jangan requeue selamanya; buang batch ini.
        if (err?.code === 'ER_NO_REFERENCED_ROW_2' || err?.errno === 1452) {
            console.warn(`[Logger] ${batch.length} exam log dibuang karena attempt sudah terhapus.`);
            return;
        }
        await requeueExamBatch(batch);
    } finally {
        if (lockAcquired) {
            await redis.del('lock:flush:exam').catch(() => {});
        }
    }
}

// Background Sync Timer (Sync every 15 seconds)
// Saat server start: kirim ulang log fallback yang tertinggal di file
// (mis. server mati total sebelum sempat flush ke database).
(async () => {
    try {
        await ensureTable();
        // Leader election: hanya satu worker PM2 yang menjalankan replay saat boot.
        // Jika Redis tidak tersedia (mis. mode dev/single node), replay tetap jalan
        // karena INSERT IGNORE + fallback_id membuatnya idempoten.
        if (isRedisReady()) {
            const lock = await redis
                .set('lock:replay:startup', '1', 'EX', 30, 'NX')
                .catch(() => null);
            if (lock !== 'OK') return; // worker lain sudah menjadi leader replay
        }
        const result = await replayFallbackFromDisk(query);
        if (result.replayed > 0) {
            console.log('[Logger] Replay fallback log:', result.replayed, 'entri dipulihkan ke database.');
        }
    } catch (err) {
        recordInfraError('fallback-replay-startup', err);
    }
})();

if (typeof setInterval !== 'undefined') {
    setInterval(() => {
        flushActivityLogs().catch(() => {});
        flushExamLogs().catch(() => {});
        // Antrean fallback: kirim ulang log yang gagal ditulis saat DB/Redis mati
        flushFallbackActivity(query).catch(() => {});
    }, 15000);
}

/**
 * Helper: Log from a request context
 * Otomatis mengisi IP, user, request id, HTTP method, path, dan user agent.
 */
export function logFromRequest(request, session, action, level = 'info', details = null, extra = {}) {
    const ip = getClientIP(request);
    const userId = session?.user?.id || null;
    const username = session?.user?.username || null;
    const requestId = request.headers?.get?.('x-request-id') || extra.requestId || null;

    logActivity({
        userId,
        username,
        ip,
        action,
        level,
        details,
        requestId,
        method: request.method || null,
        path: safePath(request),
        statusCode: extra.statusCode ?? null,
        userAgent: request.headers?.get?.('user-agent') || null,
        durationMs: extra.durationMs ?? null
    });
}

function safePath(request) {
    try {
        const url = new URL(request.url);
        return `${url.pathname}${url.search}`.slice(0, 255);
    } catch {
        return null;
    }
}

/**
 * Helper: Catat error sistem (level = error) lengkap dengan stack trace,
 * nama error, route, HTTP method, dan user agent.
 *
 * Nama aksi mengikuti konvensi: SYSTEM_ERROR_<AREA> atau SYSTEM_<EVENT>
 */
export async function logSystemError(error, {
    action = 'SYSTEM_ERROR',
    request = null,
    session = null,
    context = null,
    statusCode = null,
    durationMs = null,
    level = 'error'
} = {}) {
    try {
        const errObj = error instanceof Error ? error : new Error(String(error?.message || error || 'Unknown error'));
        const extraDetails = {
            message: errObj.message,
            context: context || undefined,
            runtime: process.version,
            at: formatMySQLDate()
        };

        logActivity({
            userId: session?.user?.id || null,
            username: session?.user?.username || null,
            ip: request ? getClientIP(request) : null,
            action,
            level,
            details: extraDetails,
            requestId: request?.headers?.get?.('x-request-id') || null,
            method: request?.method || null,
            path: request ? safePath(request) : null,
            statusCode,
            userAgent: request?.headers?.get?.('user-agent') || null,
            errorName: errObj.name || null,
            stackTrace: errObj.stack ? String(errObj.stack).slice(0, 60000) : null,
            durationMs
        });
    } catch (logErr) {
        // Never let logging break the caller.
        console.error('[Logger] Gagal mencatat system error:', logErr.message);
    }
}
