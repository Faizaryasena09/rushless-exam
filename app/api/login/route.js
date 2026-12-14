import { getIronSession } from 'iron-session';
import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { query } from '@/app/lib/db';
import { sessionOptions } from '@/app/lib/session';
import crypto from 'crypto';
import redis, { isRedisReady } from '@/app/lib/redis';
import { logActivity, getClientIP, logSystemError } from '@/app/lib/logger';
import { verifyAndUpgradePassword } from '@/app/lib/password';

// Rate limit IP: maksimal 20 percobaan gagal per 5 menit.
// Disimpan di Redis agar tidak menambah query DB pada setiap login.
const LOGIN_IP_LIMIT = 20;
const LOGIN_IP_WINDOW_SECONDS = 5 * 60;

function loginIpRateLimitKey(ip) {
  return `ratelimit:login:ip:${ip}`;
}

async function getIpFailureCount(ip, redisReady) {
  if (!redisReady) return 0;
  try {
    const value = await redis.get(loginIpRateLimitKey(ip));
    return Number.parseInt(value || '0', 10) || 0;
  } catch {
    return 0;
  }
}

async function recordIpFailure(ip, redisReady) {
  if (!redisReady) return 0;
  try {
    const key = loginIpRateLimitKey(ip);
    const count = await redis.incr(key);
    if (count === 1) {
      await redis.expire(key, LOGIN_IP_WINDOW_SECONDS);
    }
    return count;
  } catch {
    return 0;
  }
}

const BF_SETTINGS_TTL_SECONDS = 30;
const BF_SETTINGS_MEMORY_KEY = '__rushlessBfSettingsCache';

async function getBruteforceSettings() {
  // L1 memori 30 detik: gelombang 1.000 login tidak perlu GET Redis/DB
  // berulang hanya untuk setting bruteforce yang statis.
  const now = Date.now();
  const memory = globalThis[BF_SETTINGS_MEMORY_KEY];
  if (memory && memory.expiresAt > now) return memory.value;

  const cacheKey = 'settings:bruteforce';
  
  if (isRedisReady()) {
    try {
      const cached = await redis.get(cacheKey);
      if (cached) {
        const parsed = JSON.parse(cached);
        globalThis[BF_SETTINGS_MEMORY_KEY] = {
          value: parsed,
          expiresAt: now + BF_SETTINGS_TTL_SECONDS * 1000,
        };
        return parsed;
      }
    } catch {}
  }

  // Fallback to DB
  try {
    const rows = await query({
      query: `SELECT setting_key, setting_value FROM rhs_settings WHERE setting_key IN ('bruteforce_max_attempts', 'bruteforce_lockout_minutes')`,
    });
    const s = {};
    rows.forEach(r => { s[r.setting_key] = parseInt(r.setting_value) || 0; });
    
    const settings = {
      maxAttempts: s.bruteforce_max_attempts || 5,
      lockoutMinutes: s.bruteforce_lockout_minutes || 15,
    };

    globalThis[BF_SETTINGS_MEMORY_KEY] = {
      value: settings,
      expiresAt: now + BF_SETTINGS_TTL_SECONDS * 1000,
    };

    if (isRedisReady()) {
      await redis.set(cacheKey, JSON.stringify(settings), 'EX', BF_SETTINGS_TTL_SECONDS).catch(() => {});
    }
    return settings;
  } catch {
    return { maxAttempts: 5, lockoutMinutes: 15 };
  }
}

async function persistLoginState(userId, sessionId) {
  try {
    await query({
      query: 'UPDATE rhs_users SET session_id = ?, last_activity = NOW(), last_login = NOW(), failed_login_attempts = 0, locked_until = NULL WHERE id = ?',
      values: [sessionId, userId]
    });
  } catch (e) {
    console.warn('last_login column unavailable, retrying without it:', e.message);
    await query({
      query: 'UPDATE rhs_users SET session_id = ?, last_activity = NOW(), failed_login_attempts = 0, locked_until = NULL WHERE id = ?',
      values: [sessionId, userId]
    });
  }
}

