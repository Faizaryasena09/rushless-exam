import { NextResponse } from 'next/server';
import { getIronSession } from 'iron-session';
import { cookies } from 'next/headers';
import { sessionOptions } from '@/app/lib/session';
import { query } from '@/app/lib/db';
import { ensureArchiveTable, getArchiveStats, ARCHIVE_SOURCES } from '@/app/lib/temp-archive';
import { ensureDeletedExamArchiveTable, restoreDeletedExam } from '@/app/lib/exam-archive';
import { purgeExpiredTempAnswers, TEMP_RETENTION_DAYS } from '@/app/lib/temp-purge';
import { logFromRequest } from '@/app/lib/logger';
import {
    previewRestore, restoreArchivedAnswers, restoreExamArchivedAnswers, undoRestore,
    getRestoreHistory, RESTORE_MODES, recalculateAttemptScore
} from '@/app/lib/answer-restore';

export const dynamic = 'force-dynamic';

/**
 * Escape nilai untuk CSV (buka di Excel/InWords)
 */
function csvCell(value) {
    if (value === null || value === undefined) return '';
    let s = String(value);
    // Cegah formula injection saat dibuka di Excel
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    if (s.includes('"') || s.includes('\n') || s.includes(',')) {
        s = '"' + s.replace(/"/g, '""') + '"';
    }
    return s;
}

const SOURCE_LABELS = {
    submit: 'Submit Manual',
    auto_submit: 'Auto Submit',
    reset_exam: 'Reset Ujian',
    delete_attempt: 'Hapus Attempt',
    safeguard: 'Safeguard'
};

async function getAdminSession() {
    const cookieStore = await cookies();
    const session = await getIronSession(cookieStore, sessionOptions);
    if (!session.user || session.user.roleName !== 'admin') return null;
    return session;
}

/**
 * GET
 *  - default        : daftar arsip dikelompokkan per attempt (ber paging + filter)
 *  - ?attempt_id=.. : rincian jawaban pada satu attempt
 *  - ?meta=1        : statistik arsip (total, tertua, terbaru)
 */
export async function GET(request) {
    const session = await getAdminSession();
    if (!session) return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });

    try {
        await ensureArchiveTable();
        const { searchParams } = new URL(request.url);

        // --- Export CSV (cadangan di luar aplikasi) ---
        if (searchParams.get('export') === 'csv') {
            const csvAttemptId = searchParams.get('attempt_id');
            const csvExamId = searchParams.get('exam_id');
            const csvSearch = (searchParams.get('search') || '').trim();
            const conditions = [];
            const csvValues = [];

            if (csvAttemptId) {
                conditions.push('a.attempt_id = ?');
                csvValues.push(csvAttemptId);
            }
            if (csvExamId) {
                conditions.push('a.exam_id = ?');
                csvValues.push(csvExamId);
            }
            if (csvSearch) {
                conditions.push('(a.student_name LIKE ? OR a.username LIKE ? OR a.exam_name LIKE ?)');
                const w = `%${csvSearch}%`;
                csvValues.push(w, w, w);
            }
            const csvWhere = conditions.length ? 'WHERE ' + conditions.join(' AND ') : '';

            const rows = await query({
                query: `
                    SELECT a.attempt_id, a.username, a.student_name, a.class_name, a.exam_name,
                           a.question_id, a.selected_option, a.answer_source,
                           a.created_at, a.archived_at,
                           q.question_text,
                           sa.selected_option AS final_answer,
                           sa.is_correct, sa.score_earned,
                           at.status AS attempt_status, at.score AS attempt_score
                    FROM rhs_temporary_answer_archive a
                    LEFT JOIN rhs_exam_questions q ON q.id = a.question_id
                    LEFT JOIN rhs_student_answer sa
                           ON sa.attempt_id = a.attempt_id AND sa.question_id = a.question_id
                    LEFT JOIN rhs_exam_attempts at ON at.id = a.attempt_id
                    ${csvWhere}
                    ORDER BY a.archived_at DESC, a.attempt_id DESC, a.question_id ASC
                    LIMIT 20000
                `,
                values: csvValues
            });

            const header = [
                'attempt_id', 'username', 'student_name', 'class_name', 'exam_name',
                'question_id', 'question_text', 'archived_answer', 'answer_source',
                'final_answer', 'is_correct', 'score_earned',
                'attempt_status', 'attempt_score', 'created_at', 'archived_at'
            ];

            const lines = [header.join(',')];
            rows.forEach(r => {
                lines.push([
                    r.attempt_id, r.username, r.student_name, r.class_name, r.exam_name,
                    r.question_id, r.question_text, r.selected_option, r.answer_source,
                    r.final_answer, r.is_correct, r.score_earned,
                    r.attempt_status, r.attempt_score, r.created_at, r.archived_at
                ].map(csvCell).join(','));
            });

            // BOM agar Excel membaca UTF-8 dengan benar
            const csv = '\uFEFF' + lines.join('\r\n');
            const stamp = new Date().toISOString().slice(0, 10);

            logFromRequest(request, session, 'ARCHIVE_EXPORT_CSV', 'warn', {
                details: `Export ${rows.length} baris arsip`
            });

            return new NextResponse(csv, {
                status: 200,
                headers: {
                    'Content-Type': 'text/csv; charset=utf-8',
                    'Content-Disposition': `attachment; filename="arsip-jawaban-${csvAttemptId ? `attempt-${csvAttemptId}-` : csvExamId ? `ujian-${csvExamId}-` : ''}${stamp}.csv"`
                }
            });
        }

        // --- Rincian satu attempt ---
        const attemptId = searchParams.get('attempt_id');
        if (attemptId) {
            const detail = await query({
                query: `
                    SELECT a.id, a.question_id, a.selected_option, a.answer_source,
                           a.created_at, a.archived_at,
                           a.username, a.student_name, a.exam_name, a.class_name,
                           q.question_text,
                           sa.selected_option AS final_answer,
                           sa.is_correct, sa.score_earned
                    FROM rhs_temporary_answer_archive a
                    LEFT JOIN rhs_exam_questions q ON q.id = a.question_id
                    LEFT JOIN rhs_student_answer sa
                           ON sa.attempt_id = a.attempt_id AND sa.question_id = a.question_id
                    WHERE a.attempt_id = ?
                    ORDER BY a.question_id ASC
                `,
                values: [attemptId],
            });

            // Pratinjau pemulihan + riwayat undo (opsional)
            let preview = null;
            let history = [];
            if (searchParams.get('preview') === '1') {
                preview = await previewRestore(attemptId).catch(() => null);
                history = await getRestoreHistory(attemptId).catch(() => []);
            }

            return NextResponse.json({
                attemptId: Number(attemptId),
                answers: detail,
                preview,
                history
            });
        }

        // --- Statistik ---
        if (searchParams.get('meta') === '1') {
            const stats = await getArchiveStats();
            const sources = await query({
                query: `SELECT answer_source, COUNT(*) AS c
                        FROM rhs_temporary_answer_archive
                        GROUP BY answer_source`,
                values: [],
            });
            return NextResponse.json({
                stats,
                sources: sources.map(s => ({
                    value: s.answer_source,
                    label: SOURCE_LABELS[s.answer_source] || s.answer_source,
                    count: s.c
                })),
                retentionDays: TEMP_RETENTION_DAYS,
                validSources: ARCHIVE_SOURCES
            });
        }

        // --- Daftar attempt dalam satu ujian (saat grup ujian dibuka) ---
        const listExamId = searchParams.get('exam_id');
        if (listExamId && searchParams.get('list_attempts') === '1') {
            const search = (searchParams.get('search') || '').trim();
            const source = (searchParams.get('source') || '').trim();
            const from = (searchParams.get('from') || '').trim();
            const to = (searchParams.get('to') || '').trim();

            const conditions = ['a.exam_id = ?'];
            const values = [listExamId];

            if (search) {
                conditions.push('(a.student_name LIKE ? OR a.username LIKE ? OR a.exam_name LIKE ?)');
                const w = `%${search}%`;
                values.push(w, w, w);
            }
            if (source && ARCHIVE_SOURCES.includes(source)) {
                conditions.push('a.answer_source = ?');
                values.push(source);
            }
            if (from) {
                conditions.push('a.archived_at >= ?');
                values.push(from);
            }
            if (to) {
                conditions.push('a.archived_at <= ?');
                values.push(to + ' 23:59:59');
            }

            const attempts = await query({
                query: `
                    SELECT a.attempt_id, a.user_id, a.exam_id,
                           MAX(a.username) AS username,
                           MAX(a.student_name) AS student_name,
                           MAX(a.exam_name) AS exam_name,
                           MAX(a.class_name) AS class_name,
                           MAX(a.answer_source) AS answer_source,
                           COUNT(*) AS answer_count,
                           MAX(a.archived_at) AS archived_at,
                           at.id AS attempt_exists,
                           at.status AS attempt_status,
                           at.score AS attempt_score,
                           e.id AS exam_exists,
                           u.id AS user_exists,
                           (SELECT COUNT(*) FROM rhs_exam_attempts oa
                            WHERE oa.user_id = a.user_id AND oa.exam_id = a.exam_id AND oa.id != a.attempt_id) AS other_attempt_count
                    FROM rhs_temporary_answer_archive a
                    LEFT JOIN rhs_exam_attempts at ON at.id = a.attempt_id
                    LEFT JOIN rhs_exams e ON e.id = a.exam_id
                    LEFT JOIN rhs_users u ON u.id = a.user_id
                    WHERE ${conditions.join(' AND ')}
                    GROUP BY a.attempt_id, a.user_id, a.exam_id, at.id, at.status, at.score, e.id, u.id
                    ORDER BY archived_at DESC
                `,
                values,
            });

            return NextResponse.json({
                examId: Number(listExamId),
                attempts: attempts.map(g => ({
                    ...g,
                    answer_source_label: SOURCE_LABELS[g.answer_source] || g.answer_source,
                    exam_id: Number(g.exam_id),
                    user_id: Number(g.user_id),
                    attempt_id: Number(g.attempt_id),
                    attempt_exists: !!g.attempt_exists,
                    exam_exists: !!g.exam_exists,
                    user_exists: !!g.user_exists,
                    other_attempt_count: Number(g.other_attempt_count || 0),
                    attempt_score: g.attempt_score !== null && g.attempt_score !== undefined
                        ? Number(Number(g.attempt_score).toFixed(2))
                        : null
                }))
            });
        }

        // --- Daftar (dikelompokkan per ujian) ---
        await ensureDeletedExamArchiveTable();
        const page = Math.max(1, parseInt(searchParams.get('page') || '1'));
        const limit = Math.min(200, Math.max(10, parseInt(searchParams.get('limit') || '25')));
        const offset = (page - 1) * limit;
        const search = (searchParams.get('search') || '').trim();
        const source = (searchParams.get('source') || '').trim();
        const examIdFilter = (searchParams.get('exam_id') || '').trim();
        const from = (searchParams.get('from') || '').trim();
        const to = (searchParams.get('to') || '').trim();

        const conditions = [];
        const values = [];

        if (search) {
            conditions.push('(a.student_name LIKE ? OR a.username LIKE ? OR a.exam_name LIKE ?)');
            const w = `%${search}%`;
            values.push(w, w, w);
        }
        if (source && ARCHIVE_SOURCES.includes(source)) {
            conditions.push('a.answer_source = ?');
            values.push(source);
        }
        if (examIdFilter) {
            conditions.push('a.exam_id = ?');
            values.push(examIdFilter);
        }
        if (from) {
            conditions.push('a.archived_at >= ?');
            values.push(from);
        }
        if (to) {
            conditions.push('a.archived_at <= ?');
            values.push(to + ' 23:59:59');
        }

        const where = conditions.length ? 'WHERE ' + conditions.join(' AND ') : '';

        const examAnswerRows = await query({
            query: `
                SELECT a.exam_id,
                       MAX(a.exam_name) AS archived_exam_name,
                       COUNT(DISTINCT a.attempt_id) AS attempt_count,
                       COUNT(*) AS total_answers,
                       MAX(a.archived_at) AS latest_archived_at,
                       GROUP_CONCAT(DISTINCT a.answer_source) AS sources_csv,
                       e.id AS live_exam_id,
                       e.exam_name AS live_exam_name,
                       e.is_archived AS exam_is_archived,
                       s.name AS subject_name
                FROM rhs_temporary_answer_archive a
                LEFT JOIN rhs_exams e ON e.id = a.exam_id
                LEFT JOIN rhs_subjects s ON s.id = e.subject_id
                ${where}
                GROUP BY a.exam_id, e.id, e.exam_name, e.is_archived, s.name
            `,
            values,
        });

        // Snapshot ujian terhapus (yang belum dipulihkan)
        const delConditions = ['d.restored_exam_id IS NULL'];
        const delValues = [];
        if (search) {
            delConditions.push('(d.exam_name LIKE ? OR d.subject_name LIKE ?)');
            const w = `%${search}%`;
            delValues.push(w, w);
        }
        if (examIdFilter) {
            delConditions.push('d.original_exam_id = ?');
            delValues.push(examIdFilter);
        }
        if (from) {
            delConditions.push('d.deleted_at >= ?');
            delValues.push(from);
        }
        if (to) {
            delConditions.push('d.deleted_at <= ?');
            delValues.push(to + ' 23:59:59');
        }

        const deletedSnapshots = source
            ? []
            : await query({
                query: `
                    SELECT d.id, d.original_exam_id, d.exam_name, d.subject_name,
                           d.question_count, d.attempt_count, d.deleted_by, d.deleted_at,
                           e.id AS live_exam_id
                    FROM rhs_deleted_exams_archive d
                    LEFT JOIN rhs_exams e ON e.id = d.original_exam_id
                    WHERE ${delConditions.join(' AND ')}
                    ORDER BY d.id DESC
                `,
                values: delValues
            });

        // Ambil snapshot terbaru per original_exam_id untuk semua exam_id yang muncul
        const snapshotMap = new Map();
        for (const snap of deletedSnapshots) {
            const eid = Number(snap.original_exam_id);
            if (!snapshotMap.has(eid)) {
                snapshotMap.set(eid, snap);
            }
        }

        // Juga cek snapshot untuk exam_id yang punya arsip jawaban (meski filter source aktif)
        const answerExamIds = examAnswerRows.map(r => Number(r.exam_id));
        if (answerExamIds.length > 0 && source) {
            const extraSnaps = await query({
                query: `SELECT id, original_exam_id, exam_name, subject_name,
                               question_count, attempt_count, deleted_by, deleted_at
                        FROM rhs_deleted_exams_archive
                        WHERE restored_exam_id IS NULL AND original_exam_id IN (${answerExamIds.map(() => '?').join(',')})
                        ORDER BY id DESC`,
                values: answerExamIds
            });
            for (const snap of extraSnaps) {
                const eid = Number(snap.original_exam_id);
                if (!snapshotMap.has(eid)) snapshotMap.set(eid, snap);
            }
        }

        const mergedMap = new Map();
        for (const row of examAnswerRows) {
            const eid = Number(row.exam_id);
            const snap = snapshotMap.get(eid) || null;
            const sourceList = String(row.sources_csv || '')
                .split(',')
                .filter(Boolean)
                .map(v => ({ value: v, label: SOURCE_LABELS[v] || v }));

            mergedMap.set(eid, {
                exam_id: eid,
                exam_name: row.live_exam_name || snap?.exam_name || row.archived_exam_name || `Ujian #${eid}`,
                subject_name: row.subject_name || snap?.subject_name || null,
                exam_exists: !!row.live_exam_id,
                exam_is_archived: !!row.exam_is_archived,
                attempt_count: Number(row.attempt_count || 0),
                total_answers: Number(row.total_answers || 0),
                latest_archived_at: row.latest_archived_at,
                sources: sourceList,
                has_deleted_snapshot: !row.live_exam_id && !!snap,
                snapshot: snap ? {
                    archive_id: Number(snap.id),
                    question_count: Number(snap.question_count || 0),
                    attempt_count: Number(snap.attempt_count || 0),
                    deleted_by: snap.deleted_by,
                    deleted_at: snap.deleted_at
                } : null
            });
        }

        for (const [eid, snap] of snapshotMap.entries()) {
            if (!mergedMap.has(eid)) {
                mergedMap.set(eid, {
                    exam_id: eid,
                    exam_name: snap.exam_name || `Ujian #${eid}`,
                    subject_name: snap.subject_name || null,
                    exam_exists: !!snap.live_exam_id,
                    exam_is_archived: false,
                    attempt_count: 0,
                    total_answers: 0,
                    latest_archived_at: snap.deleted_at,
                    sources: [],
                    has_deleted_snapshot: !snap.live_exam_id,
                    snapshot: {
                        archive_id: Number(snap.id),
                        question_count: Number(snap.question_count || 0),
                        attempt_count: Number(snap.attempt_count || 0),
                        deleted_by: snap.deleted_by,
                        deleted_at: snap.deleted_at
                    }
                });
            }
        }

        const allExamGroups = Array.from(mergedMap.values()).sort((a, b) => {
            const ta = a.latest_archived_at ? new Date(a.latest_archived_at).getTime() : 0;
            const tb = b.latest_archived_at ? new Date(b.latest_archived_at).getTime() : 0;
            return tb - ta;
        });

        const totalExams = allExamGroups.length;
        const pagedExamGroups = allExamGroups.slice(offset, offset + limit);

        const stats = await getArchiveStats();
        const deletedExamCountRow = await query({
            query: `SELECT COUNT(DISTINCT original_exam_id) AS c
                    FROM rhs_deleted_exams_archive
                    WHERE restored_exam_id IS NULL`,
            values: []
        });

        return NextResponse.json({
            examGroups: pagedExamGroups,
            total: totalExams,
            page,
            limit,
            totalPages: Math.max(1, Math.ceil(totalExams / limit)),
            stats: {
                ...stats,
                deletedExams: Number(deletedExamCountRow[0]?.c || 0)
            },
            retentionDays: TEMP_RETENTION_DAYS,
            sources: ARCHIVE_SOURCES.map(s => ({ value: s, label: SOURCE_LABELS[s] || s }))
        });
    } catch (error) {
        console.error('[ArchiveAnswers] GET error:', error);
        return NextResponse.json({ message: 'Gagal memuat arsip jawaban', error: error.message }, { status: 500 });
    }
}

