import { NextResponse } from 'next/server';
import { getIronSession } from 'iron-session';
import { cookies } from 'next/headers';
import { sessionOptions } from '@/app/lib/session';
import { query } from '@/app/lib/db';
import { seededShuffle } from '@/app/lib/utils';
import { validateUserSession } from '@/app/lib/auth';
import { recalculateExamScores, distributeExamPoints, invalidateExamCache, getExamQuestions } from '@/app/lib/exams';
import { logFromRequest } from '@/app/lib/logger';
import { MATRIX_TYPE, normalizeMatrixItems } from '@/app/lib/matrix';
import redis, { isRedisReady } from '@/app/lib/redis';

async function getSession(request) {
  const cookieStore = await cookies();
  return await getIronSession(cookieStore, sessionOptions);
}

// GET handler to fetch all questions for an exam, with shuffling logic
export async function GET(request) {
  const session = await getSession(request);

  if (!session.user || !session.user.id || !await validateUserSession(session)) {
    return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const examId = searchParams.get('examId') || searchParams.get('exam_id');

  if (!examId) {
    return NextResponse.json({ message: 'Exam ID is required' }, { status: 400 });
  }

  try {
    const examData = await getExamQuestions(examId);

    if (!examData) {
      return NextResponse.json({ message: 'Exam not found' }, { status: 404 });
    }

    const { shuffle_questions, shuffle_answers } = examData.settings;
    let questions = [...examData.questions]; // Deep copy for shuffling

    // Kunci jawaban HANYA untuk admin/guru. Untuk siswa tidak boleh pernah
    // dikirim ke browser (bisa dilihat lewat view-source/devtools).
    const isStudent = session.user.roleName === 'student';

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
  if (!session.user || !['admin', 'teacher'].includes(session.user.roleName)) {
    return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
  }

  try {
    const { examId, questionText, options, correctOption, questionType, points, scoringStrategy, scoringMetadata, matrixItems } = await request.json();
    if (!examId || !questionText || (!options && questionType !== 'essay') || (!correctOption && questionType !== 'essay')) {
      return NextResponse.json({ message: 'Missing required fields' }, { status: 400 });
    }

    const result = await query({
      query: 'INSERT INTO rhs_exam_questions (exam_id, question_text, options, matrix_items, correct_option, question_type, points, scoring_strategy, scoring_metadata) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      values: [
        examId,
        questionText,
        JSON.stringify(options || {}),
        questionType === MATRIX_TYPE ? JSON.stringify(normalizeMatrixItems(matrixItems)) : null,
        correctOption || '',
        questionType || 'multiple_choice',
        (points !== undefined && points !== null) ? points : 1.0,
        scoringStrategy || 'standard',
        scoringMetadata ? JSON.stringify(scoringMetadata) : null
      ],
    });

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

    // Invalidate Redis Cache
    await invalidateExamCache(examId);

    logFromRequest(request, session, 'QUESTION_CREATE', 'info', {
      examId,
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
  if (!session.user || !['admin', 'teacher'].includes(session.user.roleName)) {
    return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
  }

  try {
    const { id } = await request.json();
    if (!id) {
      return NextResponse.json({ message: 'Question ID is required' }, { status: 400 });
    }

    // Get examId before deleting
    const qData = await query({
      query: 'SELECT exam_id FROM rhs_exam_questions WHERE id = ?',
      values: [id],
    });

    const result = await query({
      query: 'DELETE FROM rhs_exam_questions WHERE id = ?',
      values: [id],
    });

    if (result.affectedRows === 0) {
      return NextResponse.json({ message: 'Question not found' }, { status: 404 });
    }

    if (qData.length > 0) {
      const examId = qData[0].exam_id;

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
    }

    logFromRequest(request, session, 'QUESTION_DELETE', 'warn', {
      questionId: id,
      examId: qData[0]?.exam_id || null
    });

    return NextResponse.json({ message: 'Question deleted successfully' });
  } catch (error) {
    return NextResponse.json({ message: 'Failed to delete question', error: error.message }, { status: 500 });
  }
}

// PUT handler to update a question (Admin/Teacher Only)
export async function PUT(request) {
  const session = await getSession(request);
  if (!session.user || !['admin', 'teacher'].includes(session.user.roleName)) {
    return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
  }

  try {
    const { id, questionText, options, correctOption, questionType, points, scoringStrategy, scoringMetadata, matrixItems } = await request.json();
    if (!id || !questionText || (!options && questionType !== 'essay') || (!correctOption && questionType !== 'essay')) {
      return NextResponse.json({ message: 'Missing required fields' }, { status: 400 });
    }

    // Get examId to recalculate scores
    const qData = await query({
      query: 'SELECT exam_id FROM rhs_exam_questions WHERE id = ?',
      values: [id],
    });

    const result = await query({
      query: 'UPDATE rhs_exam_questions SET question_text = ?, options = ?, matrix_items = ?, correct_option = ?, question_type = ?, points = ?, scoring_strategy = ?, scoring_metadata = ? WHERE id = ?',
      values: [
        questionText,
        JSON.stringify(options || {}),
        questionType === MATRIX_TYPE ? JSON.stringify(normalizeMatrixItems(matrixItems)) : null,
        correctOption || '',
        questionType || 'multiple_choice',
        (points !== undefined && points !== null) ? points : 1.0,
        scoringStrategy || 'standard',
        scoringMetadata ? JSON.stringify(scoringMetadata) : null,
        id
      ],
    });

    if (result.affectedRows === 0) {
      return NextResponse.json({ message: 'Question not found' }, { status: 404 });
    }

    if (qData.length > 0) {
      const examId = qData[0].exam_id;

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
    }

    logFromRequest(request, session, 'QUESTION_UPDATE', 'info', {
      questionId: id,
      examId: qData[0]?.exam_id || null,
      questionType: questionType || 'multiple_choice'
    });

    return NextResponse.json({ message: 'Question updated successfully' });
  } catch (error) {
    return NextResponse.json({ message: 'Failed to update question', error: error.message }, { status: 500 });
  }
}