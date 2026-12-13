import { decodeEntities, htmlOrText, htmlToPlainText, letterAt, uniqueList } from './helpers';
import { choiceQuestion, essayQuestion, matchingQuestion } from './normalize';

function extractTag(block, tag) {
    const match = block.match(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, 'i'));
    return match ? match[1] : '';
}

function decodeCdata(value) {
    return String(value ?? '')
        .replace(/^\s*<!\[CDATA\[/i, '')
        .replace(/\]\]>\s*$/i, '')
        .trim();
}

function extractText(block) {
    const text = extractTag(block, 'text');
    return decodeEntities(decodeCdata(text || block));
}

function extractNumber(value, fallback = 1) {
    const number = Number(value);
    return Number.isFinite(number) && number > 0 ? number : fallback;
}

export function parseMoodleXml(content) {
    const source = String(content ?? '').replace(/^\uFEFF/, '');
    const blocks = [...source.matchAll(/<question\b([^>]*)>([\s\S]*?)<\/question>/gi)];
    const questions = [];
    const warnings = [];

    if (blocks.length === 0) {
        return { questions, warnings: ['Tidak ada tag <question> yang ditemukan.'] };
    }

    blocks.forEach((match, index) => {
        const attrs = match[1] || '';
        const block = match[2] || '';
        const typeMatch = attrs.match(/type\s*=\s*"([^"]+)"/i);
        const type = (typeMatch?.[1] || '').toLowerCase();
        const questionText = htmlOrText(extractText(extractTag(block, 'questiontext')));
        const feedback = extractText(extractTag(block, 'generalfeedback'));
        const points = extractNumber(extractText(extractTag(block, 'defaultgrade')), 1);
        const title = extractText(extractTag(block, 'name'));

        if (!questionText) {
            warnings.push(`Soal XML ${index + 1} dilewati: teks soal kosong.`);
            return;
        }

        if (type === 'essay') {
            questions.push(essayQuestion({ title, textHtml: questionText, points, feedback }));
            return;
        }

        if (type === 'matching') {
            const subQuestions = [...block.matchAll(/<subquestion\b[^>]*>([\s\S]*?)<\/subquestion>/gi)];
            const pairs = subQuestions.map((subMatch, pairIndex) => {
                const subBlock = subMatch[1] || '';
                const left = extractText(extractTag(subBlock, 'text') || subBlock);
                const right = extractText(extractTag(subBlock, 'answer') || '');
                return {
                    id: String(pairIndex + 1),
                    p: htmlOrText(left),
                    r: htmlOrText(right),
                };
            }).filter(pair => pair.p || pair.r);
            if (pairs.length === 0) {
                warnings.push(`Soal XML ${index + 1} dilewati: subpertanyaan menjodohkan kosong.`);
                return;
            }
            questions.push(matchingQuestion({ title, textHtml: questionText, pairs, points, feedback }));
            return;
        }

        if (type === 'truefalse') {
            const answers = [...block.matchAll(/<answer\b[^>]*fraction\s*=\s*"([^"]*)"[^>]*>([\s\S]*?)<\/answer>/gi)]
                .map(answerMatch => ({
                    fraction: Number(answerMatch[1]) || 0,
                    text: htmlToPlainText(extractText(answerMatch[2])),
                }));
            const correct = answers.find(answer => answer.fraction > 0);
            const correctIsTrue = /^true$/i.test(correct?.text || '') || /^benar$/i.test(correct?.text || '');
            questions.push(choiceQuestion({
                title,
                textHtml: questionText,
                type: 'true_false',
                points,
                feedback,
                options: { A: htmlOrText('Benar'), B: htmlOrText('Salah') },
                correctOption: correctIsTrue ? 'A' : 'B',
            }));
            return;
        }

        if (type === 'multichoice') {
            const answers = [...block.matchAll(/<answer\b[^>]*fraction\s*=\s*"([^"]*)"[^>]*>([\s\S]*?)<\/answer>/gi)]
                .map(answerMatch => ({
                    fraction: Number(answerMatch[1]) || 0,
                    text: htmlOrText(extractText(answerMatch[2])),
                }))
                .filter(answer => answer.text);
            if (answers.length < 2) {
                warnings.push(`Soal XML ${index + 1} dilewati: opsi kurang dari dua.`);
                return;
            }
            const options = {};
            const correctKeys = [];
            answers.forEach((answer, answerIndex) => {
                const key = letterAt(answerIndex);
                options[key] = answer.text;
                if (answer.fraction > 0) correctKeys.push(key);
            });
            if (correctKeys.length === 0) {
                warnings.push(`Soal XML ${index + 1} dilewati: tidak ada jawaban benar.`);
                return;
            }
            questions.push(choiceQuestion({
                title,
                textHtml: questionText,
                type: correctKeys.length > 1 ? 'multiple_choice_complex' : 'multiple_choice',
                options,
                correctOption: uniqueList(correctKeys).join(','),
                points,
                feedback,
            }));
            return;
        }

        warnings.push(`Soal XML ${index + 1} (${type || 'tanpa tipe'}) dilewati: tipe belum didukung.`);
    });

    return { questions, warnings };
}

