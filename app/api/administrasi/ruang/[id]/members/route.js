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

async function requireManager() {
  const session = await getSession();
  if (!session.user || !(await validateUserSession(session))) {
    return { error: NextResponse.json({ message: 'Unauthorized or Session Expired' }, { status: 401 }) };
  }
  if (session.user.roleName !== 'admin' && session.user.roleName !== 'teacher') {
    return { error: NextResponse.json({ message: 'Forbidden' }, { status: 403 }) };
  }
  return { session };
}

async function loadRoom(roomId) {
  const rows = await query({
    query: `SELECT * FROM rhs_exam_rooms WHERE id = ? LIMIT 1`,
    values: [roomId],
  });
  return rows[0] || null;
}

export async function GET(request, { params }) {
  const auth = await requireManager();
  if (auth.error) return auth.error;

  const resolved = await params;
  const roomId = Number.parseInt(resolved?.id || '', 10);
  if (!Number.isInteger(roomId) || roomId <= 0) {
    return NextResponse.json({ message: 'ID ruang tidak valid' }, { status: 400 });
  }

  try {
    const room = await loadRoom(roomId);
    if (!room) return NextResponse.json({ message: 'Ruang tidak ditemukan' }, { status: 404 });

    const members = await query({
      query: `
        SELECT m.id, m.user_id, m.participant_number, m.created_at,
               u.username, u.name, u.class_id, c.class_name
        FROM rhs_exam_room_members m
        INNER JOIN rhs_users u ON u.id = m.user_id
        LEFT JOIN rhs_classes c ON c.id = u.class_id
        WHERE m.room_id = ?
        ORDER BY
          CASE WHEN m.participant_number IS NULL OR m.participant_number = '' THEN 1 ELSE 0 END,
          m.participant_number ASC,
          c.class_name ASC,
          COALESCE(u.name, u.username) ASC
      `,
      values: [roomId],
    });

    return NextResponse.json({ room, members });
  } catch (error) {
    console.error('[administrasi/ruang/members] GET gagal:', error);
    return NextResponse.json({ message: 'Gagal memuat peserta ruang', error: error.message }, { status: 500 });
  }
}

export async function POST(request, { params }) {
  const auth = await requireManager();
  if (auth.error) return auth.error;

  const resolved = await params;
  const roomId = Number.parseInt(resolved?.id || '', 10);
  if (!Number.isInteger(roomId) || roomId <= 0) {
    return NextResponse.json({ message: 'ID ruang tidak valid' }, { status: 400 });
  }

  try {
    const body = await request.json();
    const userIds = Array.isArray(body.userIds)
      ? Array.from(new Set(body.userIds.map((value) => Number.parseInt(value, 10)).filter((value) => Number.isInteger(value) && value > 0)))
      : [];
    if (userIds.length === 0) {
      return NextResponse.json({ message: 'Pilih minimal satu siswa' }, { status: 400 });
    }

    const room = await loadRoom(roomId);
    if (!room) return NextResponse.json({ message: 'Ruang tidak ditemukan' }, { status: 404 });

    const countRows = await query({
      query: 'SELECT COUNT(*) AS count FROM rhs_exam_room_members WHERE room_id = ?',
      values: [roomId],
    });
    const currentCount = Number(countRows[0]?.count) || 0;
    let remaining = Math.max(0, (Number(room.capacity) || 0) - currentCount);
    const skipped = [];
    let added = 0;

    await transaction(async (tx) => {
      for (const userId of userIds) {
        if (remaining <= 0) {
          skipped.push({ userId, reason: 'Kapasitas ruang sudah penuh' });
          continue;
        }

        const userRows = await tx({
          query: `SELECT id, username, name FROM rhs_users WHERE id = ? AND role = 'student' LIMIT 1`,
          values: [userId],
        });
        if (userRows.length === 0) {
          skipped.push({ userId, reason: 'User bukan siswa atau tidak ditemukan' });
          continue;
        }

        const assignedRows = await tx({
          query: `
            SELECT m.id, m.room_id, r.name AS room_name
            FROM rhs_exam_room_members m
            INNER JOIN rhs_exam_rooms r ON r.id = m.room_id
            WHERE m.user_id = ?
            LIMIT 1
          `,
          values: [userId],
        });

        if (assignedRows.length > 0) {
          if (Number(assignedRows[0].room_id) === roomId) {
            skipped.push({ userId, reason: 'Sudah berada di ruang ini' });
          } else {
            skipped.push({ userId, reason: `Sudah berada di ${assignedRows[0].room_name}` });
          }
          continue;
        }

        await tx({
          query: `INSERT INTO rhs_exam_room_members (room_id, user_id, participant_number)
                  VALUES (?, ?, NULL)`,
          values: [roomId, userId],
        });
        added += 1;
        remaining -= 1;
      }
    });

    return NextResponse.json({
      message: `${added} siswa ditambahkan ke ruang.${skipped.length ? ` ${skipped.length} dilewati.` : ''}`,
      added,
      skipped,
    });
  } catch (error) {
    console.error('[administrasi/ruang/members] POST gagal:', error);
    return NextResponse.json({ message: 'Gagal menambahkan peserta ruang', error: error.message }, { status: 500 });
  }
}

