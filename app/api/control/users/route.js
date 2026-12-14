import { NextResponse } from 'next/server';
import { getIronSession } from 'iron-session';
import { cookies } from 'next/headers';
import { sessionOptions } from '@/app/lib/session';
import { query } from '@/app/lib/db';
import { autoSubmitExpiredAttempts } from '@/app/lib/auto-submit';
import redis, { isRedisReady } from '@/app/lib/redis';

async function getSession(request) {
  const cookieStore = await cookies();
  return await getIronSession(cookieStore, sessionOptions);
}

async function loadControlRooms() {
  return query({
    query: `SELECT id, name, wave_name FROM rhs_exam_rooms ORDER BY wave_name ASC, name ASC, id ASC`,
    values: [],
  });
}

export async function GET(request) {
  const session = await getSession(request);

  if (!session.user || !['admin', 'teacher'].includes(session.user.roleName)) {
    return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
  }

  try {
    const redisReady = isRedisReady();
    const isTeacher = session.user.roleName === 'teacher';
    const cacheKey = `proctor:list:${isTeacher ? `teacher:${session.user.id}` : 'admin'}`;

    // 1. Check Redis Cache First (2-second TTL for "near-realtime" feel)
    if (redisReady) {
      const cached = await redis.get(cacheKey).catch(() => null);
      if (cached) return NextResponse.json(JSON.parse(cached));
    }

    // 2. "Lazy" Auto-submit: Only scan every 10 seconds to avoid slamming DB
    if (redisReady) {
      const lastScan = await redis.get('last_autosubmit_scan').catch(() => null);
      if (!lastScan) {
        await redis.set('last_autosubmit_scan', '1', 'EX', 10).catch(() => {});
        // Run in background if possible, but for simplicity here we await
        await autoSubmitExpiredAttempts();
      }
    } else {
        await autoSubmitExpiredAttempts();
    }

    // If teacher: fetch their assigned class IDs first
    let teacherClassIds = [];
    if (isTeacher) {
      const assignments = await query({
        query: 'SELECT class_id FROM rhs_teacher_classes WHERE teacher_id = ?',
        values: [session.user.id],
      });
      teacherClassIds = assignments.map(a => a.class_id);

      // Teacher has no assigned classes — return empty list
      if (teacherClassIds.length === 0) {
        return NextResponse.json({ students: [], rooms: await loadControlRooms() });
      }
    }

    // Build WHERE clause based on role
    const classFilter = isTeacher
      ? `AND u.class_id IN (${teacherClassIds.map(() => '?').join(',')})`
      : '';

    const sql = `
        SELECT 
            u.id, u.username, u.name, u.role, u.is_locked, u.class_id, u.is_online_realtime,
            UNIX_TIMESTAMP(u.last_activity) as last_activity_ts,
            c.class_name,
            erm.room_id, er.name as room_name, er.wave_name, erm.participant_number,
            ea.id as attempt_id,
            ea.status as attempt_status,
            ea.time_extension,
            ea.is_violation_locked,
            ea.exam_id,
            UNIX_TIMESTAMP(ea.start_time) as attempt_start_ts,
            e.exam_name,
            e.timer_mode,
            e.duration_minutes,
            UNIX_TIMESTAMP(s.end_time) as exam_end_ts,
            (SELECT COUNT(*) FROM rhs_exam_attempts ea3
              WHERE ea3.user_id = u.id AND ea3.status = 'in_progress') as in_progress_count
        FROM rhs_users u
        LEFT JOIN rhs_classes c ON u.class_id = c.id
        LEFT JOIN rhs_exam_room_members erm ON erm.user_id = u.id
        LEFT JOIN rhs_exam_rooms er ON er.id = erm.room_id
        LEFT JOIN rhs_exam_attempts ea ON ea.id = (
            SELECT ea2.id
            FROM rhs_exam_attempts ea2
            WHERE ea2.user_id = u.id AND ea2.status = 'in_progress'
            ORDER BY ea2.start_time DESC, ea2.id DESC
            LIMIT 1
        )
        LEFT JOIN rhs_exams e ON ea.exam_id = e.id
        LEFT JOIN rhs_exam_settings s ON e.id = s.exam_id
        WHERE u.role = 'student' ${classFilter}
        ORDER BY 
            (ea.status = 'in_progress') DESC,
            u.last_activity DESC
    `;

    const students = await query({
      query: sql,
      values: isTeacher ? teacherClassIds : [],
    });

    const now = Math.floor(Date.now() / 1000);

    // Status online & aktivitas realtime diambil dari Redis (sumber kebenaran),
    // karena saat Redis aktif heartbeat tidak menulis ke MySQL.
    const redisStatus = {};
    if (redisReady && students.length > 0) {
        const ids = students.map(s => s.id);
        const onlineKeys = ids.map(id => `online:${id}`);
        const activityKeys = ids.map(id => `last_activity:${id}`);
        const [onlineValues, activityValues] = await Promise.all([
            redis.mget(...onlineKeys),
            redis.mget(...activityKeys),
        ]).catch(() => [[], []]);
        ids.forEach((id, i) => {
            redisStatus[id] = {
                online: !!onlineValues?.[i],
                lastActivity: activityValues?.[i] ? parseInt(activityValues[i]) : 0
            };
        });
    }

    const processedStudents = students.map(s => {
        const liveStatus = redisStatus[s.id];
        const isOnline = liveStatus ? liveStatus.online : !!s.is_online_realtime;
        const lastActivityTs = liveStatus
            ? (liveStatus.lastActivity || Number(s.last_activity_ts) || 0)
            : Number(s.last_activity_ts) || 0;

        const inactiveSeconds = lastActivityTs ? (now - lastActivityTs) : 0;

      let seconds_left = null;

      if (s.attempt_id) {
        let endTs;
        if (s.timer_mode === 'async') {
          endTs = Number(s.attempt_start_ts) + (Number(s.duration_minutes) * 60) + (Number(s.time_extension || 0) * 60);
        } else {
          endTs = Number(s.exam_end_ts) + (Number(s.time_extension || 0) * 60);
        }
        seconds_left = Math.max(0, Math.floor(endTs - now));
      }

      return {
        id: s.id,
        username: s.username,
        name: s.name,
        class_name: s.class_name,
        room_id: s.room_id || null,
        room_name: s.room_name || null,
        wave_name: s.wave_name || null,
        participant_number: s.participant_number || null,
        is_locked: !!s.is_locked,
        is_violation_locked: !!s.is_violation_locked,
        is_online: isOnline,
        last_activity_seconds_ago: inactiveSeconds,
        current_exam: s.exam_name || null,
        attempt_id: s.attempt_id || null,
        seconds_left,
        // Berapa banyak ujian yang sedang dikerjakan siswa ini sekaligus.
        // > 1 berarti ada attempt lain yang tidak ditampilkan di baris ini.
        in_progress_count: Number(s.in_progress_count) || 0,
      };
    });

    const responseData = { students: processedStudents, rooms: await loadControlRooms() };

    // 4. Update Redis Cache
    if (redisReady) {
      await redis.set(cacheKey, JSON.stringify(responseData), 'EX', 2).catch(() => {});
    }

    return NextResponse.json(responseData);

  } catch (error) {
    return NextResponse.json({ message: 'Database error', error: error.message }, { status: 500 });
  }
}


