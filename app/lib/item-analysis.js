/**
 * Analisis butir soal & psikometri.
 *
 * Modul ini murni (tidak menyentuh database) supaya rumus P/D, distraktor,
 * dan rekomendasi bisa diuji terpisah. Semua data berasal dari tabel eksisting:
 * rhs_exams, rhs_exam_questions, rhs_exam_attempts, rhs_student_answer.
 */

import {
    MATRIX_TYPE,
    normalizeMatrixColumns,
    normalizeMatrixItems,
    getMatrixKeys,
} from './matrix';

export const DIFFICULTY_LEVELS = {
    hard: { key: 'hard', label: 'Sukar' },
    medium: { key: 'medium', label: 'Sedang' },
    easy: { key: 'easy', label: 'Mudah' },
};

export const DIAGNOSTIC_KKM = 75;

export const QUESTION_TYPE_LABELS = {
    multiple_choice: 'Pilihan Ganda',
    multiple_choice_complex: 'PG Kompleks',
    true_false: 'Benar / Salah',
    [MATRIX_TYPE]: 'Tabel Pilihan Kompleks',
    matching: 'Menjodohkan',
    essay: 'Esai',
};

export const DISCRIMINATION_LEVELS = {
    veryGood: { key: 'veryGood', label: 'Sangat Baik' },
    good: { key: 'good', label: 'Baik' },
    fair: { key: 'fair', label: 'Cukup / Perlu Revisi' },
    poor: { key: 'poor', label: 'Buruk / Dibuang' },
    small: { key: 'small', label: 'Sampel Kecil' },
};

function toNumber(value, fallback = 0) {
    const num = Number(value);
    return Number.isFinite(num) ? num : fallback;
}

function clamp01(value) {
    if (!Number.isFinite(value)) return 0;
    return Math.max(0, Math.min(1, value));
}

function round(value, digits = 4) {
    if (!Number.isFinite(value)) return 0;
    const factor = 10 ** digits;
    return Math.round(value * factor) / factor;
}

export function parseMaybeJson(value, fallback) {
    if (value === null || value === undefined) return fallback;
    if (typeof value === 'object') return value;
    try {
        let parsed = JSON.parse(value);
        if (typeof parsed === 'string') parsed = JSON.parse(parsed);
        return parsed ?? fallback;
    } catch {
        return fallback;
    }
}

/** Opsi PG/TF -> [{ key, text }] dengan dukungan data object maupun array. */
export function normalizeOptionEntries(options) {
    const parsed = parseMaybeJson(options, {});
    if (Array.isArray(parsed)) {
        return parsed
            .map((entry, index) => {
                if (typeof entry === 'string') {
                    return { key: String.fromCharCode(65 + index), text: entry };
                }
                return {
                    key: String(entry?.originalKey ?? entry?.key ?? String.fromCharCode(65 + index)),
                    text: String(entry?.text ?? entry?.label ?? ''),
                };
            })
            .filter(entry => entry.key);
    }
    if (parsed && typeof parsed === 'object') {
        return Object.entries(parsed).map(([key, value]) => ({
            key: String(key),
            text: typeof value === 'string' ? value : String(value?.text ?? value?.label ?? ''),
        }));
    }
    return [];
}

export function splitAnswerKeys(value) {
    return [...new Set(String(value ?? '')
        .split(',')
        .map(part => part.trim())
        .filter(Boolean))];
}

