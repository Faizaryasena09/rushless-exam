import Redis from 'ioredis';
import { recordInfraError } from './log-fallback';

const redisConfig = {
    host: process.env.REDIS_HOST || '127.0.0.1',
    port: process.env.REDIS_PORT || 6379,
    password: process.env.REDIS_PASSWORD || undefined,
    // Fail-fast: Redis lokal yang mati harus langsung fallback ke DB/memori,
    // bukan menahan request beberapa detik.
    connectTimeout: 500,
    commandTimeout: 1000,
    retryStrategy: (times) => {
        // Reconnect berkala, maksimal tiap 10 detik (cooldown yang sama dengan
        // isRedisReady) supaya tidak ada badai retry saat Redis offline.
        return Math.min(Math.max(times, 1) * 500, 10000);
    },
    // Hanya 1 percobaan per perintah sebelum menyerah ke fallback.
    maxRetriesPerRequest: 1,
    // Jangan menumpuk perintah saat belum `ready`: lebih baik reject cepat agar
    // request API tidak menunggu dan langsung memakai fallback.
    enableOfflineQueue: false,
};

// Cooldown 10 detik: selama Redis dianggap offline, semua helper langsung
// memakai fallback (MariaDB/memori) tanpa mencoba menunggu koneksi.
const REDIS_OFFLINE_COOLDOWN_MS = 10000;
let redisOfflineUntil = 0;

let redis;

function markRedisOffline() {
    redisOfflineUntil = Date.now() + REDIS_OFFLINE_COOLDOWN_MS;
}

const setupListeners = (client) => {
    let lastErrorTime = 0;
    client.on('error', (err) => {
        markRedisOffline();
        const now = Date.now();
        if (now - lastErrorTime > 30000) {
            // Redis mati = sistem berjalan tanpa buffer. Semua log masuk ke MySQL
            // secara langsung; jika MySQL juga mati, logger.js memindahkannya ke file.
            recordInfraError('redis-unavailable', err, { note: 'Sistem berjalan tanpa buffer Redis' });
            lastErrorTime = now;
        }
    });

    client.on('close', () => {
        markRedisOffline();
        recordInfraError('redis-connection-closed', new Error('Redis connection closed'), { host: redisConfig.host, port: redisConfig.port });
    });

    client.on('connect', () => {
        console.log('Successfully connected to Redis');
    });

    client.on('ready', () => {
        redisOfflineUntil = 0;
        console.log('Redis is ready and accepting commands');
    });
};

if (process.env.NODE_ENV === 'production') {
    redis = new Redis(redisConfig);
    setupListeners(redis);
} else {
    // Prevent multiple instances during hot-reload in development
    if (!global.redis) {
        global.redis = new Redis(redisConfig);
        setupListeners(global.redis);
    }
    redis = global.redis;
}

/**
 * Helper to check if Redis is currently usable.
 * Setelah error/close, Redis dianggap offline selama cooldown 10 detik supaya
 * request langsung fallback tanpa menunggu retry.
 */
export const isRedisReady = () => {
    if (Date.now() < redisOfflineUntil) return false;
    return redis.status === 'ready';
};

export default redis;
