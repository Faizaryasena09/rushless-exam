import { NextResponse } from 'next/server';
import { getIronSession } from 'iron-session';
import { cookies } from 'next/headers';
import { sessionOptions } from '@/app/lib/session';
import { validateUserSession } from '@/app/lib/auth';
import { query, ensureAdministrasiSchema } from '@/app/lib/db';

export const dynamic = 'force-dynamic';

async function getSession() {
  const cookieStore = await cookies();
  return getIronSession(cookieStore, sessionOptions);
}

/**
 * Sumber data halaman Jadwal Ujian.
 * Mengembalikan ujian (non-arsip) beserta jadwal dari rhs_exam_settings,
 * mata pelajaran, dan daftar kelas peserta. Semua agregasi dilakukan di
 * server supaya halaman cetak tidak perlu N request.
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
    await ensureAdministrasiSchema();

    const exams = await query({
      query: `
        SELECT e.id, e.exam_name, e.subject_id, e.timer_mode, e.duration_minutes,
               s.start_time, s.end_time,
               subj.name AS subject_name
        FROM rhs_exams e
        LEFT JOIN rhs_exam_settings s ON s.exam_id = e.id
        LEFT JOIN rhs_subjects subj ON subj.id = e.subject_id
        WHERE COALESCE(e.is_archived, 0) = 0
        ORDER BY (s.start_time IS NULL), s.start_time ASC, e.exam_name ASC
      `,
    });

    const examIds = exams
      .map((exam) => Number(exam.id))
      .filter((id) => Number.isInteger(id) && id > 0);
    const placeholders = examIds.map(() => '?').join(', ');

    let classRows = [];
    if (examIds.length > 0) {
      classRows = await query({
        query: `
          SELECT ec.exam_id, c.id, c.class_name
          FROM rhs_exam_classes ec
          INNER JOIN rhs_classes c ON c.id = ec.class_id
          WHERE ec.exam_id IN (${placeholders})
          ORDER BY c.class_name ASC
        `,
        values: examIds,
      });
    }

    const classMap = classRows.reduce((acc, row) => {
      const key = String(row.exam_id);
      if (!acc[key]) acc[key] = [];
      acc[key].push({ id: Number(row.id), class_name: row.class_name });
      return acc;
    }, {});

    const allClasses = await query({
      query: 'SELECT id, class_name FROM rhs_classes ORDER BY class_name ASC',
    });

    return NextResponse.json({
      exams: exams.map((exam) => {
        const classes = classMap[String(exam.id)] || [];
        return {
          id: Number(exam.id),
          exam_name: exam.exam_name,
          subject_id: exam.subject_id ? Number(exam.subject_id) : null,
          subject_name: exam.subject_name || '',
          timer_mode: exam.timer_mode || 'sync',
          duration_minutes: Number(exam.duration_minutes) || 0,
          start_time: exam.start_time || null,
          end_time: exam.end_time || null,
          classes,
          class_names: classes.map((item) => item.class_name).join(', '),
        };
      }),
      classes: allClasses.map((row) => ({ id: Number(row.id), class_name: row.class_name })),
    });
  } catch (error) {
    console.error('[administrasi/jadwal] GET gagal:', error);
    return NextResponse.json(
      { message: 'Gagal memuat data jadwal', error: error.message },
      { status: 500 },
    );
  }
}
