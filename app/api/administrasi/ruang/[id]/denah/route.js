import { NextResponse } from 'next/server';
import { getIronSession } from 'iron-session';
import { cookies } from 'next/headers';
import { sessionOptions } from '@/app/lib/session';
import { validateUserSession } from '@/app/lib/auth';
import { query, ensureAdministrasiSchema } from '@/app/lib/db';

const MAX_LAYOUT_BYTES = 512 * 1024; // 512 KB lebih dari cukup untuk denah JSON
const MAX_SEATS = 400;

const PATTERNS = new Set(['zigzag', 'ltr', 'column-major']);
const SORT_MODES = new Set(['participant', 'alternating-class', 'column-class', 'shuffle']);
const DESK_POSITIONS = new Set(['front-left', 'front-center', 'front-right']);
const PAPER_SIZES = new Set(['A4', 'F4', 'Letter', 'Legal']);
const ORIENTATIONS = new Set(['portrait', 'landscape']);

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

function toInt(value, fallback = null) {
  const parsed = Number.parseInt(value, 10);
  return Number.isInteger(parsed) ? parsed : fallback;
}

function clampInt(value, min, max, fallback) {
  const parsed = toInt(value, fallback);
  const safe = Number.isInteger(parsed) ? parsed : fallback;
  return Math.min(max, Math.max(min, safe));
}

function safeString(value, maxLength) {
  return String(value ?? '').trim().slice(0, maxLength);
}

/**
 * Validasi & normalisasi payload denah. Mengembalikan { layout } atau { error }.
 * Hanya field yang dikenal yang disimpan agar kolom LONGTEXT tidak dipakai
 * untuk menyimpan data sembarang.
 */
function normalizeLayout(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { error: 'Payload denah tidak valid' };
  }

  const seatsRaw = Array.isArray(raw.seats) ? raw.seats : [];
  if (seatsRaw.length > MAX_SEATS) {
    return { error: `Jumlah kursi melebihi batas ${MAX_SEATS}` };
  }

  const seats = [];
  const usedNumbers = new Set();
  for (const item of seatsRaw) {
    if (!item || typeof item !== 'object') continue;
    const seatNumber = toInt(item.seatNumber);
    const row = toInt(item.row);
    const col = toInt(item.col);
    if (!Number.isInteger(seatNumber) || seatNumber <= 0) continue;
    if (!Number.isInteger(row) || row <= 0 || row > 200) continue;
    if (!Number.isInteger(col) || col <= 0 || col > 20) continue;
    if (usedNumbers.has(seatNumber)) continue;
    usedNumbers.add(seatNumber);

    const userId = item.userId === null || item.userId === undefined || item.userId === ''
      ? null
      : toInt(item.userId);

    seats.push({
      seatNumber,
      row,
      col,
      userId: Number.isInteger(userId) && userId > 0 ? userId : null,
    });
  }

  seats.sort((a, b) => a.seatNumber - b.seatNumber);

  const derivedRows = seats.reduce((max, seat) => Math.max(max, seat.row), 1);
  const rows = Math.max(clampInt(raw.rows, 1, 100, derivedRows), derivedRows);

  return {
    layout: {
      version: 1,
      cols: clampInt(raw.cols, 2, 8, 5),
      rows,
      numberingPattern: PATTERNS.has(raw.numberingPattern) ? raw.numberingPattern : 'zigzag',
      sortMode: SORT_MODES.has(raw.sortMode) ? raw.sortMode : 'alternating-class',
      teacherDeskPos: DESK_POSITIONS.has(raw.teacherDeskPos) ? raw.teacherDeskPos : 'front-right',
      customTitle: safeString(raw.customTitle, 200) || 'DENAH TEMPAT DUDUK PESERTA UJIAN',
      subtitle: safeString(raw.subtitle, 200),
      proctorName: safeString(raw.proctorName, 200),
      paperSize: PAPER_SIZES.has(raw.paperSize) ? raw.paperSize : 'A4',
      orientation: ORIENTATIONS.has(raw.orientation) ? raw.orientation : 'landscape',
      showPhoto: Boolean(raw.showPhoto),
      showRecap: raw.showRecap !== false,
      signPlaceDate: safeString(raw.signPlaceDate, 200),
      signerTitle: safeString(raw.signerTitle, 200) || 'Kepala Sekolah',
      signerName: safeString(raw.signerName, 200),
      signerNip: safeString(raw.signerNip, 100),
      updatedAt: null, // diisi server saat simpan
      seats,
    },
  };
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
    await ensureAdministrasiSchema();

    let body;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ message: 'Body JSON tidak valid' }, { status: 400 });
    }
    const payload = body && typeof body === 'object' && body.layout ? body.layout : body;
    const normalized = normalizeLayout(payload);
    if (normalized.error) {
      return NextResponse.json({ message: normalized.error }, { status: 400 });
    }
    const layout = normalized.layout;

    const roomRows = await query({
      query: 'SELECT id, capacity FROM rhs_exam_rooms WHERE id = ? LIMIT 1',
      values: [roomId],
    });
    if (roomRows.length === 0) {
      return NextResponse.json({ message: 'Ruang tidak ditemukan' }, { status: 404 });
    }

    // Pastikan setiap userId benar-benar peserta pada ruang ini dan hanya
    // menduduki satu kursi. Peserta yang sudah keluar otomatis dikosongkan.
    const memberRows = await query({
      query: 'SELECT user_id FROM rhs_exam_room_members WHERE room_id = ?',
      values: [roomId],
    });
    const memberIds = new Set(memberRows.map((row) => Number(row.user_id)).filter(Boolean));

    let cleared = 0;
    const placed = new Set();
    layout.seats = layout.seats.map((seat) => {
      if (!seat.userId) return seat;
      if (!memberIds.has(seat.userId) || placed.has(seat.userId)) {
        cleared += 1;
        return { ...seat, userId: null };
      }
      placed.add(seat.userId);
      return seat;
    });

    layout.updatedAt = new Date().toISOString();
    const serialized = JSON.stringify(layout);
    if (Buffer.byteLength(serialized, 'utf8') > MAX_LAYOUT_BYTES) {
      return NextResponse.json({ message: 'Data denah terlalu besar' }, { status: 413 });
    }

    await query({
      query: 'UPDATE rhs_exam_rooms SET seating_layout = ? WHERE id = ?',
      values: [serialized, roomId],
    });

    return NextResponse.json({
      success: true,
      message: cleared > 0
        ? `Denah tersimpan. ${cleared} kursi dikosongkan karena peserta tidak lagi berada di ruang ini.`
        : 'Denah tersimpan.',
      cleared,
      layout,
    });
  } catch (error) {
    console.error('[administrasi/ruang/denah] PUT gagal:', error);
    return NextResponse.json({ message: 'Gagal menyimpan denah ruang', error: error.message }, { status: 500 });
  }
}
