import { NextResponse } from 'next/server';
import { query, transaction, ensureExamToolkitSchema } from '@/app/lib/db';
import { getIronSession } from 'iron-session';
import { cookies } from 'next/headers';
import { sessionOptions } from '@/app/lib/session';
import { validateUserSessionFast } from '@/app/lib/auth';
import redis, { isRedisReady } from '@/app/lib/redis';
import { invalidateExamCache, getExamsList } from '@/app/lib/exams';
import { ensureDeletedExamArchiveTable, archiveExamBeforeDelete } from '@/app/lib/exam-archive';
import { ensureArchiveTable } from '@/app/lib/temp-archive';
import { logFromRequest, flushExamLogs } from '@/app/lib/logger';
import { assertActiveLicense } from '@/app/lib/license-guard';
import { clearExamAnswerBuffers } from '@/app/lib/exam-buffer';
import { clearExamPresence } from '@/app/lib/presence';

async function GET() {
  // Check for active session to protect the route
  const cookieStore = await cookies();
  const session = await getIronSession(cookieStore, sessionOptions);

  if (!session.user || !await validateUserSessionFast(session)) {
    return NextResponse.json({ message: 'Unauthorized or Session Expired' }, { status: 401 });
  }

  const licenseBlock = await assertActiveLicense();
  if (licenseBlock) return licenseBlock;

  try {
    const exams = await getExamsList(session.user);

    return NextResponse.json({ exams }, {
      status: 200,
      headers: {
        'Cache-Control': 'no-store, max-age=0, must-revalidate',
        'Pragma': 'no-cache',
        'Expires': '0',
      }
    });
  } catch (error) {
    return NextResponse.json({ message: 'Database error', error: error.message }, { status: 500 });
  }
}

async function POST(request) {
  // 1. Check for active session and role
  const cookieStore = await cookies();
  const session = await getIronSession(cookieStore, sessionOptions);

  if (!session.user || (session.user.roleName !== 'admin' && session.user.roleName !== 'teacher')) {
    return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
  }

  const licenseBlock = await assertActiveLicense();
  if (licenseBlock) return licenseBlock;

  // 2. Get data from the request body
  const {
    exam_name, description, require_safe_browser, require_seb, subject_id, allowed_classes,
    allow_calculator, allow_scratchpad
  } = await request.json();

  if (!exam_name) {
    return NextResponse.json({ message: 'Exam name is required' }, { status: 400 });
  }

  try {
    const toolkitReady = await ensureExamToolkitSchema();

    const newExamId = await transaction(async (txQuery) => {
      // 1. Insert into rhs_exams
      const result = await txQuery({
        query: toolkitReady
          ? 'INSERT INTO rhs_exams (exam_name, description, timer_mode, duration_minutes, subject_id, scoring_mode, auto_distribute, allow_calculator, allow_scratchpad) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
          : 'INSERT INTO rhs_exams (exam_name, description, timer_mode, duration_minutes, subject_id, scoring_mode, auto_distribute) VALUES (?, ?, ?, ?, ?, ?, ?)',
        values: toolkitReady
          ? [
              exam_name, description, 'async', 60, subject_id || null, 'raw', 1,
              allow_calculator ? 1 : 0,
              allow_scratchpad ? 1 : 0
            ]
          : [exam_name, description, 'async', 60, subject_id || null, 'raw', 1],
      });

      const examId = result.insertId;

      // 2. Insert into rhs_exam_settings
      await txQuery({
        query: 'INSERT INTO rhs_exam_settings (exam_id, require_safe_browser, require_seb) VALUES (?, ?, ?)',
        values: [examId, require_safe_browser || false, require_seb || false]
      });

      // 3. Insert into rhs_exam_classes if provided
      if (Array.isArray(allowed_classes) && allowed_classes.length > 0) {
        const placeholders = allowed_classes.map(() => '(?, ?)').join(', ');
        const flatValues = [];
        allowed_classes.forEach(cId => flatValues.push(examId, cId));
        await txQuery({
          query: `INSERT INTO rhs_exam_classes (exam_id, class_id) VALUES ${placeholders}`,
          values: flatValues,
        });
      }

      return examId;
    });

    // Invalidate caches
    await invalidateExamCache(null);

    logFromRequest(request, session, 'EXAM_CREATE', 'info', {
      examId: newExamId,
      exam_name,
      subject_id: subject_id || null
    });

    return NextResponse.json({ message: 'Exam created successfully', examId: newExamId }, { status: 201 });
  } catch (error) {
    return NextResponse.json({ message: 'Database error', error: error.message }, { status: 500 });
  }
}

