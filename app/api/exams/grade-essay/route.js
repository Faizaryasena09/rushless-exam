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

/**
 * Simpan koreksi manual nilai esai.
 * Body: { attemptId, questionId, score }.
 * Kirim score null / '' untuk menghapus nilai manual dan kembali ke penilaian
 * otomatis (mis. esai berbasis kata kunci).
 */
export async function POST(request) {
    const session = await getSession();
    if (!session.user || !['admin', 'teacher'].includes(session.user.roleName) || !await validateUserSession(session)) {
        return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
    }

    const licenseBlock = await assertActiveLicense();
    if (licenseBlock) return licenseBlock;

    try {
        await ensureManualGradingSchema();

        const body = await request.json();
        const attemptId = parseId(body.attemptId);
        const questionId = parseId(body.questionId);
        if (!attemptId || !questionId) {
            return NextResponse.json({ message: 'attemptId dan questionId wajib diisi' }, { status: 400 });
        }

        const attemptRows = await query({
            query: 'SELECT id, user_id, exam_id FROM rhs_exam_attempts WHERE id = ?',
            values: [attemptId],
        });
        if (attemptRows.length === 0) {
            return NextResponse.json({ message: 'Attempt tidak ditemukan' }, { status: 404 });
        }
        const attempt = attemptRows[0];

        if (session.user.roleName === 'teacher' && !await teacherOwnsExam(session.user.id, attempt.exam_id)) {
            return NextResponse.json({ message: 'Forbidden: ujian bukan milik Anda' }, { status: 403 });
        }

        const questionRows = await query({
            query: 'SELECT id, question_type, points FROM rhs_exam_questions WHERE id = ? AND exam_id = ?',
            values: [questionId, attempt.exam_id],
        });
        if (questionRows.length === 0) {
            return NextResponse.json({ message: 'Soal tidak ditemukan pada ujian ini' }, { status: 404 });
        }
        const question = questionRows[0];
        if (question.question_type !== 'essay') {
            return NextResponse.json({ message: 'Koreksi manual hanya untuk tipe esai' }, { status: 400 });
        }

        const answerRows = await query({
            query: 'SELECT id, grading_note FROM rhs_student_answer WHERE attempt_id = ? AND question_id = ?',
            values: [attemptId, questionId],
        });
        if (answerRows.length === 0) {
            return NextResponse.json({ message: 'Siswa tidak memiliki jawaban untuk soal ini' }, { status: 404 });
        }

        const maxPoints = Number(question.points) || 0;
        const rawScore = body.score;
        const clearing = rawScore === null || rawScore === undefined || rawScore === '';
        const hasNotePayload = typeof body.note === 'string';
        const note = hasNotePayload
            ? body.note.trim().slice(0, 1000)
            : (answerRows[0].grading_note || '');

        if (clearing) {
            await query({
                query: `UPDATE rhs_student_answer
                        SET manual_score = NULL, graded_by = NULL, graded_at = NULL,
                            grading_note = NULL
                        WHERE attempt_id = ? AND question_id = ?`,
                values: [attemptId, questionId],
            });
        } else {
            const numericScore = Number(rawScore);
            if (!Number.isFinite(numericScore)) {
                return NextResponse.json({ message: 'Nilai tidak valid' }, { status: 400 });
            }
            const finalScore = Math.round(Math.max(0, Math.min(numericScore, maxPoints)) * 100) / 100;

            await query({
                query: `UPDATE rhs_student_answer
                        SET manual_score = ?, score_earned = ?, is_correct = ?,
                            graded_by = ?, graded_at = NOW(), grading_note = ?
                        WHERE attempt_id = ? AND question_id = ?`,
                values: [finalScore, finalScore, finalScore > 0, session.user.id, note || null, attemptId, questionId],
            });
        }

        // Hitung ulang total attempt memakai jawaban tersimpan + nilai manual.
        const result = await recomputeAttemptScore(attemptId);

        logFromRequest(request, session, 'ESSAY_MANUAL_GRADE', 'info', {
            attemptId,
            questionId,
            score: clearing ? null : body.score,
        });

        return NextResponse.json({
            message: clearing ? 'Nilai manual dihapus' : 'Nilai esai disimpan',
            score: result?.score ?? null,
            earnedPoints: result?.earnedPoints ?? null,
            maxPoints: result?.maxPoints ?? null,
        });
    } catch (error) {
        console.error('Grade essay error:', error);
        return NextResponse.json({ message: 'Gagal menyimpan nilai esai', error: error.message }, { status: 500 });
    }
}
