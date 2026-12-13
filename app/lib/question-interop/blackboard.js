import { normalizeType, textToHtml, htmlOrText, letterAt, uniqueList } from './helpers';
import { choiceQuestion, essayQuestion } from './normalize';
import { parseDelimited, rowToDelimited } from './delimited';

const HEADER = ['Type', 'Question', 'A', 'B', 'C', 'D', 'E', 'Correct', 'Points'];

function normalizeCorrect(value, type, optionKeys) {
    const raw = String(value ?? '').trim();
    if (!raw) return [];
    if (type === 'true_false') {
        const upper = raw.toUpperCase();
        if (['TRUE', 'T', 'BENAR', 'A', '1'].includes(upper)) return ['A'];
        if (['FALSE', 'F', 'SALAH', 'B', '0'].includes(upper)) return ['B'];
        return [];
    }
    return uniqueList(raw
        .toUpperCase()
        .split(/[,;|]/)
        .map(value => value.trim())
        .filter(value => optionKeys.includes(value)));
}

export function parseBlackboard(content) {
    const rows = parseDelimited(content, '\t');
    const questions = [];
    const warnings = [];
    if (rows.length === 0) return { questions, warnings: ['File kosong.'] };

    let start = 0;
    let indexMap = { type: 0, question: 1, options: [2, 3, 4, 5, 6], correct: 7, points: 8 };
    const header = rows[0].map(value => String(value).trim().toLowerCase());
    if (header[0] === 'type' || header.includes('question')) {
        start = 1;
        const typeIndex = header.indexOf('type');
        const questionIndex = header.indexOf('question') >= 0 ? header.indexOf('question') : header.indexOf('pertanyaan');
        const correctIndex = header.indexOf('correct') >= 0 ? header.indexOf('correct') : header.indexOf('kunci');
        const pointsIndex = header.indexOf('points') >= 0 ? header.indexOf('points') : header.indexOf('bobot');
        const optionIndexes = ['a', 'b', 'c', 'd', 'e'].map(letter => header.indexOf(letter)).filter(index => index >= 0);
        indexMap = {
            type: typeIndex >= 0 ? typeIndex : 0,
            question: questionIndex >= 0 ? questionIndex : 1,
            options: optionIndexes.length > 0 ? optionIndexes : [2, 3, 4, 5, 6],
            correct: correctIndex >= 0 ? correctIndex : 7,
            points: pointsIndex >= 0 ? pointsIndex : 8,
        };
    }

    for (let rowIndex = start; rowIndex < rows.length; rowIndex += 1) {
        const row = rows[rowIndex];
        const type = normalizeType(row[indexMap.type]);
        const questionText = htmlOrText(row[indexMap.question] || '');
        if (!questionText) {
            warnings.push(`Baris ${rowIndex + 1}: pertanyaan kosong, dilewati.`);
            continue;
        }
        const points = Number(row[indexMap.points]) > 0 ? Number(row[indexMap.points]) : 1;
        const optionValues = indexMap.options.map(index => String(row[index] ?? '').trim()).filter(Boolean);

        if (type === 'essay') {
            questions.push(essayQuestion({
                textHtml: questionText,
                answerKey: row[indexMap.correct] || '',
                points,
            }));
            continue;
        }

        if (type === 'true_false') {
            const correct = normalizeCorrect(row[indexMap.correct], 'true_false', ['A', 'B']);
            if (correct.length === 0) {
                warnings.push(`Baris ${rowIndex + 1}: kunci benar/salah tidak valid, dilewati.`);
                continue;
            }
            questions.push(choiceQuestion({
                textHtml: questionText,
                type: 'true_false',
                options: { A: textToHtml('Benar'), B: textToHtml('Salah') },
                correctOption: correct[0],
                points,
            }));
            continue;
        }

        if (optionValues.length < 2) {
            warnings.push(`Baris ${rowIndex + 1}: opsi kurang dari dua, dilewati.`);
            continue;
        }

        const options = {};
        optionValues.forEach((value, index) => {
            options[letterAt(index)] = htmlOrText(value);
        });
        const optionKeys = Object.keys(options);
        const correct = normalizeCorrect(row[indexMap.correct], type, optionKeys);
        if (correct.length === 0) {
            warnings.push(`Baris ${rowIndex + 1}: kunci jawaban tidak valid, dilewati.`);
            continue;
        }

        questions.push(choiceQuestion({
            textHtml: questionText,
            type: type === 'multiple_choice_complex' || correct.length > 1 ? 'multiple_choice_complex' : 'multiple_choice',
            options,
            correctOption: correct.join(','),
            points,
        }));
    }

    return { questions, warnings };
}

export function generateBlackboard(questions) {
    const rows = [HEADER];
    const warnings = [];

    (questions || []).forEach((question, index) => {
        if (!['multiple_choice', 'multiple_choice_complex', 'true_false', 'essay'].includes(question.type)) {
            warnings.push(`Soal ${index + 1} dilewati: format Blackboard di sini mendukung MC, MA, TF, dan ESS.`);
            return;
        }

        if (question.type === 'essay') {
            rows.push([
                'ESS',
                question.textHtml || '',
                '', '', '', '', '',
                question.correctOption || '',
                String(question.points || 1),
            ]);
            return;
        }

        const type = question.type === 'true_false'
            ? 'TF'
            : question.type === 'multiple_choice_complex'
                ? 'MA'
                : 'MC';
        const optionValues = ['A', 'B', 'C', 'D', 'E'].map(letter => {
            const option = (question.options || []).find(item => item.key === letter);
            return option?.text || '';
        });
        rows.push([
            type,
            question.textHtml || '',
            ...optionValues,
            question.correctOption || '',
            String(question.points || 1),
        ]);
    });

    return {
        content: rows.map(row => rowToDelimited(row, '\t')).join('\n') + '\n',
        warnings,
    };
}
