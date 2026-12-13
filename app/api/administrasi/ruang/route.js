import { NextResponse } from 'next/server';
import { getIronSession } from 'iron-session';
import { cookies } from 'next/headers';
import { sessionOptions } from '@/app/lib/session';
import { validateUserSession } from '@/app/lib/auth';
import { query, ensureAdministrasiSchema } from '@/app/lib/db';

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

function safeParseLayout(value) {
  if (!value) return null;
  if (typeof value === 'object') return value;
  try {
    const parsed = JSON.parse(String(value));
    return parsed && typeof parsed === 'object' && Array.isArray(parsed.seats) ? parsed : null;
  } catch {
    return null;
  }
}

function normalizeRoom(body) {
  const capacity = Number.parseInt(body.capacity, 10);
  return {
    name: String(body.name || '').trim().slice(0, 255),
    location: String(body.location || '').trim().slice(0, 255),
    waveName: String(body.waveName || body.wave_name || '').trim().slice(0, 255),
    capacity: Number.isFinite(capacity) && capacity > 0 ? capacity : 30,
    notes: String(body.notes || '').trim(),
  };
}

export async function GET() {
  const auth = await requireManager();
  if (auth.error) return auth.error;

  try {
    await ensureAdministrasiSchema();

    const [rooms, classes] = await Promise.all([
      query({
        query: `
          SELECT r.*,
                 (SELECT COUNT(*) FROM rhs_exam_room_members m WHERE m.room_id = r.id) AS member_count
          FROM rhs_exam_rooms r
          ORDER BY r.wave_name ASC, r.name ASC, r.id ASC
        `,
      }),
      query({ query: 'SELECT id, class_name FROM rhs_classes ORDER BY class_name ASC' }),
    ]);

    return NextResponse.json({
      rooms: rooms.map((room) => {
        const { seating_layout: rawLayout, ...rest } = room;
        const seatingLayout = safeParseLayout(rawLayout);
        return {
          ...rest,
          capacity: Number(room.capacity) || 0,
          memberCount: Number(room.member_count) || 0,
          seatingLayout,
          hasLayout: Boolean(seatingLayout),
        };
      }),
      classes,
    });
  } catch (error) {
    console.error('[administrasi/ruang] GET gagal:', error);
    return NextResponse.json({ message: 'Gagal memuat daftar ruang', error: error.message }, { status: 500 });
  }
}

export async function POST(request) {
  const auth = await requireManager();
  if (auth.error) return auth.error;

  try {
    const body = await request.json();

    if (body?.action === 'generate') {
      const prefix = String(body.prefix || 'Ruang').trim() || 'Ruang';
      const start = Math.max(1, Number.parseInt(body.start, 10) || 1);
      const end = Math.max(start, Number.parseInt(body.end, 10) || start);
      const waveName = String(body.waveName || '').trim().slice(0, 255);
      const location = String(body.location || '').trim().slice(0, 255);
      const capacity = Math.max(1, Number.parseInt(body.capacity, 10) || 30);
      if (end - start + 1 > 100) {
        return NextResponse.json({ message: 'Maksimal generate 100 ruang dalam sekali aksi.' }, { status: 400 });
      }

      const existing = await query({ query: 'SELECT name FROM rhs_exam_rooms' });
      const existingNames = new Set(existing.map((row) => String(row.name).toLowerCase()));
      let created = 0;
      let skipped = 0;

      for (let index = start; index <= end; index += 1) {
        const name = `${prefix} ${String(index).padStart(2, '0')}`;
        if (existingNames.has(name.toLowerCase())) {
          skipped += 1;
          continue;
        }
        await query({
          query: `INSERT INTO rhs_exam_rooms (name, location, wave_name, capacity, notes)
                  VALUES (?, ?, ?, ?, NULL)`,
          values: [name, location || null, waveName || null, capacity],
        });
        existingNames.add(name.toLowerCase());
        created += 1;
      }

      return NextResponse.json({ message: `${created} ruang dibuat, ${skipped} dilewati.`, created, skipped }, { status: 201 });
    }

    const room = normalizeRoom(body);
    if (!room.name) {
      return NextResponse.json({ message: 'Nama ruang wajib diisi' }, { status: 400 });
    }

    const result = await query({
      query: `INSERT INTO rhs_exam_rooms (name, location, wave_name, capacity, notes)
              VALUES (?, ?, ?, ?, ?)`,
      values: [room.name, room.location || null, room.waveName || null, room.capacity, room.notes || null],
    });

    return NextResponse.json({ message: 'Ruang berhasil dibuat', id: result.insertId }, { status: 201 });
  } catch (error) {
    console.error('[administrasi/ruang] POST gagal:', error);
    return NextResponse.json({ message: 'Gagal membuat ruang', error: error.message }, { status: 500 });
  }
}

export async function PUT(request) {
  const auth = await requireManager();
  if (auth.error) return auth.error;

  try {
    const body = await request.json();
    const id = Number.parseInt(body.id, 10);
    const room = normalizeRoom(body);
    if (!Number.isInteger(id) || id <= 0) {
      return NextResponse.json({ message: 'ID ruang tidak valid' }, { status: 400 });
    }
    if (!room.name) {
      return NextResponse.json({ message: 'Nama ruang wajib diisi' }, { status: 400 });
    }

    const existing = await query({ query: 'SELECT id FROM rhs_exam_rooms WHERE id = ? LIMIT 1', values: [id] });
    if (existing.length === 0) {
      return NextResponse.json({ message: 'Ruang tidak ditemukan' }, { status: 404 });
    }

    await query({
      query: `UPDATE rhs_exam_rooms
              SET name = ?, location = ?, wave_name = ?, capacity = ?, notes = ?
              WHERE id = ?`,
      values: [room.name, room.location || null, room.waveName || null, room.capacity, room.notes || null, id],
    });

    return NextResponse.json({ message: 'Ruang berhasil diperbarui' });
  } catch (error) {
    console.error('[administrasi/ruang] PUT gagal:', error);
    return NextResponse.json({ message: 'Gagal memperbarui ruang', error: error.message }, { status: 500 });
  }
}

export async function DELETE(request) {
  const auth = await requireManager();
  if (auth.error) return auth.error;

  const { searchParams } = new URL(request.url);
  const id = Number.parseInt(searchParams.get('id') || '', 10);
  if (!Number.isInteger(id) || id <= 0) {
    return NextResponse.json({ message: 'ID ruang tidak valid' }, { status: 400 });
  }

  try {
    const existing = await query({ query: 'SELECT id FROM rhs_exam_rooms WHERE id = ? LIMIT 1', values: [id] });
    if (existing.length === 0) {
      return NextResponse.json({ message: 'Ruang tidak ditemukan' }, { status: 404 });
    }
    await query({ query: 'DELETE FROM rhs_exam_rooms WHERE id = ?', values: [id] });
    return NextResponse.json({ message: 'Ruang berhasil dihapus' });
  } catch (error) {
    console.error('[administrasi/ruang] DELETE gagal:', error);
    return NextResponse.json({ message: 'Gagal menghapus ruang', error: error.message }, { status: 500 });
  }
}
