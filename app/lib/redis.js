import Redis from 'ioredis';
import { recordInfraError } from './log-fallback';

const redisConfig = {
    host: process.env.REDIS_HOST || '127.0.0.1',
    port: process.env.REDIS_PORT || 6379,
    password: process.env.REDIS_PASSWORD || undefined,
    // Batas waktu membuka koneksi: jangan biarkan proses menggantung saat host
    // Redis tidak merespons.
    connectTimeout: 5000,
    // Batas waktu per perintah: perintah yang macet akan gagal (reject) dan
    // otomatis jatuh ke jalur fallback MySQL/disk, bukan menggantung request.
    commandTimeout: 3000,
    retryStrategy: (times) => {
        // Reconnect berkala dengan backoff wajar (maks. 5 detik), tanpa henti.
        return Math.min(times * 100, 5000);
    },
    // Fail-fast: hanya 2 percobaan per perintah sebelum menyerah ke fallback.
    maxRetriesPerRequest: 2,
    // Jangan menumpuk perintah saat belum `ready`: lebih baik reject cepat agar
    // request API tidak menunggu dan langsung memakai fallback.
    enableOfflineQueue: false,
};

let redis;

const setupListeners = (client) => {
    let lastErrorTime = 0;
    client.on('error', (err) => {
        const now = Date.now();
        if (now - lastErrorTime > 30000) {
            // Redis mati = sistem berjalan tanpa buffer. Semua log masuk ke MySQL
            // secara langsung; jika MySQL juga mati, logger.js memindahkannya ke file.
            recordInfraError('redis-unavailable', err, { note: 'Sistem berjalan tanpa buffer Redis' });
            lastErrorTime = now;
        }
    });

    client.on('close', () => {
        recordInfraError('redis-connection-closed', new Error('Redis connection closed'), { host: redisConfig.host, port: redisConfig.port });
    });

    client.on('connect', () => {
        console.log('Successfully connected to Redis');
    });

    client.on('ready', () => {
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
 * Helper to check if Redis is currently usable
 */
export const isRedisReady = () => {
    return redis.status === 'ready';
};

export default redis;
