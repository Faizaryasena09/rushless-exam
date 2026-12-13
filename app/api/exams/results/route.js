import { NextResponse } from 'next/server';
import { getIronSession } from 'iron-session';
import { cookies } from 'next/headers';
import { sessionOptions } from '@/app/lib/session';
import { query } from '@/app/lib/db';
import { assertActiveLicense } from '@/app/lib/license-guard';

async function getSession() {
    const cookieStore = await cookies();
    return await getIronSession(cookieStore, sessionOptions);
}

export async function GET(request) {
    const session = await getSession();
    if (!session.user || session.user.roleName === 'student') {
        return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
    }

    const licenseBlock = await assertActiveLicense();
    if (licenseBlock) return licenseBlock;

    const { searchParams } = new URL(request.url);
    const examId = searchParams.get('exam_id');

    if (!examId) {
        return NextResponse.json({ message: 'Exam ID is required' }, { status: 400 });
    }

    try {
        // Query 1: Get Exam Details
        const examDetails = await query({
            query: 'SELECT exam_name, scoring_mode FROM rhs_exams WHERE id = ?',
            values: [examId]
        });

        if (examDetails.length === 0) {
            return NextResponse.json({ message: 'Exam not found' }, { status: 404 });
        }

        const examClasses = await query({
            query: `
                SELECT c.id, c.class_name
                FROM rhs_exam_classes ec
                INNER JOIN rhs_classes c ON c.id = ec.class_id
                WHERE ec.exam_id = ?
                ORDER BY c.class_name ASC
            `,
            values: [examId]
        });
        const registeredClassIds = examClasses.map((row) => Number(row.id)).filter((id) => Number.isInteger(id) && id > 0);
        const registeredClassNames = examClasses.map((row) => row.class_name);

        // Query 2: Get all questions for the exam to get total count
        const allQuestions = await query({
            query: 'SELECT id FROM rhs_exam_questions WHERE exam_id = ?',
            values: [examId]
        });
        const totalQuestions = allQuestions.length;

        // Ujian tanpa kelas terdaftar tidak boleh menarik seluruh siswa sekolah.
        if (registeredClassIds.length === 0) {
            return NextResponse.json({
                examName: examDetails[0].exam_name,
                scoringMode: examDetails[0].scoring_mode || 'percentage',
                totalQuestions,
                classes: [],
                results: [],
            });
        }

        // Query 3: Get answer counts per attempt.
        // Dihitung dari score_earned, bukan is_correct 0/1, supaya nilai parsial
        // (PGK/matching/matrix) dan bobot poin kustom tetap terwakili akurat.
        const answerCountsByAttempt = await query({
            query: `
                SELECT 
                    sa.attempt_id,
                    COUNT(sa.id) as answeredCount,
                    COALESCE(SUM(sa.score_earned), 0) as earnedPoints,
                    SUM(CASE WHEN q.id IS NOT NULL AND sa.score_earned >= q.points THEN 1 ELSE 0 END) as correctCount,
                    SUM(CASE WHEN q.id IS NOT NULL AND sa.score_earned > 0 AND sa.score_earned < q.points THEN 1 ELSE 0 END) as partialCount
                FROM rhs_student_answer sa
                LEFT JOIN rhs_exam_questions q ON q.id = sa.question_id
                WHERE sa.exam_id = ?
                GROUP BY sa.attempt_id
            `,
            values: [examId]
        });
        const countsMap = answerCountsByAttempt.reduce((acc, row) => {
            const answeredCount = Number(row.answeredCount) || 0;
            const correctCount = Number(row.correctCount) || 0;
            const partialCount = Number(row.partialCount) || 0;
            acc[row.attempt_id] = {
                correctCount,
                partialCount,
                earnedPoints: Number(row.earnedPoints) || 0,
                answeredCount,
                incorrectCount: Math.max(0, answeredCount - correctCount - partialCount),
                notAnsweredCount: Math.max(0, totalQuestions - answeredCount)
            };
            return acc;
        }, {});

        // Query 4: Get all completed attempts for this exam, with user info, ordered by best score first
        const allAttempts = await query({
            query: `
                SELECT 
                    a.id as attemptId, 
                    a.user_id as studentId, 
                    a.score, 
                    a.start_time, 
                    a.end_time,
                    u.username,
                    u.name,
                    c.class_name as className
                FROM rhs_exam_attempts a
                JOIN rhs_users u ON a.user_id = u.id
                LEFT JOIN rhs_classes c ON u.class_id = c.id
                WHERE a.exam_id = ? AND a.status = 'completed'
                ORDER BY a.user_id, a.score DESC
            `,
            values: [examId]
        });

        // Process attempts to get best score and all attempts per student
        const resultsByStudent = allAttempts.reduce((acc, attempt) => {
            const attemptCounts = countsMap[attempt.attemptId] || { correctCount: 0, incorrectCount: 0, notAnsweredCount: totalQuestions };
            const attemptWithCounts = {
                attemptId: attempt.attemptId,
                score: attempt.score,
                startTime: attempt.start_time,
                endTime: attempt.end_time,
                ...attemptCounts
            };

            if (!acc[attempt.studentId]) {
                // First time seeing this student, this is their best attempt due to ORDER BY
                acc[attempt.studentId] = {
                    studentId: attempt.studentId,
                    studentName: attempt.name || attempt.username,
                    username: attempt.username,
                    className: attempt.className || 'No Class',
                    status: 'Completed',
                    bestScore: attempt.score,
                    // We also include counts for the best attempt at the top level for the main table display
                    correctCount: attemptCounts.correctCount,
                    partialCount: attemptCounts.partialCount || 0,
                    incorrectCount: attemptCounts.incorrectCount,
                    notAnsweredCount: attemptCounts.notAnsweredCount,
                    attempts: [attemptWithCounts]
                };
            } else {
                // Student already in map, just add the attempt
                acc[attempt.studentId].attempts.push(attemptWithCounts);
            }
            return acc;
        }, {});

        // Query 5: Siswa hanya dari kelas terdaftar pada ujian, ditambah siswa
        // yang sudah punya attempt di ujian ini agar riwayat nilainya tidak
        // hilang jika kelasnya berubah setelah ujian.
        const classPlaceholders = registeredClassIds.map(() => '?').join(', ');
        const allStudents = await query({
            query: `
                SELECT u.id, u.username, u.name, c.class_name 
                FROM rhs_users u 
                LEFT JOIN rhs_classes c ON u.class_id = c.id 
                WHERE u.role = 'student'
                  AND (
                    u.class_id IN (${classPlaceholders})
                    OR EXISTS (
                        SELECT 1 FROM rhs_exam_attempts ea
                        WHERE ea.user_id = u.id AND ea.exam_id = ?
                    )
                  )
                ORDER BY c.class_name, u.name, u.username ASC
            `,
            values: [...registeredClassIds, examId],
        });

        allStudents.forEach(student => {
            if (!resultsByStudent[student.id]) {
                resultsByStudent[student.id] = {
                    studentId: student.id,
                    studentName: student.name || student.username,
                    username: student.username,
                    className: student.class_name || 'No Class',
                    status: 'Not Taken',
                    bestScore: 0,
                    correctCount: 0,
                    partialCount: 0,
                    incorrectCount: 0,
                    notAnsweredCount: totalQuestions,
                    attempts: []
                };
            }
        });

        const detailedResults = Object.values(resultsByStudent);

        const responsePayload = {
            examName: examDetails[0].exam_name,
            scoringMode: examDetails[0].scoring_mode || 'percentage',
            totalQuestions: totalQuestions,
            classes: registeredClassNames,
            results: detailedResults,
        };

        return NextResponse.json(responsePayload);

    } catch (error) {
        console.error('Failed to get exam results:', error);
        return NextResponse.json({ message: 'Failed to retrieve exam results', error: error.message }, { status: 500 });
    }
}

