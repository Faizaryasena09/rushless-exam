import { NextResponse } from 'next/server';
import { getIronSession } from 'iron-session';
import { cookies } from 'next/headers';
import { sessionOptions } from '@/app/lib/session';
import { validateUserSession } from '@/app/lib/auth';
import { query } from '@/app/lib/db';

async function getSession() {
  const cookieStore = await cookies();
  return getIronSession(cookieStore, sessionOptions);
}

export async function GET(request) {
  const session = await getSession();
  if (!session.user || !(await validateUserSession(session))) {
    return NextResponse.json({ message: 'Unauthorized or Session Expired' }, { status: 401 });
  }
  if (session.user.roleName !== 'admin' && session.user.roleName !== 'teacher') {
    return NextResponse.json({ message: 'Forbidden' }, { status: 403 });
  }

  const { searchParams } = new URL(request.url);
  const status = searchParams.get('status') === 'all' ? 'all' : 'unassigned';
  const classId = Number.parseInt(searchParams.get('classId') || '', 10);
  const search = String(searchParams.get('search') || '').trim();

  try {
    const where = ["u.role = 'student'"];
    const values = [];

    if (Number.isInteger(classId) && classId > 0) {
      where.push('u.class_id = ?');
      values.push(classId);
    }
    if (status === 'unassigned') {
      where.push('m.id IS NULL');
    }
    if (search) {
      where.push('(u.name LIKE ? OR u.username LIKE ?)');
      values.push(`%${search}%`, `%${search}%`);
    }

    const [students, classes] = await Promise.all([
      query({
        query: `
          SELECT u.id, u.username, u.name, u.class_id, c.class_name,
                 m.id AS member_id, m.room_id, m.participant_number,
                 r.name AS room_name, r.wave_name AS room_wave
          FROM rhs_users u
          LEFT JOIN rhs_classes c ON c.id = u.class_id
          LEFT JOIN rhs_exam_room_members m ON m.user_id = u.id
          LEFT JOIN rhs_exam_rooms r ON r.id = m.room_id
          WHERE ${where.join(' AND ')}
          ORDER BY c.class_name ASC, COALESCE(u.name, u.username) ASC
        `,
        values,
      }),
      query({
        query: `SELECT id, class_name FROM rhs_classes ORDER BY class_name ASC`,
      }),
    ]);

    return NextResponse.json({ students, classes });
  } catch (error) {
    console.error('[administrasi/ruang/students] GET gagal:', error);
    return NextResponse.json({ message: 'Gagal memuat daftar siswa', error: error.message }, { status: 500 });
  }
}
