import { NextResponse } from 'next/server';
import { getIronSession } from 'iron-session';
import { cookies } from 'next/headers';
import { sessionOptions } from '@/app/lib/session';
import { query, transaction } from '@/app/lib/db';
import redis, { isRedisReady } from '@/app/lib/redis';
import { logFromRequest, getClientIP } from '@/app/lib/logger';
import { getLicenseEvaluation, evaluateUserLimit } from '@/app/lib/license';
import { hashPassword } from '@/app/lib/password';
import { clearPresence } from '@/app/lib/presence';
import { clearUserAnswerBuffers } from '@/app/lib/exam-buffer';

const QUOTA_LOCK_NAME = 'rhs_users_quota';

function quotaMessage(limit) {
  if (limit.mode === 'unlicensed') {
    return 'Mode belum dilisensi hanya mendukung maksimal 2 pengguna. Aktifkan lisensi untuk menambah pengguna.';
  }
  if (limit.mode && limit.mode !== 'active') {
    return 'Lisensi tidak aktif atau bermasalah. Aktifkan lisensi valid untuk menambah pengguna.';
  }
  return `Kuota pengguna lisensi sudah penuh (${limit.current}/${limit.limit}).`;
}

async function getAdminSession(request) {
  const cookieStore = await cookies();
  const session = await getIronSession(cookieStore, sessionOptions);
  if (!session.user || session.user.roleName !== 'admin') return null;
  return session;
}

export async function GET(request) {
  const cookieStore = await cookies();
  const session = await getIronSession(cookieStore, sessionOptions);
  if (!session.user || session.user.roleName !== 'admin') {
    return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
  }

  try {
    const { searchParams } = new URL(request.url);
    const classId = searchParams.get('classId');
    const search = searchParams.get('search');
    const role = searchParams.get('role');

    let baseQuery = `
      SELECT u.id, u.username, u.name, u.role, u.class_id, c.class_name
      FROM rhs_users u
      LEFT JOIN rhs_classes c ON u.class_id = c.id
    `;
    const whereClauses = [];
    const values = [];

    if (classId) {
      whereClauses.push('u.class_id = ?');
      values.push(classId);
    }

    if (role) {
      whereClauses.push('u.role = ?');
      values.push(role);
    }

    if (search) {
      whereClauses.push('(u.username LIKE ? OR u.name LIKE ?)');
      values.push(`%${search}%`, `%${search}%`);
    }

    if (whereClauses.length > 0) {
      baseQuery += ' WHERE ' + whereClauses.join(' AND ');
    }

    const users = await query({
      query: baseQuery,
      values,
    });

    return NextResponse.json(users);
  } catch (error) {
    return NextResponse.json({ message: 'Failed to retrieve users', error: error.message }, { status: 500 });
  }
}

export async function POST(request) {
  const session = await getAdminSession(request);
  if (!session) {
    return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
  }

  try {
    const { username, name, password, role, class_id } = await request.json();
    if (!username || !password || !role) {
      return NextResponse.json({ message: 'Username, password, and role are required' }, { status: 400 });
    }

    const evaluation = await getLicenseEvaluation();
    const hashedPassword = await hashPassword(password, role);

    let insertId;
    try {
      insertId = await transaction(async (txQuery) => {
        const lockRows = await txQuery({
          query: 'SELECT GET_LOCK(?, 10) AS locked',
          values: [QUOTA_LOCK_NAME],
        });
        if (Number(lockRows?.[0]?.locked) !== 1) {
          const err = new Error('Gagal memperoleh lock kuota user.');
          err.code = 'QUOTA_LOCK_FAILED';
          throw err;
        }

        try {
          const totalRows = await txQuery({ query: 'SELECT COUNT(*) AS count FROM rhs_users' });
          const studentRows = await txQuery({ query: "SELECT COUNT(*) AS count FROM rhs_users WHERE role = 'student'" });
          const limit = evaluateUserLimit(evaluation, {
            totalUsers: Number(totalRows?.[0]?.count) || 0,
            students: Number(studentRows?.[0]?.count) || 0,
            additionalCount: 1,
            role,
          });

          if (!limit.allowed) {
            const err = new Error(quotaMessage(limit));
            err.code = 'QUOTA_EXCEEDED';
            err.limit = limit;
            throw err;
          }

          const result = await txQuery({
            query: 'INSERT INTO rhs_users (username, name, password, role, class_id) VALUES (?, ?, ?, ?, ?)',
            values: [username, name || null, hashedPassword, role, class_id],
          });
          return result.insertId;
        } finally {
          await txQuery({ query: 'SELECT RELEASE_LOCK(?)', values: [QUOTA_LOCK_NAME] }).catch(() => {});
        }
      });
    } catch (error) {
      if (error.code === 'QUOTA_EXCEEDED') {
        return NextResponse.json({
          message: error.message,
          code: 'LICENSE_REQUIRED',
          ...error.limit,
        }, { status: 403 });
      }
      throw error;
    }

    logFromRequest(request, session, 'USER_CREATE', 'info', { targetUser: username, role });

    return NextResponse.json({ id: insertId, username, name, role, class_id }, { status: 201 });
  } catch (error) {
    return NextResponse.json({ message: 'Failed to create user', error: error.message }, { status: 500 });
  }
}

