const NAMED_ENTITIES = {
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'",
    nbsp: ' ',
};

export function decodeEntities(value) {
    return String(value ?? '').replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (match, entity) => {
        if (entity[0] === '#') {
            const isHex = entity[1]?.toLowerCase() === 'x';
            const code = Number.parseInt(isHex ? entity.slice(2) : entity.slice(1), isHex ? 16 : 10);
            return Number.isFinite(code) ? String.fromCodePoint(code) : match;
        }
        return NAMED_ENTITIES[entity.toLowerCase()] ?? match;
    });
}

export function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

export function htmlToPlainText(html) {
    const normalized = String(html ?? '')
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/(p|div|li|tr|h[1-6])>/gi, '\n')
        .replace(/<li[^>]*>/gi, '• ')
        .replace(/<[^>]+>/g, '');
    return decodeEntities(normalized)
        .replace(/\r\n/g, '\n')
        .replace(/\r/g, '\n')
        .replace(/[ \t]+\n/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}

export function textToHtml(text) {
    const normalized = String(text ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
    if (!normalized) return '';
    return normalized
        .split(/\n{2,}/)
        .map(block => `<p>${block.split('\n').map(line => escapeHtml(line)).join('<br>')}</p>`)
        .join('');
}

/**
 * Sanitasi ringan untuk HTML yang datang dari Moodle/GIFT/XML.
 * Hanya membuang elemen aktif dan atribut event; formatting dasar tetap aman
 * dirender di Jodit maupun layar ujian.
 */
export function sanitizeImportedHtml(value) {
    let html = String(value ?? '');
    html = html.replace(/<\s*(script|style|iframe|object|embed|form|input|button|textarea|select|option|link|meta)[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, '');
    html = html.replace(/<\s*(script|style|iframe|object|embed|form|input|button|textarea|select|option|link|meta)[^>]*\/?\s*>/gi, '');
    html = html.replace(/\s+on[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '');
    html = html.replace(/\s+(href|src)\s*=\s*("|')\s*javascript:[^"']*\2/gi, ' $1="#"');
    return html.trim();
}

export function htmlOrText(value) {
    const raw = String(value ?? '').trim();
    if (!raw) return '';
    if (/<[a-z][\s\S]*>/i.test(raw)) return sanitizeImportedHtml(raw);
    return textToHtml(raw);
}

export function normalizeType(value) {
    const type = String(value ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');
    if (['mc', 'pg', 'multiple_choice', 'pilihan_ganda'].includes(type)) return 'multiple_choice';
    if (['ma', 'pgk', 'multiple_choice_complex', 'pg_kompleks', 'kompleks'].includes(type)) return 'multiple_choice_complex';
    if (['tf', 'true_false', 'truefalse', 'benar_salah', 'bs'].includes(type)) return 'true_false';
    if (['ess', 'essay', 'esai', 'uraian'].includes(type)) return 'essay';
    if (['match', 'matching', 'menjodohkan', 'jodoh'].includes(type)) return 'matching';
    return 'multiple_choice';
}

export function letterAt(index) {
    return String.fromCharCode(65 + index);
}

export function uniqueList(values) {
    return [...new Set(values.filter(value => value !== null && value !== undefined && String(value).trim() !== ''))];
}
