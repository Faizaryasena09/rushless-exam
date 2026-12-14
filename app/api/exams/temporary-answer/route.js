import { NextResponse } from 'next/server';
import { getIronSession } from 'iron-session';
import { cookies } from 'next/headers';
import { sessionOptions } from '@/app/lib/session';
import { query } from '@/app/lib/db';
import { validateUserSessionFast } from '@/app/lib/auth';
import redis, { isRedisReady } from '@/app/lib/redis';
import { assertActiveLicense } from '@/app/lib/license-guard';
import {
  bufferTemporaryAnswers,
  legacyAnswerKey,
  loadPersistedTemporaryAnswers,
  persistTemporaryAnswers,
  readBufferedAnswers,
} from '@/app/lib/exam-buffer';

// Toleransi (detik) agar simpan jawaban pada detik-detik terakhir tidak gagal
// karena latensi jaringan / selisih jam. Disamakan dengan grace period submit
// agar jawaban yang tersinkron ulang setelah koneksi pulih tetap diterima.
const SAVE_DEADLINE_GRACE_SECONDS = 60;

async function getSession() {
  const cookieStore = await cookies();
  return await getIronSession(cookieStore, sessionOptions);
}

// Validasi examId: harus bilangan bulat positif (menolak "5abc" dsb.).
function parseExamId(raw) {
  if (raw === undefined || raw === null) return null;
  const str = String(raw).trim();
  if (!/^\d+$/.test(str)) return null;
  const value = Number.parseInt(str, 10);
  if (!Number.isInteger(value) || value <= 0) return null;
  return value;
}

// Ambil attempt terbaru milik user untuk ujian ini (opsional: hanya in_progress).
async function getAttempt(userId, examId, onlyInProgress = false) {
  const rows = await query({
    query: `
      SELECT id, status,
             UNIX_TIMESTAMP(start_time) AS start_time_ts,
             time_extension
      FROM rhs_exam_attempts
      WHERE user_id = ? AND exam_id = ?
      ${onlyInProgress ? "AND status = 'in_progress'" : ''}
      ORDER BY start_time DESC, id DESC
      LIMIT 1
    `,
    values: [userId, examId],
  });
  return rows.length > 0 ? rows[0] : null;
}

/**
 * Metadata attempt dari Redis (ditulis start-attempt). Menghindari SELECT
 * attempt + setting ujian pada setiap autosave.
 */
async function getCachedAttemptMeta(userId, examId, { onlyInProgress = true } = {}) {
  if (!isRedisReady()) return null;
  try {
    const raw = await redis.get(`exam:attempt-meta:${userId}:${examId}`);
    if (!raw) return null;
    const meta = JSON.parse(raw);
    if (!meta || !meta.id) return null;
    if (onlyInProgress && meta.status !== 'in_progress') return null;
    return meta;
  } catch {
    return null;
  }
}

// Hitung batas akhir attempt (epoch detik) dari metadata Redis.
function deadlineFromMeta(meta) {
  if (!meta) return null;
  if (meta.timer_mode === 'async') {
    const startTs = Number(meta.start_time_ts) || 0;
    if (startTs > 0) {
      return startTs + ((Number(meta.duration_minutes) || 0) * 60) + ((Number(meta.time_extension) || 0) * 60);
    }
    return null;
  }
  const endTs = Number(meta.end_time_ts) || 0;
  return endTs > 0 ? endTs + ((Number(meta.time_extension) || 0) * 60) : null;
}

// Fallback: hitung batas akhir attempt dari DB (hanya saat cache miss).
async function resolveAttemptDeadline(examId, attempt) {
  const rows = await query({
    query: `
      SELECT e.timer_mode, e.duration_minutes,
             UNIX_TIMESTAMP(s.end_time) AS end_time_ts
      FROM rhs_exams e
      LEFT JOIN rhs_exam_settings s ON e.id = s.exam_id
      WHERE e.id = ?
    `,
    values: [examId],
  }).catch(() => []);

  const exams = Array.isArray(rows) ? rows : [];

  for (const exam of exams) {
    if (exam.timer_mode === 'async') {
      const durationSeconds = (exam.duration_minutes || 0) * 60;
      const startTs = Number(attempt.start_time_ts) || 0;
      if (startTs > 0) {
        return startTs + durationSeconds + ((Number(attempt.time_extension) || 0) * 60);
      }
    } else {
      const endTs = Number(exam.end_time_ts) || 0;
      if (endTs > 0) {
        return endTs + ((Number(attempt.time_extension) || 0) * 60);
      }
    }
  }

  return null;
}