export async function PUT(request) {
  const session = await getAdminSession(request);
  if (!session) {
    return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
  }

  try {
    const { id, username, name, password, role, class_id, is_locked } = await request.json();
    if (!id || !username || !role) {
      return NextResponse.json({ message: 'ID, username, and role are required' }, { status: 400 });
    }

    const existingRows = await query({
      query: 'SELECT role FROM rhs_users WHERE id = ?',
      values: [id],
    });
    if (existingRows.length === 0) {
      return NextResponse.json({ message: 'User not found' }, { status: 404 });
    }
    const roleChangedToStudent = role === 'student' && existingRows[0].role !== 'student';

    let q = 'UPDATE rhs_users SET username = ?, name = ?, role = ?, class_id = ?';
    const values = [username, name || null, role, class_id];

    if (password) {
      const hashedPassword = await hashPassword(password, role);
      q += ', password = ?';
      values.push(hashedPassword);
    }

    if (typeof is_locked === 'boolean') {
      q += ', is_locked = ?';
      values.push(is_locked);

      // If unlocking, also reset brute force attempts and lockout timer
      if (is_locked === false) {
        q += ', failed_login_attempts = 0, locked_until = NULL';
      }
    }

    q += ' WHERE id = ?';
    values.push(id);

    if (roleChangedToStudent) {
      const evaluation = await getLicenseEvaluation();
      try {
        await transaction(async (txQuery) => {
          const lockRows = await txQuery({
            query: 'SELECT GET_LOCK(?, 10) AS locked',
            values: [QUOTA_LOCK_NAME],
          });
          if (Number(lockRows?.[0]?.locked) !== 1) {
            const err = new Error('Gagal memperoleh lock kuota user.');
            err.code = 'QUOTA_LOCK_FAILED';
            throw err;
          }

          try {
            const totalRows = await txQuery({ query: 'SELECT COUNT(*) AS count FROM rhs_users' });
            const studentRows = await txQuery({ query: "SELECT COUNT(*) AS count FROM rhs_users WHERE role = 'student'" });
            const limit = evaluateUserLimit(evaluation, {
              totalUsers: Number(totalRows?.[0]?.count) || 0,
              students: Number(studentRows?.[0]?.count) || 0,
              additionalCount: 1,
              role: 'student',
            });
            if (!limit.allowed) {
              const err = new Error(quotaMessage(limit));
              err.code = 'QUOTA_EXCEEDED';
              err.limit = limit;
              throw err;
            }
            await txQuery({ query: q, values });
          } finally {
            await txQuery({ query: 'SELECT RELEASE_LOCK(?)', values: [QUOTA_LOCK_NAME] }).catch(() => {});
          }
        });
      } catch (error) {
        if (error.code === 'QUOTA_EXCEEDED') {
          return NextResponse.json({
            message: error.message,
            code: 'LICENSE_REQUIRED',
            ...error.limit,
          }, { status: 403 });
        }
        throw error;
      }
    } else {
      await query({ query: q, values });
    }

    if (isRedisReady()) {
      const normalizedUsername = username.toLowerCase();
      if (is_locked === true) {
        await redis.set(`user:locked:${id}`, '1', 'EX', 3600);
      } else if (is_locked === false) {
        // Clear all possible lock keys if we are explicitly unlocking
        await Promise.all([
          redis.del(`user:locked:${id}`),
          redis.del(`user:lastlockcheck:${id}`),
          redis.del(`bf:lock:${normalizedUsername}`),
          redis.del(`bf:att:${normalizedUsername}`)
        ]).catch(() => {});
      }
    }

    // Log specific actions
    if (typeof is_locked === 'boolean') {
      logFromRequest(request, session, is_locked ? 'USER_LOCK' : 'USER_UNLOCK', 'warn', { targetUser: username });
    } else {
      logFromRequest(request, session, 'USER_UPDATE', 'info', { targetUser: username, passwordChanged: !!password });
    }

    return NextResponse.json({ id, username, name, role, class_id });
  } catch (error) {
    return NextResponse.json({ message: 'Failed to update user', error: error.message }, { status: 500 });
  }
}

