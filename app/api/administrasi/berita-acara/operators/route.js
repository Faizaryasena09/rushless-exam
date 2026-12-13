import { NextResponse } from 'next/server';
import { getIronSession } from 'iron-session';
import { cookies } from 'next/headers';
import { sessionOptions } from '@/app/lib/session';
import { validateUserSession } from '@/app/lib/auth';
import { query, transaction, ensureAdministrasiSchema } from '@/app/lib/db';

async function getSession() {
  const cookieStore = await cookies();
  return getIronSession(cookieStore, sessionOptions);
}

export async function GET(request) {
  const session = await getSession();
  if (!session.user || !(await validateUserSession(session))) {
    return NextResponse.json({ message: 'Unauthorized or Session Expired' }, { status: 401 });
  }

  if (!['admin', 'teacher'].includes(session.user.roleName)) {
    return NextResponse.json({ message: 'Forbidden' }, { status: 403 });
  }

  const { searchParams } = new URL(request.url);
  const examId = Number.parseInt(searchParams.get('examId') || '', 10);
  if (!Number.isInteger(examId) || examId <= 0) {
    return NextResponse.json({ message: 'Exam ID wajib diisi' }, { status: 400 });
  }

  try {
    await ensureAdministrasiSchema();

    const operators = await query({
      query: `
        SELECT op.user_id, op.created_at, u.username, u.name
        FROM rhs_exam_minutes_operators op
        INNER JOIN rhs_users u ON u.id = op.user_id
        WHERE op.exam_id = ?
        ORDER BY u.name ASC, u.username ASC
      `,
      values: [examId],
    });

    let teachers = [];
    if (session.user.roleName === 'admin') {
      teachers = await query({
        query: `
          SELECT id, username, name
          FROM rhs_users
          WHERE role = 'teacher'
          ORDER BY name ASC, username ASC
        `,
      });
    }

    return NextResponse.json({
      operators: operators.map((row) => ({ ...row, userId: Number(row.user_id) })),
      operatorIds: operators.map((row) => Number(row.user_id)),
      teachers,
    });
  } catch (error) {
    console.error('[administrasi/operators] GET gagal:', error);
    return NextResponse.json({ message: 'Gagal memuat operator', error: error.message }, { status: 500 });
  }
}

export async function POST(request) {
  const session = await getSession();
  if (!session.user || !(await validateUserSession(session))) {
    return NextResponse.json({ message: 'Unauthorized or Session Expired' }, { status: 401 });
  }
  if (session.user.roleName !== 'admin') {
    return NextResponse.json({ message: 'Hanya Admin yang dapat menunjuk operator' }, { status: 403 });
  }

  try {
    await ensureAdministrasiSchema();
    const body = await request.json();
    const examId = Number.parseInt(body.examId, 10);
    if (!Number.isInteger(examId) || examId <= 0) {
      return NextResponse.json({ message: 'Exam ID wajib diisi' }, { status: 400 });
    }

    const examRows = await query({ query: 'SELECT id FROM rhs_exams WHERE id = ? LIMIT 1', values: [examId] });
    if (examRows.length === 0) {
      return NextResponse.json({ message: 'Ujian tidak ditemukan' }, { status: 404 });
    }

    const requestedIds = Array.isArray(body.userIds)
      ? Array.from(new Set(body.userIds.map((value) => Number.parseInt(value, 10)).filter((value) => Number.isInteger(value) && value > 0)))
      : [];

    let validIds = [];
    if (requestedIds.length > 0) {
      const placeholders = requestedIds.map(() => '?').join(', ');
      const teachers = await query({
        query: `SELECT id FROM rhs_users WHERE role = 'teacher' AND id IN (${placeholders})`,
        values: requestedIds,
      });
      validIds = teachers.map((row) => Number(row.id));
      if (validIds.length !== requestedIds.length) {
        return NextResponse.json({ message: 'Sebagian user bukan GURU atau tidak ditemukan' }, { status: 400 });
      }
    }

    await transaction(async (tx) => {
      await tx({ query: 'DELETE FROM rhs_exam_minutes_operators WHERE exam_id = ?', values: [examId] });
      for (const userId of validIds) {
        await tx({
          query: `INSERT INTO rhs_exam_minutes_operators (exam_id, user_id, assigned_by)
                  VALUES (?, ?, ?)`,
          values: [examId, userId, session.user.id],
        });
      }
    });

    return NextResponse.json({ message: 'Operator berita acara berhasil diperbarui', operatorIds: validIds });
  } catch (error) {
    console.error('[administrasi/operators] POST gagal:', error);
    return NextResponse.json({ message: 'Gagal menyimpan operator', error: error.message }, { status: 500 });
  }
}
