import { NextResponse } from 'next/server';
import { getIronSession } from 'iron-session';
import { cookies } from 'next/headers';
import { sessionOptions } from '@/app/lib/session';
import { query } from '@/app/lib/db';
import { seededShuffle } from '@/app/lib/utils';
import { validateUserSession } from '@/app/lib/auth';
import { recalculateExamScores, distributeExamPoints, invalidateExamCache, getExamQuestions, getStudentExamQuestions } from '@/app/lib/exams';
import { logFromRequest } from '@/app/lib/logger';
import { MATRIX_TYPE, normalizeMatrixItems } from '@/app/lib/matrix';
import redis, { isRedisReady } from '@/app/lib/redis';
import { assertActiveLicense } from '@/app/lib/license-guard';

async function getSession(request) {
  const cookieStore = await cookies();
  return await getIronSession(cookieStore, sessionOptions);
}

// Validasi examId: harus bilangan bulat positif.
function parseExamId(raw) {
  if (raw === undefined || raw === null) return null;
  const str = String(raw).trim();
  if (!/^\d+$/.test(str)) return null;
  const value = Number.parseInt(str, 10);
  return Number.isInteger(value) && value > 0 ? value : null;
}

/**
 * Teacher boleh mengakses ujian jika ada kelas ujian (rhs_exam_classes)
 * yang juga diampu guru tersebut (rhs_teacher_classes).
 * Catatan: tabel rhs_exams TIDAK memiliki kolom created_by, jadi kepemilikan
 * ditentukan lewat relasi kelas guru — sama seperti app/lib/exams.js.
 */
async function teacherOwnsExam(teacherId, examId) {
  const rows = await query({
    query: `
      SELECT 1 FROM rhs_exams e
      WHERE e.id = ?
        AND EXISTS (
          SELECT 1 FROM rhs_exam_classes ec
          INNER JOIN rhs_teacher_classes tc ON ec.class_id = tc.class_id
          WHERE ec.exam_id = e.id AND tc.teacher_id = ?
        )
      LIMIT 1
    `,
    values: [examId, teacherId],
  });
  return rows.length > 0;
}

/**
 * Student boleh mengakses soal jika:
 *  - punya attempt in_progress pada ujian itu, ATAU
 *  - ujian ditugaskan ke kelasnya dan ujian tidak disembunyikan/diarsipkan.
 */
async function studentCanAccessExam(userId, classId, examId) {
  // Jalur cepat: attempt aktif sudah ditulis start-attempt ke Redis.
  // Ini menghindari 2 SELECT per siswa saat 1.000 siswa membuka soal.
  if (isRedisReady()) {
    const [activeAttemptId, cachedAccess] = await Promise.all([
      redis.get(`exam:active-attempt:${userId}:${examId}`).catch(() => null),
      redis.get(`exam:access:${userId}:${examId}`).catch(() => null),
    ]);
    if (activeAttemptId || cachedAccess === '1') return true;
  }

  const activeAttempt = await query({
    query: `
      SELECT 1 FROM rhs_exam_attempts
      WHERE user_id = ? AND exam_id = ? AND status = 'in_progress'
      LIMIT 1
    `,
    values: [userId, examId],
  });
  if (activeAttempt.length > 0) {
    if (isRedisReady()) {
      await redis.set(`exam:access:${userId}:${examId}`, '1', 'EX', 60).catch(() => {});
    }
    return true;
  }

  if (!classId) return false;

  const assigned = await query({
    query: `
      SELECT 1 FROM rhs_exams e
      INNER JOIN rhs_exam_classes ec ON e.id = ec.exam_id
      WHERE e.id = ?
        AND ec.class_id = ?
        AND e.is_hidden = FALSE
        AND COALESCE(e.is_archived, FALSE) = FALSE
      LIMIT 1
    `,
    values: [examId, classId],
  });
  if (assigned.length > 0) {
    if (isRedisReady()) {
      await redis.set(`exam:access:${userId}:${examId}`, '1', 'EX', 60).catch(() => {});
    }
    return true;
  }
  return false;
}