function stripHtml(value) {
    return String(value ?? '')
        .replace(/<br\s*\/?>/gi, ' ')
        .replace(/<[^>]+>/g, ' ')
        .replace(/&nbsp;/gi, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function classifyDifficulty(p) {
    if (p < 0.3) return DIFFICULTY_LEVELS.hard;
    if (p > 0.7) return DIFFICULTY_LEVELS.easy;
    return DIFFICULTY_LEVELS.medium;
}

function classifyDiscrimination(d, sampleSmall) {
    if (sampleSmall) return DISCRIMINATION_LEVELS.small;
    if (d >= 0.4) return DISCRIMINATION_LEVELS.veryGood;
    if (d >= 0.3) return DISCRIMINATION_LEVELS.good;
    if (d >= 0.2) return DISCRIMINATION_LEVELS.fair;
    return DISCRIMINATION_LEVELS.poor;
}

function normalizePercentageScore(rawScore, maxPoints, scoringMode) {
    const safeRaw = Math.max(0, toNumber(rawScore));
    if (scoringMode === 'raw') {
        if (maxPoints <= 0) return 0;
        return Math.max(0, Math.min(100, (safeRaw / maxPoints) * 100));
    }
    return Math.max(0, Math.min(100, safeRaw));
}

function median(values) {
    if (!values.length) return 0;
    const sorted = [...values].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 === 0
        ? (sorted[mid - 1] + sorted[mid]) / 2
        : sorted[mid];
}

function buildDistribution(percentages) {
    const ranges = [
        { key: '0-20', label: '0–20', min: 0, max: 20 },
        { key: '21-40', label: '21–40', min: 20.0001, max: 40 },
        { key: '41-60', label: '41–60', min: 40.0001, max: 60 },
        { key: '61-80', label: '61–80', min: 60.0001, max: 80 },
        { key: '81-100', label: '81–100', min: 80.0001, max: 100 },
    ];
    const total = percentages.length || 1;
    return ranges.map(range => {
        const count = percentages.filter(score => score >= range.min && score <= range.max).length;
        return {
            key: range.key,
            label: range.label,
            count,
            percentage: round((count / total) * 100, 2),
        };
    });
}

function buildRecommendation({ p, d, sampleSmall, weakKeys, ambiguousKeys }) {
    const tags = [];
    if (sampleSmall) tags.push('Sampel Kecil');
    if (ambiguousKeys.length > 0) tags.push('Kunci Ambigu');
    if (weakKeys.length > 0) tags.push('Pengecoh Lemah');

    const poorDiscrimination = !sampleSmall && d !== null && d < 0.2;
    const tooHard = p < 0.3;
    const tooEasy = p > 0.9;
    if (poorDiscrimination || tooHard) tags.push('Perlu Revisi');
    if (!tags.length) tags.push('Baik');

    const notes = [];
    if (sampleSmall) notes.push('Peserta selesai kurang dari 4, daya beda belum bisa disimpulkan.');
    if (ambiguousKeys.length > 0) {
        notes.push(`Opsi ${ambiguousKeys.join(', ')} lebih banyak dipilih kelompok atas daripada kunci. Periksa kembali kunci jawaban.`);
    }
    if (weakKeys.length > 0) {
        notes.push(`Pengecoh ${weakKeys.join(', ')} dipilih kurang dari 5% peserta sehingga belum berfungsi.`);
    }
    if (tooHard) notes.push('Tingkat kesukaran di bawah 0.30; pertimbangkan penyederhanaan stimulus atau revisi opsi.');
    else if (tooEasy) notes.push('Tingkat kesukaran di atas 0.90; soal cenderung terlalu mudah dan kurang membedakan peserta.');
    if (poorDiscrimination) notes.push('Daya beda di bawah 0.20; soal belum membedakan kelompok atas dan bawah.');
    if (tags.length === 1 && tags[0] === 'Baik') notes.push('Kesukaran, daya beda, dan pengecoh berada pada rentang yang sehat.');
    if (!notes.length) notes.push('Pantau kualitas soal pada pelaksanaan berikutnya.');

    return {
        tags,
        status: tags.find(tag => tag !== 'Baik' && tag !== 'Sampel Kecil') || tags[0],
        text: notes.join(' '),
    };
}

/**
 * @param {object} input
 * @param {object} input.exam         baris rhs_exams { id, exam_name, scoring_mode }
 * @param {Array}  input.questions    baris rhs_exam_questions
 * @param {Array}  input.attempts     attempt selesai { id, user_id, score }
 * @param {Array}  input.answers      rhs_student_answer untuk ujian ini
 * @param {string} input.scoringMode  'raw' | 'percentage'
 */
export function computeItemAnalysis({ exam, questions = [], attempts = [], answers = [], scoringMode = 'percentage' }) {
    const maxPoints = questions.reduce((sum, q) => sum + toNumber(q.points), 0);

    const participants = attempts.map(attempt => {
        const rawScore = toNumber(attempt.score);
        return {
            attemptId: Number(attempt.id),
            userId: Number(attempt.user_id),
            rawScore,
            percentage: normalizePercentageScore(rawScore, maxPoints, scoringMode),
        };
    }).sort((a, b) => b.percentage - a.percentage);

    const participantCount = participants.length;
    const studentCount = new Set(participants.map(p => p.userId)).size;
    const smallSample = participantCount < 4;
    const groupSize = smallSample ? 0 : Math.max(1, Math.round(participantCount * 0.27));
    const upperGroup = groupSize > 0 ? participants.slice(0, groupSize) : [];
    const lowerGroup = groupSize > 0 ? participants.slice(participantCount - groupSize) : [];

    const answerMap = new Map();
    for (const ans of answers) {
        const attemptId = Number(ans.attempt_id);
        if (!answerMap.has(attemptId)) answerMap.set(attemptId, new Map());
        answerMap.get(attemptId).set(Number(ans.question_id), ans);
    }
    const getAnswer = (participant, questionId) => answerMap.get(participant.attemptId)?.get(Number(questionId)) || null;

    const ratioFor = (participant, question) => {
        const ans = getAnswer(participant, question.id);
        if (!ans) return 0;
        const points = toNumber(question.points);
        if (points <= 0) return 0;
        return clamp01(toNumber(ans.score_earned) / points);
    };

    const analyzeChoiceOptions = (question, correctKeys) => {
        const options = normalizeOptionEntries(question.options);
        const keySet = new Set(correctKeys);
        const counts = new Map(options.map(option => [option.key, 0]));
        const upperCounts = new Map(options.map(option => [option.key, 0]));
        const lowerCounts = new Map(options.map(option => [option.key, 0]));

        for (const participant of participants) {
            const ans = getAnswer(participant, question.id);
            if (!ans) continue;
            const selected = String(ans.selected_option ?? '').trim().toUpperCase();
            if (!counts.has(selected)) continue;
            counts.set(selected, counts.get(selected) + 1);
            if (upperGroup.includes(participant)) upperCounts.set(selected, upperCounts.get(selected) + 1);
            if (lowerGroup.includes(participant)) lowerCounts.set(selected, lowerCounts.get(selected) + 1);
        }

        const total = participantCount || 1;
        const upperTotal = upperGroup.length || 1;
        const lowerTotal = lowerGroup.length || 1;
        const upperKeyCount = correctKeys.reduce((sum, key) => sum + (upperCounts.get(key) || 0), 0);
        const keyUpperRatio = upperKeyCount / upperTotal;

        const optionStats = options.map(option => {
            const isKey = keySet.has(option.key);
            const count = counts.get(option.key) || 0;
            const percentage = round((count / total) * 100, 2);
            const upperPercentage = round(((upperCounts.get(option.key) || 0) / upperTotal) * 100, 2);
            const lowerPercentage = round(((lowerCounts.get(option.key) || 0) / lowerTotal) * 100, 2);
            const weak = !isKey && percentage < 5;
            const ambiguous = !isKey && (upperCounts.get(option.key) || 0) / upperTotal > keyUpperRatio;
            return {
                ...option,
                isKey,
                count,
                percentage,
                upperPercentage,
                lowerPercentage,
                weak,
                ambiguous,
            };
        });

        return {
            options: optionStats,
            weakKeys: optionStats.filter(option => option.weak).map(option => option.key),
            ambiguousKeys: optionStats.filter(option => option.ambiguous).map(option => option.key),
        };
    };

    const analyzeComplex = (question, correctKeys) => {
        const options = normalizeOptionEntries(question.options);
        const keySet = new Set(correctKeys);
        const frequency = new Map(options.map(option => [option.key, 0]));
        let full = 0;
        let partial = 0;
        let zero = 0;
        let unanswered = 0;

        for (const participant of participants) {
            const ans = getAnswer(participant, question.id);
            if (!ans || ans.selected_option === null || ans.selected_option === undefined || ans.selected_option === '') {
                unanswered += 1;
                continue;
            }
            const earned = toNumber(ans.score_earned);
            const points = toNumber(question.points);
            if (points > 0 && earned >= points) full += 1;
            else if (earned > 0) partial += 1;
            else zero += 1;

            for (const key of splitAnswerKeys(ans.selected_option).map(k => k.toUpperCase())) {
                if (frequency.has(key)) frequency.set(key, frequency.get(key) + 1);
            }
        }

        const total = participantCount || 1;
        return {
            fullCount: full,
            partialCount: partial,
            zeroCount: zero,
            unansweredCount: unanswered,
            fullPercentage: round((full / total) * 100, 2),
            partialPercentage: round((partial / total) * 100, 2),
            zeroPercentage: round((zero / total) * 100, 2),
            unansweredPercentage: round((unanswered / total) * 100, 2),
            optionFrequency: options.map(option => {
                const count = frequency.get(option.key) || 0;
                return {
                    ...option,
                    isKey: keySet.has(option.key),
                    count,
                    percentage: round((count / total) * 100, 2),
                };
            }),
            weakKeys: [],
            ambiguousKeys: [],
        };
    };

    const analyzeMatrix = (question) => {
        const items = normalizeMatrixItems(question.matrix_items);
        const keys = getMatrixKeys(question.scoring_metadata);
        const columns = normalizeMatrixColumns(question.options);
        const fallbackKey = columns[0]?.key || 'A';

        const rows = items.map((item, index) => {
            const correctKey = String(keys[index] || fallbackKey);
            const distribution = new Map(columns.map(column => [column.key, 0]));
            let correct = 0;

            for (const participant of participants) {
                const ans = getAnswer(participant, question.id);
                if (!ans) continue;
                const choices = parseMaybeJson(ans.selected_option, {});
                if (!choices || typeof choices !== 'object' || Array.isArray(choices)) continue;
                const choice = choices[item.id] ?? choices[String(index)] ?? choices[`r${index + 1}`];
                if (!choice) continue;
                const key = String(choice);
                if (distribution.has(key)) distribution.set(key, distribution.get(key) + 1);
                if (key === correctKey) correct += 1;
            }

            const total = participantCount || 1;
            return {
                id: item.id,
                index,
                text: item.text,
                correctKey,
                correctLabel: columns.find(column => column.key === correctKey)?.label || correctKey,
                correctCount: correct,
                accuracy: round((correct / total) * 100, 2),
                distribution: columns.map(column => {
                    const count = distribution.get(column.key) || 0;
                    const isKey = column.key === correctKey;
                    const wrong = !isKey && count > 0 && count / total > 0.3;
                    return {
                        key: column.key,
                        label: column.label,
                        count,
                        percentage: round((count / total) * 100, 2),
                        isKey,
                        weak: wrong,
                    };
                }),
            };
        });

        return { rows, weakKeys: [], ambiguousKeys: [] };
    };

    const analyzeMatching = (question) => {
        const parsed = parseMaybeJson(question.options, {});
        const pairs = Array.isArray(parsed?.pairs) ? parsed.pairs : [];

        const pairStats = pairs.map(pair => {
            const correctResponse = String(pair.r ?? '');
            const distribution = new Map();
            let correct = 0;

            for (const participant of participants) {
                const ans = getAnswer(participant, question.id);
                if (!ans) continue;
                const choices = parseMaybeJson(ans.selected_option, {});
                if (!choices || typeof choices !== 'object' || Array.isArray(choices)) continue;
                const picked = choices[pair.id];
                if (picked === undefined || picked === null || picked === '') continue;
                const value = String(picked);
                distribution.set(value, (distribution.get(value) || 0) + 1);
                if (value === correctResponse) correct += 1;
            }

            const total = participantCount || 1;
            return {
                id: pair.id,
                p: pair.p,
                correctResponse,
                correctCount: correct,
                accuracy: round((correct / total) * 100, 2),
                distribution: [...distribution.entries()]
                    .map(([value, count]) => ({
                        value,
                        count,
                        percentage: round((count / total) * 100, 2),
                        isKey: value === correctResponse,
                    }))
                    .sort((a, b) => b.count - a.count),
            };
        });

        return { pairStats, weakKeys: [], ambiguousKeys: [] };
    };

    const analyzeEssay = (question) => {
        const metadata = parseMaybeJson(question.scoring_metadata, {});
        const keywords = Array.isArray(metadata.keywords) ? metadata.keywords.map(k => String(k).trim()).filter(Boolean) : [];
        const manualStrategy = question.scoring_strategy === 'essay_manual';
        const keywordStats = new Map(keywords.map(keyword => [keyword, { keyword, matched: 0, missed: 0 }]));
        let full = 0;
        let partial = 0;
        let zero = 0;
        let ungraded = 0;
        let unanswered = 0;

        for (const participant of participants) {
            const ans = getAnswer(participant, question.id);
            if (!ans || ans.selected_option === null || ans.selected_option === undefined || ans.selected_option === '') {
                unanswered += 1;
                continue;
            }

            const isUngraded = manualStrategy
                && (ans.manual_score === null || ans.manual_score === undefined);
            if (isUngraded) {
                ungraded += 1;
            } else {
                const earned = toNumber(ans.score_earned);
                const points = toNumber(question.points);
                if (points > 0 && earned >= points) full += 1;
                else if (earned > 0) partial += 1;
                else zero += 1;
            }

            const answerText = stripHtml(ans.selected_option).toLowerCase();
            for (const [keyword, stat] of keywordStats.entries()) {
                if (answerText.includes(keyword.toLowerCase())) stat.matched += 1;
                else stat.missed += 1;
            }
        }

        const total = participantCount || 1;
        return {
            fullCount: full,
            partialCount: partial,
            zeroCount: zero,
            ungradedCount: ungraded,
            unansweredCount: unanswered,
            fullPercentage: round((full / total) * 100, 2),
            partialPercentage: round((partial / total) * 100, 2),
            zeroPercentage: round((zero / total) * 100, 2),
            ungradedPercentage: round((ungraded / total) * 100, 2),
            unansweredPercentage: round((unanswered / total) * 100, 2),
            keywordStats: [...keywordStats.values()].map(stat => ({
                ...stat,
                matchRate: round((stat.matched / total) * 100, 2),
            })),
            weakKeys: [],
            ambiguousKeys: [],
        };
    };

    const analyzedQuestions = questions.map((question, index) => {
        const points = toNumber(question.points);
        const type = question.question_type || 'multiple_choice';
        const correctKeys = splitAnswerKeys(question.correct_option).map(key => key.toUpperCase());

        const ratios = participants.map(participant => ratioFor(participant, question));
        const p = participantCount > 0 ? ratios.reduce((sum, ratio) => sum + ratio, 0) / participantCount : 0;
        const difficulty = classifyDifficulty(p);

        let upperAverage = 0;
        let lowerAverage = 0;
        let d = null;
        if (!smallSample && groupSize > 0) {
            upperAverage = upperGroup.reduce((sum, participant) => sum + ratioFor(participant, question), 0) / upperGroup.length;
            lowerAverage = lowerGroup.reduce((sum, participant) => sum + ratioFor(participant, question), 0) / lowerGroup.length;
            d = round(upperAverage - lowerAverage, 4);
        }
        const discrimination = classifyDiscrimination(d ?? 0, smallSample);

        let detail = null;
        let distractor = null;
        if (type === 'multiple_choice' || type === 'true_false') {
            distractor = analyzeChoiceOptions(question, correctKeys);
            detail = { kind: 'choice' };
        } else if (type === 'multiple_choice_complex') {
            const complex = analyzeComplex(question, correctKeys);
            distractor = complex;
            detail = { kind: 'complex', complex };
        } else if (type === MATRIX_TYPE) {
            const matrix = analyzeMatrix(question);
            detail = { kind: 'matrix', matrixRows: matrix.rows };
            distractor = { options: [], weakKeys: [], ambiguousKeys: [] };
        } else if (type === 'matching') {
            const matching = analyzeMatching(question);
            detail = { kind: 'matching', pairStats: matching.pairStats };
            distractor = { options: [], weakKeys: [], ambiguousKeys: [] };
        } else if (type === 'essay') {
            const essay = analyzeEssay(question);
            detail = { kind: 'essay', essay };
            distractor = { options: [], weakKeys: [], ambiguousKeys: [] };
        } else {
            detail = { kind: 'choice' };
            distractor = { options: [], weakKeys: [], ambiguousKeys: [] };
        }

        const recommendation = buildRecommendation({
            p,
            d,
            sampleSmall: smallSample,
            weakKeys: distractor?.weakKeys || [],
            ambiguousKeys: distractor?.ambiguousKeys || [],
        });

        const answeredCount = participants.filter(participant => {
            const ans = getAnswer(participant, question.id);
            return ans && ans.selected_option !== null && ans.selected_option !== undefined && ans.selected_option !== '';
        }).length;

        return {
            id: Number(question.id),
            number: index + 1,
            type,
            questionText: question.question_text,
            points,
            correctOption: question.correct_option,
            correctKeys,
            options: normalizeOptionEntries(question.options),
            matrixItems: type === MATRIX_TYPE ? normalizeMatrixItems(question.matrix_items) : null,
            matrixColumns: type === MATRIX_TYPE ? normalizeMatrixColumns(question.options) : null,
            p: round(p, 4),
            pPercentage: round(p * 100, 2),
            difficulty: difficulty.key,
            difficultyLabel: difficulty.label,
            discriminationValue: d,
            discrimination: discrimination.key,
            discriminationLabel: discrimination.label,
            sampleGroupSize: groupSize,
            upperAverage: round(upperAverage, 4),
            lowerAverage: round(lowerAverage, 4),
            answeredCount,
            unansweredCount: Math.max(0, participantCount - answeredCount),
            distractor,
            detail,
            recommendationTags: recommendation.tags,
            recommendationStatus: recommendation.status,
            recommendation: recommendation.text,
        };
    });

    const scores = participants.map(participant => participant.percentage);
    const average = scores.length ? scores.reduce((sum, score) => sum + score, 0) / scores.length : 0;
    const variance = scores.length
        ? scores.reduce((sum, score) => sum + ((score - average) ** 2), 0) / scores.length
        : 0;

    const quality = {
        baik: 0,
        perluRevisi: 0,
        kunciAmbigu: 0,
        pengecohLemah: 0,
        sampelKecil: 0,
    };
    for (const question of analyzedQuestions) {
        const tags = question.recommendationTags;
        if (tags.includes('Baik')) quality.baik += 1;
        if (tags.includes('Perlu Revisi')) quality.perluRevisi += 1;
        if (tags.includes('Kunci Ambigu')) quality.kunciAmbigu += 1;
        if (tags.includes('Pengecoh Lemah')) quality.pengecohLemah += 1;
        if (tags.includes('Sampel Kecil')) quality.sampelKecil += 1;
    }

    const revisionCount = analyzedQuestions.filter(question =>
        question.recommendationTags.some(tag => ['Perlu Revisi', 'Kunci Ambigu', 'Pengecoh Lemah'].includes(tag))
    ).length;

    const stats = {
        participantCount,
        studentCount,
        questionCount: questions.length,
        maxPoints: round(maxPoints, 2),
        average: round(average, 2),
        median: round(median(scores), 2),
        highest: scores.length ? round(Math.max(...scores), 2) : 0,
        lowest: scores.length ? round(Math.min(...scores), 2) : 0,
        standardDeviation: round(Math.sqrt(variance), 2),
        distribution: buildDistribution(scores),
        quality,
        revisionCount,
        sampleSmall: smallSample,
        sampleGroupSize: groupSize,
    };

    return {
        exam: {
            id: Number(exam?.id) || null,
            name: exam?.exam_name || '',
            scoringMode,
            maxPoints: round(maxPoints, 2),
        },
        stats,
        summary: {
            average: stats.average,
            highest: stats.highest,
            lowest: stats.lowest,
            revisionCount,
            questionCount: stats.questionCount,
            participantCount,
        },
        questions: analyzedQuestions,
    };
}

/**
 * Diagnostik satu siswa: perbandingan kelas, penguasaan per tipe soal,
 * butir lemah, dan rekomendasi belajar. Murni dari data yang sudah ada.
 */
export function computeStudentDiagnostic({
    questions = [],
    answers = [],
    attemptScore = 0,
    classAttempts = [],
    scoringMode = 'percentage',
    canRevealAnswers = false,
}) {
    const maxPoints = questions.reduce((sum, q) => sum + toNumber(q.points), 0);
    const normalizeScore = (rawScore) => {
        const safe = Math.max(0, toNumber(rawScore));
        if (scoringMode === 'raw') {
            return maxPoints > 0 ? Math.max(0, Math.min(100, (safe / maxPoints) * 100)) : 0;
        }
        return Math.max(0, Math.min(100, safe));
    };

    const answerMap = new Map(answers.map(ans => [Number(ans.question_id), ans]));
    const classScores = classAttempts.map(row => normalizeScore(row.score));
    const sortedScores = [...classScores].sort((a, b) => b - a);
    const studentPercentage = normalizeScore(attemptScore);
    const participantCount = sortedScores.length;
    const classAverage = participantCount > 0
        ? sortedScores.reduce((sum, score) => sum + score, 0) / participantCount
        : 0;
    const classHighest = participantCount > 0 ? sortedScores[0] : 0;
    const rank = participantCount > 0
        ? sortedScores.filter(score => score > studentPercentage).length + 1
        : 0;
    const percentile = participantCount > 1
        ? Math.max(0, Math.min(100, ((participantCount - rank) / (participantCount - 1)) * 100))
        : (participantCount === 1 ? 100 : 0);

    const masteryMap = new Map();
    questions.forEach(question => {
        const type = question.question_type || 'multiple_choice';
        if (!masteryMap.has(type)) {
            masteryMap.set(type, {
                type,
                label: QUESTION_TYPE_LABELS[type] || type,
                maxPoints: 0,
                earnedPoints: 0,
                questionCount: 0,
            });
        }
        const entry = masteryMap.get(type);
        const points = toNumber(question.points);
        const earned = toNumber(answerMap.get(Number(question.id))?.score_earned);
        entry.maxPoints += points;
        entry.earnedPoints += earned;
        entry.questionCount += 1;
    });
    const mastery = [...masteryMap.values()].map(entry => ({
        ...entry,
        earnedPoints: round(entry.earnedPoints, 2),
        maxPoints: round(entry.maxPoints, 2),
        percentage: entry.maxPoints > 0
            ? round((Math.max(0, Math.min(entry.earnedPoints, entry.maxPoints)) / entry.maxPoints) * 100, 2)
            : 0,
    }));

    const weakQuestions = questions
        .map((question, index) => {
            const ans = answerMap.get(Number(question.id));
            const points = toNumber(question.points);
            const earned = toNumber(ans?.score_earned);
            if (ans && earned >= points) return null;
            return {
                questionId: question.id,
                number: index + 1,
                type: question.question_type,
                typeLabel: QUESTION_TYPE_LABELS[question.question_type] || question.question_type,
                questionText: question.question_text,
                points,
                scoreEarned: round(earned, 2),
                studentAnswer: canRevealAnswers ? (ans?.selected_option ?? null) : null,
                correctAnswer: canRevealAnswers ? question.correct_option : null,
                answered: Boolean(ans && ans.selected_option !== null && ans.selected_option !== undefined && ans.selected_option !== ''),
            };
        })
        .filter(Boolean);

    const recommendations = [];
    mastery
        .filter(item => item.percentage < DIAGNOSTIC_KKM)
        .sort((a, b) => a.percentage - b.percentage)
        .forEach(item => {
            recommendations.push(`Perkuat penguasaan ${item.label} (${item.percentage}%). Ulangi latihan pada tipe soal ini.`);
        });
    if (weakQuestions.length > 0) {
        recommendations.push(`Pelajari ulang ${weakQuestions.length} butir soal yang belum mencapai poin penuh.`);
    }
    if (recommendations.length === 0) {
        recommendations.push('Semua tipe soal sudah mencapai ambang penguasaan. Pertahankan dan lanjutkan latihan pengayaan.');
    }

    return {
        classComparison: {
            studentScore: round(studentPercentage, 2),
            classAverage: round(classAverage, 2),
            classHighest: round(classHighest, 2),
            rank,
            participantCount,
            percentile: round(percentile, 2),
            kkm: DIAGNOSTIC_KKM,
            passed: studentPercentage >= DIAGNOSTIC_KKM,
            scoringMode,
        },
        mastery,
        weakQuestions,
        recommendations,
        canRevealAnswers,
    };
}
