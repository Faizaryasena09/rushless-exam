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
  const scope = ['room', 'class'].includes(searchParams.get('scope')) ? searchParams.get('scope') : 'all';
  const roomId = Number.parseInt(searchParams.get('roomId') || '', 10);
  const classId = Number.parseInt(searchParams.get('classId') || '', 10);

  try {
    const where = ["u.role = 'student'"];
    const values = [];

    if (scope === 'room') {
      if (!Number.isInteger(roomId) || roomId <= 0) {
        return NextResponse.json({ message: 'Ruang wajib dipilih' }, { status: 400 });
      }
      where.push('m.room_id = ?');
      values.push(roomId);
    } else if (scope === 'class') {
      if (!Number.isInteger(classId) || classId <= 0) {
        return NextResponse.json({ message: 'Kelas wajib dipilih' }, { status: 400 });
      }
      where.push('u.class_id = ?');
      values.push(classId);
    }

    const rows = await query({
      query: `
        SELECT u.id, u.username, u.name, u.class_id,
               c.class_name,
               m.participant_number,
               r.id AS room_id, r.name AS room_name, r.wave_name
        FROM rhs_users u
        LEFT JOIN rhs_classes c ON c.id = u.class_id
        LEFT JOIN rhs_exam_room_members m ON m.user_id = u.id
        LEFT JOIN rhs_exam_rooms r ON r.id = m.room_id
        WHERE ${where.join(' AND ')}
        ORDER BY c.class_name ASC, COALESCE(u.name, u.username) ASC
      `,
      values,
    });

    return NextResponse.json({
      rows: rows.map((row) => ({
        noPeserta: row.participant_number || '-',
        name: row.name || row.username || '-',
        username: row.username || '-',
        className: row.class_name || '-',
        roomName: row.room_name || '-',
        waveName: row.wave_name || '-',
        roomId: row.room_id || null,
        classId: row.class_id || null,
      })),
    });
  } catch (error) {
    console.error('[administrasi/ruang/export-data] GET gagal:', error);
    return NextResponse.json({ message: 'Gagal memuat data ekspor', error: error.message }, { status: 500 });
  }
}