// GET handler to fetch all questions for an exam, with shuffling logic
export async function GET(request) {
  const session = await getSession(request);

  if (!session.user || !session.user.id || !await validateUserSession(session)) {
    return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
  }

  const licenseBlock = await assertActiveLicense();
  if (licenseBlock) return licenseBlock;

  const { searchParams } = new URL(request.url);
  const examId = searchParams.get('examId') || searchParams.get('exam_id');
  const examIdNum = parseExamId(examId);

  if (examIdNum === null) {
    return NextResponse.json({ message: 'Exam ID is required' }, { status: 400 });
  }

  // Otorisasi berdasarkan role.
  const role = session.user.roleName;
  if (role === 'teacher') {
    if (!await teacherOwnsExam(session.user.id, examIdNum)) {
      return NextResponse.json({ message: 'Forbidden: ujian bukan milik Anda' }, { status: 403 });
    }
  } else if (role === 'student') {
    if (!await studentCanAccessExam(session.user.id, session.user.class_id, examIdNum)) {
      return NextResponse.json({ message: 'Forbidden: ujian tidak tersedia untuk Anda' }, { status: 403 });
    }
  } else if (role !== 'admin') {
    return NextResponse.json({ message: 'Forbidden' }, { status: 403 });
  }

  try {
    // Kunci jawaban HANYA untuk admin/guru. Untuk siswa tidak boleh pernah
    // dikirim ke browser (bisa dilihat lewat view-source/devtools), jadi
    // siswa memakai cache soal yang sudah disanitasi (tanpa correct_option).
    const isStudent = session.user.roleName === 'student';
    const examData = isStudent
      ? await getStudentExamQuestions(examId)
      : await getExamQuestions(examId);

    if (!examData) {
      return NextResponse.json({ message: 'Exam not found' }, { status: 404 });
    }

    const { shuffle_questions, shuffle_answers } = examData.settings;
    let questions = [...examData.questions]; // Deep copy for shuffling

    // 3. Create a deterministic seed for this user and exam
    const seed = session.user.id + '-' + examId;

    // 4. Shuffle questions if enabled only for students
    if (shuffle_questions && isStudent) {
      seededShuffle(questions, seed);
    }

    // 5. Process questions: parse options, and shuffle answers if enabled
    const processedQuestions = questions.map(question => {
      let parsedOptions;
      try {
        parsedOptions = typeof question.options === 'string'
          ? JSON.parse(question.options || '{}')
          : (question.options || {});
      } catch (e) {
        console.error('Failed to parse options for question ' + question.id + ': ', e);
        return {
          id: question.id,
          exam_id: question.exam_id,
          question_text: question.question_text,
          options: [],
        };
      }

      let resultOptions;
      let resultMatrixItems = null;
      if (question.question_type === 'matching') {
        // For matching, options is an object { pairs: [{ id, p, r }, ...] }
        const pairs = [...(parsedOptions.pairs || [])]; // Shallow clone for safe shuffling
        let responses = pairs.map(p => p.r);
        
        if (isStudent) {
          // Use very distinct deterministic seeds to avoid similar permutations
          const premiseSeed = `PREMISE-${seed}-${question.id}`;
          const responseSeed = `RESPONSE-${seed}-${question.id}`;

          // 1. Shuffle Premises (Sisi Kiri) only if shuffle_answers setting is ON
          // Using !! to handle truthy values like 1 or "1" from database
          if (!!shuffle_answers) {
            seededShuffle(pairs, premiseSeed);
          }

          // 2. Always shuffle Responses (Sisi Kanan) for students 
          // to prevent the "same row" mapping even if premise shuffle is off
          seededShuffle(responses, responseSeed);

          resultOptions = {
            pairs: pairs.map(p => ({ id: p.id, p: p.p })),
            responses: responses
          };
        } else {
          // Admin/Teacher see original order for easy key verification
          resultOptions = {
            pairs: pairs,
            responses: responses
          };
        }

        // If it's a student, we don't send the mapping in the question object normally, 
        // but here the "options" field will contain the premises and the list of responses.
        // The correct mapping is hidden in the database until submission.
      } else {
        let optionsArray = Object.entries(parsedOptions).map(([key, text]) => ({
          originalKey: key,
          text,
        }));

        if (shuffle_answers && isStudent && question.question_type !== MATRIX_TYPE) {
          const answerSeed = seed + '-q' + question.id;
          seededShuffle(optionsArray, answerSeed);
        }
        resultOptions = optionsArray;

        if (question.question_type === MATRIX_TYPE) {
          // Baris pernyataan = isi soal, jadi tetap dikirim ke siswa.
          // Yang disembunyikan hanya kunci jawabannya (matrixKeys, lihat staffFields).
          resultMatrixItems = normalizeMatrixItems(question.matrix_items);
        }
      }

      // Sisipkan kunci jawaban hanya untuk pengajar/admin.
      // (scoring_metadata berisi kata kunci esai -> termasuk kunci jawaban)
      const staffFields = isStudent ? {} : {
        correct_option: question.correct_option,
        scoring_metadata: question.scoring_metadata,
      };

      return {
        id: question.id,
        exam_id: question.exam_id,
        question_text: question.question_text,
        options: resultOptions,
        ...(resultMatrixItems ? { matrix_items: resultMatrixItems } : {}),
        question_type: question.question_type,
        points: question.points,
        scoring_strategy: question.scoring_strategy,
        ...staffFields,
      };
    });

    return NextResponse.json(processedQuestions, {
      headers: {
        'Cache-Control': 'no-store, max-age=0, must-revalidate',
        'Pragma': 'no-cache',
        'Expires': '0',
      }
    });
  } catch (error) {
    console.error('Error fetching questions:', error);
    return NextResponse.json({ message: 'Failed to retrieve questions', error: error.message }, { status: 500 });
  }
}

