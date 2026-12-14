import { NextResponse } from 'next/server';
import { getIronSession } from 'iron-session';
import { cookies } from 'next/headers';
import { sessionOptions } from '@/app/lib/session';
import { query } from '@/app/lib/db';
import { validateUserSessionFast } from '@/app/lib/auth';
import redis, { isRedisReady } from '@/app/lib/redis';
import { getExamSettings } from '@/app/lib/exams';

async function getSession() {
  const cookieStore = await cookies();
  return getIronSession(cookieStore, sessionOptions);
}

// Helper to calculate remaining time, consistent with start-attempt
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

export async function GET(request) {
  const session = await getSession();

  if (!session.user || !await validateUserSessionFast(session)) {
    return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const examId = searchParams.get('exam_id') || searchParams.get('examId');

  if (!examId) {
    return NextResponse.json({ message: 'Exam ID required' }, { status: 400 });
  }

  try {
    const userId = session.user.id;
    const now_ts = Math.floor(Date.now() / 1000);

    // Konfigurasi ujian sudah di-cache Redis/memori 60 detik.
    const settings = await getExamSettings(examId);
    if (!settings) return NextResponse.json({ message: 'Not found' }, { status: 404 });

    // Jalur cepat: metadata attempt dari start-attempt (tanpa SELECT).
    if (isRedisReady()) {
      const metaRaw = await redis.get(`exam:attempt-meta:${userId}:${examId}`).catch(() => null);
      if (metaRaw) {
        try {
          const meta = JSON.parse(metaRaw);
          if (meta?.id && meta.status === 'in_progress') {
            const attempt = {
              start_time_ts: Number(meta.start_time_ts) || 0,
              time_extension: Number(meta.time_extension) || 0,
            };
            return NextResponse.json({
              seconds_left: calculateRemainingSeconds(settings, attempt, now_ts),
              time_extension: attempt.time_extension,
              status: 'in_progress',
              cached: true,
            });
          }
        } catch {
          // Metadata rusak -> fallback ke DB.
        }
      }
    }

    // Fallback DB (Redis mati / cache miss): satu query attempt saja.
    const attemptResult = await query({
        query: `
            SELECT id, status, UNIX_TIMESTAMP(start_time) as start_time_ts, time_extension
            FROM rhs_exam_attempts 
            WHERE user_id = ? AND exam_id = ? AND status = 'in_progress'
            ORDER BY id DESC
            LIMIT 1
        `,
        values: [userId, examId]
    });

    if (attemptResult.length === 0) {
        return NextResponse.json({ message: 'No active attempt' }, { status: 404 });
    }
    const attempt = attemptResult[0];

    return NextResponse.json({ 
        seconds_left: calculateRemainingSeconds(settings, attempt, now_ts),
        time_extension: attempt.time_extension,
        status: attempt.status
    });

  } catch (error) {
    console.error('Error fetching attempt details:', error);
    return NextResponse.json({ message: 'Error', error: error.message }, { status: 500 });
  }
}
