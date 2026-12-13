import { htmlOrText, htmlToPlainText, textToHtml, letterAt, uniqueList } from './helpers';
import { essayQuestion, choiceQuestion, matchingQuestion } from './normalize';

const escapeGiftText = (value) => String(value ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/([{}~=#])/g, '\\$1');

const unescapeGiftText = (value) => String(value ?? '').replace(/\\([{}~=#\\])/g, '$1');

function findOpenBrace(source, from) {
    for (let index = from; index < source.length; index += 1) {
        if (source[index] === '\\') {
            index += 1;
            continue;
        }
        if (source[index] === '{') return index;
    }
    return -1;
}

function findClosingBrace(source, open) {
    let depth = 0;
    for (let index = open; index < source.length; index += 1) {
        if (source[index] === '\\') {
            index += 1;
            continue;
        }
        if (source[index] === '{') depth += 1;
        if (source[index] === '}') {
            depth -= 1;
            if (depth === 0) return index;
        }
    }
    return -1;
}

function splitGiftAnswers(inner) {
    const parts = [];
    let current = null;
    for (let index = 0; index < inner.length; index += 1) {
        const char = inner[index];
        if (char === '\\' && index + 1 < inner.length) {
            if (current) current.text += char + inner[index + 1];
            index += 1;
            continue;
        }
        if (char === '=' || char === '~') {
            if (current && current.text.trim() !== '') parts.push(current);
            current = { correct: char === '=', text: '' };
            continue;
        }
        if (current) current.text += char;
    }
    if (current && current.text.trim() !== '') parts.push(current);
    return parts;
}

function parseGiftBlock(rawQuestion, inner, title, warnings, index) {
    const questionHtml = htmlOrText(unescapeGiftText(rawQuestion));
    const trimmed = inner.trim();

    if (!trimmed) {
        return essayQuestion({ title, textHtml: questionHtml });
    }

    if (/^(true|false|t|f)$/i.test(trimmed)) {
        const isTrue = /^(true|t)$/i.test(trimmed);
        return choiceQuestion({
            title,
            textHtml: questionHtml,
            type: 'true_false',
            options: { A: textToHtml('Benar'), B: textToHtml('Salah') },
            correctOption: isTrue ? 'A' : 'B',
        });
    }

    const matchingLines = trimmed.split(/\n+/).map(line => line.trim()).filter(Boolean);
    if (matchingLines.length > 0 && matchingLines.every(line => /^=/.test(line) && /->/.test(line))) {
        const pairs = matchingLines.map((line, pairIndex) => {
            const match = line.match(/^=\s*([\s\S]+?)\s*->\s*([\s\S]+)$/);
            return {
                id: String(pairIndex + 1),
                p: htmlOrText(unescapeGiftText(match?.[1] || '')),
                r: htmlOrText(unescapeGiftText(match?.[2] || '')),
            };
        }).filter(pair => pair.p && pair.r);
        if (pairs.length > 0) return matchingQuestion({ title, textHtml: questionHtml, pairs });
        warnings.push(`Blok GIFT ${index + 1}: pasangan menjodohkan tidak valid.`);
        return null;
    }

    const answerParts = splitGiftAnswers(trimmed);
    if (answerParts.length === 0) {
        warnings.push(`Blok GIFT ${index + 1}: tidak memiliki jawaban dan dilewati.`);
        return null;
    }

    const options = {};
    let feedback = '';
    const weights = {};
    const correctKeys = [];
    let optionIndex = 0;

    answerParts.forEach(part => {
        let text = part.text.trim();
        let weight = part.correct ? 100 : 0;
        const weightMatch = text.match(/^%(\d+(?:\.\d+)?)%\s*/);
        if (weightMatch) {
            weight = Number(weightMatch[1]);
            text = text.replace(weightMatch[0], '').trim();
        }
        if (/^#/.test(text)) {
            feedback = text.replace(/^#+\s*/, '').trim();
            return;
        }
        if (!text) return;
        const key = letterAt(optionIndex);
        options[key] = htmlOrText(unescapeGiftText(text));
        weights[key] = weight;
        if (part.correct || weight >= 100) correctKeys.push(key);
        optionIndex += 1;
    });

    if (Object.keys(options).length < 2) {
        warnings.push(`Blok GIFT ${index + 1}: opsi jawaban kurang dari dua dan dilewati.`);
        return null;
    }

    let finalCorrect = uniqueList(correctKeys);
    if (finalCorrect.length === 0) {
        const highest = Object.entries(weights).sort((a, b) => b[1] - a[1])[0];
        if (highest) finalCorrect = [highest[0]];
    }
    if (finalCorrect.length === 0) {
        warnings.push(`Blok GIFT ${index + 1}: tidak ada kunci benar dan dilewati.`);
        return null;
    }

    const question = choiceQuestion({
        title,
        textHtml: questionHtml,
        type: finalCorrect.length > 1 ? 'multiple_choice_complex' : 'multiple_choice',
        options,
        correctOption: finalCorrect.join(','),
        feedback,
    });

    const hasWeights = Object.values(weights).some(value => value !== 0 && value !== 100);
    if (hasWeights) {
        question.scoringMetadata = { ...(question.scoringMetadata || {}), giftWeights: weights };
    }
    return question;
}

export function parseGift(content) {
    const source = String(content ?? '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    const questions = [];
    const warnings = [];
    let cursor = 0;
    let blockIndex = 0;

    while (cursor < source.length) {
        while (cursor < source.length && /\s/.test(source[cursor])) cursor += 1;
        if (cursor >= source.length) break;

        let title = '';
        let start = cursor;
        const titleMatch = source.slice(start).match(/^::([\s\S]*?)::\s*/);
        if (titleMatch) {
            title = titleMatch[1].trim();
            start += titleMatch[0].length;
        }

        const open = findOpenBrace(source, start);
        if (open < 0) {
            if (source.slice(start).trim()) warnings.push('Teks GIFT terakhir tidak memiliki blok jawaban { ... }.');
            break;
        }
        const close = findClosingBrace(source, open);
        if (close < 0) {
            warnings.push('Blok GIFT tidak memiliki penutup } dan dilewati.');
            break;
        }

        const rawQuestion = source.slice(start, open).trim();
        const inner = source.slice(open + 1, close);
        const question = parseGiftBlock(rawQuestion, inner, title, warnings, blockIndex);
        if (question) questions.push(question);
        blockIndex += 1;
        cursor = close + 1;
    }

    return { questions, warnings };
}

export function generateGift(questions) {
    const blocks = [];
    const warnings = [];

    (questions || []).forEach((question, index) => {
        const title = question.title || `Q${index + 1}`;
        const text = escapeGiftText(htmlToPlainText(question.textHtml));
        if (!text) {
            warnings.push(`Soal ${index + 1} dilewati: teks soal kosong.`);
            return;
        }

        if (question.type === 'essay') {
            blocks.push(`::${title}:: ${text} {}`);
            return;
        }

        if (question.type === 'matching') {
            const answerLines = (question.pairs || [])
                .map(pair => `=${escapeGiftText(htmlToPlainText(pair.p))} -> ${escapeGiftText(htmlToPlainText(pair.r))}`);
            if (answerLines.length === 0) {
                warnings.push(`Soal ${index + 1} dilewati: pasangan menjodohkan kosong.`);
                return;
            }
            blocks.push(`::${title}:: ${text} {\n  ${answerLines.join('\n  ')}\n}`);
            return;
        }

        const options = question.options || [];
        if (options.length < 2) {
            warnings.push(`Soal ${index + 1} dilewati: opsi kurang dari dua.`);
            return;
        }

        const correctKeys = String(question.correctOption || '').split(',').map(value => value.trim()).filter(Boolean);
        if (question.type === 'true_false' && options.length === 2) {
            const correctText = htmlToPlainText(options.find(option => option.key === correctKeys[0])?.text || '').toLowerCase();
            const isTrue = ['benar', 'true', 't', 'ya'].includes(correctText);
            blocks.push(`::${title}:: ${text} {${isTrue ? 'TRUE' : 'FALSE'}}`);
            return;
        }

        if (correctKeys.length === 0) {
            warnings.push(`Soal ${index + 1} dilewati: kunci jawaban kosong.`);
            return;
        }

        const answerLines = options.map(option => {
            const marker = correctKeys.includes(option.key) ? '=' : '~';
            const optionText = escapeGiftText(htmlToPlainText(option.text) || '(kosong)');
            return `${marker}${optionText}`;
        });
        blocks.push(`::${title}:: ${text} {\n  ${answerLines.join('\n  ')}\n}`);
    });

    return {
        content: blocks.length > 0 ? `${blocks.join('\n\n')}\n` : '',
        warnings,
    };
}
