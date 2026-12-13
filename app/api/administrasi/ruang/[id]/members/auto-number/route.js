import { NextResponse } from 'next/server';
import { getIronSession } from 'iron-session';
import { cookies } from 'next/headers';
import { sessionOptions } from '@/app/lib/session';
import { validateUserSession } from '@/app/lib/auth';
import { query, transaction } from '@/app/lib/db';

async function getSession() {
  const cookieStore = await cookies();
  return getIronSession(cookieStore, sessionOptions);
}

function roomCode(name) {
  const compact = String(name || '')
    .replace(/ruang/gi, '')
    .replace(/[^a-z0-9]/gi, '')
    .toUpperCase();
  return compact ? `R${compact}` : 'R';
}

function buildNumber(format, room, sequence) {
  const year = String(new Date().getFullYear()).slice(-2);
  return String(format || '{year}-{room}-{seq:3}')
    .replace(/\{year\}/gi, year)
    .replace(/\{room\}/gi, roomCode(room.name))
    .replace(/\{seq(?::(\d+))?\}/gi, (_, pad) => String(sequence).padStart(Number(pad) || 3, '0'))
    .slice(0, 100);
}

export async function POST(request, { params }) {
  const session = await getSession();
  if (!session.user || !(await validateUserSession(session))) {
    return NextResponse.json({ message: 'Unauthorized or Session Expired' }, { status: 401 });
  }
  if (session.user.roleName !== 'admin' && session.user.roleName !== 'teacher') {
    return NextResponse.json({ message: 'Forbidden' }, { status: 403 });
  }

  const resolved = await params;
  const roomId = Number.parseInt(resolved?.id || '', 10);
  if (!Number.isInteger(roomId) || roomId <= 0) {
    return NextResponse.json({ message: 'ID ruang tidak valid' }, { status: 400 });
  }

  try {
    const body = await request.json();
    const format = String(body.format || '{year}-{room}-{seq:3}').trim() || '{year}-{room}-{seq:3}';

    const roomRows = await query({ query: 'SELECT * FROM rhs_exam_rooms WHERE id = ? LIMIT 1', values: [roomId] });
    const room = roomRows[0];
    if (!room) return NextResponse.json({ message: 'Ruang tidak ditemukan' }, { status: 404 });

    const members = await query({
      query: `
        SELECT m.id
        FROM rhs_exam_room_members m
        INNER JOIN rhs_users u ON u.id = m.user_id
        LEFT JOIN rhs_classes c ON c.id = u.class_id
        WHERE m.room_id = ?
        ORDER BY c.class_name ASC, COALESCE(u.name, u.username) ASC, m.id ASC
      `,
      values: [roomId],
    });

    if (members.length === 0) {
      return NextResponse.json({ message: 'Ruang belum memiliki peserta' }, { status: 400 });
    }

    await transaction(async (tx) => {
      await tx({
        query: 'UPDATE rhs_exam_room_members SET participant_number = NULL WHERE room_id = ?',
        values: [roomId],
      });
      for (let index = 0; index < members.length; index += 1) {
        const number = buildNumber(format, room, index + 1);
        await tx({
          query: 'UPDATE rhs_exam_room_members SET participant_number = ? WHERE id = ? AND room_id = ?',
          values: [number, members[index].id, roomId],
        });
      }
    });

    return NextResponse.json({ message: `${members.length} nomor peserta berhasil dibuat.`, count: members.length });
  } catch (error) {
    console.error('[administrasi/ruang/auto-number] POST gagal:', error);
    const duplicate = error?.code === 'ER_DUP_ENTRY';
    return NextResponse.json({
      message: duplicate ? 'Format menghasilkan nomor duplikat. Ubah format lalu coba lagi.' : 'Gagal membuat nomor peserta',
      error: error.message,
    }, { status: duplicate ? 409 : 500 });
  }
}
