import { NextResponse } from 'next/server';
import { getIronSession } from 'iron-session';
import { cookies } from 'next/headers';
import { sessionOptions } from '@/app/lib/session';
import { query, ensureManualGradingSchema } from '@/app/lib/db';
import { validateUserSession } from '@/app/lib/auth';
import { assertActiveLicense } from '@/app/lib/license-guard';
import { teacherOwnsExam } from '@/app/lib/exam-access';
import { recomputeAttemptScore } from '@/app/lib/grading';
import { logFromRequest } from '@/app/lib/logger';

async function getSession() {
    const cookieStore = await cookies();
    return await getIronSession(cookieStore, sessionOptions);
}

function parseId(value) {
    const id = Number.parseInt(value, 10);
    return Number.isInteger(id) && id > 0 ? id : null;
}

function normalizeScore(value, maxPoints) {
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) return null;
    return Math.round(Math.max(0, Math.min(numeric, maxPoints)) * 100) / 100;
}

async function authorizeExam(session, examId) {
    if (!session.user || !['admin', 'teacher'].includes(session.user.roleName) || !await validateUserSession(session)) {
        return { status: 401, message: 'Unauthorized' };
    }
    if (session.user.roleName === 'teacher' && !await teacherOwnsExam(session.user.id, examId)) {
        return { status: 403, message: 'Forbidden: ujian bukan milik Anda' };
    }
    return null;
}

async function loadEssayQuestions(examId, full = true) {
    const allQuestions = await query({
        query: `SELECT id, question_text, correct_option, question_type, points,
                       scoring_strategy, sort_order
                FROM rhs_exam_questions
                WHERE exam_id = ?
                ORDER BY sort_order ASC, id ASC`,
        values: [examId],
    });

    const numberById = new Map(allQuestions.map((q, index) => [Number(q.id), index + 1]));
    const essayQuestions = allQuestions
        .filter(q => q.question_type === 'essay')
        .map(q => ({
            id: Number(q.id),
            number: numberById.get(Number(q.id)) || 0,
            questionText: full ? (q.question_text || '') : '',
            answerKey: full ? (q.correct_option || '') : '',
            points: Number(q.points) || 0,
            scoringStrategy: q.scoring_strategy || 'essay_manual',
        }));

    return essayQuestions;
}

async function loadEssayStats(examId) {
    const essayQuestions = await loadEssayQuestions(examId, false);
    if (essayQuestions.length === 0) {
        return {
            questionCount: 0,
            total: 0,
            graded: 0,
            ungraded: 0,
            questions: [],
        };
    }

    const placeholders = essayQuestions.map(() => '?').join(',');
    const rows = await query({
        query: `
            SELECT COUNT(*) AS total,
                   COALESCE(SUM(CASE WHEN sa.manual_score IS NOT NULL THEN 1 ELSE 0 END), 0) AS graded
            FROM rhs_student_answer sa
            JOIN rhs_exam_attempts a ON a.id = sa.attempt_id AND a.status = 'completed'
            WHERE sa.exam_id = ? AND sa.question_id IN (${placeholders})
        `,
        values: [examId, ...essayQuestions.map(q => q.id)],
    });

    const total = Number(rows[0]?.total) || 0;
    const graded = Number(rows[0]?.graded) || 0;
    return {
        questionCount: essayQuestions.length,
        total,
        graded,
        ungraded: Math.max(0, total - graded),
        questions: essayQuestions.map(q => ({
            id: q.id,
            number: q.number,
            points: q.points,
            ungraded: 0,
        })),
    };
}

