import { NextResponse } from 'next/server';
import { getIronSession } from 'iron-session';
import { cookies } from 'next/headers';
import { sessionOptions } from '@/app/lib/session';
import { validateUserSession } from '@/app/lib/auth';
import { query } from '@/app/lib/db';
import { canManageExamAdministration, getExamAdministrationMeta, getExamClasses, getExamParticipants } from '@/app/lib/administrasi';

async function getSession() {
  const cookieStore = await cookies();
  return getIronSession(cookieStore, sessionOptions);
}

export async function GET(request) {
  const session = await getSession();
  if (!session.user || !(await validateUserSession(session))) {
    return NextResponse.json({ message: 'Unauthorized or Session Expired' }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const examId = Number.parseInt(searchParams.get('examId') || '', 10);
  const classIdRaw = searchParams.get('classId');
  const classId = classIdRaw ? Number.parseInt(classIdRaw, 10) : null;
  const roomIdRaw = searchParams.get('roomId');
  const roomId = roomIdRaw ? Number.parseInt(roomIdRaw, 10) : null;

  if (!Number.isInteger(examId) || examId <= 0) {
    return NextResponse.json({ message: 'Exam ID wajib diisi' }, { status: 400 });
  }
  if (classId !== null && (!Number.isInteger(classId) || classId <= 0)) {
    return NextResponse.json({ message: 'Class ID tidak valid' }, { status: 400 });
  }
  if (roomId !== null && (!Number.isInteger(roomId) || roomId <= 0)) {
    return NextResponse.json({ message: 'Room ID tidak valid' }, { status: 400 });
  }

  try {
    const allowed = await canManageExamAdministration(session.user, examId);
    if (!allowed) {
      return NextResponse.json({ message: 'Anda tidak memiliki akses ke ujian ini' }, { status: 403 });
    }

    const meta = await getExamAdministrationMeta(examId);
    if (!meta) {
      return NextResponse.json({ message: 'Ujian tidak ditemukan' }, { status: 404 });
    }

    const classes = await getExamClasses(examId);
    if (classId && !classes.some((item) => Number(item.id) === classId)) {
      return NextResponse.json({ message: 'Kelas tidak terdaftar pada ujian ini' }, { status: 400 });
    }

    const rooms = await query({
      query: `SELECT id, name, wave_name, capacity FROM rhs_exam_rooms ORDER BY wave_name ASC, name ASC, id ASC`,
    });

    if (roomId && !rooms.some((item) => Number(item.id) === roomId)) {
      return NextResponse.json({ message: 'Ruang tidak ditemukan' }, { status: 400 });
    }

    const participants = await getExamParticipants(examId, classId, roomId);

    return NextResponse.json({
      exam: meta,
      classes,
      rooms,
      participants,
      summary: {
        expected: participants.length,
        present: participants.filter((item) => item.present).length,
        absent: participants.filter((item) => !item.present).length,
      },
    });
  } catch (error) {
    console.error('[administrasi/presensi] GET gagal:', error);
    return NextResponse.json({ message: 'Gagal memuat data presensi', error: error.message }, { status: 500 });
  }
}
