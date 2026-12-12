/**
 * Helper kecil untuk menjaga round-trip ekspor DOCX -> impor DOCX.
 *
 * Dipakai oleh endpoint ekspor dan parser impor supaya format yang ditulis
 * selalu sama dengan format yang dibaca (khusus matching & tabel pernyataan).
 */

export const OPTION_LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

/**
 * Buang tag strategi PGK dari baris "Ans:" agar tidak ikut terbaca sebagai
 * huruf kunci. Contoh: "A, B [PGK_STRICT]" -> "A, B".
 */
export function stripChoiceStrategyTags(value) {
    return String(value ?? '')
        .replace(/\[(?:PGK_STRICT|PGK_PARTIAL|PGK_ANY|PGK_ADDITIVE)\]/gi, '')
        .trim();
}

/**
 * Mapping kunci menjodohkan berdasarkan urutan premis/response yang diekspor.
 * Premis ke-i selalu dipasangkan dengan response ke-i karena keduanya ditulis
 * dari array `pairs` yang sama. Format: "1-A, 2-B, 3-C".
 */
export function buildMatchingAnswerLine(pairs = []) {
    return (Array.isArray(pairs) ? pairs : [])
        .map((_, index) => `${index + 1}-${OPTION_LETTERS[index] || 'A'}`)
        .join(', ');
}

/** Baris [COLS] untuk tabel pernyataan: "[COLS] Benar | Salah". */
export function buildMatrixColumnsLine(columns = []) {
    return `[COLS] ${(Array.isArray(columns) ? columns : [])
        .map(col => String(col?.label ?? col ?? '').trim())
        .filter(Boolean)
        .join(' | ')}`;
}
