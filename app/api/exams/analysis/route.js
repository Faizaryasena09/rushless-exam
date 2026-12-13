import { NextResponse } from 'next/server';
import { getIronSession } from 'iron-session';
import { cookies } from 'next/headers';
import { sessionOptions } from '@/app/lib/session';
import { MATRIX_TYPE, normalizeMatrixItems, getMatrixKeys } from '@/app/lib/matrix';
import { query, ensureManualGradingSchema } from '@/app/lib/db';
import { validateUserSession } from '@/app/lib/auth';
import { assertActiveLicense } from '@/app/lib/license-guard';
import { teacherOwnsExam } from '@/app/lib/exam-access';
import { computeItemAnalysis, computeStudentDiagnostic } from '@/app/lib/item-analysis';

async function getSession() {
  const cookieStore = await cookies();
  return await getIronSession(cookieStore, sessionOptions);
}

function parsePositiveId(value) {
  const id = Number.parseInt(value, 10);
  return Number.isInteger(id) && id > 0 ? id : null;
}

function safeParseJson(value) {
  if (!value) return {};
  if (typeof value === 'object') return value;
  try {
    return JSON.parse(value);
  } catch {
    return {};
  }
}

/**
 * Analisis butir soal & psikometri untuk satu ujian.
 * Hanya membaca tabel eksisting — tidak ada perubahan skema.
 */
async function handleExamAnalysis(session, examIdRaw, summaryOnly = false) {
  const examId = parsePositiveId(examIdRaw);
  if (!examId) {
    return NextResponse.json({ message: 'Exam ID tidak valid' }, { status: 400 });
  }

  const examRows = await query({
    query: 'SELECT id, exam_name, scoring_mode, total_target_score FROM rhs_exams WHERE id = ?',
    values: [examId],
  });
  if (examRows.length === 0) {
    return NextResponse.json({ message: 'Exam not found' }, { status: 404 });
  }

  const role = session.user.roleName;
  if (role !== 'admin') {
    if (role !== 'teacher' || !await teacherOwnsExam(session.user.id, examId)) {
      return NextResponse.json({ message: 'Forbidden: ujian bukan milik Anda' }, { status: 403 });
    }
  }

  const exam = examRows[0];

  // Tiga query berikut mengambil seluruh data sekali jalan (tanpa N+1).
  const [questions, attempts, answers] = await Promise.all([
    query({
      query: `
        SELECT id, question_text, options, matrix_items, correct_option,
               question_type, points, scoring_strategy, scoring_metadata
        FROM rhs_exam_questions
        WHERE exam_id = ?
        ORDER BY sort_order ASC, id ASC
      `,
      values: [examId],
    }),
    query({
      query: `
        SELECT id, user_id, score
        FROM rhs_exam_attempts
        WHERE exam_id = ? AND status = 'completed'
      `,
      values: [examId],
    }),
    query({
      query: `
        SELECT attempt_id, question_id, selected_option, score_earned, manual_score
        FROM rhs_student_answer
        WHERE exam_id = ?
      `,
      values: [examId],
    }),
  ]);

  const result = computeItemAnalysis({
    exam,
    questions,
    attempts,
    answers,
    scoringMode: exam.scoring_mode || 'percentage',
  });

  if (summaryOnly) {
    return NextResponse.json({
      exam: result.exam,
      stats: result.stats,
      summary: result.summary,
    });
  }

  return NextResponse.json(result);
}

