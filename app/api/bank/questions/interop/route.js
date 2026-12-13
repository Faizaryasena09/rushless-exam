import { NextResponse } from 'next/server';
import { getIronSession } from 'iron-session';
import { cookies } from 'next/headers';
import { sessionOptions } from '@/app/lib/session';
import { query, ensureBankSchema } from '@/app/lib/db';
import { validateUserSession } from '@/app/lib/auth';
import { assertActiveLicense } from '@/app/lib/license-guard';
import { getAccessibleFolderIds, getFolderAccess } from '@/app/lib/bank-access';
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
    return String(value || 'Bank_Soal')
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

async function getAllChildFolderIds(folderId) {
    const result = [Number(folderId)];
    const children = await query({
        query: 'SELECT id FROM rhs_question_bank_folders WHERE parent_id = ?',
        values: [folderId],
    });
    for (const child of children) {
        const descendants = await getAllChildFolderIds(child.id);
        result.push(...descendants);
    }
    return result;
}

export async function GET(request) {
    const session = await getSession();
    if (!session.user || !await validateUserSession(session) || session.user.roleName === 'student') {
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

    const schemaReady = await ensureBankSchema();
    if (!schemaReady) {
        return NextResponse.json({ message: 'Skema Bank Soal belum siap.' }, { status: 500 });
    }

    try {
        const scope = searchParams.get('scope') || 'selected';
        const folderId = searchParams.get('folder_id');
        const questionIdsParam = searchParams.get('question_ids');
        const isTeacher = session.user.roleName === 'teacher';
        const accessibleFolderIds = isTeacher ? await getAccessibleFolderIds(session.user) : null;

        let sql = 'SELECT * FROM rhs_question_bank';
        const values = [];
        const conditions = [];

        if (isTeacher) {
            if (accessibleFolderIds && accessibleFolderIds.length > 0) {
                const placeholders = accessibleFolderIds.map(() => '?').join(',');
                conditions.push(`(folder_id IN (${placeholders}) OR created_by = ?)`);
                values.push(...accessibleFolderIds, session.user.id);
            } else {
                conditions.push('created_by = ?');
                values.push(session.user.id);
            }
        }

        let exportTitle = 'Bank_Soal';
        if (scope === 'selected' && questionIdsParam) {
            const ids = questionIdsParam.split(',').map(value => value.trim()).filter(Boolean);
            if (ids.length > 0) {
                conditions.push(`id IN (${ids.map(() => '?').join(',')})`);
                values.push(...ids);
                exportTitle = 'Soal_Terpilih';
            }
        } else if (scope === 'folder' && folderId) {
            const folderAccess = await getFolderAccess(folderId, session.user);
            if (!folderAccess || !folderAccess.canView) {
                return NextResponse.json({ message: 'Forbidden: folder tidak dapat diekspor.' }, { status: 403 });
            }
            let folderIds = await getAllChildFolderIds(folderId);
            if (accessibleFolderIds) {
                const allowed = new Set(accessibleFolderIds.map(Number));
                folderIds = folderIds.filter(id => allowed.has(Number(id)));
            }
            if (folderIds.length === 0) {
                return NextResponse.json({ message: 'Tidak ada folder yang dapat diekspor.' }, { status: 403 });
            }
            conditions.push(`folder_id IN (${folderIds.map(() => '?').join(',')})`);
            values.push(...folderIds);
            exportTitle = `Folder_${folderId}`;
        }

        if (conditions.length > 0) sql += ` WHERE ${conditions.join(' AND ')}`;
        sql += ' ORDER BY created_at DESC';

        const questions = await query({ query: sql, values });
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

        const filename = `${safeFilename(exportTitle)}_${format}.${formatMeta.extension}`;
        return fileResponse(result.content, filename, formatMeta.mime);
    } catch (error) {
        console.error('Bank question interop export error:', error);
        return NextResponse.json({ message: 'Gagal mengekspor Bank Soal', error: error.message }, { status: 500 });
    }
}

export async function POST(request) {
    const session = await getSession();
    if (!session.user || !await validateUserSession(session) || session.user.roleName === 'student') {
        return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
    }

    const licenseBlock = await assertActiveLicense();
    if (licenseBlock) return licenseBlock;

    const schemaReady = await ensureBankSchema();
    if (!schemaReady) {
        return NextResponse.json({ message: 'Skema Bank Soal belum siap.' }, { status: 500 });
    }

    try {
        const body = await request.json();
        const folderId = parseId(body.folderId);
        const format = body.format;
        const formatMeta = getInteropFormat(format);
        if (!folderId) {
            return NextResponse.json({ message: 'Folder tidak valid' }, { status: 400 });
        }
        if (!formatMeta) {
            return NextResponse.json({ message: 'Format tidak dikenal' }, { status: 400 });
        }

        const access = await getFolderAccess(folderId, session.user);
        if (!access || !access.canWrite) {
            return NextResponse.json({ message: 'Forbidden: folder tidak dapat ditambahi soal.' }, { status: 403 });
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

        const placeholders = parsed.questions.map(() => '(?,?,?,?,?,?,?,?,?,?)').join(',');
        const values = parsed.questions.flatMap(question => [
            folderId,
            question.questionText,
            JSON.stringify(question.options || {}),
            null,
            question.correctOption || '',
            question.questionType || 'multiple_choice',
            Number(question.points) || 1,
            question.scoringStrategy || 'standard',
            question.scoringMetadata ? JSON.stringify(question.scoringMetadata) : null,
            session.user.id,
        ]);

        await query({
            query: `INSERT INTO rhs_question_bank
                    (folder_id, question_text, options, matrix_items, correct_option, question_type, points, scoring_strategy, scoring_metadata, created_by)
                    VALUES ${placeholders}`,
            values,
        });

        logFromRequest(request, session, 'BANK_QUESTION_INTEROP_IMPORT', 'info', {
            folderId,
            format,
            imported: parsed.questions.length,
            warnings: parsed.warnings?.length || 0,
        });

        return NextResponse.json({
            message: `${parsed.questions.length} soal berhasil diimpor ke Bank Soal`,
            importedCount: parsed.questions.length,
            types: summarizeQuestionTypes(parsed.questions),
            warnings: parsed.warnings || [],
        });
    } catch (error) {
        console.error('Bank question interop import error:', error);
        return NextResponse.json({ message: 'Gagal mengimpor soal ke Bank Soal', error: error.message }, { status: 500 });
    }
}