// POST handler to add a new question (Admin/Teacher Only)
export async function POST(request) {
  const session = await getSession(request);
  if (!session.user || !['admin', 'teacher'].includes(session.user.roleName) || !await validateUserSession(session)) {
    return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
  }

  const licenseBlock = await assertActiveLicense();
  if (licenseBlock) return licenseBlock;

  try {
    const { examId, questionText, options, correctOption, questionType, points, scoringStrategy, scoringMetadata, matrixItems } = await request.json();
    if (!examId || !questionText || (!options && questionType !== 'essay') || (!correctOption && questionType !== 'essay')) {
      return NextResponse.json({ message: 'Missing required fields' }, { status: 400 });
    }

    const examIdNum = parseExamId(examId);
    if (examIdNum === null) {
      return NextResponse.json({ message: 'Invalid exam ID' }, { status: 400 });
    }

    if (session.user.roleName === 'teacher' && !await teacherOwnsExam(session.user.id, examIdNum)) {
      return NextResponse.json({ message: 'Forbidden: ujian bukan milik Anda' }, { status: 403 });
    }

    const normalizedMatrixItems = questionType === MATRIX_TYPE ? normalizeMatrixItems(matrixItems) : [];
    const finalScoringMetadata = questionType === MATRIX_TYPE
      ? {
          ...(scoringMetadata && typeof scoringMetadata === 'object' ? scoringMetadata : {}),
          matrixItemIds: normalizedMatrixItems.map(item => item.id),
        }
      : scoringMetadata;

    const result = await query({
      query: 'INSERT INTO rhs_exam_questions (exam_id, question_text, options, matrix_items, correct_option, question_type, points, scoring_strategy, scoring_metadata) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      values: [
        examIdNum,
        questionText,
        JSON.stringify(options || {}),
        questionType === MATRIX_TYPE ? JSON.stringify(normalizedMatrixItems) : null,
        correctOption || '',
        questionType || 'multiple_choice',
        (points !== undefined && points !== null) ? points : 1.0,
        scoringStrategy || 'standard',
        finalScoringMetadata ? JSON.stringify(finalScoringMetadata) : null
      ],
    });

    // Invalidate Redis Cache IMMEDIATELY after update
    await invalidateExamCache(examIdNum);

    const examSettings = await query({
      query: 'SELECT auto_distribute FROM rhs_exams WHERE id = ?',
      values: [examIdNum],
    });

    if (examSettings.length > 0 && examSettings[0].auto_distribute) {
      await distributeExamPoints(examIdNum);
    }

    await recalculateExamScores(examIdNum);

    // Invalidate Redis Cache
    await invalidateExamCache(examIdNum);

    logFromRequest(request, session, 'QUESTION_CREATE', 'info', {
      examId: examIdNum,
      questionId: result.insertId,
      questionType: questionType || 'multiple_choice'
    });

    return NextResponse.json({ message: 'Question added successfully', id: result.insertId }, { status: 201 });
  } catch (error) {
    return NextResponse.json({ message: 'Failed to add question', error: error.message }, { status: 500 });
  }
}

