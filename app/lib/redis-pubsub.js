import Redis from 'ioredis';
import redis, { isRedisReady } from './redis';
import { recordInfraError } from './log-fallback';

const globalForSub = global;
let subscriber = null;
const channels = new Map();

function getSubscriber() {
  if (subscriber) return subscriber;

  const config = {
    host: process.env.REDIS_HOST || '127.0.0.1',
    port: process.env.REDIS_PORT || 6379,
    password: process.env.REDIS_PASSWORD || undefined,
    connectTimeout: 5000,
    commandTimeout: 3000,
    retryStrategy: (times) => Math.min(times * 100, 5000),
  };

  if (process.env.NODE_ENV === 'production') {
    subscriber = new Redis(config);
  } else {
    if (!globalForSub.redisPubSub) {
      globalForSub.redisPubSub = new Redis(config);
    }
    subscriber = globalForSub.redisPubSub;
  }

  let lastErrorAt = 0;
  subscriber.on('error', (err) => {
    if (process.env.NODE_ENV !== 'production') {
      console.warn('Redis PubSub error (non-fatal):', err.message);
      return;
    }
    // Di produksi error pubsub sebelumnya senyap. Catat dengan throttle agar
    // tidak membanjiri file infra saat Redis benar-benar tumbang.
    const now = Date.now();
    if (now - lastErrorAt > 30000) {
      recordInfraError('redis-pubsub', err, { note: 'PubSub error (non-fatal, fallback ke DB polling)' });
      lastErrorAt = now;
    }
  });

  return subscriber;
}

function onMessage(msgChannel, message) {
  const handlers = channels.get(msgChannel);
  if (!handlers) return;
  try {
    const data = JSON.parse(message);
    for (const handler of handlers) {
      try { handler(data); } catch (e) {
        console.error('PubSub handler error:', e);
      }
    }
  } catch (e) {
    console.error('Redis PubSub parse error:', e);
  }
}

export function subscribe(channel, handler) {
  const sub = getSubscriber();

  if (!sub._pubsubListenerAttached) {
    sub.on('message', onMessage);
    sub._pubsubListenerAttached = true;
  }

  if (!channels.has(channel)) {
    channels.set(channel, new Set());
    sub.subscribe(channel);
  }
  channels.get(channel).add(handler);
}

export function unsubscribe(channel, handler) {
  const handlers = channels.get(channel);
  if (!handlers) return;
  handlers.delete(handler);
  if (handlers.size === 0) {
    channels.delete(channel);
    getSubscriber().unsubscribe(channel);
  }
}

export function publish(channel, data) {
  // Jangan menyentuh Redis jika belum ready: publish bersifat best-effort dan
  // consumer tetap punya fallback polling DB.
  if (!isRedisReady()) return;
  try {
    // await di dalam try/catch: rejection tidak menjadi UnhandledPromiseRejection.
    const pending = redis.publish(channel, JSON.stringify(data));
    if (pending && typeof pending.catch === 'function') {
      pending.catch(() => {});
    }
  } catch (e) {
    // Redis not ready — silent fallback (DB polling handles it)
  }
}
