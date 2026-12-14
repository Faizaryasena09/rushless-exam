import { NextResponse } from 'next/server';
import { getIronSession } from 'iron-session';
import { cookies } from 'next/headers';
import { sessionOptions } from '@/app/lib/session';
import { query } from '@/app/lib/db';
import { logExamActivity, logSystemError } from '@/app/lib/logger';
import redis, { isRedisReady } from '@/app/lib/redis';
import { validateUserSessionFast } from '@/app/lib/auth';

async function getSession() {
  const cookieStore = await cookies();
  return await getIronSession(cookieStore, sessionOptions);
}

/**
 * Verifikasi attempt milik user. Jalur cepat memakai `exam:attempt-owner`
 * yang ditulis start-attempt, jadi log navigasi tidak menambah SELECT.
 */
async function isAttemptOwnedBy(userId, attemptId) {
  if (isRedisReady()) {
    const cached = await redis.get(`exam:attempt-owner:${attemptId}`).catch(() => null);
    if (cached) return Number(cached) === Number(userId);
  }

  const rows = await query({
    query: 'SELECT user_id FROM rhs_exam_attempts WHERE id = ? LIMIT 1',
    values: [attemptId],
  });
  if (rows.length === 0) return false;
  if (isRedisReady()) {
    redis.set(`exam:attempt-owner:${attemptId}`, rows[0].user_id, 'EX', 86400).catch(() => {});
  }
  return Number(rows[0].user_id) === Number(userId);
}

export async function POST(request) {
  const session = await getSession();

  if (!session.user || !(await validateUserSessionFast(session))) {
    return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
  }

  try {
    const { attemptId, actionType, description } = await request.json();

    if (!attemptId || !actionType) {
      return NextResponse.json({ message: 'Missing required fields' }, { status: 400 });
    }

    const owned = await isAttemptOwnedBy(session.user.id, attemptId);
    if (!owned) {
      return NextResponse.json({ message: 'Attempt tidak ditemukan' }, { status: 403 });
    }

    // --- Violation Handling Logic ---
    // Catatan: server TIDAK boleh mencocokkan string deskripsi dari client,
    // karena lebih rapuh. Pola string dulu ('left the exam page') tidak pernah
    // cocok karena client mengirim deskripsi berbahasa Indonesia.
    // Pola ini hanya menerima event "siswa meninggalkan halaman ujian".
    const LEFT_EXAM_EVENTS = ['meninggalkan halaman ujian'];

    if (actionType === 'SECURITY' && typeof description === 'string' && LEFT_EXAM_EVENTS.some(p => description.includes(p))) {
      // 1. Get the violation setting for this exam.
      //    WAJIB difilter user_id: tanpa ini, siapa pun bisa mengirim
      //    attemptId orang lain dan mengunci ujiannya.
      const examSettings = await query({
        query: `
          SELECT s.violation_action, ea.user_id, ea.exam_id
          FROM rhs_exam_attempts ea
          JOIN rhs_exam_settings s ON ea.exam_id = s.exam_id
          WHERE ea.id = ? AND ea.user_id = ?
        `,
        values: [attemptId, session.user.id]
      });

      if (examSettings.length > 0 && examSettings[0].violation_action === 'kunci') {
        // 2. Lock the attempt
        await query({
          query: 'UPDATE rhs_exam_attempts SET is_violation_locked = 1 WHERE id = ? AND user_id = ?',
          values: [attemptId, session.user.id]
        });

        // 3. Tandai lock di Redis supaya resume start-attempt tidak membuka
        //    attempt yang terkunci tanpa perlu query DB.
        if (isRedisReady()) {
          await redis.set(`exam:violation-lock:${attemptId}`, '1', 'EX', 86400).catch(() => {});
        }

        // 4. Log pelanggaran berat LANGSUNG ke DB (jangan menunggu flush).
        await logExamActivity({ attemptId, actionType, description, critical: true });

        // 5. Notify the student via Redis Pub/Sub
        const { publish } = await import('@/app/lib/redis-pubsub');
        publish('violation_lock', { userId: examSettings[0].user_id });
        
        return NextResponse.json({ message: 'Log saved and exam LOCKED due to violation', locked: true });
      }
    }

    // Log non-kritis cukup masuk antrean Redis (flush batch tiap 15 detik).
    await logExamActivity({ attemptId, actionType, description });

    return NextResponse.json({ message: 'Log saved' });
  } catch (error) {
    await logSystemError(error, { action: 'SYSTEM_EXAM_LOG_WRITE_FAILED', request, context: { endpoint: '/api/exams/logs' } });
    return NextResponse.json({ message: 'Failed to save log' }, { status: 500 });
  }
}

export async function GET(request) {
  const session = await getSession();

  if (!session.user || (session.user.roleName !== 'admin' && session.user.roleName !== 'teacher')) {
    return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const attemptId = searchParams.get('attempt_id');

  if (!attemptId) {
    return NextResponse.json({ message: 'Attempt ID required' }, { status: 400 });
  }

  try {
    // 1. Jalur instan: 100 log terakhir per attempt ada di Redis.
    if (isRedisReady()) {
      const recentKey = `exam:logs:recent:${attemptId}`;
      const redisLogsRaw = await redis.lrange(recentKey, 0, 99).catch(() => []);
      if (redisLogsRaw.length > 0) {
        const recentLogs = redisLogsRaw.map((raw) => {
          try {
            const parsed = JSON.parse(raw);
            return {
              id: `temp-${parsed.timestamp}-${Math.random()}`,
              attempt_id: Number(attemptId),
              action_type: parsed.actionType,
              description: parsed.description,
              created_at: parsed.timestamp,
            };
          } catch {
            return null;
          }
        }).filter(Boolean).reverse(); // LPUSH = terbaru dulu; balik ke ASC
        return NextResponse.json({ logs: recentLogs, cached: true });
      }

      // 2. Cache singkat hasil DB agar modal yang dibuka berulang tidak
      //    menembak MariaDB terus-menerus.
      const dbCacheKey = `exam:logs:db:${attemptId}`;
      const dbCached = await redis.get(dbCacheKey).catch(() => null);
      if (dbCached) {
        try {
          return NextResponse.json({ logs: JSON.parse(dbCached), cached: true });
        } catch {
          // cache rusak -> lanjut DB
        }
      }
    }

    // 3. Fallback DB: LIMIT 100 + index (attempt_id, id).
    const dbRows = await query({
      query: `
        SELECT id, attempt_id, action_type, description, created_at
        FROM rhs_exam_logs
        WHERE attempt_id = ?
        ORDER BY id DESC
        LIMIT 100
      `,
      values: [attemptId],
    });
    const logs = dbRows.slice().reverse();

    if (isRedisReady()) {
      await redis
        .set(`exam:logs:db:${attemptId}`, JSON.stringify(logs), 'EX', 5)
        .catch(() => {});
    }

    return NextResponse.json({ logs });
  } catch (error) {
    await logSystemError(error, { action: 'SYSTEM_EXAM_LOG_READ_FAILED', request, session, context: { endpoint: '/api/exams/logs' } });
    return NextResponse.json({ message: 'Failed to fetch logs' }, { status: 500 });
  }
}
