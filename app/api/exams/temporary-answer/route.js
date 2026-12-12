import { NextResponse } from 'next/server';
import { getIronSession } from 'iron-session';
import { cookies } from 'next/headers';
import { sessionOptions } from '@/app/lib/session';
import { query } from '@/app/lib/db';
import { validateUserSession } from '@/app/lib/auth';
import { getClientIP, logFromRequest } from '@/app/lib/logger';
import redis, { isRedisReady } from '@/app/lib/redis';
import { assertActiveLicense } from '@/app/lib/license-guard';

// Toleransi singkat (detik) agar simpan jawaban pada detik-detik terakhir
// tidak gagal karena latensi jaringan / selisih jam.
const SAVE_DEADLINE_GRACE_SECONDS = 15;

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

// Hitung batas akhir attempt (epoch detik) di server.
// Mengembalikan null bila tidak bisa dihitung -> pemanggil fail-open,
// konsisten dengan alur submit.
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

// GET handler to fetch temporary answers for a user in an exam
export async function GET(request) {
  const session = await getSession();

  if (!session.user || !(await validateUserSession(session))) {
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

    const redisKey = `temp:ans:${userId}:${examId}`;

    // 1. Try Redis first (High speed)
    if (isRedisReady()) {
      const cached = await redis.hgetall(redisKey);
      if (cached && Object.keys(cached).length > 0) {
        return NextResponse.json(cached);
      }
    }

    // 2. Fallback to DB
    const answers = await query({
      query: `
        SELECT question_id, selected_option 
        FROM rhs_temporary_answer 
        WHERE user_id = ? AND exam_id = ?
      `,
      values: [userId, examId],
    });

    const answersMap = answers.reduce((acc, answer) => {
      acc[answer.question_id] = answer.selected_option;
      return acc;
    }, {});

    // 3. Backfill Redis if it was a cache miss
    if (isRedisReady() && Object.keys(answersMap).length > 0) {
      await redis.hmset(redisKey, answersMap).catch(() => {});
      await redis.expire(redisKey, 7200).catch(() => {}); // 2 hour TTL
    }

    return NextResponse.json(answersMap);
  } catch (error) {
    return NextResponse.json({ message: 'Failed to retrieve temporary answers', error: error.message }, { status: 500 });
  }
}

// POST handler to save (upsert) a temporary answer
// Mendukung dua format:
//   { examId, questionId, selectedOption }  -> satu soal (klik biasa)
//   { examId, answers: { qid: value } }     -> banyak soal (sendBeacon / flush)
export async function POST(request) {
  const session = await getSession();

  if (!session.user || !(await validateUserSession(session))) {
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

    // examId wajib valid.
    const examId = parseExamId(rawExamId);
    if (examId === null) {
      return NextResponse.json({ message: 'Missing required fields' }, { status: 400 });
    }

    // Wajib punya attempt in_progress untuk ujian ini.
    const attempt = await getAttempt(userId, examId, true);
    if (!attempt) {
      return NextResponse.json(
        { message: 'Ujian sudah selesai atau attempt tidak aktif' },
        { status: 409 }
      );
    }

    // Cek deadline server-side (+ toleransi singkat).
    const deadline = await resolveAttemptDeadline(examId, attempt);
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

// 1. Save to Redis (instant, source of truth saat Redis aktif)
    if (isRedisReady()) {
      const redisKey = `temp:ans:${userId}:${examId}`;
      // HSET dipecah per 200 pasangan agar tidak melebihi batas argumen perintah
      const CHUNK = 200;
      for (let i = 0; i < entries.length; i += CHUNK) {
        const flat = [];
        entries.slice(i, i + CHUNK).forEach(([qid, val]) => {
          flat.push(String(qid), val === null || val === undefined ? '' : String(val));
        });
        if (flat.length > 0) {
          await redis.hset(redisKey, ...flat).catch(() => {});
        }
      }
      await redis.expire(redisKey, 7200).catch(() => {}); // Refresh TTL
    }

    // 2. Sync ke MySQL (batch upsert; selected_option sudah TEXT sehingga
    //    jawaban panjang seperti essay/matching JSON tidak terpotong)
    const CHUNK = 200;
    for (let i = 0; i < entries.length; i += CHUNK) {
      const chunk = entries.slice(i, i + CHUNK);
      const valueTuples = chunk.map(() => '(?, ?, ?, ?)').join(', ');
      const flatValues = [];
      chunk.forEach(([qid, val]) => {
        flatValues.push(userId, examId, qid, val === undefined ? null : val);
      });

      await query({
        query: `
          INSERT INTO rhs_temporary_answer (user_id, exam_id, question_id, selected_option)
          VALUES ${valueTuples}
          ON DUPLICATE KEY UPDATE selected_option = VALUES(selected_option)
        `,
        values: flatValues,
      });
    }

    return NextResponse.json({ message: 'Answer saved temporarily', saved: entries.length }, { status: 200 });
  } catch (error) {
    console.error('Temporary answer save error:', error);
    return NextResponse.json({ message: 'Failed to save temporary answer', error: error.message }, { status: 500 });
  }
}