export async function GET(request) {
    const session = await getSession();
    const { searchParams } = new URL(request.url);
    const examId = parseId(searchParams.get('exam_id') || searchParams.get('examId'));

    if (!examId) {
        return NextResponse.json({ message: 'Exam ID tidak valid' }, { status: 400 });
    }

    const authError = await authorizeExam(session, examId);
    if (authError) return NextResponse.json({ message: authError.message }, { status: authError.status });

    const licenseBlock = await assertActiveLicense();
    if (licenseBlock) return licenseBlock;

    try {
        await ensureManualGradingSchema();

        const examRows = await query({
            query: 'SELECT id, exam_name, scoring_mode FROM rhs_exams WHERE id = ?',
            values: [examId],
        });
        if (examRows.length === 0) {
            return NextResponse.json({ message: 'Ujian tidak ditemukan' }, { status: 404 });
        }

        const essayQuestions = await loadEssayQuestions(examId, true);

        if (searchParams.get('summary') === '1') {
            const stats = await loadEssayStats(examId);
            return NextResponse.json({
                exam: examRows[0],
                stats,
            });
        }

        let answers = [];
        if (essayQuestions.length > 0) {
            const placeholders = essayQuestions.map(() => '?').join(',');
            const rows = await query({
                query: `
                    SELECT sa.id AS answerId,
                           sa.attempt_id AS attemptId,
                           sa.user_id AS studentId,
                           sa.question_id AS questionId,
                           sa.selected_option AS answerHtml,
                           sa.score_earned AS scoreEarned,
                           sa.manual_score AS manualScore,
                           sa.grading_note AS gradingNote,
                           sa.graded_at AS gradedAt,
                           u.name AS studentName,
                           u.username,
                           c.class_name AS className,
                           a.end_time AS submittedAt
                    FROM rhs_student_answer sa
                    JOIN rhs_exam_attempts a ON a.id = sa.attempt_id AND a.status = 'completed'
                    JOIN rhs_users u ON u.id = sa.user_id
                    LEFT JOIN rhs_classes c ON c.id = u.class_id
                    WHERE sa.exam_id = ? AND sa.question_id IN (${placeholders})
                    ORDER BY u.name ASC, u.username ASC, sa.attempt_id ASC
                `,
                values: [examId, ...essayQuestions.map(q => q.id)],
            });

            const questionMap = new Map(essayQuestions.map(q => [q.id, q]));
            answers = rows.map(row => {
                const question = questionMap.get(Number(row.questionId));
                const manualScore = row.manualScore === null || row.manualScore === undefined
                    ? null
                    : Number(row.manualScore);
                return {
                    ...row,
                    attemptId: Number(row.attemptId),
                    studentId: Number(row.studentId),
                    questionId: Number(row.questionId),
                    studentName: row.studentName || row.username || 'Siswa',
                    className: row.className || 'Tanpa kelas',
                    questionNumber: question?.number || 0,
                    questionText: question?.questionText || '',
                    answerKey: question?.answerKey || '',
                    points: question?.points || 0,
                    scoringStrategy: question?.scoringStrategy || 'essay_manual',
                    manualScore,
                    graded: manualScore !== null,
                    gradingNote: row.gradingNote || '',
                    scoreEarned: Number(row.scoreEarned) || 0,
                };
            });
        }

        const graded = answers.filter(answer => answer.graded).length;
        const total = answers.length;
        const stats = {
            questionCount: essayQuestions.length,
            total,
            graded,
            ungraded: Math.max(0, total - graded),
            questions: essayQuestions.map(question => {
                const questionAnswers = answers.filter(answer => answer.questionId === question.id);
                const questionGraded = questionAnswers.filter(answer => answer.graded).length;
                return {
                    id: question.id,
                    number: question.number,
                    points: question.points,
                    total: questionAnswers.length,
                    graded: questionGraded,
                    ungraded: Math.max(0, questionAnswers.length - questionGraded),
                };
            }),
        };

        return NextResponse.json({
            exam: examRows[0],
            questions: essayQuestions,
            answers,
            stats,
        });
    } catch (error) {
        console.error('Essay grading GET error:', error);
        return NextResponse.json({ message: 'Gagal memuat data koreksi esai', error: error.message }, { status: 500 });
    }
}

/**
 * Simpan satu atau banyak nilai esai sekaligus.
 * Body: { examId, updates: [{ attemptId, questionId, score, note }] }
 */