export async function PUT(request, { params }) {
  const auth = await requireManager();
  if (auth.error) return auth.error;

  const resolved = await params;
  const roomId = Number.parseInt(resolved?.id || '', 10);
  if (!Number.isInteger(roomId) || roomId <= 0) {
    return NextResponse.json({ message: 'ID ruang tidak valid' }, { status: 400 });
  }

  try {
    const body = await request.json();
    const updates = Array.isArray(body.updates) ? body.updates : [];
    if (updates.length === 0) {
      return NextResponse.json({ message: 'Tidak ada nomor peserta yang diperbarui' }, { status: 400 });
    }

    await transaction(async (tx) => {
      await tx({
        query: 'UPDATE rhs_exam_room_members SET participant_number = NULL WHERE room_id = ?',
        values: [roomId],
      });
      for (const update of updates) {
        const memberId = Number.parseInt(update.id, 10);
        if (!Number.isInteger(memberId) || memberId <= 0) continue;
        const participantNumber = String(update.participantNumber || '').trim().slice(0, 100);
        await tx({
          query: `UPDATE rhs_exam_room_members
                  SET participant_number = ?
                  WHERE id = ? AND room_id = ?`,
          values: [participantNumber || null, memberId, roomId],
        });
      }
    });

    return NextResponse.json({ message: 'Nomor peserta berhasil diperbarui' });
  } catch (error) {
    console.error('[administrasi/ruang/members] PUT gagal:', error);
    const duplicate = error?.code === 'ER_DUP_ENTRY';
    return NextResponse.json({
      message: duplicate ? 'Nomor peserta bentrok. Gunakan nomor yang berbeda.' : 'Gagal memperbarui nomor peserta',
      error: error.message,
    }, { status: duplicate ? 409 : 500 });
  }
}

export async function DELETE(request, { params }) {
  const auth = await requireManager();
  if (auth.error) return auth.error;

  const resolved = await params;
  const roomId = Number.parseInt(resolved?.id || '', 10);
  if (!Number.isInteger(roomId) || roomId <= 0) {
    return NextResponse.json({ message: 'ID ruang tidak valid' }, { status: 400 });
  }

  const { searchParams } = new URL(request.url);
  const memberId = Number.parseInt(searchParams.get('memberId') || '', 10);
  const removeAll = searchParams.get('all') === '1';

  try {
    if (removeAll) {
      await query({ query: 'DELETE FROM rhs_exam_room_members WHERE room_id = ?', values: [roomId] });
      return NextResponse.json({ message: 'Ruang berhasil dikosongkan' });
    }
    if (!Number.isInteger(memberId) || memberId <= 0) {
      return NextResponse.json({ message: 'Member ID tidak valid' }, { status: 400 });
    }
    await query({
      query: 'DELETE FROM rhs_exam_room_members WHERE id = ? AND room_id = ?',
      values: [memberId, roomId],
    });
    return NextResponse.json({ message: 'Siswa dikeluarkan dari ruang' });
  } catch (error) {
    console.error('[administrasi/ruang/members] DELETE gagal:', error);
    return NextResponse.json({ message: 'Gagal menghapus peserta ruang', error: error.message }, { status: 500 });
  }
}
