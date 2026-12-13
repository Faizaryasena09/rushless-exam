import { parseAiken, generateAiken } from './aiken';
import { parseGift, generateGift } from './gift';
import { parseMoodleXml, generateMoodleXml } from './moodle-xml';
import { parseBlackboard, generateBlackboard } from './blackboard';
import { parseCsv, generateCsv } from './csv';
import { questionToInterop } from './normalize';
import { getInteropTemplate } from './templates';
import { INTEROP_FORMATS, INTEROP_FORMAT_LIST, getInteropFormat } from './formats';

const PARSERS = {
    aiken: parseAiken,
    gift: parseGift,
    moodle_xml: parseMoodleXml,
    blackboard: parseBlackboard,
    csv: parseCsv,
};

const GENERATORS = {
    aiken: generateAiken,
    gift: generateGift,
    moodle_xml: generateMoodleXml,
    blackboard: generateBlackboard,
    csv: generateCsv,
};

export { INTEROP_FORMATS, INTEROP_FORMAT_LIST, getInteropFormat, questionToInterop, getInteropTemplate };

export function importQuestionContent(format, content) {
    const parser = PARSERS[format];
    if (!parser) {
        return { questions: [], warnings: [`Format "${format}" tidak dikenal.`] };
    }
    return parser(content);
}

export function exportQuestionContent(format, questions) {
    const generator = GENERATORS[format];
    if (!generator) {
        return { content: '', warnings: [`Format "${format}" tidak dikenal.`] };
    }
    const normalized = (questions || []).map(question => (
        question && question.textHtml !== undefined ? question : questionToInterop(question)
    ));
    return generator(normalized);
}

export function summarizeQuestionTypes(questions) {
    return (questions || []).reduce((acc, question) => {
        const type = question.questionType || question.type || 'multiple_choice';
        acc[type] = (acc[type] || 0) + 1;
        return acc;
    }, {});
}