async function PUT(request) {
  const cookieStore = await cookies();
  const session = await getIronSession(cookieStore, sessionOptions);

  if (!session.user || (session.user.roleName !== 'admin' && session.user.roleName !== 'teacher')) {
    return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
  }

  const licenseBlock = await assertActiveLicense();
  if (licenseBlock) return licenseBlock;

  const {
    id, exam_name, description, require_safe_browser, require_seb, subject_id,
    allow_calculator, allow_scratchpad
  } = await request.json();

  if (!id || !exam_name) {
    return NextResponse.json({ message: 'Exam ID and name are required' }, { status: 400 });
  }

  try {
    const toolkitReady = await ensureExamToolkitSchema();

    const examSets = ['exam_name = ?', 'description = ?', 'subject_id = ?'];
    const examValues = [exam_name, description, subject_id || null];
    if (toolkitReady && allow_calculator !== undefined) {
      examSets.push('allow_calculator = ?');
      examValues.push(allow_calculator ? 1 : 0);
    }
    if (toolkitReady && allow_scratchpad !== undefined) {
      examSets.push('allow_scratchpad = ?');
      examValues.push(allow_scratchpad ? 1 : 0);
    }
    examValues.push(id);
    await query({
      query: `UPDATE rhs_exams SET ${examSets.join(', ')} WHERE id = ?`,
      values: examValues,
    });

    if (require_safe_browser !== undefined) {
      const settings = await query({ query: 'SELECT id FROM rhs_exam_settings WHERE exam_id = ?', values: [id] });
      if (settings.length > 0) {
        await query({
          query: 'UPDATE rhs_exam_settings SET require_safe_browser = ?, require_seb = ? WHERE exam_id = ?',
          values: [require_safe_browser, require_seb, id]
        });
      } else {
        await query({
          query: 'INSERT INTO rhs_exam_settings (exam_id, require_safe_browser, require_seb) VALUES (?, ?, ?)',
          values: [id, require_safe_browser, require_seb]
        });
      }
    }

    // Invalidate caches
    await invalidateExamCache(id);

    logFromRequest(request, session, 'EXAM_UPDATE', 'info', {
      examId: id,
      exam_name,
      subject_id: subject_id || null
    });

    return NextResponse.json({ message: 'Exam updated successfully' });
  } catch (error) {
    return NextResponse.json({ message: 'Database error', error: error.message }, { status: 500 });
  }
}

async function DELETE(request) {
  const cookieStore = await cookies();
  const session = await getIronSession(cookieStore, sessionOptions);

  if (!session.user || (session.user.roleName !== 'admin' && session.user.roleName !== 'teacher')) {
    return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
  }

  const licenseBlock = await assertActiveLicense();
  if (licenseBlock) return licenseBlock;

  const { searchParams } = new URL(request.url);
  const id = searchParams.get('id');

  if (!id) {
    return NextResponse.json({ message: 'Exam ID is required' }, { status: 400 });
  }

  try {
    await ensureDeletedExamArchiveTable();
    await ensureArchiveTable();

    // Attempt dipakai untuk membersihkan buffer Redis (exam:ans:<attemptId>)
    // sebelum baris attempt ikut terhapus via cascade.
    const attemptRows = await query({
      query: 'SELECT id, user_id FROM rhs_exam_attempts WHERE exam_id = ?',
      values: [id],
    }).catch(() => []);

    // 1. Arsipkan ujian + soal + attempt + nilai sebelum dihapus agar bisa di-restore
    // Flush log ujian yang masih di antrean Redis agar ikut terhapus bersama
    // ujian (mencegah log yatim setelah cascade).
    await flushExamLogs().catch(() => {});
    let archivedSnap = null;
    await transaction(async (txQuery) => {
      archivedSnap = await archiveExamBeforeDelete(txQuery, id, session.user.username);
      await txQuery({ query: 'DELETE FROM rhs_exams WHERE id = ?', values: [id] });
    });

    // 2. Invalidate caches (gambar soal tetap dipertahankan di disk selama masa retensi arsip)
    await invalidateExamCache(id);
    await clearExamAnswerBuffers(id, attemptRows);
    await clearExamPresence(id);

    logFromRequest(request, session, 'EXAM_DELETE', 'warn', {
      examId: id,
      examName: archivedSnap?.examName || null,
      questions: archivedSnap?.questionCount ?? 0,
      attempts: archivedSnap?.attemptCount ?? 0
    });

    return NextResponse.json({ message: 'Exam deleted successfully' });
  } catch (error) {
    return NextResponse.json({ message: 'Failed to delete exam', error: error.message }, { status: 500 });
  }
}

export { GET, POST, PUT, DELETE };