/**
 * Bersihkan jejak realtime user dari Redis sebelum baris DB dihapus:
 * online, last_activity, session, daftar ujian aktif, buffer jawaban, dan
 * buffer attempt (exam:ans:<attemptId>).
 */
async function cleanupUserRealtimeState(userIds) {
  const ids = Array.from(new Set((userIds || []).map(Number).filter((id) => Number.isInteger(id) && id > 0)));
  if (ids.length === 0) return;

  const placeholders = ids.map(() => '?').join(', ');
  const attemptRows = await query({
    query: `SELECT id, exam_id FROM rhs_exam_attempts WHERE user_id IN (${placeholders})`,
    values: ids,
  }).catch(() => []);

  const examIds = Array.from(new Set(attemptRows.map((row) => Number(row.exam_id)).filter(Boolean)));
  const attemptIds = attemptRows.map((row) => Number(row.id)).filter(Boolean);

  await clearPresence(ids, { clearLastActivity: true });
  await clearUserAnswerBuffers(ids, examIds, attemptIds);

  if (!isRedisReady()) return;
  try {
    const CHUNK = 500;
    for (let i = 0; i < ids.length; i += CHUNK) {
      const pipeline = redis.pipeline();
      for (const id of ids.slice(i, i + CHUNK)) {
        pipeline.del(`session:${id}`);
        pipeline.del(`user:active_exams:${id}`);
        pipeline.del(`user:locked:${id}`);
        pipeline.del(`user:lastlockcheck:${id}`);
        for (const examId of examIds) {
          pipeline.del(`exam:active-attempt:${id}:${examId}`);
          pipeline.del(`exam:attempt-meta:${id}:${examId}`);
        }
      }
      await pipeline.exec();
    }
  } catch (error) {
    console.warn('[Users] Gagal membersihkan key Redis user:', error?.message || error);
  }
}

export async function DELETE(request) {
  const session = await getAdminSession(request);
  if (!session) {
    return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
  }

  try {
    const body = await request.json();
    const { id, classId } = body;

    // --- Delete all users in a class ---
    if (classId && !id) {
      // Get the class name first for logging
      const classInfo = await query({ query: 'SELECT class_name FROM rhs_classes WHERE id = ?', values: [classId] });
      const className = classInfo.length > 0 ? classInfo[0].class_name : `classId:${classId}`;

      // Kumpulkan id user sebelum dihapus untuk membersihkan key Redis mereka
      // (online/session/buffer jawaban).
      const classUsers = await query({
        query: 'SELECT id FROM rhs_users WHERE class_id = ?',
        values: [classId],
      }).catch(() => []);
      await cleanupUserRealtimeState(classUsers.map((u) => u.id));

      const result = await query({
        query: 'DELETE FROM rhs_users WHERE class_id = ?',
        values: [classId],
      });

      logFromRequest(request, session, 'USER_DELETE_BY_CLASS', 'warn', { className, deletedCount: result.affectedRows });

      return NextResponse.json({ message: `Deleted ${result.affectedRows} user(s) from class "${className}".`, deletedCount: result.affectedRows });
    }

    // --- Delete single user by ID ---
    if (!id) {
      return NextResponse.json({ message: 'ID or classId is required' }, { status: 400 });
    }

    // Get username before deleting for the log
    const users = await query({ query: 'SELECT username FROM rhs_users WHERE id = ?', values: [id] });
    const targetUser = users.length > 0 ? users[0].username : `id:${id}`;

    await cleanupUserRealtimeState([id]);

    await query({
      query: 'DELETE FROM rhs_users WHERE id = ?',
      values: [id],
    });

    logFromRequest(request, session, 'USER_DELETE', 'warn', { targetUser });

    return NextResponse.json({ message: 'User deleted successfully' });
  } catch (error) {
    return NextResponse.json({ message: 'Failed to delete user', error: error.message }, { status: 500 });
  }
}