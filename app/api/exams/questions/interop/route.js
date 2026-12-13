import { NextResponse } from 'next/server';
import { getIronSession } from 'iron-session';
import { cookies } from 'next/headers';
import { sessionOptions } from '@/app/lib/session';
import { query } from '@/app/lib/db';
import { validateUserSession } from '@/app/lib/auth';
import { assertActiveLicense } from '@/app/lib/license-guard';
import { teacherOwnsExam } from '@/app/lib/exam-access';
import { distributeExamPoints, invalidateExamCache, recalculateExamScores } from '@/app/lib/exams';
import {
    exportQuestionContent,
    getInteropFormat,
    getInteropTemplate,
    importQuestionContent,
    summarizeQuestionTypes,
} from '@/app/lib/question-interop';
import { logFromRequest } from '@/app/lib/logger';

async function getSession() {
    const cookieStore = await cookies();
    return await getIronSession(cookieStore, sessionOptions);
}

function parseId(value) {
    const id = Number.parseInt(value, 10);
    return Number.isInteger(id) && id > 0 ? id : null;
}

function safeFilename(value) {
    return String(value || 'Soal')
        .replace(/[\\/:*?"<>|]+/g, '_')
        .replace(/\s+/g, '_')
        .slice(0, 90);
}

function fileResponse(content, filename, mime) {
    return new NextResponse(content, {
        headers: {
            'Content-Type': mime,
            'Content-Disposition': `attachment; filename="${filename}"`,
            'Cache-Control': 'no-store',
        },
    });
}

async function authorize(session, examId) {
    if (!session.user || !['admin', 'teacher'].includes(session.user.roleName) || !await validateUserSession(session)) {
        return { status: 401, message: 'Unauthorized' };
    }
    if (session.user.roleName === 'teacher' && !await teacherOwnsExam(session.user.id, examId)) {
        return { status: 403, message: 'Forbidden: ujian bukan milik Anda' };
    }
    return null;
}

export async function GET(request) {
    const session = await getSession();
    if (!session.user || !['admin', 'teacher'].includes(session.user.roleName) || !await validateUserSession(session)) {
        return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
    }

    const licenseBlock = await assertActiveLicense();
    if (licenseBlock) return licenseBlock;

    const { searchParams } = new URL(request.url);
    const format = searchParams.get('format');
    const formatMeta = getInteropFormat(format);
    if (!formatMeta) {
        return NextResponse.json({ message: 'Format tidak dikenal' }, { status: 400 });
    }

    if (searchParams.get('template') === '1') {
        return fileResponse(
            getInteropTemplate(format),
            `Template_${format}.${formatMeta.extension}`,
            formatMeta.mime
        );
    }

    const examId = parseId(searchParams.get('exam_id') || searchParams.get('examId'));
    if (!examId) {
        return NextResponse.json({ message: 'Exam ID tidak valid' }, { status: 400 });
    }

    const authError = await authorize(session, examId);
    if (authError) return NextResponse.json({ message: authError.message }, { status: authError.status });

    try {
        const examRows = await query({
            query: 'SELECT exam_name FROM rhs_exams WHERE id = ?',
            values: [examId],
        });
        if (examRows.length === 0) {
            return NextResponse.json({ message: 'Ujian tidak ditemukan' }, { status: 404 });
        }

        const questions = await query({
            query: `
                SELECT id, question_text, options, matrix_items, correct_option,
                       question_type, points, scoring_strategy, scoring_metadata
                FROM rhs_exam_questions
                WHERE exam_id = ?
                ORDER BY sort_order ASC, id ASC
            `,
            values: [examId],
        });
        if (questions.length === 0) {
            return NextResponse.json({ message: 'Tidak ada soal untuk diekspor' }, { status: 404 });
        }

        const result = exportQuestionContent(format, questions);
        if (!result.content) {
            return NextResponse.json({
                message: result.warnings?.join(' ') || 'Tidak ada soal yang kompatibel dengan format ini',
                warnings: result.warnings || [],
            }, { status: 400 });
        }

        const filename = `${safeFilename(examRows[0].exam_name)}_${format}.${formatMeta.extension}`;
        return fileResponse(result.content, filename, formatMeta.mime);
    } catch (error) {
        console.error('Exam question interop export error:', error);
        return NextResponse.json({ message: 'Gagal mengekspor soal', error: error.message }, { status: 500 });
    }
}

export async function POST(request) {
    const session = await getSession();
    if (!session.user || !['admin', 'teacher'].includes(session.user.roleName) || !await validateUserSession(session)) {
        return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
    }

    const licenseBlock = await assertActiveLicense();
    if (licenseBlock) return licenseBlock;

    try {
        const body = await request.json();
        const examId = parseId(body.examId);
        const format = body.format;
        const formatMeta = getInteropFormat(format);
        if (!examId) {
            return NextResponse.json({ message: 'Exam ID tidak valid' }, { status: 400 });
        }
        if (!formatMeta) {
            return NextResponse.json({ message: 'Format tidak dikenal' }, { status: 400 });
        }

        const authError = await authorize(session, examId);
        if (authError) return NextResponse.json({ message: authError.message }, { status: authError.status });

        const examRows = await query({
            query: 'SELECT id FROM rhs_exams WHERE id = ?',
            values: [examId],
        });
        if (examRows.length === 0) {
            return NextResponse.json({ message: 'Ujian tidak ditemukan' }, { status: 404 });
        }

        const content = String(body.content ?? '');
        if (!content.trim()) {
            return NextResponse.json({ message: 'Isi file kosong' }, { status: 400 });
        }
        if (Buffer.byteLength(content, 'utf8') > 8 * 1024 * 1024) {
            return NextResponse.json({ message: 'Ukuran file maksimal 8 MB' }, { status: 400 });
        }

        const parsed = importQuestionContent(format, content);
        if (!parsed.questions || parsed.questions.length === 0) {
            return NextResponse.json({
                message: parsed.warnings?.[0] || 'Tidak ada soal valid yang bisa diimpor',
                warnings: parsed.warnings || [],
            }, { status: 400 });
        }

        const placeholders = parsed.questions.map(() => '(?,?,?,?,?,?,?,?,?)').join(',');
        const values = parsed.questions.flatMap(question => [
            examId,
            question.questionText,
            JSON.stringify(question.options || {}),
            null,
            question.correctOption || '',
            question.questionType || 'multiple_choice',
            Number(question.points) || 1,
            question.scoringStrategy || 'standard',
            question.scoringMetadata ? JSON.stringify(question.scoringMetadata) : null,
        ]);

        await query({
            query: `INSERT INTO rhs_exam_questions
                    (exam_id, question_text, options, matrix_items, correct_option, question_type, points, scoring_strategy, scoring_metadata)
                    VALUES ${placeholders}`,
            values,
        });

        await invalidateExamCache(examId);
        const examSettings = await query({
            query: 'SELECT auto_distribute FROM rhs_exams WHERE id = ?',
            values: [examId],
        });
        if (examSettings[0]?.auto_distribute) {
            await distributeExamPoints(examId);
        }
        await recalculateExamScores(examId);
        await invalidateExamCache(examId);

        logFromRequest(request, session, 'QUESTION_INTEROP_IMPORT', 'info', {
            examId,
            format,
            imported: parsed.questions.length,
            warnings: parsed.warnings?.length || 0,
        });

        return NextResponse.json({
            message: `${parsed.questions.length} soal berhasil diimpor`,
            importedCount: parsed.questions.length,
            types: summarizeQuestionTypes(parsed.questions),
            warnings: parsed.warnings || [],
        });
    } catch (error) {
        console.error('Exam question interop import error:', error);
        return NextResponse.json({ message: 'Gagal mengimpor soal', error: error.message }, { status: 500 });
    }
}
