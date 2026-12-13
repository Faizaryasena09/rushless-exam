import { normalizeType, textToHtml, htmlOrText, letterAt, uniqueList } from './helpers';
import { choiceQuestion, essayQuestion } from './normalize';
import { parseDelimited, rowToDelimited } from './delimited';

const HEADER = ['Tipe', 'Pertanyaan', 'Opsi A', 'Opsi B', 'Opsi C', 'Opsi D', 'Opsi E', 'Kunci', 'Bobot'];

const HEADER_ALIASES = {
    type: ['tipe', 'type', 'jenis'],
    question: ['pertanyaan', 'question', 'soal'],
    a: ['opsi a', 'option a', 'a'],
    b: ['opsi b', 'option b', 'b'],
    c: ['opsi c', 'option c', 'c'],
    d: ['opsi d', 'option d', 'd'],
    e: ['opsi e', 'option e', 'e'],
    correct: ['kunci', 'correct', 'answer', 'jawaban'],
    points: ['bobot', 'points', 'poin', 'score'],
};

function indexOfAlias(header, aliases) {
    return header.findIndex(value => aliases.includes(value));
}

function parseLetters(value, optionKeys, type) {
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

export function parseCsv(content) {
    const rows = parseDelimited(content, ',');
    const questions = [];
    const warnings = [];
    if (rows.length === 0) return { questions, warnings: ['File CSV kosong.'] };

    const header = rows[0].map(value => String(value).trim().toLowerCase());
    const hasHeader = header.some(value => HEADER_ALIASES.type.includes(value));
    const start = hasHeader ? 1 : 0;
    const indexes = {
        type: hasHeader ? indexOfAlias(header, HEADER_ALIASES.type) : 0,
        question: hasHeader ? indexOfAlias(header, HEADER_ALIASES.question) : 1,
        a: hasHeader ? indexOfAlias(header, HEADER_ALIASES.a) : 2,
        b: hasHeader ? indexOfAlias(header, HEADER_ALIASES.b) : 3,
        c: hasHeader ? indexOfAlias(header, HEADER_ALIASES.c) : 4,
        d: hasHeader ? indexOfAlias(header, HEADER_ALIASES.d) : 5,
        e: hasHeader ? indexOfAlias(header, HEADER_ALIASES.e) : 6,
        correct: hasHeader ? indexOfAlias(header, HEADER_ALIASES.correct) : 7,
        points: hasHeader ? indexOfAlias(header, HEADER_ALIASES.points) : 8,
    };

    for (let rowIndex = start; rowIndex < rows.length; rowIndex += 1) {
        const row = rows[rowIndex];
        const type = normalizeType(row[indexes.type]);
        const questionText = htmlOrText(row[indexes.question] || '');
        if (!questionText) {
            warnings.push(`Baris ${rowIndex + 1}: pertanyaan kosong, dilewati.`);
            continue;
        }
        const points = Number(row[indexes.points]) > 0 ? Number(row[indexes.points]) : 1;

        if (type === 'essay') {
            questions.push(essayQuestion({
                textHtml: questionText,
                answerKey: row[indexes.correct] || '',
                points,
            }));
            continue;
        }

        if (type === 'true_false') {
            const correct = parseLetters(row[indexes.correct], ['A', 'B'], 'true_false');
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

        if (type === 'matching') {
            warnings.push(`Baris ${rowIndex + 1}: CSV Universal belum mendukung soal menjodohkan.`);
            continue;
        }

        const optionValues = [indexes.a, indexes.b, indexes.c, indexes.d, indexes.e]
            .map(index => (index >= 0 ? String(row[index] ?? '').trim() : ''))
            .filter(Boolean);
        if (optionValues.length < 2) {
            warnings.push(`Baris ${rowIndex + 1}: opsi kurang dari dua, dilewati.`);
            continue;
        }

        const options = {};
        optionValues.forEach((value, index) => {
            options[letterAt(index)] = htmlOrText(value);
        });
        const correct = parseLetters(row[indexes.correct], Object.keys(options), type);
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

export function generateCsv(questions) {
    const rows = [HEADER];
    const warnings = [];

    (questions || []).forEach((question, index) => {
        if (!['multiple_choice', 'multiple_choice_complex', 'true_false', 'essay'].includes(question.type)) {
            warnings.push(`Soal ${index + 1} dilewati: CSV Universal belum mendukung menjodohkan/tabel pernyataan.`);
            return;
        }

        if (question.type === 'essay') {
            rows.push([
                'ESAI',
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
                ? 'PGK'
                : 'PG';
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
        content: `\uFEFF${rows.map(row => rowToDelimited(row, ',')).join('\n')}\n`,
        warnings,
    };
}