// GET handler: gabungkan jawaban MariaDB + Redis Hash terbaru.
export async function GET(request) {
  const session = await getSession();

  if (!session.user || !(await validateUserSessionFast(session))) {
    return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
  }

  const licenseBlock = await assertActiveLicense();
  if (licenseBlock) return licenseBlock;

  const { searchParams } = new URL(request.url);
  const examId = parseExamId(searchParams.get('exam_id'));

  if (examId === null) {
    return NextResponse.json({ message: 'Exam ID is required' }, { status: 400 });
  }

  try {
    const userId = session.user.id;

    // Pastikan user benar-benar memiliki attempt untuk ujian ini.
    const attempt = await getAttempt(userId, examId);
    if (!attempt) {
      return NextResponse.json({ message: 'Anda tidak memiliki attempt untuk ujian ini' }, { status: 403 });
    }

    // 1. Data yang sudah ter-flush ke MariaDB.
    const dbAnswers = await loadPersistedTemporaryAnswers(userId, examId).catch(() => ({}));

    // 2. Data terbaru dari Redis Hash (attempt ini + key legacy rolling deploy).
    const bufferedAnswers = await readBufferedAnswers(attempt.id);
    let legacyAnswers = {};
    if (isRedisReady() && Object.keys(bufferedAnswers).length === 0) {
      legacyAnswers = await redis
        .hgetall(legacyAnswerKey(userId, examId))
        .then((hash) => hash || {})
        .catch(() => ({}));
    }

    // Redis menang atas MariaDB karena berisi tulisan paling baru.
    const merged = { ...dbAnswers, ...legacyAnswers, ...bufferedAnswers };

    // 3. Backfill cache attempt bila sebelumnya hanya ada di DB/legacy.
    if (isRedisReady() && Object.keys(merged).length > 0 && Object.keys(bufferedAnswers).length === 0) {
      await bufferTemporaryAnswers({ attemptId: attempt.id, userId, examId, answers: merged }).catch(() => {});
    }

    return NextResponse.json(merged);
  } catch (error) {
    return NextResponse.json({ message: 'Failed to retrieve temporary answers', error: error.message }, { status: 500 });
  }
}

// POST handler: tulis ke Redis Hash (buffered). MariaDB hanya menerima flush
// batch 15 detik; jika Redis mati, langsung fallback upsert DB.
export async function POST(request) {
  const session = await getSession();

  if (!session.user || !(await validateUserSessionFast(session))) {
    return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
  }

  const licenseBlock = await assertActiveLicense();
  if (licenseBlock) return licenseBlock;

  try {
    let payload;
    try {
      payload = await request.json();
    } catch (e) {
      return NextResponse.json({ message: 'Invalid JSON body' }, { status: 400 });
    }

    const { examId: rawExamId, questionId, selectedOption, answers } = payload;
    const userId = session.user.id;

    const examId = parseExamId(rawExamId);
    if (examId === null) {
      return NextResponse.json({ message: 'Missing required fields' }, { status: 400 });
    }

    // Wajib punya attempt in_progress. Jalur panas memakai cache Redis dari
    // start-attempt; DB hanya disentuh saat cache miss.
    const cachedMeta = await getCachedAttemptMeta(userId, examId);
    const attempt = cachedMeta || await getAttempt(userId, examId, true);
    if (!attempt) {
      return NextResponse.json(
        { message: 'Ujian sudah selesai atau attempt tidak aktif' },
        { status: 409 }
      );
    }

    // Cek deadline server-side (+ toleransi singkat).
    const deadline = cachedMeta
      ? deadlineFromMeta(cachedMeta)
      : await resolveAttemptDeadline(examId, attempt);
    if (deadline !== null) {
      const now_ts = Math.floor(Date.now() / 1000);
      if (now_ts > deadline + SAVE_DEADLINE_GRACE_SECONDS) {
        return NextResponse.json(
          { message: 'Waktu ujian sudah habis. Jawaban tidak lagi disimpan.' },
          { status: 409 }
        );
      }
    }

    // Normalisasi menjadi map { question_id: value }
    let answerMap = {};
    if (answers && typeof answers === 'object') {
      answerMap = answers;
    } else if (questionId !== undefined && questionId !== null) {
      answerMap = { [questionId]: selectedOption };
    } else {
      return NextResponse.json({ message: 'Missing questionId or answers' }, { status: 400 });
    }

    const entries = Object.entries(answerMap).filter(([qid]) => qid !== undefined && qid !== null);
    if (entries.length === 0) {
      return NextResponse.json({ message: 'Nothing to save' }, { status: 200 });
    }

    const buffered = await bufferTemporaryAnswers({
      attemptId: attempt.id,
      userId,
      examId,
      answers: answerMap,
    });

    // Fallback: Redis tidak tersedia -> tulis langsung ke MariaDB.
    if (!buffered) {
      await persistTemporaryAnswers({ userId, examId, answers: answerMap });
    }

    return NextResponse.json({
      message: 'Answer saved temporarily',
      saved: entries.length,
      buffered,
    }, { status: 200 });
  } catch (error) {
    console.error('Temporary answer save error:', error);
    return NextResponse.json({ message: 'Failed to save temporary answer', error: error.message }, { status: 500 });
  }
}