function cdata(value) {
    return `<![CDATA[${String(value ?? '').replace(/]]>/g, ']]]]><![CDATA[>')}]]>`;
}

function xmlQuestionType(question) {
    if (question.type === 'true_false') return 'truefalse';
    if (question.type === 'matching') return 'matching';
    if (question.type === 'essay') return 'essay';
    if (question.type === 'multiple_choice_complex') return 'multichoice';
    return 'multichoice';
}

export function generateMoodleXml(questions) {
    const questionXml = [];
    const warnings = [];

    (questions || []).forEach((question, index) => {
        if (question.type === 'true_false_matrix') {
            warnings.push(`Soal ${index + 1} dilewati: tabel pernyataan belum didukung Moodle XML.`);
            return;
        }

        const title = question.title || `Soal ${index + 1}`;
        const points = Number(question.points) || 1;
        const type = xmlQuestionType(question);
        const parts = [
            `<question type="${type}">`,
            `  <name><text>${cdata(title)}</text></name>`,
            `  <questiontext format="html"><text>${cdata(question.textHtml || '')}</text></questiontext>`,
            `  <defaultgrade>${points}</defaultgrade>`,
        ];

        if (question.feedback) {
            parts.push(`  <generalfeedback format="html"><text>${cdata(question.feedback)}</text></generalfeedback>`);
        }

        if (type === 'matching') {
            (question.pairs || []).forEach(pair => {
                parts.push(`  <subquestion format="html"><text>${cdata(pair.p)}</text><answer><text>${cdata(pair.r)}</text></answer></subquestion>`);
            });
        } else if (type === 'truefalse') {
            const correctText = htmlToPlainText(
                (question.options || []).find(option => option.key === String(question.correctOption || '').split(',')[0])?.text || ''
            ).toLowerCase();
            const isTrue = ['benar', 'true', 't', 'ya'].includes(correctText);
            parts.push(`  <answer fraction="${isTrue ? 100 : 0}"><text>true</text></answer>`);
            parts.push(`  <answer fraction="${isTrue ? 0 : 100}"><text>false</text></answer>`);
        } else if (type === 'multichoice') {
            const correctKeys = String(question.correctOption || '').split(',').map(value => value.trim()).filter(Boolean);
            (question.options || []).forEach(option => {
                const fraction = correctKeys.includes(option.key) ? 100 : 0;
                parts.push(`  <answer fraction="${fraction}" format="html"><text>${cdata(option.text)}</text></answer>`);
            });
        }

        parts.push('</question>');
        questionXml.push(parts.join('\n'));
    });

    return {
        content: questionXml.length > 0
            ? `<?xml version="1.0" encoding="UTF-8"?>\n<quiz>\n${questionXml.join('\n')}\n</quiz>\n`
            : '',
        warnings,
    };
}
