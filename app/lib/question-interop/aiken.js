import { htmlToPlainText, textToHtml, uniqueList } from './helpers';

export function parseAiken(content) {
    const source = String(content ?? '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    const lines = source.split('\n');
    const questions = [];
    const warnings = [];
    let buffer = [];

    const finalize = (answerLine, lineNumber) => {
        const clean = buffer.map(line => line.trimEnd());
        buffer = [];
        const nonEmpty = clean.filter(line => line.trim() !== '');
        if (nonEmpty.length === 0) return;

        const answerMatch = answerLine.match(/^\s*ANSWER\s*:\s*([A-Z](?:\s*[,;]\s*[A-Z])*)\s*$/i);
        if (!answerMatch) {
            warnings.push(`Baris ${lineNumber}: format ANSWER tidak valid, soal dilewati.`);
            return;
        }

        const options = {};
        const questionLines = [];
        nonEmpty.forEach(line => {
            const match = line.match(/^([A-Za-z])[.)]\s+(.+)$/);
            if (match) {
                options[match[1].toUpperCase()] = match[2].trim();
            } else {
                questionLines.push(line.trim());
            }
        });

        const optionKeys = Object.keys(options).sort();
        if (questionLines.length === 0 || optionKeys.length < 2) {
            warnings.push(`Baris ${lineNumber}: soal Aiken tidak memiliki pertanyaan/opsi yang cukup.`);
            return;
        }

        const keyMap = new Map(optionKeys.map((key, index) => [key, String.fromCharCode(65 + index)]));
        const optionObject = {};
        optionKeys.forEach(key => {
            optionObject[keyMap.get(key)] = textToHtml(options[key]);
        });

        const correctKeys = uniqueList(answerMatch[1]
            .toUpperCase()
            .split(/[,;]/)
            .map(value => value.trim())
            .filter(value => keyMap.has(value))
            .map(value => keyMap.get(value)));

        if (correctKeys.length === 0) {
            warnings.push(`Baris ${lineNumber}: kunci jawaban Aiken tidak cocok dengan opsi.`);
            return;
        }

        questions.push({
            questionText: textToHtml(questionLines.join('\n')),
            options: optionObject,
            correctOption: correctKeys.join(','),
            questionType: correctKeys.length > 1 ? 'multiple_choice_complex' : 'multiple_choice',
            points: 1,
            scoringStrategy: 'standard',
            scoringMetadata: null,
        });
    };

    for (let index = 0; index < lines.length; index += 1) {
        const line = lines[index];
        if (/^\s*ANSWER\s*:/i.test(line)) {
            finalize(line, index + 1);
            continue;
        }
        buffer.push(line);
    }

    if (buffer.some(line => line.trim() !== '')) {
        warnings.push('Blok soal terakhir tidak memiliki baris ANSWER dan dilewati.');
    }

    return { questions, warnings };
}

export function generateAiken(questions) {
    const blocks = [];
    const warnings = [];

    (questions || []).forEach((question, index) => {
        const type = question.type;
        const options = question.options || [];
        const correct = String(question.correctOption || '').split(',').map(value => value.trim()).filter(Boolean);
        if (!['multiple_choice', 'true_false'].includes(type) || options.length < 2 || correct.length !== 1) {
            warnings.push(`Soal ${index + 1} dilewati: Aiken hanya mendukung pilihan ganda dengan satu kunci.`);
            return;
        }

        const questionText = htmlToPlainText(question.textHtml);
        if (!questionText) {
            warnings.push(`Soal ${index + 1} dilewati: teks soal kosong.`);
            return;
        }

        const lines = [questionText];
        options.forEach((option, optionIndex) => {
            const plain = htmlToPlainText(option.text).replace(/\s*\n+\s*/g, ' ').trim();
            lines.push(`${String.fromCharCode(65 + optionIndex)}. ${plain}`);
        });
        lines.push(`ANSWER: ${correct[0].toUpperCase()}`);
        blocks.push(lines.join('\n'));
    });

    return {
        content: blocks.length > 0 ? `${blocks.join('\n\n')}\n` : '',
        warnings,
    };
}
