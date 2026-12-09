import { query, transaction } from './db';
import { archiveTempAnswers, ensureArchiveTable } from './temp-archive';
import { gradeAnswers, upsertStudentAnswers } from './grading';
import { invalidateExamCache } from './exams';
import { logActivity } from './logger';

/**
 * ARSIP UJIAN TERHAPUS
 * ====================
 * Sebelum `DELETE FROM rhs_exams` dijalankan, seluruh struktur ujian
 * (metadata, settings, kelas, soal, attempt, dan nilai siswa) disimpan ke
 * `rhs_deleted_exams_archive` tanpa foreign key agar tetap aman dan dapat
 * dipulihkan kembali sewaktu-waktu (termasuk saat ujian sudah terhapus).
 */

let tableEnsured = false;

export async function ensureDeletedExamArchiveTable() {
    if (tableEnsured) return true;
    try {
        await query({
            query: `
                CREATE TABLE IF NOT EXISTS rhs_deleted_exams_archive (
                    id INT AUTO_INCREMENT PRIMARY KEY,
                    original_exam_id INT NOT NULL,
                    exam_name VARCHAR(255) NOT NULL,
                    subject_name VARCHAR(255) NULL,
                    exam_data LONGTEXT NOT NULL,
                    settings_data LONGTEXT NULL,
                    classes_data LONGTEXT NULL,
                    questions_data LONGTEXT NOT NULL,
                    attempts_data LONGTEXT NOT NULL,
                    student_answers_data LONGTEXT NOT NULL,
                    question_count INT NOT NULL DEFAULT 0,
                    attempt_count INT NOT NULL DEFAULT 0,
                    deleted_by VARCHAR(255) NULL,
                    deleted_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    restored_exam_id INT NULL DEFAULT NULL,
                    restored_at DATETIME NULL DEFAULT NULL,
                    restored_by VARCHAR(255) NULL DEFAULT NULL,
                    INDEX idx_original_exam (original_exam_id),
                    INDEX idx_deleted_at (deleted_at)
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
            `,
            values: []
        });
        tableEnsured = true;
    } catch (err) {
        console.error('[ExamArchive] Gagal membuat tabel rhs_deleted_exams_archive:', err.message);
    }
    return tableEnsured;
}

function parseJsonCol(val, fallback) {
    if (val === null || val === undefined) return fallback;
    if (typeof val === 'object') return val;
    try {
        return JSON.parse(val);
    } catch {
        return fallback;
    }
}

/**
 * Ambil snapshot lengkap ujian sebelum dihapus dari `rhs_exams`.
 * Wajib dipanggil di dalam transaksi (`txQuery`) sebelum `DELETE FROM rhs_exams`.
 */
