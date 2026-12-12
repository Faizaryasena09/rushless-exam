/**
 * Shared scoring logic for questions
 */

import { MATRIX_TYPE, getMatrixKeys } from './matrix';

/** Hitung jumlah opsi yang benar-benar tersedia pada soal PGK. */
function countOptionKeys(options) {
    try {
        let parsed = typeof options === 'string' ? JSON.parse(options) : options;
        if (typeof parsed === 'string') parsed = JSON.parse(parsed);
        if (Array.isArray(parsed)) return parsed.length;
        if (parsed && typeof parsed === 'object') return Object.keys(parsed).length;
    } catch {
        // Data lama bisa berbentuk tidak standar; biarkan fallback di bawah.
    }
    return 0;
}

export function calculateQuestionScore(qInfo, studentAnswer) {
    if (studentAnswer === undefined || studentAnswer === null || studentAnswer === '') {
        return 0;
    }

    let earnedForThisQuestion = 0;

    if (qInfo.type === 'multiple_choice_complex') {
        const correctKeys = [...new Set(qInfo.correct.split(',').map(k => k.trim()).filter(k => k))];
        // PENTING: string jawaban berasal dari client, jadi bisa berisi key duplikat
        // (mis. "A,A,A"). Tanpa dedupe, pgk_additive bisa menambah nilai berkali-kali.
        const studentKeys = [...new Set(studentAnswer.split(',').map(k => k.trim()).filter(k => k))];
        
        // Use Sets for order-independent comparison
        const correctSet = new Set(correctKeys);
        const studentSet = new Set(studentKeys);
        
        const correctPicked = studentKeys.filter(k => correctSet.has(k)).length;
        const incorrectPicked = studentKeys.filter(k => !correctSet.has(k)).length;
        const allOptionCount = countOptionKeys(qInfo.options);
        // Jumlah distraktor = semua opsi - kunci. Penalti dinormalisasi ke
        // jumlah distraktor supaya memilih SEMUA opsi selalu menghasilkan
        // correctRatio=1 dan wrongRatio=1 -> skor 0 (tidak bisa dicurangi).
        const distractorCount = Math.max(0, allOptionCount - correctKeys.length);
        const correctRatio = correctKeys.length > 0 ? correctPicked / correctKeys.length : 0;
        const wrongRatio = incorrectPicked === 0
            ? 0
            : (distractorCount > 0 ? incorrectPicked / distractorCount : 1);
        const penalizedRatio = Math.max(0, Math.min(1, correctRatio - wrongRatio));

        if (qInfo.strategy === 'pgk_strict') {
            // Strict: All correct must be selected AND no incorrect ones
            const isPerfect = correctKeys.length === studentKeys.length && 
                             correctKeys.every(k => studentSet.has(k)) &&
                             incorrectPicked === 0;
            
            if (isPerfect) {
                earnedForThisQuestion = qInfo.points;
            }
        } else if (qInfo.strategy === 'pgk_any') {
            // Any Match: At least 1 correct must be selected AND no incorrect ones.
            if (correctPicked > 0 && incorrectPicked === 0) {
                earnedForThisQuestion = qInfo.points;
            }
        } else if (qInfo.strategy === 'pgk_additive') {
            // Additive tetap memberi poin proporsional untuk kunci yang dipilih,
            // tetapi opsi salah kini mengurangi secara proporsional terhadap
            // distraktor. Konsekuensinya: centang semua opsi = 0 poin.
            earnedForThisQuestion = penalizedRatio * qInfo.points;
        } else {
            // Proportional Partial (pgk_partial): sama-sama memakai penalti
            // proporsional distraktor agar tidak bisa dicurangi dengan
            // mencentang seluruh opsi.
            earnedForThisQuestion = penalizedRatio * qInfo.points;
        }
    } else if (qInfo.type === 'essay') {
        const keywords = qInfo.metadata.keywords || [];
        if (qInfo.strategy === 'essay_any_keyword') {
            // Any Keyword: Full points if at least 1 keyword matches
            if (keywords.length > 0) {
                const cleanAnswer = studentAnswer
                    .replace(/<[^>]+>/g, ' ')
                    .replace(/&nbsp;/g, ' ')
                    .replace(/\s+/g, ' ')
                    .toLowerCase()
                    .trim();

                const isAnyMatch = keywords.some(kw => {
                    const cleanKw = kw.trim().toLowerCase();
                    return cleanKw && cleanAnswer.includes(cleanKw);
                });
                
                if (isAnyMatch) {
                    earnedForThisQuestion = qInfo.points;
                }
            }
        } else if (qInfo.strategy === 'essay_strict_keywords') {
            // Strict Keywords: Full points ONLY if ALL keywords match
            if (keywords.length > 0) {
                const cleanAnswer = studentAnswer
                    .replace(/<[^>]+>/g, ' ')
                    .replace(/&nbsp;/g, ' ')
                    .replace(/\s+/g, ' ')
                    .toLowerCase()
                    .trim();

                const allMatch = keywords.every(kw => {
                    const cleanKw = kw.trim().toLowerCase();
                    return cleanKw && cleanAnswer.includes(cleanKw);
                });
                
                if (allMatch) {
                    earnedForThisQuestion = qInfo.points;
                }
            }
        } else if (qInfo.strategy === 'essay_keywords') {
            // Keyword Ratio (Standard): Proportional points based on match count
            if (keywords.length > 0) {
                const cleanAnswer = studentAnswer
                    .replace(/<[^>]+>/g, ' ')
                    .replace(/&nbsp;/g, ' ')
                    .replace(/\s+/g, ' ')
                    .toLowerCase()
                    .trim();

                let matchCount = 0;
                keywords.forEach(kw => {
                    const cleanKw = kw.trim().toLowerCase();
                    if (cleanKw && cleanAnswer.includes(cleanKw)) {
                        matchCount++;
                    }
                });
                
                earnedForThisQuestion = (matchCount / keywords.length) * qInfo.points;
            }
        }
 else {
            // Manual grading remains manual (0 or previously set)
            // Note: If we had a column for manual score, we'd handle it here.
            earnedForThisQuestion = 0; 
        }
    } else if (qInfo.type === 'matching') {
        try {
            // Robust parsing for options (detect double stringification)
            let parsedCorrect = typeof qInfo.options === 'string' ? JSON.parse(qInfo.options) : (qInfo.options || {});
            if (typeof parsedCorrect === 'string') {
                parsedCorrect = JSON.parse(parsedCorrect);
            }
            const correctPairs = parsedCorrect.pairs || [];
            
            // Robust parsing for studentAnswer (detect double stringification)
            let studentChoices = typeof studentAnswer === 'string' ? JSON.parse(studentAnswer) : (studentAnswer || {});
            if (typeof studentChoices === 'string') {
                studentChoices = JSON.parse(studentChoices);
            }
            
            if (correctPairs.length > 0) {
                let matches = 0;
                correctPairs.forEach(pair => {
                    // Check if student's choice for this premise (pair.id) matches the correct response (pair.r)
                    if (studentChoices[pair.id] === pair.r) {
                        matches++;
                    }
                });
                earnedForThisQuestion = (matches / correctPairs.length) * qInfo.points;
            }
        } catch (e) {
            console.error("Scoring error for matching question:", e);
            earnedForThisQuestion = 0;
        }
    } else if (qInfo.type === MATRIX_TYPE) {
        // Kunci per baris disimpan di scoring_metadata.matrixKeys (index = urutan baris).
        // Jawaban siswa disimpan sebagai JSON string { itemId: columnKey }.
        // matrixItemIds needed untuk menyelaraskan key jawaban dengan baris yang benar,
        // karena index baris bisa berubah bila admin menambah/menghapus pernyataan.
        const correctKeys = getMatrixKeys(qInfo.metadata);
        const itemIds = Array.isArray(qInfo.metadata.matrixItemIds) ? qInfo.metadata.matrixItemIds : [];
        const totalRows = correctKeys.length;

        if (totalRows > 0) {
            let studentChoices = {};
            try {
                studentChoices = typeof studentAnswer === 'string' ? JSON.parse(studentAnswer) : (studentAnswer || {});
                if (typeof studentChoices === 'string') {
                    studentChoices = JSON.parse(studentChoices);
                }
            } catch {
                studentChoices = {};
            }
            if (!studentChoices || typeof studentChoices !== 'object' || Array.isArray(studentChoices)) {
                studentChoices = {};
            }

            let matches = 0;
            correctKeys.forEach((correctKey, index) => {
                const itemId = itemIds[index];
                // Prioritas: id baris permanen. Bila data lama tidak punya
                // matrix_items/matrixItemIds, fallback ke index baris (0-based),
                // string index, atau id default "rN" yang dipakai normalizeMatrixItems.
                const candidateKeys = [];
                if (itemId) candidateKeys.push(String(itemId));
                candidateKeys.push(String(index), `r${index + 1}`);
                const answerKey = candidateKeys.find(key =>
                    Object.prototype.hasOwnProperty.call(studentChoices, key)
                );
                if (answerKey !== undefined && studentChoices[answerKey] === correctKey) {
                    matches++;
                }
            });

            if (qInfo.strategy === 'matrix_strict') {
                // Semua baris harus benar, kalau tidak 0.
                earnedForThisQuestion = matches >= totalRows ? qInfo.points : 0;
            } else {
                earnedForThisQuestion = (matches / totalRows) * qInfo.points;
            }
        }
    } else {
        // multiple_choice or true_false
        if (studentAnswer === qInfo.correct) {
            earnedForThisQuestion = qInfo.points;
        }
    }

    // Pengaman: nilai tidak boleh negatif dan tidak boleh melebihi poin maksimal.
    // Untuk input normal clamp ini tidak mengubah apa pun.
    const maxPoints = Number(qInfo.points) || 0;
    if (!Number.isFinite(earnedForThisQuestion)) return 0;
    if (earnedForThisQuestion < 0) return 0;
    if (earnedForThisQuestion > maxPoints) return maxPoints;

    return earnedForThisQuestion;
}
