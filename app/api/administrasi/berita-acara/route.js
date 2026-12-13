import { NextResponse } from 'next/server';
import { getIronSession } from 'iron-session';
import { cookies } from 'next/headers';
import { sessionOptions } from '@/app/lib/session';
import { validateUserSession } from '@/app/lib/auth';
import { query, transaction, ensureAdministrasiSchema } from '@/app/lib/db';
import { canManageExamAdministration, getExamAdministrationMeta, getExamClasses } from '@/app/lib/administrasi';

async function getSession() {
  const cookieStore = await cookies();
  return getIronSession(cookieStore, sessionOptions);
}

function parseIntOrZero(value) {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
}

function parseAbsentDetails(value) {
  if (!value) return [];
  if (Array.isArray(value)) return value.map((item) => String(item)).filter(Boolean);
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.map((item) => String(item)).filter(Boolean) : [];
  } catch {
    return String(value)
      .split(/\r?\n|;/)
      .map((item) => item.trim())
      .filter(Boolean);
  }
}

export async function GET(request) {
  const session = await getSession();
  if (!session.user || !(await validateUserSession(session))) {
    return NextResponse.json({ message: 'Unauthorized or Session Expired' }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const examIdRaw = searchParams.get('examId');
  const classIdRaw = searchParams.get('classId');
  const status = searchParams.get('status');
  const examId = examIdRaw ? Number.parseInt(examIdRaw, 10) : null;
  const classId = classIdRaw ? Number.parseInt(classIdRaw, 10) : null;

  if (examIdRaw && (!Number.isInteger(examId) || examId <= 0)) {
    return NextResponse.json({ message: 'Exam ID tidak valid' }, { status: 400 });
  }

  try {
    await ensureAdministrasiSchema();

    const where = [];
    const values = [];

    if (examId) {
      const allowed = await canManageExamAdministration(session.user, examId);
      if (!allowed) {
        return NextResponse.json({ message: 'Anda tidak memiliki akses ke ujian ini' }, { status: 403 });
      }
      where.push('m.exam_id = ?');
      values.push(examId);
    } else if (session.user.roleName === 'admin') {
      // Admin boleh melihat seluruh rekap.
    } else if (session.user.roleName === 'teacher') {
      where.push(`(
        EXISTS (
          SELECT 1 FROM rhs_exam_classes ec
          INNER JOIN rhs_teacher_classes tc ON tc.class_id = ec.class_id
          WHERE ec.exam_id = m.exam_id AND tc.teacher_id = ?
        )
        OR EXISTS (
          SELECT 1 FROM rhs_exam_minutes_operators op
          WHERE op.exam_id = m.exam_id AND op.user_id = ?
        )
      )`);
      values.push(session.user.id, session.user.id);
    } else {
      return NextResponse.json({ message: 'Forbidden' }, { status: 403 });
    }

    if (classId) {
      const classes = examId ? await getExamClasses(examId) : null;
      if (classes && !classes.some((item) => Number(item.id) === classId)) {
        return NextResponse.json({ message: 'Kelas tidak terdaftar pada ujian ini' }, { status: 400 });
      }
      where.push('m.class_name = (SELECT class_name FROM rhs_classes WHERE id = ? LIMIT 1)');
      values.push(classId);
    }

    if (status === 'DRAFT' || status === 'FINAL') {
      where.push('m.status = ?');
      values.push(status);
    }

    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const rows = await query({
      query: `
        SELECT m.*, e.exam_name,
               u.username AS submitted_by_username,
               COALESCE(u.name, u.username) AS submitted_by_name
        FROM rhs_exam_minutes m
        INNER JOIN rhs_exams e ON e.id = m.exam_id
        LEFT JOIN rhs_users u ON u.id = m.submitted_by
        ${whereSql}
        ORDER BY m.updated_at DESC, m.id DESC
      `,
      values,
    });

    const minutes = rows.map((row) => ({
      ...row,
      expectedCount: Number(row.expected_count) || 0,
      presentCount: Number(row.present_count) || 0,
      absentCount: Number(row.absent_count) || 0,
      absentDetails: parseAbsentDetails(row.absent_details),
    }));

    return NextResponse.json({ minutes });
  } catch (error) {
    console.error('[administrasi/berita-acara] GET gagal:', error);
    return NextResponse.json({ message: 'Gagal memuat berita acara', error: error.message }, { status: 500 });
  }
}

export async function POST(request) {
  const session = await getSession();
  if (!session.user || !(await validateUserSession(session))) {
    return NextResponse.json({ message: 'Unauthorized or Session Expired' }, { status: 401 });
  }

  if (session.user.roleName !== 'admin' && session.user.roleName !== 'teacher') {
    return NextResponse.json({ message: 'Forbidden' }, { status: 403 });
  }

  try {
    await ensureAdministrasiSchema();
    const body = await request.json();
    const examId = Number.parseInt(body.examId, 10);
    const recordId = body.id ? Number.parseInt(body.id, 10) : null;
    const className = String(body.className || '').trim();
    const roomName = String(body.roomName || '').trim();
    const proctorName = String(body.proctorName || '').trim();
    const examDate = String(body.examDate || '').trim().slice(0, 255);
    const examTime = String(body.examTime || '').trim().slice(0, 255);
    const subjectName = String(body.subjectName || '').trim().slice(0, 255);
    const sessionName = String(body.sessionName || '').trim().slice(0, 255);
    const letterNumber = String(body.letterNumber || '').trim().slice(0, 255);
    const incidentNotes = String(body.incidentNotes || '').trim();
    const status = body.status === 'FINAL' ? 'FINAL' : 'DRAFT';
    const expectedVersionRaw = body.expectedVersion;
    const expectedVersion = expectedVersionRaw === undefined || expectedVersionRaw === null || expectedVersionRaw === ''
      ? null
      : Number.parseInt(expectedVersionRaw, 10);

    if (!Number.isInteger(examId) || examId <= 0) {
      return NextResponse.json({ message: 'Exam ID wajib diisi' }, { status: 400 });
    }
    if (expectedVersion !== null && (!Number.isInteger(expectedVersion) || expectedVersion < 1)) {
      return NextResponse.json({ message: 'Versi data tidak valid' }, { status: 400 });
    }

    const allowed = await canManageExamAdministration(session.user, examId);
    if (!allowed) {
      return NextResponse.json({ message: 'Anda tidak memiliki akses ke ujian ini' }, { status: 403 });
    }

    const meta = await getExamAdministrationMeta(examId);
    if (!meta) {
      return NextResponse.json({ message: 'Ujian tidak ditemukan' }, { status: 404 });
    }

    const absentDetails = parseAbsentDetails(body.absentDetails);
    const expectedCount = parseIntOrZero(body.expectedCount);
    const presentCount = parseIntOrZero(body.presentCount);
    const absentCount = parseIntOrZero(body.absentCount);
    const absentJson = JSON.stringify(absentDetails);
    const lockName = `rhs_exam_minutes:${examId}`;

    // Serialisasi penulisan per ujian + optimistic version. Dengan ini dua guru
    // yang mengisi ruang berbeda tidak saling menimpa, dan pengeditan record
    // yang sama oleh dua orang akan ditolak sebagai konflik agar bisa dimuat ulang.
    const outcome = await transaction(async (tx) => {
      const lockRows = await tx({
        query: 'SELECT GET_LOCK(?, 5) AS locked',
        values: [lockName],
      });
      if (!lockRows[0] || Number(lockRows[0].locked) !== 1) {
        return { busy: true };
      }

      try {
        if (recordId) {
          const existing = await tx({
            query: 'SELECT id, exam_id, version FROM rhs_exam_minutes WHERE id = ? FOR UPDATE',
            values: [recordId],
          });
          if (existing.length === 0) return { notFound: true };
          if (Number(existing[0].exam_id) !== examId) return { badExam: true };
          if (expectedVersion !== null && Number(existing[0].version) !== expectedVersion) {
            return { conflict: true };
          }

          const updateValues = [
            examDate || null,
            examTime || null,
            subjectName || null,
            sessionName || null,
            letterNumber || null,
            className || null,
            roomName || null,
            proctorName || null,
            expectedCount,
            presentCount,
            absentCount,
            absentJson,
            incidentNotes || null,
            status,
            session.user.id,
            status,
            recordId,
          ];
          let updateSql = `UPDATE rhs_exam_minutes
                  SET exam_date = ?, exam_time = ?, subject_name = ?, session_name = ?, letter_number = ?,
                      class_name = ?, room_name = ?, proctor_name = ?,
                      expected_count = ?, present_count = ?, absent_count = ?,
                      absent_details = ?, incident_notes = ?, status = ?,
                      submitted_by = ?,
                      finalized_at = CASE WHEN ? = 'FINAL' THEN NOW() ELSE NULL END,
                      version = version + 1
                  WHERE id = ?`;
          if (expectedVersion !== null) {
            updateSql += ' AND version = ?';
            updateValues.push(expectedVersion);
          }

          const result = await tx({ query: updateSql, values: updateValues });
          if (expectedVersion !== null && Number(result.affectedRows) === 0) {
            return { conflict: true };
          }
          return { id: recordId, updated: true };
        }

        // Tanpa id: satu berita acara per kombinasi ujian + kelas + ruang.
        // Pencarian dilakukan di bawah lock agar dua pengguna yang menyimpan
        // bersamaan tidak membuat duplikat.
        const existing = await tx({
          query: `SELECT id FROM rhs_exam_minutes
                  WHERE exam_id = ?
                    AND class_name <=> ?
                    AND room_name <=> ?
                  ORDER BY id ASC LIMIT 1
                  FOR UPDATE`,
          values: [examId, className || null, roomName || null],
        });

        if (existing.length > 0) {
          const id = existing[0].id;
          await tx({
            query: `UPDATE rhs_exam_minutes
                    SET exam_date = ?, exam_time = ?, subject_name = ?, session_name = ?, letter_number = ?,
                        proctor_name = ?,
                        expected_count = ?, present_count = ?, absent_count = ?,
                        absent_details = ?, incident_notes = ?, status = ?,
                        submitted_by = ?,
                        finalized_at = CASE WHEN ? = 'FINAL' THEN NOW() ELSE NULL END,
                        version = version + 1
                    WHERE id = ?`,
            values: [
              examDate || null,
              examTime || null,
              subjectName || null,
              sessionName || null,
              letterNumber || null,
              proctorName || null,
              expectedCount,
              presentCount,
              absentCount,
              absentJson,
              incidentNotes || null,
              status,
              session.user.id,
              status,
              id,
            ],
          });
          return { id, updated: true };
        }

        const result = await tx({
          query: `INSERT INTO rhs_exam_minutes
                  (exam_id, class_name, room_name, proctor_name, exam_date, exam_time,
                   subject_name, session_name, letter_number,
                   expected_count, present_count, absent_count, absent_details,
                   incident_notes, status, submitted_by, finalized_at)
                  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CASE WHEN ? = 'FINAL' THEN NOW() ELSE NULL END)`,
          values: [
            examId,
            className || null,
            roomName || null,
            proctorName || null,
            examDate || null,
            examTime || null,
            subjectName || null,
            sessionName || null,
            letterNumber || null,
            expectedCount,
            presentCount,
            absentCount,
            absentJson,
            incidentNotes || null,
            status,
            session.user.id,
            status,
          ],
        });

        return { id: result.insertId, inserted: true };
      } finally {
        try {
          await tx({ query: 'SELECT RELEASE_LOCK(?) AS released', values: [lockName] });
        } catch {
          // Lock akan lepas otomatis saat koneksi dikembalikan ke pool.
        }
      }
    });

    if (outcome.busy) {
      return NextResponse.json({ message: 'Berita acara sedang disimpan pengguna lain. Coba lagi.' }, { status: 503 });
    }
    if (outcome.notFound) {
      return NextResponse.json({ message: 'Berita acara tidak ditemukan' }, { status: 404 });
    }
    if (outcome.badExam) {
      return NextResponse.json({ message: 'Berita acara bukan milik ujian ini' }, { status: 400 });
    }
    if (outcome.conflict) {
      return NextResponse.json(
        { message: 'Berita acara telah diubah oleh pengguna lain. Muat ulang data sebelum menyimpan lagi.' },
        { status: 409 },
      );
    }

    return NextResponse.json(
      { message: outcome.inserted ? 'Berita acara berhasil disimpan' : 'Berita acara berhasil diperbarui', id: outcome.id },
      { status: outcome.inserted ? 201 : 200 },
    );
  } catch (error) {
    console.error('[administrasi/berita-acara] POST gagal:', error);
    return NextResponse.json({ message: 'Gagal menyimpan berita acara', error: error.message }, { status: 500 });
  }
}