/**
 * POST
 *  { action: 'purge' }                                  -> bersihkan arsip yang lewat retensi
 *  { action: 'purge', dryRun: true }                    -> hanya hitung berapa yang akan dihapus
 *  { action: 'restore', attemptId, mode }               -> pulihkan jawaban dari arsip
 *  { action: 'undo', attemptId }                        -> batalkan pemulihan terakhir
 *  { action: 'recalculate', attemptId }                 -> hitung ulang skor saja
 */
export async function POST(request) {
    const session = await getAdminSession();
    if (!session) return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });

    try {
        const body = await request.json();
        const { action, dryRun } = body;

        if (action === 'purge') {
            const result = await purgeExpiredTempAnswers(TEMP_RETENTION_DAYS, !!dryRun);
            const stats = await getArchiveStats();

            return NextResponse.json({
                message: dryRun
                    ? `${result.wouldDelete} baris akan dihapus (retensi ${result.retentionDays} hari)`
                    : `${result.deleted} baris arsip dihapus. Sisa ${result.remaining} baris.`,
                ...result,
                stats,
                triggeredBy: session.user.username
            });
        }

        if (action === 'restore') {
            const { attemptId, mode = 'rescore', targetAttemptId = null } = body;
            if (!attemptId) return NextResponse.json({ message: 'attemptId wajib diisi' }, { status: 400 });
            if (!RESTORE_MODES.includes(mode)) {
                return NextResponse.json({ message: `Mode tidak dikenal: ${mode}` }, { status: 400 });
            }

            const result = await restoreArchivedAnswers({
                attemptId,
                mode,
                adminUserId: session.user.id,
                adminUsername: session.user.username,
                targetAttemptId
            });

            return NextResponse.json({
                message: result.recreated
                    ? (mode === 'reopen'
                        ? `Percobaan lama sudah dihapus, dibuat percobaan baru #${result.newAttemptId} berisi ${result.restored} jawaban dari arsip dan dibuka untuk siswa.`
                        : `Percobaan lama sudah dihapus, dibuat percobaan baru #${result.newAttemptId} berisi ${result.restored} jawaban dari arsip (skor ${Number(result.score).toFixed(2)}).`)
                    : result.overwrittenOtherAttempt
                        ? `${result.restored} jawaban dipulihkan ke percobaan #${result.targetAttemptId} (skor ${Number(result.previousScore || 0).toFixed(2)} → ${Number(result.score).toFixed(2)}).`
                        : (mode === 'reopen'
                            ? `${result.restored} jawaban dipulihkan, ujian dibuka kembali untuk siswa.`
                            : `${result.restored} jawaban dipulihkan dan skor diperbarui (${Number(result.previousScore || 0).toFixed(2)} → ${Number(result.score).toFixed(2)}).`),
                ...result
            });
        }

        if (action === 'restore_exam') {
            const {
                examId,
                archiveId = null,
                restoreAnswers = true,
                includeArchiveAttempts = false,
                regradeAfterRestore = false,
                restoreAsArchived = false
            } = body;
            if (!examId) return NextResponse.json({ message: 'examId wajib diisi' }, { status: 400 });

            const result = await restoreDeletedExam({
                originalExamId: examId,
                archiveId,
                restoreAnswers: !!restoreAnswers,
                includeArchiveAttempts: !!includeArchiveAttempts,
                regradeAfterRestore: !!regradeAfterRestore,
                restoreAsArchived: !!restoreAsArchived,
                adminUserId: session.user.id,
                adminUsername: session.user.username
            });

            return NextResponse.json({
                message: `Ujian "${result.examName}" berhasil dipulihkan (#${result.restoredExamId}) beserta ${result.questionCount} soal, ${result.restoredAttempts} attempt, dan ${result.restoredAnswers} jawaban.` +
                    (result.skippedDeletedUsers > 0 ? ` (${result.skippedDeletedUsers} attempt dilewati karena akun siswa sudah dihapus.)` : ''),
                ...result
            });
        }

        if (action === 'restore_exam_answers') {
            const { examId, mode = 'rescore', conflictStrategy = 'skip_if_other_attempt' } = body;
            if (!examId) return NextResponse.json({ message: 'examId wajib diisi' }, { status: 400 });
            if (!RESTORE_MODES.includes(mode)) {
                return NextResponse.json({ message: `Mode tidak dikenal: ${mode}` }, { status: 400 });
            }

            const result = await restoreExamArchivedAnswers({
                examId,
                mode,
                conflictStrategy,
                adminUserId: session.user.id,
                adminUsername: session.user.username
            });

            return NextResponse.json({
                message: `Pemulihan massal selesai untuk "${result.examName}": ${result.restoredCount} dipulihkan, ${result.recreatedCount} dibuat ulang, ${result.overwrittenCount} ditimpa, ${result.skippedCount} dilewati.`,
                ...result
            });
        }

        if (action === 'undo') {
            const { attemptId } = body;
            if (!attemptId) return NextResponse.json({ message: 'attemptId wajib diisi' }, { status: 400 });

            const result = await undoRestore({
                attemptId,
                adminUserId: session.user.id,
                adminUsername: session.user.username
            });
            return NextResponse.json({
                message: `Pemulihan dibatalkan, ${result.undone} jawaban dikembalikan ke kondisi sebelumnya.`,
                ...result
            });
        }

        if (action === 'recalculate') {
            const { attemptId } = body;
            if (!attemptId) return NextResponse.json({ message: 'attemptId wajib diisi' }, { status: 400 });

            const result = await recalculateAttemptScore(attemptId);
            if (!result) return NextResponse.json({ message: 'Percobaan tidak ditemukan' }, { status: 404 });

            return NextResponse.json({
                message: `Skor dihitung ulang: ${Number(result.score).toFixed(2)} (${result.answerCount} jawaban)`,
                ...result
            });
        }

        return NextResponse.json({ message: `Aksi tidak dikenal: ${action}` }, { status: 400 });
    } catch (error) {
        console.error('[ArchiveAnswers] POST error:', error);
        return NextResponse.json({
            message: error.message || 'Aksi gagal',
            error: error.message
        }, { status: 500 });
    }
}