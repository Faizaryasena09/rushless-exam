export const INTEROP_FORMATS = {
    aiken: {
        id: 'aiken',
        label: 'Aiken Format',
        extension: 'txt',
        mime: 'text/plain; charset=utf-8',
        accept: '.txt,text/plain',
        description: 'Pilihan ganda ringan untuk Moodle/CBT umum.',
        supports: 'Pilihan ganda',
    },
    gift: {
        id: 'gift',
        label: 'Moodle GIFT',
        extension: 'txt',
        mime: 'text/plain; charset=utf-8',
        accept: '.txt,.gift,text/plain',
        description: 'PG, PG kompleks, benar/salah, menjodohkan, dan esai.',
        supports: 'PG, PGK, TF, Matching, Esai',
    },
    moodle_xml: {
        id: 'moodle_xml',
        label: 'Moodle XML',
        extension: 'xml',
        mime: 'application/xml; charset=utf-8',
        accept: '.xml,application/xml,text/xml',
        description: 'Pertukaran penuh LMS/CBT dengan bobot dan feedback.',
        supports: 'PG, PGK, TF, Matching, Esai',
    },
    blackboard: {
        id: 'blackboard',
        label: 'Blackboard / ExamView',
        extension: 'txt',
        mime: 'text/plain; charset=utf-8',
        accept: '.txt,text/plain',
        description: 'Tab-delimited untuk ExamView dan Blackboard (MC, MA, TF, ESS).',
        supports: 'MC, MA, TF, ESS',
    },
    csv: {
        id: 'csv',
        label: 'CSV Universal',
        extension: 'csv',
        mime: 'text/csv; charset=utf-8',
        accept: '.csv,text/csv',
        description: 'Template spreadsheet lintas platform dengan BOM Excel.',
        supports: 'PG, PGK, TF, Esai',
    },
};

export const INTEROP_FORMAT_LIST = Object.values(INTEROP_FORMATS);

export function getInteropFormat(format) {
    return INTEROP_FORMATS[format] || null;
}
