import { query, transaction, ensureManualGradingSchema } from './db';
import { calculateQuestionScore } from './scoring';
import { MATRIX_TYPE, normalizeMatrixItems } from './matrix';

/**
 * Satu-satunya rumus skor akhir. Dipakai oleh submit, auto-submit,
 * recalculate, restore, dan penilaian esai manual agar tidak pernah berbeda.
 *
 * - `raw`        : nilai = total poin yang diperoleh (dibatasi maksimum).
 * - `percentage` : nilai = persentase 0..100 dari total poin maksimum.
 */
export function computeFinalScore(earned, max, scoringMode = 'percentage') {
    const safeMax = Number(max) || 0;
    const safeEarned = Math.max(0, Number(earned) || 0);
    if (safeMax <= 0) return 0;

    const cappedEarned = Math.min(safeEarned, safeMax);
    if (scoringMode === 'raw') return cappedEarned;
    return (cappedEarned / safeMax) * 100;
}

/**
 * Parse JSON dengan aman (MySQL JSON bisa come back string / object)
 */
export function parseJsonSafe(value, fallback = {}) {
    if (value === null || value === undefined) return fallback;
    if (typeof value === 'object') return value;
    try {
        const parsed = JSON.parse(value);
        return (parsed && typeof parsed === 'object') ? parsed : fallback;
    } catch {
        return fallback;
    }
}

/**
 * Ambil daftar soal + metadata penilaiannya.
 */
export async function loadExamQuestions(examId) {
    const allQuestions = await query({
        query: `SELECT id, options, matrix_items, correct_option, question_type, points, scoring_strategy, scoring_metadata
                FROM rhs_exam_questions WHERE exam_id = ?`,
        values: [examId],
    });

    const questionInfoMap = allQuestions.reduce((acc, q) => {
        const metadata = parseJsonSafe(q.scoring_metadata, {});
        // Untuk true_false_matrix, kunci jawaban berindex baris. Simpan juga id baris
        // supaya penilaian tetap benar walau urutan baris berubah.
        if (q.question_type === MATRIX_TYPE) {
            const currentIds = normalizeMatrixItems(q.matrix_items).map(item => item.id);
            const storedIds = Array.isArray(metadata.matrixItemIds)
                ? metadata.matrixItemIds.map(String)
                : [];
            // Id permanen dipakai bila jumlahnya masih selaras dengan baris
            // saat ini. Data lama tanpa matrix_items tetap memakai id tersimpan;
            // data lama tanpa keduanya dinilai lewat fallback index di scoring.
            metadata.matrixItemIds = (storedIds.length > 0 && storedIds.length === currentIds.length)
                ? storedIds
                : (currentIds.length > 0 ? currentIds : storedIds);
        }
        acc[String(q.id)] = {
            correct: q.correct_option,
            type: q.question_type,
            options: q.options,
            points: q.points || 1,
            strategy: q.scoring_strategy || 'standard',
            metadata
        };
        return acc;
    }, {});

    return { allQuestions, questionInfoMap };
}

/**
 * Nilai satu soal → flag is_correct (logic ini harus identik dengan penilaian manual)
 */
export function resolveIsCorrect(qInfo, studentAnswer, earned) {
    if (!qInfo) return false;
    if (qInfo.type === 'essay') {
        return earned > 0;
    }
    if (qInfo.type === 'multiple_choice_complex') {
        // Full score = benar semua (urutan/duplikasi kunci tidak memengaruhi).
        return earned >= qInfo.points;
    }
    if (qInfo.type === 'matching') {
        return earned >= qInfo.points;
    }
    if (qInfo.type === MATRIX_TYPE) {
        // Benar semua baris saja yang dihitung benar.
        return earned >= qInfo.points;
    }
    return qInfo.correct === studentAnswer;
}

/**
 * Nilai satu baris jawaban yang SUDAH tersimpan di database.
 * Nilai manual guru (manual_score) selalu menang dan tidak boleh ditimpa
 * oleh penilaian otomatis saat recalculate/restore.
 */
export function scoreStoredAnswer(qInfo, answer) {
    if (!qInfo) return { earned: 0, isCorrect: false, manual: false };

    const hasManual = answer?.manual_score !== null
        && answer?.manual_score !== undefined
        && Number.isFinite(Number(answer.manual_score));

    if (qInfo.type === 'essay' && hasManual) {
        const earned = Math.max(0, Math.min(Number(answer.manual_score), Number(qInfo.points) || 0));
        return { earned, isCorrect: earned > 0, manual: true };
    }

    const earned = calculateQuestionScore(qInfo, answer?.selected_option) || 0;
    return {
        earned,
        isCorrect: resolveIsCorrect(qInfo, answer?.selected_option, earned),
        manual: false,
    };
}

/**
 * Hitung ulang skor satu attempt dari jawaban tersimpan, menghormati
 * scoring_mode dan nilai esai manual. Dipakai endpoint koreksi esai dan
 * pemulihan arsip agar hasilnya identik dengan recalculate.
 */