export async function GET(request) {
  const session = await getSession();

  if (!session.user || !await validateUserSession(session)) {
    return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
  }

  const licenseBlock = await assertActiveLicense();
  if (licenseBlock) return licenseBlock;

  const { searchParams } = new URL(request.url);
  const examId = searchParams.get('exam_id');
  const attemptId = searchParams.get('attempt_id');

  try {
    await ensureManualGradingSchema();

    // Mode analisis butir soal: ?exam_id=... (opsional &summary=1)
    if (examId) {
      return await handleExamAnalysis(session, examId, searchParams.get('summary') === '1');
    }

    if (!attemptId) {
      return NextResponse.json({ message: 'Attempt ID required' }, { status: 400 });
    }

    // 1. Get attempt details to verify ownership/permission and get exam_id
    const attemptResult = await query({
        query: `
            SELECT id, user_id, exam_id, status, score
            FROM rhs_exam_attempts 
            WHERE id = ?
        `,
        values: [attemptId]
    });

    if (attemptResult.length === 0) {
        return NextResponse.json({ message: 'Attempt not found' }, { status: 404 });
    }

    const attempt = attemptResult[0];
    const isOwner = attempt.user_id === session.user.id;
    const isAdmin = session.user.roleName === 'admin';
    const isTeacher = session.user.roleName === 'teacher';

    // Only allow access if user is admin, teacher, or the owner (student)
    if (!isAdmin && !isTeacher && !isOwner) {
         return NextResponse.json({ message: 'Forbidden' }, { status: 403 });
    }

    const examResult = await query({
        query: `SELECT scoring_mode, show_analysis, show_result FROM rhs_exams e
                LEFT JOIN rhs_exam_settings s ON s.exam_id = e.id
                WHERE e.id = ?`,
        values: [attempt.exam_id]
    });
    const scoringMode = examResult[0]?.scoring_mode || 'percentage';
    const showAnalysisForStudent = Boolean(examResult[0]?.show_analysis);
    const showResultForStudent = Boolean(examResult[0]?.show_result);
    const canRevealAnswers = session.user.roleName !== 'student' || showAnalysisForStudent;
    const canSeeScore = session.user.roleName !== 'student' || showResultForStudent;

    // 2. Get All Questions for this Exam
    // We need the question text and correct option (since this is analysis, we show correct answers)
    const questions = await query({
        query: `
            SELECT id, question_text, options, matrix_items, scoring_metadata, correct_option, question_type, points, scoring_strategy 
            FROM rhs_exam_questions 
            WHERE exam_id = ?
            ORDER BY id ASC
        `,
        values: [attempt.exam_id]
    });

    // 3. Get Student's Answers
    const studentAnswers = await query({
        query: `
            SELECT question_id, selected_option, is_correct, score_earned,
                   manual_score, graded_by, graded_at, grading_note
            FROM rhs_student_answer 
            WHERE attempt_id = ?
        `,
        values: [attemptId]
    });

    // Map student answers for easy lookup
    const studentAnswerMap = studentAnswers.reduce((acc, ans) => {
        acc[ans.question_id] = ans;
        return acc;
    }, {});

    // 3b. Diagnostik siswa: perbandingan kelas + penguasaan per tipe soal.
    const classAttempts = await query({
        query: `SELECT id, score FROM rhs_exam_attempts WHERE exam_id = ? AND status = 'completed'`,
        values: [attempt.exam_id],
    });
    const diagnostic = computeStudentDiagnostic({
        questions,
        answers: studentAnswers,
        attemptScore: attempt.score,
        classAttempts,
        scoringMode,
        canRevealAnswers,
    });

    // 4. Combine Data. Kunci jawaban hanya dikirim bila siswa memang diizinkan
    // melihat analisis (show_analysis). Tanpa filter ini, endpoint bisa dipanggil
    // langsung untuk membocorkan kunci meski UI menyembunyikannya.
    const analysis = questions.map(q => {
        const studentAns = studentAnswerMap[q.id];
        const isMatrix = q.question_type === MATRIX_TYPE;
        return {
            questionId: q.id,
            questionText: q.question_text,
            questionType: q.question_type,
            options: safeParseJson(q.options),
            // Untuk tabel pernyataan, baris + kunci per baris ikut dikirim supaya
            // kartu review bisa menandai jawaban benar per baris.
            matrixItems: isMatrix ? normalizeMatrixItems(q.matrix_items) : null,
            matrixKeys: isMatrix && canRevealAnswers ? getMatrixKeys(q.scoring_metadata) : null,
            correctAnswer: canRevealAnswers ? q.correct_option : null,
            studentAnswer: studentAns ? studentAns.selected_option : null,
            isCorrect: studentAns && canRevealAnswers ? Boolean(studentAns.is_correct) : false,
            points: q.points || 1.0,
            scoreEarned: studentAns && canRevealAnswers ? studentAns.score_earned : null,
            manualScore: canRevealAnswers ? (studentAns?.manual_score ?? null) : null,
            gradedBy: canRevealAnswers ? (studentAns?.graded_by ?? null) : null,
            gradedAt: canRevealAnswers ? (studentAns?.graded_at ?? null) : null,
            gradingNote: canRevealAnswers ? (studentAns?.grading_note ?? null) : null,
            scoringStrategy: canRevealAnswers ? q.scoring_strategy : null
        };
    });

    return NextResponse.json({
        score: canSeeScore ? attempt.score : null,
        showResult: canSeeScore,
        showAnalysis: canRevealAnswers,
        scoringMode: scoringMode,
        analysis: analysis,
        diagnostic,
    });

  } catch (error) {
    console.error('Error fetching analysis:', error);
    return NextResponse.json({ message: 'Error fetching analysis', error: error.message }, { status: 500 });
  }
}