export async function archiveExamBeforeDelete(txQuery, examId, deletedBy = null) {
    const examRows = await txQuery({
        query: `SELECT e.*, s.name AS subject_name
                FROM rhs_exams e
                LEFT JOIN rhs_subjects s ON s.id = e.subject_id
                WHERE e.id = ?`,
        values: [examId]
    });
    if (!examRows || examRows.length === 0) return null;

    const exam = examRows[0];
    const subjectName = exam.subject_name || null;
    const examPayload = { ...exam };
    delete examPayload.subject_name;

    const settingsRows = await txQuery({
        query: 'SELECT * FROM rhs_exam_settings WHERE exam_id = ?',
        values: [examId]
    });
    const classesRows = await txQuery({
        query: 'SELECT class_id FROM rhs_exam_classes WHERE exam_id = ?',
        values: [examId]
    });
    const questionsRows = await txQuery({
        query: 'SELECT * FROM rhs_exam_questions WHERE exam_id = ? ORDER BY sort_order ASC, id ASC',
        values: [examId]
    });
    const attemptsRows = await txQuery({
        query: 'SELECT * FROM rhs_exam_attempts WHERE exam_id = ? ORDER BY id ASC',
        values: [examId]
    });
    const studentAnswersRows = await txQuery({
        query: 'SELECT * FROM rhs_student_answer WHERE exam_id = ? ORDER BY attempt_id ASC, question_id ASC',
        values: [examId]
    });

    // Selamatkan juga jawaban sementara (in_progress) yang belum masuk arsip
    const inProgressAttempts = attemptsRows.filter(a => a.status === 'in_progress');
    for (const att of inProgressAttempts) {
        await archiveTempAnswers(txQuery, {
            userId: att.user_id,
            examId,
            attemptId: att.id,
            reason: 'safeguard'
        });
    }

    const insertRes = await txQuery({
        query: `INSERT INTO rhs_deleted_exams_archive (
                    original_exam_id, exam_name, subject_name,
                    exam_data, settings_data, classes_data,
                    questions_data, attempts_data, student_answers_data,
                    question_count, attempt_count, deleted_by, deleted_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())`,
        values: [
            Number(examId),
            exam.exam_name,
            subjectName,
            JSON.stringify(examPayload),
            settingsRows.length ? JSON.stringify(settingsRows[0]) : null,
            JSON.stringify(classesRows.map(c => c.class_id)),
            JSON.stringify(questionsRows),
            JSON.stringify(attemptsRows),
            JSON.stringify(studentAnswersRows),
            questionsRows.length,
            attemptsRows.length,
            deletedBy
        ]
    });

    return {
        archiveId: insertRes.insertId,
        originalExamId: Number(examId),
        examName: exam.exam_name,
        questionCount: questionsRows.length,
        attemptCount: attemptsRows.length,
        answerCount: studentAnswersRows.length
    };
}

/**
 * Ambil metadata snapshot ujian terhapus terbaru untuk sebuah exam_id.
 */
export async function getDeletedExamSnapshot(originalExamId, archiveId = null) {
    await ensureDeletedExamArchiveTable();
    const row = archiveId
        ? await query({
            query: 'SELECT * FROM rhs_deleted_exams_archive WHERE id = ? AND original_exam_id = ?',
            values: [archiveId, originalExamId],
            one: true
        })
        : await query({
            query: `SELECT * FROM rhs_deleted_exams_archive
                    WHERE original_exam_id = ?
                    ORDER BY (restored_exam_id IS NULL) DESC, id DESC
                    LIMIT 1`,
            values: [originalExamId],
            one: true
        });
    return row || null;
}

/**
 * Pulihkan ujian yang sudah dihapus beserta soal, pengaturan, kelas,
 * attempt, dan nilai/jawaban siswanya.
 */
