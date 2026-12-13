import { uniqueList, letterAt } from './helpers';

export function parseOptions(options) {
    if (!options) return {};
    if (typeof options === 'object') return options;
    try {
        const parsed = JSON.parse(options);
        return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
        return {};
    }
}

export function parseMetadata(metadata) {
    if (!metadata) return {};
    if (typeof metadata === 'object') return metadata;
    try {
        const parsed = JSON.parse(metadata);
        return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
        return {};
    }
}

function optionText(value) {
    if (value === null || value === undefined) return '';
    if (typeof value === 'object' && Object.prototype.hasOwnProperty.call(value, 'text')) {
        return String(value.text ?? '');
    }
    return String(value);
}

export function normalizeChoiceOptions(options) {
    const parsed = parseOptions(options);
    return Object.keys(parsed)
        .sort((a, b) => a.localeCompare(b))
        .map((key, index) => ({
            key: letterAt(index),
            originalKey: key,
            text: optionText(parsed[key]),
        }))
        .filter(option => option.text.trim() !== '');
}

export function normalizeMatchingOptions(options) {
    const parsed = parseOptions(options);
    const pairs = Array.isArray(parsed.pairs)
        ? parsed.pairs
            .map((pair, index) => ({
                id: String(pair?.id ?? index + 1),
                p: optionText(pair?.p),
                r: optionText(pair?.r),
            }))
            .filter(pair => pair.p.trim() !== '' || pair.r.trim() !== '')
        : [];
    const responses = Array.isArray(parsed.responses)
        ? parsed.responses.map(optionText).filter(Boolean)
        : uniqueList(pairs.map(pair => pair.r));
    return { pairs, responses };
}

/**
 * Ubah record DB (rhs_exam_questions / rhs_question_bank) menjadi bentuk
 * netral yang dipakai generator lintas format.
 */
export function questionToInterop(question) {
    const type = question?.question_type || 'multiple_choice';
    const metadata = parseMetadata(question?.scoring_metadata);
    const feedback = String(metadata.feedback || metadata.generalFeedback || '').trim();
    const base = {
        id: question?.id,
        type,
        textHtml: question?.question_text || '',
        points: Number(question?.points) || 1,
        correctOption: String(question?.correct_option || '').trim(),
        feedback,
        scoringStrategy: question?.scoring_strategy || 'standard',
        options: [],
        pairs: [],
        responses: [],
    };

    if (type === 'matching') {
        const { pairs, responses } = normalizeMatchingOptions(question?.options);
        return { ...base, pairs, responses };
    }

    if (type === 'essay' || type === 'true_false_matrix') {
        return base;
    }

    return { ...base, options: normalizeChoiceOptions(question?.options) };
}

export function choiceQuestion({ textHtml, options, correctOption, type = 'multiple_choice', points = 1, feedback = '', title = '' }) {
    return {
        title,
        questionText: textHtml,
        options,
        correctOption,
        questionType: type,
        points: Number(points) > 0 ? Number(points) : 1,
        scoringStrategy: type === 'essay' ? 'essay_manual' : 'standard',
        scoringMetadata: feedback ? { feedback } : null,
    };
}

export function matchingQuestion({ textHtml, pairs, points = 1, feedback = '', title = '' }) {
    const cleanPairs = (pairs || [])
        .map((pair, index) => ({
            id: String(pair.id ?? index + 1),
            p: String(pair.p ?? '').trim(),
            r: String(pair.r ?? '').trim(),
        }))
        .filter(pair => pair.p || pair.r);
    const responses = uniqueList(cleanPairs.map(pair => pair.r));
    const correctOption = cleanPairs
        .map(pair => {
            const responseIndex = responses.indexOf(pair.r);
            return responseIndex >= 0 ? `${pair.id}-${letterAt(responseIndex)}` : null;
        })
        .filter(Boolean)
        .join(',');
    return {
        title,
        questionText: textHtml,
        options: { pairs: cleanPairs, responses },
        correctOption,
        questionType: 'matching',
        points: Number(points) > 0 ? Number(points) : 1,
        scoringStrategy: 'standard',
        scoringMetadata: feedback ? { feedback } : null,
    };
}

export function essayQuestion({ textHtml, answerKey = '', points = 1, feedback = '', title = '' }) {
    return {
        title,
        questionText: textHtml,
        options: {},
        correctOption: answerKey || '',
        questionType: 'essay',
        points: Number(points) > 0 ? Number(points) : 1,
        scoringStrategy: 'essay_manual',
        scoringMetadata: feedback ? { feedback } : null,
    };
}