export async function recomputeAttemptScore(attemptId) {
    await ensureManualGradingSchema();

    const attemptRows = await query({
        query: `
            SELECT ea.id, ea.exam_id, ea.user_id, e.scoring_mode
            FROM rhs_exam_attempts ea
            JOIN rhs_exams e ON e.id = ea.exam_id
            WHERE ea.id = ?`,
        values: [attemptId],
    });
    if (attemptRows.length === 0) return null;

    const attempt = attemptRows[0];
    const { allQuestions, questionInfoMap } = await loadExamQuestions(attempt.exam_id);
    const maxPoints = allQuestions.reduce((sum, q) => sum + (Number(questionInfoMap[String(q.id)]?.points) || 0), 0);

    const answers = await query({
        query: 'SELECT question_id, selected_option, manual_score FROM rhs_student_answer WHERE attempt_id = ?',
        values: [attemptId],
    });

    let earnedTotal = 0;
    const updates = [];
    for (const ans of answers) {
        const qInfo = questionInfoMap[String(ans.question_id)];
        if (!qInfo) {
            updates.push({ questionId: ans.question_id, earned: 0, isCorrect: false });
            continue;
        }
        const { earned, isCorrect } = scoreStoredAnswer(qInfo, ans);
        earnedTotal += earned;
        updates.push({ questionId: ans.question_id, earned, isCorrect });
    }

    const finalScore = computeFinalScore(earnedTotal, maxPoints, attempt.scoring_mode || 'percentage');

    await transaction(async (txQuery) => {
        for (const row of updates) {
            await txQuery({
                query: 'UPDATE rhs_student_answer SET score_earned = ?, is_correct = ? WHERE attempt_id = ? AND question_id = ?',
                values: [row.earned, row.isCorrect, attemptId, row.questionId],
            });
        }
        await txQuery({
            query: 'UPDATE rhs_exam_attempts SET score = ? WHERE id = ?',
            values: [finalScore, attemptId],
        });
    });

    return {
        score: finalScore,
        earnedPoints: earnedTotal,
        maxPoints,
        answerCount: answers.length,
        scoringMode: attempt.scoring_mode || 'percentage',
    };
}

/**
 * Menghitung skor + menyiapkan baris untuk disimpan ke rhs_student_answer.
 * Dipakai oleh submit manual (client) maupun auto-submit (server) agar
 * hasilnya selalu identik.
 *
 * @param {number} examId
 * @param {object} answers  map { question_id: selected_option }
 */
export async function gradeAnswers(examId, answers = {}) {
    const { allQuestions, questionInfoMap } = await loadExamQuestions(examId);

    let earnedPointsTotal = 0;
    let maxPointsTotal = 0;
    const itemScores = {};

    for (const q of allQuestions) {
        const qId = String(q.id);
        const qInfo = questionInfoMap[qId];
        if (!qInfo) continue;

        maxPointsTotal += qInfo.points;
        const studentAnswer = answers[qId];

        let earned = 0;
        if (studentAnswer !== undefined && studentAnswer !== null && studentAnswer !== '') {
            earned = calculateQuestionScore(qInfo, studentAnswer) || 0;
        }

        earnedPointsTotal += earned;
        itemScores[qId] = earned;
    }

    const examRows = await query({
        query: 'SELECT scoring_mode FROM rhs_exams WHERE id = ?',
        values: [examId],
    });
    const scoringMode = examRows[0]?.scoring_mode || 'percentage';
    const score = computeFinalScore(earnedPointsTotal, maxPointsTotal, scoringMode);

    const rows = [];
    Object.keys(answers).forEach(qId => {
        const selectedOption = answers[qId];
        if (selectedOption === null || selectedOption === undefined) return;
        // Hanya simpan jawaban untuk soal yang benar-benar milik ujian ini
        // (mencegah id soal dari ujian lain ikut tersimpan).
        const qInfo = questionInfoMap[qId];
        if (!qInfo) return;
        const earned = itemScores[qId] || 0;
        rows.push({
            question_id: Number(qId),
            selected_option: typeof selectedOption === 'string' ? selectedOption : JSON.stringify(selectedOption),
            is_correct: resolveIsCorrect(qInfo, selectedOption, earned),
            score_earned: earned
        });
    });

    return {
        score,
        scoringMode,
        maxPoints: maxPointsTotal,
        earnedPoints: earnedPointsTotal,
        itemScores,
        questionInfoMap,
        questionIds: allQuestions.map(q => String(q.id)),
        rows
    };
}

/**
 * Simpan jawaban ke rhs_student_answer dengan UPSERT.
 * Tabel punya UNIQUE (attempt_id, question_id) sehingga aman dipanggil
 * berulang kali (mis. submit_manual setelah auto-submit) tanpa duplikat.
 */
export async function upsertStudentAnswers(txQuery, { userId, examId, attemptId, rows }) {
    if (!rows || rows.length === 0) return 0;
    // Pastikan kolom nilai manual tersedia sebelum upsert menyentuhnya.
    await ensureManualGradingSchema();

    // Batasi per-batch agar tidak melewati batas placeholder MySQL
    const CHUNK = 200;
    let written = 0;

    for (let i = 0; i < rows.length; i += CHUNK) {
        const chunk = rows.slice(i, i + CHUNK);
        const valueTuples = chunk.map(() => '(?, ?, ?, ?, ?, ?, ?)').join(', ');
        const flatValues = [];
        chunk.forEach(row => {
            flatValues.push(userId, examId, attemptId, row.question_id, row.selected_option, row.is_correct, row.score_earned);
        });

        await txQuery({
            query: `
                INSERT INTO rhs_student_answer (user_id, exam_id, attempt_id, question_id, selected_option, is_correct, score_earned)
                VALUES ${valueTuples}
                ON DUPLICATE KEY UPDATE
                    selected_option = VALUES(selected_option),
                    -- Nilai yang sudah dikoreksi guru tidak boleh tertimpa
                    -- oleh submit ulang / safeguard / auto-submit.
                    is_correct = IF(manual_score IS NOT NULL, is_correct, VALUES(is_correct)),
                    score_earned = IF(manual_score IS NOT NULL, score_earned, VALUES(score_earned))
            `,
            values: flatValues,
        });

        written += chunk.length;
    }

    return written;
}