// DELETE handler to remove a question (Admin/Teacher Only)
export async function DELETE(request) {
  const session = await getSession(request);
  if (!session.user || !['admin', 'teacher'].includes(session.user.roleName) || !await validateUserSession(session)) {
    return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
  }

  const licenseBlock = await assertActiveLicense();
  if (licenseBlock) return licenseBlock;

  try {
    const { id } = await request.json();
    if (!id) {
      return NextResponse.json({ message: 'Question ID is required' }, { status: 400 });
    }

    // Get examId BEFORE deleting (dipakai untuk otorisasi + recalculate).
    const qData = await query({
      query: 'SELECT exam_id FROM rhs_exam_questions WHERE id = ?',
      values: [id],
    });

    if (qData.length === 0) {
      return NextResponse.json({ message: 'Question not found' }, { status: 404 });
    }

    const examId = qData[0].exam_id;
    if (session.user.roleName === 'teacher' && !await teacherOwnsExam(session.user.id, examId)) {
      return NextResponse.json({ message: 'Forbidden: ujian bukan milik Anda' }, { status: 403 });
    }

    const result = await query({
      query: 'DELETE FROM rhs_exam_questions WHERE id = ?',
      values: [id],
    });

    if (result.affectedRows === 0) {
      return NextResponse.json({ message: 'Question not found' }, { status: 404 });
    }

    // Invalidate Redis Cache IMMEDIATELY after update
    await invalidateExamCache(examId);

    const examSettings = await query({
      query: 'SELECT auto_distribute FROM rhs_exams WHERE id = ?',
      values: [examId],
    });

    if (examSettings.length > 0 && examSettings[0].auto_distribute) {
      await distributeExamPoints(examId);
    }
    await recalculateExamScores(examId);

    logFromRequest(request, session, 'QUESTION_DELETE', 'warn', {
      questionId: id,
      examId: examId || null
    });

    return NextResponse.json({ message: 'Question deleted successfully' });
  } catch (error) {
    return NextResponse.json({ message: 'Failed to delete question', error: error.message }, { status: 500 });
  }
}

// PUT handler to update a question (Admin/Teacher Only)
export async function PUT(request) {
  const session = await getSession(request);
  if (!session.user || !['admin', 'teacher'].includes(session.user.roleName) || !await validateUserSession(session)) {
    return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
  }

  const licenseBlock = await assertActiveLicense();
  if (licenseBlock) return licenseBlock;

  try {
    const { id, questionText, options, correctOption, questionType, points, scoringStrategy, scoringMetadata, matrixItems } = await request.json();
    if (!id || !questionText || (!options && questionType !== 'essay') || (!correctOption && questionType !== 'essay')) {
      return NextResponse.json({ message: 'Missing required fields' }, { status: 400 });
    }

    // Resolve examId dari record soal di DB (jangan percaya body).
    const qData = await query({
      query: 'SELECT exam_id FROM rhs_exam_questions WHERE id = ?',
      values: [id],
    });

    if (qData.length === 0) {
      return NextResponse.json({ message: 'Question not found' }, { status: 404 });
    }

    const examId = qData[0].exam_id;
    if (session.user.roleName === 'teacher' && !await teacherOwnsExam(session.user.id, examId)) {
      return NextResponse.json({ message: 'Forbidden: ujian bukan milik Anda' }, { status: 403 });
    }

    const normalizedMatrixItems = questionType === MATRIX_TYPE ? normalizeMatrixItems(matrixItems) : [];
    const finalScoringMetadata = questionType === MATRIX_TYPE
      ? {
          ...(scoringMetadata && typeof scoringMetadata === 'object' ? scoringMetadata : {}),
          matrixItemIds: normalizedMatrixItems.map(item => item.id),
        }
      : scoringMetadata;

    const result = await query({
      query: 'UPDATE rhs_exam_questions SET question_text = ?, options = ?, matrix_items = ?, correct_option = ?, question_type = ?, points = ?, scoring_strategy = ?, scoring_metadata = ? WHERE id = ?',
      values: [
        questionText,
        JSON.stringify(options || {}),
        questionType === MATRIX_TYPE ? JSON.stringify(normalizedMatrixItems) : null,
        correctOption || '',
        questionType || 'multiple_choice',
        (points !== undefined && points !== null) ? points : 1.0,
        scoringStrategy || 'standard',
        finalScoringMetadata ? JSON.stringify(finalScoringMetadata) : null,
        id
      ],
    });

    if (result.affectedRows === 0) {
      return NextResponse.json({ message: 'Question not found' }, { status: 404 });
    }

    // Invalidate Redis Cache IMMEDIATELY after update
    await invalidateExamCache(examId);

    const examSettings = await query({
      query: 'SELECT auto_distribute FROM rhs_exams WHERE id = ?',
      values: [examId],
    });

    if (examSettings.length > 0 && examSettings[0].auto_distribute) {
      await distributeExamPoints(examId);
    }
    await recalculateExamScores(examId);

    logFromRequest(request, session, 'QUESTION_UPDATE', 'info', {
      questionId: id,
      examId: examId || null,
      questionType: questionType || 'multiple_choice'
    });

    return NextResponse.json({ message: 'Question updated successfully' });
  } catch (error) {
    return NextResponse.json({ message: 'Failed to update question', error: error.message }, { status: 500 });
  }
}