export async function POST(request) {
  const ip = getClientIP(request);

  try {
    const cookieStore = await cookies();
    const session = await getIronSession(cookieStore, sessionOptions);

    const { username, password } = await request.json();

    // 1. Get Brute Force Settings
    const redisReady = isRedisReady();
    const bfSettings = await getBruteforceSettings();
    const normalizedUsername = username.toLowerCase();
    const redisBfKey = `bf:lock:${normalizedUsername}`;

    // Rate limit per IP. Fail-open jika Redis sedang down.
    const ipAttempts = await getIpFailureCount(ip, redisReady);
    if (ipAttempts >= LOGIN_IP_LIMIT) {
      logActivity({ username, ip, action: 'LOGIN_IP_RATE_LIMITED', level: 'warn', details: `IP limit reached (${ipAttempts})` });
      return NextResponse.json({
        message: 'Terlalu banyak percobaan login dari alamat ini. Silakan coba lagi dalam beberapa menit.'
      }, { status: 429 });
    }
    
    if (redisReady) {
      const isLocked = await redis.get(redisBfKey);
      if (isLocked) {
        logActivity({ username, ip, action: 'LOGIN_BRUTEFORCE_LOCKED', level: 'warn', details: 'Account locked (Redis)' });
        return NextResponse.json({
          message: `Akun terkunci karena terlalu banyak percobaan login gagal. Mohon tunggu beberapa saat.`
        }, { status: 429 });
      }
    }

    // 2. Find user
    const users = await query({
      query: 'SELECT id, username, name, password, role, class_id, session_id, is_locked, failed_login_attempts, UNIX_TIMESTAMP(locked_until) as locked_until_ts, UNIX_TIMESTAMP(last_activity) as last_activity_ts FROM rhs_users WHERE username = ?',
      values: [username],
    });

    if (users.length === 0) {
      const failures = await recordIpFailure(ip, redisReady);
      logActivity({ username, ip, action: 'LOGIN_FAILED', level: 'warn', details: 'User not found' });
      if (failures >= LOGIN_IP_LIMIT) {
        return NextResponse.json({
          message: 'Terlalu banyak percobaan login dari alamat ini. Silakan coba lagi dalam beberapa menit.'
        }, { status: 429 });
      }
      return NextResponse.json({ message: 'Invalid username or password' }, { status: 401 });
    }

    const user = users[0];

    // 3. Admin lock check
    if (user.is_locked) {
      logActivity({ userId: user.id, username, ip, action: 'LOGIN_LOCKED', level: 'warn', details: 'Account is locked by admin' });
      return NextResponse.json({ message: 'Username Anda dikunci oleh admin. Mohon hubungi pengawas.' }, { status: 403 });
    }

    // 4. MySQL Brute Force Lockout check (Fallback/Persistence)
    // Semua role, termasuk admin, wajib terkena lockout saat Redis tidak tersedia.
    const now = Math.floor(Date.now() / 1000);
    if (user.locked_until_ts && user.locked_until_ts > now) {
      const remainingMinutes = Math.ceil((user.locked_until_ts - now) / 60);
      return NextResponse.json({
        message: `Akun terkunci. Coba lagi dalam ${remainingMinutes} menit.`,
        locked_until_ts: user.locked_until_ts
      }, { status: 429 });
    }

    // 5. Password verify + transparent progressive re-hash.
    // Cache verifikasi 30 detik (SHA-256 user+hash+raw) agar retry/klik ganda
    // tidak menjalankan bcrypt berulang saat gelombang login.
    const loginDigest = crypto
      .createHash('sha256')
      .update(`${user.id}:${user.password}:${String(password)}`)
      .digest('hex');
    const fastLoginKey = `login:fast:${user.id}:${loginDigest}`;

    let isPasswordValid = false;
    if (redisReady) {
      const fastHit = await redis.get(fastLoginKey).catch(() => null);
      if (fastHit === '1') isPasswordValid = true;
    }

    if (!isPasswordValid) {
      isPasswordValid = await verifyAndUpgradePassword({
        userId: user.id,
        role: user.role,
        plainPassword: password,
        storedHash: user.password,
        updateHashFn: (newHash) => query({
          query: 'UPDATE rhs_users SET password = ? WHERE id = ?',
          values: [newHash, user.id],
        }),
      });
      if (isPasswordValid && redisReady) {
        redis.set(fastLoginKey, '1', 'EX', 30).catch(() => {});
      }
    }

    if (!isPasswordValid) {
      const ipFailures = await recordIpFailure(ip, redisReady);
      if (ipFailures >= LOGIN_IP_LIMIT) {
        logActivity({ userId: user.id, username, ip, action: 'LOGIN_IP_RATE_LIMITED', level: 'warn', details: `IP limit reached (${ipFailures})` });
        return NextResponse.json({
          message: 'Terlalu banyak percobaan login dari alamat ini. Silakan coba lagi dalam beberapa menit.'
        }, { status: 429 });
      }

      const redisAttemptKey = `bf:att:${normalizedUsername}`;
      let attempts = 0;

      if (redisReady) {
        attempts = await redis.incr(redisAttemptKey);
        await redis.expire(redisAttemptKey, 600); // 10 min window
      } else {
        attempts = (user.failed_login_attempts || 0) + 1;
      }

      if (attempts >= bfSettings.maxAttempts) {
        // Lock in Redis
        if (redisReady) {
          await redis.set(redisBfKey, '1', 'EX', bfSettings.lockoutMinutes * 60);
        }
        
        // Lock in MySQL
        await query({
          query: 'UPDATE rhs_users SET failed_login_attempts = ?, locked_until = DATE_ADD(NOW(), INTERVAL ? MINUTE) WHERE id = ?',
          values: [attempts, bfSettings.lockoutMinutes, user.id]
        }).catch(() => {});

        logActivity({ userId: user.id, username, ip, action: 'LOGIN_BRUTEFORCE_TRIGGERED', level: 'error', details: `Locked for ${bfSettings.lockoutMinutes}m` });
        return NextResponse.json({
          message: `Akun terkunci selama ${bfSettings.lockoutMinutes} menit karena terlalu banyak percobaan gagal.`
        }, { status: 429 });
      } else {
        // Update MySQL failure counter
        await query({
          query: 'UPDATE rhs_users SET failed_login_attempts = ? WHERE id = ?',
          values: [attempts, user.id]
        }).catch(() => {});
        
        logActivity({ userId: user.id, username, ip, action: 'LOGIN_FAILED', level: 'warn', details: `Wrong password (${attempts}/${bfSettings.maxAttempts})` });
        return NextResponse.json({
          message: `Username atau password salah. ${bfSettings.maxAttempts - attempts} percobaan tersisa.`
        }, { status: 401 });
      }
    }

    // 6. Active Session Check (Redis-First)
    if (user.session_id) {
      const elapsed = now - (user.last_activity_ts || 0);
      let isSessionActive = elapsed < 3600;

      if (!isSessionActive && redisReady) {
        // Check Redis Set first (Zero Query)
        const activeExamsCount = await redis.scard(`user:active_exams:${user.id}`);
        if (activeExamsCount > 0) isSessionActive = true;
      } else if (!isSessionActive) {
        // Fallback to DB if Redis is down
        const activeAttempts = await query({
          query: "SELECT id FROM rhs_exam_attempts WHERE user_id = ? AND status = 'in_progress' LIMIT 1",
          values: [user.id]
        });
        if (activeAttempts.length > 0) isSessionActive = true;
      }

      if (isSessionActive) {
        logActivity({ userId: user.id, username, ip, action: 'LOGIN_DENIED', level: 'warn', details: 'Dual login attempt' });
        return NextResponse.json({ message: 'Akun ini sedang aktif di perangkat lain.' }, { status: 409 });
      }
    }

    // 7. Success
    const sessionId = crypto.randomUUID();
    const redisSessionKey = `session:${user.id}`;

    // Redis adalah sumber kebenaran session saat sehat: simpan session di
    // Redis lebih dulu, lalu DB (last_login/last_activity) diperbarui
    // fire-and-forget agar respons login tidak menunggu I/O non-kritis.
    // Jika Redis tidak siap, DB HARUS selesai agar login tetap persisten.
    let sessionCached = false;
    if (redisReady) {
      sessionCached = await redis
        .set(redisSessionKey, sessionId, 'EX', 3600)
        .then(() => true)
        .catch(() => false);

      if (sessionCached) {
        Promise.all([
          redis.del(`bf:att:${normalizedUsername}`),
          redis.del(redisBfKey),
          redis.del(`user:locked:${user.id}`),
          redis.del(`user:lastlockcheck:${user.id}`)
        ]).catch(() => {});
        persistLoginState(user.id, sessionId).catch((err) => {
          console.warn('[Login] Gagal update state non-kritis:', err?.message || err);
        });
      }
    }

    if (!sessionCached) {
      await persistLoginState(user.id, sessionId);
      if (redisReady) {
        Promise.all([
          redis.set(redisSessionKey, sessionId, 'EX', 3600),
          redis.del(`bf:att:${normalizedUsername}`),
          redis.del(redisBfKey),
          redis.del(`user:locked:${user.id}`),
          redis.del(`user:lastlockcheck:${user.id}`)
        ]).catch(() => {});
      }
    }

    session.user = {
      id: user.id,
      username: user.username,
      name: user.name,
      roleName: user.role,
      class_id: user.class_id,
      session_id: sessionId,
    };
    await session.save();

    logActivity({ userId: user.id, username, ip, action: 'LOGIN_SUCCESS', level: 'info' });
    return NextResponse.json({ message: 'Login successful' }, { status: 200 });

  } catch (error) {
    logActivity({ ip, action: 'LOGIN_ERROR', level: 'error', details: error.message });
    await logSystemError(error, {
      action: 'SYSTEM_LOGIN_FAILED',
      request,
      context: { endpoint: '/api/login' }
    });
    return NextResponse.json({ message: 'Terjadi kesalahan sistem.' }, { status: 500 });
  }
}

