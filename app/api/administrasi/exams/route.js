import { NextResponse } from 'next/server';
import { getIronSession } from 'iron-session';
import { cookies } from 'next/headers';
import { sessionOptions } from '@/app/lib/session';
import { validateUserSession } from '@/app/lib/auth';
import { ensureArchiveSchema, ensureAdministrasiSchema } from '@/app/lib/db';
import { query } from '@/app/lib/db';

async function getSession() {
  const cookieStore = await cookies();
  return getIronSession(cookieStore, sessionOptions);
}

/**
 * Daftar ujian untuk halaman Administrasi Ujian.
 * - Admin: semua ujian.
 * - Guru: ujian yang kelasnya diampu + ujian tempat ia ditunjuk operator.
 */
export async function GET() {
  const session = await getSession();
  if (!session.user || !(await validateUserSession(session))) {
    return NextResponse.json({ message: 'Unauthorized or Session Expired' }, { status: 401 });
  }

  const role = session.user.roleName;
  if (role !== 'admin' && role !== 'teacher') {
    return NextResponse.json({ message: 'Forbidden' }, { status: 403 });
  }

  try {
    await ensureArchiveSchema();
    await ensureAdministrasiSchema();

    const baseSelect = `
      SELECT e.id, e.exam_name, e.subject_id, e.timer_mode, e.duration_minutes,
             s.start_time, s.end_time,
             subj.name AS subject_name,
             (SELECT COUNT(*) FROM rhs_exam_classes ec2 WHERE ec2.exam_id = e.id) AS class_count
      FROM rhs_exams e
      LEFT JOIN rhs_exam_settings s ON s.exam_id = e.id
      LEFT JOIN rhs_subjects subj ON subj.id = e.subject_id
      WHERE COALESCE(e.is_archived, 0) = 0
    `;

    let exams;
    if (role === 'admin') {
      exams = await query({ query: `${baseSelect} ORDER BY e.created_at DESC` });
    } else {
      // Guru melihat seluruh ujian sekolah agar dapat mengecek status akses,
      // tetapi canManage/accessReason menentukan mana yang boleh diisi.
      exams = await query({ query: `${baseSelect} ORDER BY e.created_at DESC` });
    }

    const examIds = exams.map((exam) => Number(exam.id)).filter((id) => Number.isInteger(id) && id > 0);
    let operators = [];
    let ownedExamIds = new Set();
    if (role === 'teacher') {
      const ownedRows = await query({
        query: `
          SELECT DISTINCT ec.exam_id
          FROM rhs_exam_classes ec
          INNER JOIN rhs_teacher_classes tc ON tc.class_id = ec.class_id
          WHERE tc.teacher_id = ?
        `,
        values: [session.user.id],
      });
      ownedExamIds = new Set(ownedRows.map((row) => Number(row.exam_id)));
    }
    if (examIds.length > 0) {
      const placeholders = examIds.map(() => '?').join(', ');
      operators = await query({
        query: `
          SELECT op.exam_id, op.user_id, u.username, u.name
          FROM rhs_exam_minutes_operators op
          INNER JOIN rhs_users u ON u.id = op.user_id
          WHERE op.exam_id IN (${placeholders})
          ORDER BY u.name ASC, u.username ASC
        `,
        values: examIds,
      });
    }

    const operatorMap = operators.reduce((acc, row) => {
      const key = String(row.exam_id);
      if (!acc[key]) acc[key] = [];
      acc[key].push({ userId: Number(row.user_id), username: row.username, name: row.name });
      return acc;
    }, {});

    return NextResponse.json({
      exams: exams.map((exam) => {
        const examOperators = operatorMap[String(exam.id)] || [];
        const isOwner = ownedExamIds.has(Number(exam.id));
        const isOperator = examOperators.some((op) => op.userId === Number(session.user.id));
        const isAdmin = role === 'admin';
        const canManage = isAdmin || isOwner || isOperator;
        const accessReason = isAdmin
          ? 'ADMIN'
          : isOwner
            ? 'PENGAMPU_KELAS'
            : isOperator
              ? 'OPERATOR_DITUNJUK'
              : 'TIDAK_ADA_AKSES';
        return {
          ...exam,
          classCount: Number(exam.class_count) || 0,
          canManage,
          accessReason,
          accessRole: accessReason,
          operators: examOperators.map((op) => op.name || op.username),
          operatorUsers: examOperators,
          operatorIds: examOperators.map((op) => op.userId),
        };
      }),
    });
  } catch (error) {
    console.error('[administrasi/exams] GET gagal:', error);
    return NextResponse.json({ message: 'Gagal memuat daftar ujian', error: error.message }, { status: 500 });
  }
}