export async function POST(request) {
    const session = await getSession();
    const licenseBlock = await assertActiveLicense();
    if (licenseBlock) return licenseBlock;

    try {
        await ensureManualGradingSchema();
        const body = await request.json();
        const examId = parseId(body.examId);
        if (!examId) {
            return NextResponse.json({ message: 'Exam ID tidak valid' }, { status: 400 });
        }

        const authError = await authorizeExam(session, examId);
        if (authError) return NextResponse.json({ message: authError.message }, { status: authError.status });

        const updates = Array.isArray(body.updates) ? body.updates : [];
        if (updates.length === 0) {
            return NextResponse.json({ message: 'Tidak ada perubahan untuk disimpan' }, { status: 400 });
        }
        if (updates.length > 200) {
            return NextResponse.json({ message: 'Maksimal 200 jawaban per simpan' }, { status: 400 });
        }

        const normalizedUpdates = updates.map(item => ({
            attemptId: parseId(item.attemptId),
            questionId: parseId(item.questionId),
            rawScore: item.score,
            note: typeof item.note === 'string' ? item.note.trim().slice(0, 1000) : '',
        }));

        const attemptIds = [...new Set(normalizedUpdates.map(u => u.attemptId).filter(Boolean))];
        const questionIds = [...new Set(normalizedUpdates.map(u => u.questionId).filter(Boolean))];
        if (attemptIds.length === 0 || questionIds.length === 0) {
            return NextResponse.json({ message: 'attemptId dan questionId wajib diisi' }, { status: 400 });
        }

        const attemptPlaceholders = attemptIds.map(() => '?').join(',');
        const questionPlaceholders = questionIds.map(() => '?').join(',');

        const [attemptRows, questionRows, answerRows] = await Promise.all([
            query({
                query: `SELECT id, exam_id FROM rhs_exam_attempts WHERE id IN (${attemptPlaceholders})`,
                values: attemptIds,
            }),
            query({
                query: `SELECT id, question_type, points FROM rhs_exam_questions
                        WHERE exam_id = ? AND id IN (${questionPlaceholders})`,
                values: [examId, ...questionIds],
            }),
            query({
                query: `SELECT attempt_id, question_id FROM rhs_student_answer
                        WHERE exam_id = ? AND attempt_id IN (${attemptPlaceholders})
                          AND question_id IN (${questionPlaceholders})`,
                values: [examId, ...attemptIds, ...questionIds],
            }),
        ]);

        const attemptMap = new Map(attemptRows.map(row => [Number(row.id), row]));
        const questionMap = new Map(questionRows.map(row => [Number(row.id), row]));
        const answerSet = new Set(answerRows.map(row => `${row.attempt_id}:${row.question_id}`));

        const operations = [];
        for (const item of normalizedUpdates) {
            if (!item.attemptId || !item.questionId) {
                return NextResponse.json({ message: 'attemptId dan questionId wajib diisi' }, { status: 400 });
            }
            const attempt = attemptMap.get(item.attemptId);
            if (!attempt || Number(attempt.exam_id) !== examId) {
                return NextResponse.json({ message: 'Attempt tidak ditemukan pada ujian ini' }, { status: 404 });
            }
            const question = questionMap.get(item.questionId);
            if (!question || question.question_type !== 'essay') {
                return NextResponse.json({ message: 'Soal esai tidak ditemukan pada ujian ini' }, { status: 404 });
            }
            if (!answerSet.has(`${item.attemptId}:${item.questionId}`)) {
                return NextResponse.json({ message: 'Jawaban siswa tidak ditemukan' }, { status: 404 });
            }

            const clearing = item.rawScore === null || item.rawScore === undefined || item.rawScore === '';
            let score = null;
            if (!clearing) {
                const numeric = Number(item.rawScore);
                const maxPoints = Number(question.points) || 0;
                if (!Number.isFinite(numeric) || numeric < 0 || numeric > maxPoints) {
                    return NextResponse.json(
                        { message: `Nilai harus antara 0 dan ${maxPoints}` },
                        { status: 400 }
                    );
                }
                score = normalizeScore(numeric, maxPoints);
            }

            operations.push({
                attemptId: item.attemptId,
                questionId: item.questionId,
                score,
                note: clearing ? null : (item.note || null),
                clearing,
            });
        }

        for (const op of operations) {
            if (op.clearing) {
                await query({
                    query: `UPDATE rhs_student_answer
                            SET manual_score = NULL, graded_by = NULL, graded_at = NULL,
                                grading_note = NULL
                            WHERE attempt_id = ? AND question_id = ?`,
                    values: [op.attemptId, op.questionId],
                });
            } else {
                await query({
                    query: `UPDATE rhs_student_answer
                            SET manual_score = ?, score_earned = ?, is_correct = ?,
                                graded_by = ?, graded_at = NOW(), grading_note = ?
                            WHERE attempt_id = ? AND question_id = ?`,
                    values: [
                        op.score,
                        op.score,
                        op.score > 0,
                        session.user.id,
                        op.note,
                        op.attemptId,
                        op.questionId,
                    ],
                });
            }
        }

        const affectedAttempts = [...new Set(operations.map(op => op.attemptId))];
        const attemptScores = [];
        for (const attemptId of affectedAttempts) {
            const result = await recomputeAttemptScore(attemptId);
            attemptScores.push({
                attemptId,
                score: result?.score ?? null,
                earnedPoints: result?.earnedPoints ?? null,
                maxPoints: result?.maxPoints ?? null,
            });
        }

        logFromRequest(request, session, 'ESSAY_BATCH_GRADE', 'info', {
            examId,
            saved: operations.length,
            attempts: affectedAttempts.length,
        });

        const stats = await loadEssayStats(examId);

        return NextResponse.json({
            message: operations.length === 1 ? 'Nilai esai disimpan' : `${operations.length} nilai esai disimpan`,
            saved: operations.length,
            stats,
            attemptScores,
        });
    } catch (error) {
        console.error('Essay grading POST error:', error);
        return NextResponse.json({ message: 'Gagal menyimpan nilai esai', error: error.message }, { status: 500 });
    }
}