export async function restoreDeletedExam({
    originalExamId,
    archiveId = null,
    restoreAnswers = true,
    includeArchiveAttempts = false,
    regradeAfterRestore = false,
    restoreAsArchived = false,
    adminUserId = null,
    adminUsername = null
}) {
    await ensureDeletedExamArchiveTable();
    await ensureArchiveTable();

    const snapshot = await getDeletedExamSnapshot(originalExamId, archiveId);
    if (!snapshot) {
        throw new Error('Snapshot ujian tidak ditemukan di arsip. Ujian mungkin dihapus sebelum fitur arsip ujian aktif atau sudah kedaluwarsa.');
    }

    const examData = parseJsonCol(snapshot.exam_data, null);
    if (!examData) {
        throw new Error('Data ujian di snapshot rusak atau kosong.');
    }
    const settingsData = parseJsonCol(snapshot.settings_data, null);
    const classIds = parseJsonCol(snapshot.classes_data, []);
    const questionsData = parseJsonCol(snapshot.questions_data, []);
    const attemptsData = parseJsonCol(snapshot.attempts_data, []);
    const studentAnswersData = parseJsonCol(snapshot.student_answers_data, []);

    const existingWithOriginalId = await query({
        query: 'SELECT id, exam_name FROM rhs_exams WHERE id = ?',
        values: [originalExamId],
        one: true
    });

    if (existingWithOriginalId && snapshot.restored_exam_id && Number(snapshot.restored_exam_id) === Number(originalExamId)) {
        throw new Error(`Ujian "${existingWithOriginalId.exam_name}" (#${originalExamId}) sudah dipulihkan sebelumnya.`);
    }

    const useOriginalExamId = !existingWithOriginalId;

    const result = await transaction(async (txQuery) => {
        // 1. Validasi FK opsional (subject_id, category_id)
        let safeSubjectId = examData.subject_id || null;
        if (safeSubjectId) {
            const subj = await txQuery({ query: 'SELECT id FROM rhs_subjects WHERE id = ?', values: [safeSubjectId] });
            if (!subj.length) safeSubjectId = null;
        }

        let safeCategoryId = examData.category_id || null;
        if (safeCategoryId) {
            try {
                const cat = await txQuery({ query: 'SELECT id FROM rhs_exam_categories WHERE id = ?', values: [safeCategoryId] });
                if (!cat.length) safeCategoryId = null;
            } catch {
                safeCategoryId = null;
            }
        }

        // 2. Insert ke rhs_exams (pertahankan ID asli bila belum terpakai)
        const examCols = [
            ...(useOriginalExamId ? ['id'] : []),
            'exam_name', 'description', 'subject_id', 'shuffle_questions', 'shuffle_answers',
            'timer_mode', 'duration_minutes', 'min_time_minutes', 'max_attempts',
            'scoring_mode', 'total_target_score', 'auto_distribute',
            'is_archived', 'archived_at'
        ];
        const examVals = [
            ...(useOriginalExamId ? [Number(originalExamId)] : []),
            examData.exam_name,
            examData.description || null,
            safeSubjectId,
            examData.shuffle_questions ? 1 : 0,
            examData.shuffle_answers ? 1 : 0,
            examData.timer_mode || 'async',
            examData.duration_minutes ?? 60,
            examData.min_time_minutes ?? 0,
            examData.max_attempts ?? 1,
            examData.scoring_mode || 'raw',
            examData.total_target_score ?? 0,
            examData.auto_distribute !== undefined ? (examData.auto_distribute ? 1 : 0) : 1,
            restoreAsArchived ? 1 : 0,
            restoreAsArchived ? new Date() : null
        ];

        if ('category_id' in examData) {
            examCols.push('category_id');
            examVals.push(safeCategoryId);
        }

        const insertExam = await txQuery({
            query: `INSERT INTO rhs_exams (${examCols.join(', ')}) VALUES (${examCols.map(() => '?').join(', ')})`,
            values: examVals
        });
        const targetExamId = useOriginalExamId ? Number(originalExamId) : insertExam.insertId;

        // 3. Pulihkan rhs_exam_settings
        if (settingsData) {
            await txQuery({
                query: `INSERT INTO rhs_exam_settings (
                            exam_id, start_time, end_time, require_safe_browser, require_seb,
                            show_instructions, instruction_type, custom_instructions,
                            show_result, show_analysis, require_all_answered, require_token,
                            token_type, current_token, violation_action, seb_config_key,
                            require_geschool, geschool_exit_password
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                values: [
                    targetExamId,
                    settingsData.start_time || null,
                    settingsData.end_time || null,
                    settingsData.require_safe_browser ? 1 : 0,
                    settingsData.require_seb ? 1 : 0,
                    settingsData.show_instructions ? 1 : 0,
                    settingsData.instruction_type || 'template',
                    settingsData.custom_instructions || null,
                    settingsData.show_result ? 1 : 0,
                    settingsData.show_analysis ? 1 : 0,
                    settingsData.require_all_answered ? 1 : 0,
                    settingsData.require_token ? 1 : 0,
                    settingsData.token_type || 'static',
                    settingsData.current_token || null,
                    settingsData.violation_action || 'abaikan',
                    settingsData.seb_config_key || null,
                    settingsData.require_geschool ? 1 : 0,
                    settingsData.geschool_exit_password || null
                ]
            });
        }

        // 4. Pulihkan rhs_exam_classes (hanya class yang masih ada)
        if (Array.isArray(classIds) && classIds.length > 0) {
            const validClassRows = await txQuery({
                query: `SELECT id FROM rhs_classes WHERE id IN (${classIds.map(() => '?').join(',')})`,
                values: classIds
            });
            const validClassIds = validClassRows.map(r => r.id);
            if (validClassIds.length > 0) {
                await txQuery({
                    query: `INSERT INTO rhs_exam_classes (exam_id, class_id)
                            VALUES ${validClassIds.map(() => '(?, ?)').join(', ')}`,
                    values: validClassIds.flatMap(cid => [targetExamId, cid])
                });
            }
        }

        // 5. Pulihkan rhs_exam_questions (pertahankan ID asli bila tidak bentrok)
        const questionIdMap = new Map();
        if (questionsData.length > 0) {
            const oldQIds = questionsData.map(q => Number(q.id)).filter(Boolean);
            const collidingQRows = oldQIds.length
                ? await txQuery({
                    query: `SELECT id FROM rhs_exam_questions WHERE id IN (${oldQIds.map(() => '?').join(',')})`,
                    values: oldQIds
                })
                : [];
            const collidingQIds = new Set(collidingQRows.map(r => Number(r.id)));

            for (const q of questionsData) {
                const oldQId = Number(q.id);
                const canKeepId = oldQId > 0 && !collidingQIds.has(oldQId);
                const optionsVal = typeof q.options === 'string' ? q.options : JSON.stringify(q.options || {});
                const matrixVal = q.matrix_items
                    ? (typeof q.matrix_items === 'string' ? q.matrix_items : JSON.stringify(q.matrix_items))
                    : null;
                const metadataVal = q.scoring_metadata
                    ? (typeof q.scoring_metadata === 'string' ? q.scoring_metadata : JSON.stringify(q.scoring_metadata))
                    : null;

                if (canKeepId) {
                    await txQuery({
                        query: `INSERT INTO rhs_exam_questions (
                                    id, exam_id, question_text, options, matrix_items, correct_option,
                                    question_type, points, scoring_strategy, scoring_metadata, sort_order
                                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                        values: [
                            oldQId, targetExamId,
                            q.question_text || '', optionsVal, matrixVal, q.correct_option || '',
                            q.question_type || 'multiple_choice',
                            q.points !== undefined ? q.points : 1.0,
                            q.scoring_strategy || 'standard',
                            metadataVal,
                            q.sort_order !== undefined ? q.sort_order : 0
                        ]
                    });
                    questionIdMap.set(oldQId, oldQId);
                } else {
                    const insQ = await txQuery({
                        query: `INSERT INTO rhs_exam_questions (
                                    exam_id, question_text, options, matrix_items, correct_option,
                                    question_type, points, scoring_strategy, scoring_metadata, sort_order
                                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                        values: [
                            targetExamId,
                            q.question_text || '', optionsVal, matrixVal, q.correct_option || '',
                            q.question_type || 'multiple_choice',
                            q.points !== undefined ? q.points : 1.0,
                            q.scoring_strategy || 'standard',
                            metadataVal,
                            q.sort_order !== undefined ? q.sort_order : 0
                        ]
                    });
                    questionIdMap.set(oldQId, insQ.insertId);
                }
            }
        }

        // 6. Pulihkan attempt & jawaban siswa
        let restoredAttempts = 0;
        let restoredAnswers = 0;
        let skippedDeletedUsers = 0;
        const restoredAttemptIds = [];
        const attemptIdMap = new Map();

        if (restoreAnswers && attemptsData.length > 0) {
            const allUserIds = [...new Set(attemptsData.map(a => Number(a.user_id)).filter(Boolean))];
            const validUsers = allUserIds.length
                ? await txQuery({
                    query: `SELECT id FROM rhs_users WHERE id IN (${allUserIds.map(() => '?').join(',')})`,
                    values: allUserIds
                })
                : [];
            const validUserSet = new Set(validUsers.map(u => Number(u.id)));

            const allOldAttIds = attemptsData.map(a => Number(a.id)).filter(Boolean);
            const collidingAttRows = allOldAttIds.length
                ? await txQuery({
                    query: `SELECT id FROM rhs_exam_attempts WHERE id IN (${allOldAttIds.map(() => '?').join(',')})`,
                    values: allOldAttIds
                })
                : [];
            const collidingAttIds = new Set(collidingAttRows.map(r => Number(r.id)));

            for (const att of attemptsData) {
                const oldAttId = Number(att.id);
                const userId = Number(att.user_id);
                if (!validUserSet.has(userId)) {
                    skippedDeletedUsers++;
                    continue;
                }

                const canKeepAttId = oldAttId > 0 && !collidingAttIds.has(oldAttId);
                const startTime = att.start_time ? new Date(att.start_time) : new Date();
                const endTime = att.end_time ? new Date(att.end_time) : null;

                let targetAttId;
                if (canKeepAttId) {
                    await txQuery({
                        query: `INSERT INTO rhs_exam_attempts (id, user_id, exam_id, start_time, end_time, status, score)
                                VALUES (?, ?, ?, ?, ?, ?, ?)`,
                        values: [oldAttId, userId, targetExamId, startTime, endTime, att.status || 'completed', att.score ?? 0]
                    });
                    targetAttId = oldAttId;
                } else {
                    const insAtt = await txQuery({
                        query: `INSERT INTO rhs_exam_attempts (user_id, exam_id, start_time, end_time, status, score)
                                VALUES (?, ?, ?, ?, ?, ?)`,
                        values: [userId, targetExamId, startTime, endTime, att.status || 'completed', att.score ?? 0]
                    });
                    targetAttId = insAtt.insertId;
                }

                attemptIdMap.set(oldAttId, targetAttId);
                restoredAttemptIds.push({ oldAttId, targetAttId, userId });
                restoredAttempts++;
            }

            // Pulihkan rhs_student_answer dari snapshot
            const validAnswerRows = [];
            for (const ans of studentAnswersData) {
                const targetAttId = attemptIdMap.get(Number(ans.attempt_id));
                const targetQId = questionIdMap.get(Number(ans.question_id));
                if (!targetAttId || !targetQId) continue;
                validAnswerRows.push([
                    Number(ans.user_id),
                    targetExamId,
                    targetAttId,
                    targetQId,
                    ans.selected_option ?? '',
                    ans.is_correct ? 1 : 0,
                    ans.score_earned ?? 0
                ]);
            }

            if (validAnswerRows.length > 0) {
                const CHUNK = 500;
                for (let i = 0; i < validAnswerRows.length; i += CHUNK) {
                    const slice = validAnswerRows.slice(i, i + CHUNK);
                    await txQuery({
                        query: `INSERT INTO rhs_student_answer
                                (user_id, exam_id, attempt_id, question_id, selected_option, is_correct, score_earned)
                                VALUES ${slice.map(() => '(?, ?, ?, ?, ?, ?, ?)').join(', ')}
                                ON DUPLICATE KEY UPDATE
                                    selected_option = VALUES(selected_option),
                                    is_correct = VALUES(is_correct),
                                    score_earned = VALUES(score_earned)`,
                        values: slice.flat()
                    });
                }
                restoredAnswers = validAnswerRows.length;
            }
        }

        // 7. Opsional: sertakan juga attempt yang sebelumnya hanya ada di rhs_temporary_answer_archive
        let extraArchiveAttempts = 0;
        if (restoreAnswers && includeArchiveAttempts) {
            const archivedRows = await txQuery({
                query: `SELECT attempt_id, user_id, question_id, selected_option
                        FROM rhs_temporary_answer_archive
                        WHERE exam_id = ?`,
                values: [originalExamId]
            });

            const byAttempt = new Map();
            for (const row of archivedRows) {
                const aid = Number(row.attempt_id);
                if (attemptIdMap.has(aid)) continue; // sudah dipulihkan dari snapshot
                if (!byAttempt.has(aid)) {
                    byAttempt.set(aid, { userId: Number(row.user_id), answersMap: {} });
                }
                const mappedQId = questionIdMap.get(Number(row.question_id));
                if (mappedQId) {
                    byAttempt.get(aid).answersMap[String(mappedQId)] = row.selected_option;
                }
            }

            if (byAttempt.size > 0) {
                const extraUserIds = [...new Set([...byAttempt.values()].map(v => v.userId))];
                const validExtraUsers = await txQuery({
                    query: `SELECT id FROM rhs_users WHERE id IN (${extraUserIds.map(() => '?').join(',')})`,
                    values: extraUserIds
                });
                const validExtraUserSet = new Set(validExtraUsers.map(u => Number(u.id)));

                for (const [, info] of byAttempt.entries()) {
                    if (!validExtraUserSet.has(info.userId)) {
                        skippedDeletedUsers++;
                        continue;
                    }
                    const insAtt = await txQuery({
                        query: `INSERT INTO rhs_exam_attempts (user_id, exam_id, start_time, end_time, status, score)
                                VALUES (?, ?, NOW(), NOW(), 'completed', 0)`,
                        values: [info.userId, targetExamId]
                    });
                    restoredAttemptIds.push({ oldAttId: null, targetAttId: insAtt.insertId, userId: info.userId, answersMap: info.answersMap });
                    extraArchiveAttempts++;
                    restoredAttempts++;
                }
            }
        }

        // 8. Tandai snapshot sudah dipulihkan
        await txQuery({
            query: `UPDATE rhs_deleted_exams_archive
                    SET restored_exam_id = ?, restored_at = NOW(), restored_by = ?
                    WHERE id = ?`,
            values: [targetExamId, adminUsername, snapshot.id]
        });

        return {
            targetExamId,
            usedOriginalExamId: useOriginalExamId,
            questionCount: questionIdMap.size,
            restoredAttempts,
            restoredAnswers,
            extraArchiveAttempts,
            skippedDeletedUsers,
            restoredAttemptIds,
            scoringMode: examData.scoring_mode || 'raw'
        };
    });

    // 9. Hitung ulang skor bila diminta atau untuk extraArchiveAttempts
    const needRegrade = regradeAfterRestore
        ? result.restoredAttemptIds
        : result.restoredAttemptIds.filter(item => item.answersMap);

    for (const item of needRegrade) {
        let answersMap = item.answersMap;
        if (!answersMap) {
            const rows = await query({
                query: 'SELECT question_id, selected_option FROM rhs_student_answer WHERE attempt_id = ?',
                values: [item.targetAttId]
            });
            answersMap = {};
            rows.forEach(r => { answersMap[String(r.question_id)] = r.selected_option; });
        }
        const { earnedPoints, maxPoints, rows } = await gradeAnswers(result.targetExamId, answersMap);
        const finalScore = result.scoringMode === 'raw'
            ? earnedPoints
            : (maxPoints > 0 ? (earnedPoints / maxPoints) * 100 : 0);

        await transaction(async (txQuery) => {
            if (rows.length > 0) {
                await upsertStudentAnswers(txQuery, {
                    userId: item.userId,
                    examId: result.targetExamId,
                    attemptId: item.targetAttId,
                    rows
                });
            }
            await txQuery({
                query: 'UPDATE rhs_exam_attempts SET score = ? WHERE id = ?',
                values: [finalScore, item.targetAttId]
            });
        });
    }

    await invalidateExamCache(result.targetExamId);
    await invalidateExamCache(null);

    logActivity({
        userId: adminUserId,
        username: adminUsername,
        action: 'EXAM_RESTORE',
        level: 'warn',
        details: `Restore ujian "${examData.exam_name}" (arsip #${originalExamId} -> ujian #${result.targetExamId}): ${result.questionCount} soal, ${result.restoredAttempts} attempt, ${result.restoredAnswers} jawaban${result.skippedDeletedUsers ? `, ${result.skippedDeletedUsers} user dihapus dilewati` : ''}`
    });

    return {
        archiveId: snapshot.id,
        originalExamId: Number(originalExamId),
        restoredExamId: result.targetExamId,
        usedOriginalExamId: result.usedOriginalExamId,
        examName: examData.exam_name,
        questionCount: result.questionCount,
        restoredAttempts: result.restoredAttempts,
        restoredAnswers: result.restoredAnswers,
        extraArchiveAttempts: result.extraArchiveAttempts,
        skippedDeletedUsers: result.skippedDeletedUsers
    };
}
