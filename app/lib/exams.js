import { query, transaction, ensureArchiveSchema, ensureManualGradingSchema, ensureExamToolkitSchema } from './db';
import { computeFinalScore, loadExamQuestions, scoreStoredAnswer } from './grading';
import redis, { isRedisReady } from './redis';
import { cookies } from 'next/headers';
import { getIronSession } from 'iron-session';
import { sessionOptions } from './session';
import { validateUserSession } from './auth';
import { publish } from './redis-pubsub';
import { wallClockToEpochMs, DEFAULT_TIMEZONE } from './timezone';

// Cache daftar ujian & soal di dua lapis:
//   L1: memory proses (instan, tetap jalan walau Redis mati)
//   L2: Redis (dibagi antar-worker PM2)
// TTL 60 detik: 1.000 siswa yang mulai ujian bersamaan hanya memicu satu
// query soal per examId, bukan 1.000 SELECT identik ke MariaDB.
const EXAM_CACHE_TTL_MS = (() => {
    const parsed = Number.parseInt(process.env.EXAM_CACHE_TTL_MS, 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 60 * 1000;
})();
const EXAM_CACHE_TTL_SECONDS = Math.max(1, Math.round(EXAM_CACHE_TTL_MS / 1000));
const EXAM_MEMORY_CACHE_KEY = '__rushlessExamMemoryCache';
const EXAM_CACHE_LISTENER_KEY = '__rushlessExamCacheListener';

function examMemoryCache() {
    if (!globalThis[EXAM_MEMORY_CACHE_KEY]) {
        globalThis[EXAM_MEMORY_CACHE_KEY] = new Map();
    }
    bindExamCacheInvalidation();
    return globalThis[EXAM_MEMORY_CACHE_KEY];
}

// PM2 cluster: worker yang mengubah soal hanya membersihkan cache memory-nya
// sendiri. Event `exam_change` (dipublikasikan di invalidateExamCache) dipakai
// untuk membersihkan L1 di semua worker supaya tidak ada soal basi 5 menit.
function bindExamCacheInvalidation() {
    if (globalThis[EXAM_CACHE_LISTENER_KEY]) return;
    try {
        subscribe('exam_change', (payload) => {
            clearMemoryExamCache(payload?.examId || null);
        });
        globalThis[EXAM_CACHE_LISTENER_KEY] = true;
    } catch (error) {
        console.error('[ExamCache] Failed to subscribe invalidation:', error);
    }
}

function readMemoryExamCache(key) {
    const cache = examMemoryCache();
    const entry = cache.get(key);
    if (!entry) return null;
    if (Date.now() >= entry.expiresAt) {
        cache.delete(key);
        return null;
    }
    return entry.value;
}

function writeMemoryExamCache(key, value, ttlMs = EXAM_CACHE_TTL_MS) {
    examMemoryCache().set(key, { value, expiresAt: Date.now() + ttlMs });
}

function clearMemoryExamCache(examId) {
    const cache = examMemoryCache();
    if (!examId) {
        cache.clear();
        return;
    }
    cache.delete('exams:published:list');
    for (const key of cache.keys()) {
        if (key.endsWith(`:${examId}`) || key.startsWith('exams:list:')) {
            cache.delete(key);
        }
    }
}


/**
 * Recalculates all scores for a given exam.
 * Useful when questions are updated, deleted, or points are changed.
 */
export async function recalculateExamScores(examId) {
    console.log(`[Recalculation] Starting for exam ${examId}`);
    // Kolom nilai manual harus siap sebelum jawaban dibaca/ditulis.
    await ensureManualGradingSchema();

    // 1. Get all current questions for this exam
    // (pakai helper yang sama dengan submit/auto-submit agar konsisten;
    //  ikut mengambil `options` karena soal matching butuh pasangan benar)
    const { allQuestions: questions, questionInfoMap } = await loadExamQuestions(examId);

    if (questions.length === 0) {
        // If no questions, all attempts should ideally be 0? 
        // But usually this means questions were deleted.
        await query({
            query: "UPDATE rhs_exam_attempts SET score = 0 WHERE exam_id = ? AND status = 'completed'",
            values: [examId]
        });
        return;
    }

    const questionInfoMapResolved = questionInfoMap;

    const totalMaxPoints = questions.reduce((sum, q) => {
        const p = questionInfoMapResolved[String(q.id)]?.points ?? 1.0;
        return sum + p;
    }, 0);

    // 2. Get all completed attempts
    const attempts = await query({
        query: "SELECT id FROM rhs_exam_attempts WHERE exam_id = ? AND status = 'completed'",
        values: [examId]
    });

    for (const attempt of attempts) {
        const attemptId = attempt.id;

        // Fetch student answers for this attempt
        const answers = await query({
            query: "SELECT question_id, selected_option, manual_score FROM rhs_student_answer WHERE attempt_id = ?",
            values: [attemptId]
        });

        let earnedTotal = 0;

        await transaction(async (txQuery) => {
            for (const ans of answers) {
                const qInfo = questionInfoMapResolved[String(ans.question_id)];
                if (!qInfo) {
                    // Question was likely deleted, score earned for it should be 0
                    await txQuery({
                        query: "UPDATE rhs_student_answer SET score_earned = 0, is_correct = 0 WHERE attempt_id = ? AND question_id = ?",
                        values: [attemptId, ans.question_id]
                    });
                    continue;
                }

                // Nilai manual guru dipertahankan; tipe lain dinilai ulang.
                const { earned, isCorrect } = scoreStoredAnswer(qInfo, ans);
                earnedTotal += earned;

                await txQuery({
                    query: "UPDATE rhs_student_answer SET score_earned = ?, is_correct = ? WHERE attempt_id = ? AND question_id = ?",
                    values: [earned, isCorrect, attemptId, ans.question_id]
                });
            }

            // Update entire attempt score
            const examSettings = await txQuery({
                query: "SELECT scoring_mode FROM rhs_exams WHERE id = ?",
                values: [examId]
            });
            const scoringMode = examSettings[0]?.scoring_mode || 'percentage';

            const finalScore = computeFinalScore(earnedTotal, totalMaxPoints, scoringMode);

            await txQuery({
                query: "UPDATE rhs_exam_attempts SET score = ? WHERE id = ?",
                values: [finalScore, attemptId]
            });
        });
    }

    console.log(`[Recalculation] Finished for exam ${examId}. Processed ${attempts.length} attempts.`);
}

/**
 * Distributes total_target_score equally among all questions in an exam.
 */
export async function distributeExamPoints(examId) {
    console.log(`[Distribution] Starting for exam ${examId}`);

    const examData = await query({
        query: "SELECT total_target_score FROM rhs_exams WHERE id = ?",
        values: [examId]
    });

    if (examData.length === 0) return;
    const targetScore = examData[0].total_target_score || 100;

    const questions = await query({
        query: "SELECT id FROM rhs_exam_questions WHERE exam_id = ?",
        values: [examId]
    });

    if (questions.length === 0) return;

    const pointsPerQuestion = targetScore / questions.length;

    await transaction(async (txQuery) => {
        for (const q of questions) {
            await txQuery({
                query: "UPDATE rhs_exam_questions SET points = ? WHERE id = ?",
                values: [pointsPerQuestion, q.id]
            });
        }
    });

    console.log(`[Distribution] Finished. Set ${pointsPerQuestion} points for ${questions.length} questions.`);
}

/**
 * Fetches the complete exam settings object (standardized for Redis and DB)
 */
export async function getExamSettings(examId, forceFresh = false) {
    const cacheKey = `exam:config:${examId}`;

    if (!forceFresh) {
        const memoryCached = readMemoryExamCache(cacheKey);
        if (memoryCached) return memoryCached;
    }

    if (!forceFresh && isRedisReady()) {
        const cached = await redis.get(cacheKey).catch(() => null);
        if (cached) {
            const parsed = JSON.parse(cached);
            writeMemoryExamCache(cacheKey, parsed);
            return parsed;
        }
    }

    const toolkitReady = await ensureExamToolkitSchema();
    const toolkitFields = toolkitReady
        ? ', e.allow_calculator, e.allow_scratchpad'
        : ', 0 AS allow_calculator, 0 AS allow_scratchpad';

    const results = await query({
        query: `
            SELECT 
                e.id, e.id as exam_id, e.exam_name, e.description, e.subject_id,
                e.shuffle_questions, e.shuffle_answers, e.timer_mode, 
                e.duration_minutes, e.min_time_minutes, e.max_attempts,
                e.scoring_mode, e.total_target_score, e.auto_distribute${toolkitFields},
                s.start_time, s.end_time,
                UNIX_TIMESTAMP(s.start_time) as start_time_ts,
                UNIX_TIMESTAMP(s.end_time) as end_time_ts,
                s.require_safe_browser, s.require_seb, s.seb_config_key,
                s.require_geschool, s.geschool_exit_password,
                s.show_instructions, s.instruction_type, s.custom_instructions,
                s.show_result, s.show_analysis, s.require_all_answered,
                s.require_token, s.token_type, s.current_token, s.violation_action
            FROM rhs_exams e
            LEFT JOIN rhs_exam_settings s ON e.id = s.exam_id
            WHERE e.id = ?
        `,
        values: [examId],
    });

    if (results.length === 0) return null;

    const classResults = await query({
        query: `SELECT class_id FROM rhs_exam_classes WHERE exam_id = ?`,
        values: [examId]
    });
    const allowedClasses = classResults.map(r => r.class_id);

    // 4. Fetch Global App Config (for emergency password)
    const globalSettingsRows = await query({
        query: `SELECT setting_key, setting_value FROM rhs_web_settings WHERE setting_key = 'app_emergency_password'`,
        values: []
    });
    const globalConfig = {};
    globalSettingsRows.forEach(row => globalConfig[row.setting_key] = row.setting_value);

    const examData = {
        ...results[0],
        subject_id: results[0].subject_id || '',
        shuffle_questions: Boolean(results[0].shuffle_questions),
        shuffle_answers: Boolean(results[0].shuffle_answers),
        scoring_mode: results[0].scoring_mode || 'percentage',
        total_target_score: results[0].total_target_score || 100,
        auto_distribute: Boolean(results[0].auto_distribute),
        allow_calculator: Boolean(results[0].allow_calculator),
        allow_scratchpad: Boolean(results[0].allow_scratchpad),
        require_safe_browser: Boolean(results[0].require_safe_browser),
        require_seb: Boolean(results[0].require_seb),
        require_geschool: Boolean(results[0].require_geschool),
        // Overwrite with global setting
        geschool_exit_password: globalConfig.app_emergency_password || 'rushless',
        show_instructions: Boolean(results[0].show_instructions),
        instruction_type: results[0].instruction_type || 'template',
        custom_instructions: results[0].custom_instructions || '',
        show_result: Boolean(results[0].show_result),
        show_analysis: Boolean(results[0].show_analysis),
        require_all_answered: Boolean(results[0].require_all_answered),
        require_token: Boolean(results[0].require_token),
        token_type: results[0].token_type || 'static',
        current_token: results[0].current_token || '',
        violation_action: results[0].violation_action || 'abaikan',
        allowed_classes: allowedClasses
    };

    if (isRedisReady()) {
        await redis.set(cacheKey, JSON.stringify(examData), 'EX', EXAM_CACHE_TTL_SECONDS).catch(() => { });
    }
    writeMemoryExamCache(cacheKey, examData);

    return examData;
}

/**
 * Fetches exam questions (standardized for Redis and DB)
 */
export async function getExamQuestions(examId, forceFresh = false) {
    // Versi key: naikkan kalau bentuk data soal berubah (mis. kolom matrix_items
    // ditambah), supaya entry lama yang tidak punya field itu langsung dianggap
    // basi — bukan menunggu TTL sambil menyodorkan soal kosong.
    const cacheKey = `exam:questions:${examId}`;

    if (!forceFresh) {
        const memoryCached = readMemoryExamCache(cacheKey);
        if (memoryCached) return memoryCached;
    }

    if (!forceFresh && isRedisReady()) {
        const cached = await redis.get(cacheKey).catch(() => null);
        if (cached) {
            const parsed = JSON.parse(cached);
            writeMemoryExamCache(cacheKey, parsed);
            return parsed;
        }
    }

    // 1. Fetch minimal settings needed for questions view
    const examSettings = await query({
        query: 'SELECT shuffle_questions, shuffle_answers FROM rhs_exams WHERE id = ?',
        values: [examId],
    });

    if (examSettings.length === 0) return null;

    // 2. Fetch all questions
    const questions = await query({
        query: `
            SELECT id, exam_id, question_text, options, matrix_items, correct_option, question_type, points, scoring_strategy, scoring_metadata
            FROM rhs_exam_questions 
            WHERE exam_id = ?
            ORDER BY sort_order ASC, id ASC
        `,
        values: [examId],
    });

    const examData = {
        settings: examSettings[0],
        questions
    };

    writeMemoryExamCache(cacheKey, examData);
    if (isRedisReady()) {
        await redis.set(cacheKey, JSON.stringify(examData), 'EX', EXAM_CACHE_TTL_SECONDS).catch(() => { });
    }

    return examData;
}

/**
 * Versi soal untuk siswa: tanpa kunci jawaban (`correct_option`) dan tanpa
 * `scoring_metadata` (berisi kata kunci esai). Hasil sanitasi di-cache dengan
 * TTL yang sama, jadi ribuan siswa yang membuka soal bersamaan tetap hanya
 * memicu satu query.
 */
export async function getStudentExamQuestions(examId, forceFresh = false) {
    const cacheKey = `exam:questions:student:${examId}`;

    if (!forceFresh) {
        const memoryCached = readMemoryExamCache(cacheKey);
        if (memoryCached) return memoryCached;
    }

    if (!forceFresh && isRedisReady()) {
        const cached = await redis.get(cacheKey).catch(() => null);
        if (cached) {
            const parsed = JSON.parse(cached);
            writeMemoryExamCache(cacheKey, parsed);
            return parsed;
        }
    }

    const examData = await getExamQuestions(examId, forceFresh);
    if (!examData) return null;

    const studentData = {
        settings: examData.settings,
        questions: examData.questions.map((question) => {
            const safeQuestion = { ...question };
            delete safeQuestion.correct_option;
            delete safeQuestion.scoring_metadata;
            return safeQuestion;
        }),
    };

    writeMemoryExamCache(cacheKey, studentData);
    if (isRedisReady()) {
        await redis.set(cacheKey, JSON.stringify(studentData), 'EX', EXAM_CACHE_TTL_SECONDS).catch(() => { });
    }

    return studentData;
}

/**
 * Invalidates all related Redis caches for an exam
 */
export async function invalidateExamCache(examId) {
    // L1 in-process harus selalu dibersihkan — termasuk saat Redis mati —
    // supaya perubahan soal tidak tertahan cache memory 60 detik.
    clearMemoryExamCache(examId);

    if (!isRedisReady()) return;

    try {
        const pipeline = redis.pipeline();
        // Clear specific exam data. Key lama ikut dihapus supaya tidak ada
        // entry yatim saat rolling deploy.
        if (examId) {
            pipeline.del(`exam:config:${examId}`);
            pipeline.del(`exam:detail:${examId}`);
            pipeline.del(`exam:questions:${examId}`);
            pipeline.del(`exam:questions:student:${examId}`);
            pipeline.del(`exam:settings-full:${examId}`);
            pipeline.del(`exam:data:${examId}`);
            pipeline.del(`exam:data:v2:${examId}`);
            pipeline.del(`exam:student:v1:${examId}`);
            pipeline.del('exams:published:list');
        }

        // 1. Get all tracked list keys from the Set
        const listKeys = await redis.smembers('exams:active_list_keys').catch(() => []);
        
        if (listKeys.length > 0) {
            // 2. Delete all tracked lists
            pipeline.del(listKeys);
            // 3. Clear the tracking set
            pipeline.del('exams:active_list_keys');
        }

        await pipeline.exec();

        // Emit change event to trigger SSE streams
        publish('exam_change', { examId });
    } catch (e) {
        console.error(`Redis Invalidation Error [Exam ${examId}]:`, e);
    }
}

const PUBLISHED_LIST_KEY = 'exams:published:list';
const PUBLISHED_LIST_TTL_SECONDS = 10;
const PUBLISHED_LIST_TTL_MS = PUBLISHED_LIST_TTL_SECONDS * 1000;

/**
 * Daftar ujian published untuk siswa (semua kelas) di-cache L1+L2 selama
 * 10 detik. Relasi kelas diambil sebagai class_ids agar satu cache global
 * bisa dipakai semua kelas tanpa JOIN berulang per siswa.
 */
async function getPublishedExamsCached(forceFresh = false) {
    if (!forceFresh) {
        const memoryCached = readMemoryExamCache(PUBLISHED_LIST_KEY);
        if (memoryCached) return memoryCached;
    }

    if (!forceFresh && isRedisReady()) {
        const cached = await redis.get(PUBLISHED_LIST_KEY).catch(() => null);
        if (cached) {
            const parsed = JSON.parse(cached);
            writeMemoryExamCache(PUBLISHED_LIST_KEY, parsed, PUBLISHED_LIST_TTL_MS);
            return parsed;
        }
    }

    const rows = await query({
        query: `
            SELECT e.*,
                e.is_hidden as exam_is_hidden,
                s.require_safe_browser,
                s.require_seb,
                s.require_geschool,
                s.seb_config_key,
                s.start_time,
                s.end_time,
                s.show_result,
                s.show_analysis,
                c.name as category_name,
                c.is_hidden as category_is_hidden,
                s_subj.name as subject_name,
                (
                    SELECT GROUP_CONCAT(DISTINCT ec.class_id)
                    FROM rhs_exam_classes ec
                    WHERE ec.exam_id = e.id
                ) as class_ids
            FROM rhs_exams e
            LEFT JOIN rhs_exam_settings s ON e.id = s.exam_id
            LEFT JOIN rhs_exam_categories c ON e.category_id = c.id
            LEFT JOIN rhs_subjects s_subj ON e.subject_id = s_subj.id
            WHERE e.is_hidden = FALSE
                AND COALESCE(e.is_archived, FALSE) = FALSE
                AND (c.id IS NULL OR (c.is_hidden = FALSE AND c.is_admin_hidden = FALSE))
            ORDER BY e.created_at DESC
        `,
    });

    const published = rows.map((row) => ({
        ...row,
        class_ids: String(row.class_ids || '')
            .split(',')
            .map((value) => Number.parseInt(value, 10))
            .filter((value) => Number.isInteger(value) && value > 0),
    }));

    writeMemoryExamCache(PUBLISHED_LIST_KEY, published, PUBLISHED_LIST_TTL_MS);
    if (isRedisReady()) {
        await redis
            .set(PUBLISHED_LIST_KEY, JSON.stringify(published), 'EX', PUBLISHED_LIST_TTL_SECONDS)
            .catch(() => {});
    }
    return published;
}

/**
 * Ambil status attempt siswa dari Redis lebih dulu:
 *   exam:active-attempt:<userId>:<examId> -> attempt in_progress
 *   exam:submitted:<userId>:<examId>      -> JSON hasil submit terakhir
 * Hanya exam yang tidak punya penanda Redis yang fallback ke MariaDB.
 */
async function getStudentAttemptInfo(userId, exams) {
    const redisInfo = new Map();

    if (isRedisReady() && exams.length > 0) {
        try {
            const keys = [];
            for (const exam of exams) {
                keys.push(`exam:active-attempt:${userId}:${exam.id}`);
                keys.push(`exam:submitted:${userId}:${exam.id}`);
                keys.push(`exam:attempt-meta:${userId}:${exam.id}`);
            }
            const values = await redis.mget(...keys);
            exams.forEach((exam, index) => {
                const activeId = values?.[index * 3];
                const submittedRaw = values?.[index * 3 + 1];
                const metaRaw = values?.[index * 3 + 2];
                if (!activeId && !submittedRaw) return;

                const info = {
                    count: 0,
                    hasInProgress: Boolean(activeId),
                    latestAttemptId: activeId ? Number(activeId) : null,
                    latestScore: null,
                    latestStatus: activeId ? 'in_progress' : null,
                    latestStartTs: null,
                };

                if (metaRaw) {
                    try {
                        const meta = JSON.parse(metaRaw);
                        info.latestStartTs = Number(meta.start_time_ts) || null;
                    } catch {
                        // abaikan metadata rusak
                    }
                }

                if (submittedRaw) {
                    try {
                        const submitted = JSON.parse(submittedRaw);
                        info.count += Number(submitted.count) || 1;
                        info.latestScore = submitted.score ?? null;
                        if (!activeId) {
                            info.latestAttemptId = submitted.attemptId ?? null;
                            info.latestStatus = submitted.status || 'completed';
                        }
                    } catch {
                        // Format lama/rusak: biarkan fallback DB.
                        return;
                    }
                }
                if (activeId) info.count += 1;
                redisInfo.set(exam.id, info);
            });
        } catch {
            // Redis error: semua exam fallback ke DB.
        }
    }

    const unresolvedIds = exams
        .filter((exam) => !redisInfo.has(exam.id))
        .map((exam) => exam.id);

    if (unresolvedIds.length > 0) {
        const placeholders = unresolvedIds.map(() => '?').join(',');
        const allUserAttempts = await query({
            query: `
                SELECT id as attempt_id, exam_id, status, score,
                       UNIX_TIMESTAMP(start_time) as start_time_ts
                FROM rhs_exam_attempts
                WHERE user_id = ? AND exam_id IN (${placeholders})
                ORDER BY start_time DESC, id DESC
            `,
            values: [userId, ...unresolvedIds],
        });

        for (const attempt of allUserAttempts) {
            let info = redisInfo.get(attempt.exam_id);
            if (!info) {
                info = {
                    count: 0,
                    hasInProgress: false,
                    latestAttemptId: attempt.attempt_id,
                    latestScore: attempt.score,
                    latestStatus: attempt.status,
                    latestStartTs: Number(attempt.start_time_ts) || null,
                };
                redisInfo.set(attempt.exam_id, info);
            }
            info.count += 1;
            if (attempt.status === 'in_progress') info.hasInProgress = true;
        }
    }

    const now_ts = Math.floor(Date.now() / 1000);
    for (const exam of exams) {
        const info = redisInfo.get(exam.id);
        let hasInProgress = info ? info.hasInProgress : false;

        // Attempt async yang sudah melewati durasi tidak dianggap aktif.
        if (hasInProgress && info?.latestStatus === 'in_progress') {
            if (exam.timer_mode === 'async') {
                const durationSeconds = (Number(exam.duration_minutes) || 0) * 60;
                const latest = info.latestStartTs ? Number(info.latestStartTs) : null;
                if (latest && now_ts > latest + durationSeconds) hasInProgress = false;
            } else if (exam.end_time) {
                const globalEndTime = Math.floor(wallClockToEpochMs(exam.end_time, DEFAULT_TIMEZONE) / 1000);
                if (globalEndTime !== null && now_ts > globalEndTime) hasInProgress = false;
            }
        }

        exam.user_attempts = info ? info.count : 0;
        exam.has_in_progress = hasInProgress;
        exam.latest_attempt_id = info ? info.latestAttemptId : null;
        exam.latest_score = info ? info.latestScore : null;
        exam.latest_attempt_status = info ? info.latestStatus : null;
    }
}

/**
 * Fetches the list of exams based on user role and class
 */
export async function getExamsList(user, forceFresh = false) {
    if (!user) return [];

    await ensureArchiveSchema();

    const { id: userId, roleName: role, class_id: classId } = user;
    let exams;

    if (role === 'student') {
        // Satu cache global 10 detik untuk semua kelas; filter kelas dilakukan
        // di memori (tanpa JOIN per siswa).
        const published = await getPublishedExamsCached(forceFresh);
        exams = published
            .filter((exam) => exam.class_ids.includes(Number(classId)))
            .map(({ class_ids, ...exam }) => exam);

        await getStudentAttemptInfo(userId, exams);
        return exams;
    }

    const listCacheKey = `exams:list:${role}:${userId}`;

    if (!forceFresh) {
        const memoryCached = readMemoryExamCache(listCacheKey);
        if (memoryCached) exams = memoryCached;
    }

    if (!exams && !forceFresh && isRedisReady()) {
        const cached = await redis.get(listCacheKey).catch(() => null);
        if (cached) {
            exams = JSON.parse(cached);
            writeMemoryExamCache(listCacheKey, exams);
        }
    }

    if (!exams) {
        const baseSelect = `
            SELECT e.*,
                e.is_hidden as exam_is_hidden,
                s.require_safe_browser,
                s.require_seb,
                s.require_geschool,
                s.seb_config_key,
                s.start_time,
                s.end_time,
                s.show_result,
                s.show_analysis,
                c.name as category_name,
                c.is_hidden as category_is_hidden,
                s_subj.name as subject_name
            FROM rhs_exams e
            LEFT JOIN rhs_exam_settings s ON e.id = s.exam_id
            LEFT JOIN rhs_exam_categories c ON e.category_id = c.id
            LEFT JOIN rhs_subjects s_subj ON e.subject_id = s_subj.id
        `;

        let examsQuery;
        let queryValues;

        if (role === 'teacher') {
            examsQuery = `${baseSelect}
                WHERE EXISTS (
                    SELECT 1 FROM rhs_exam_classes ec
                    INNER JOIN rhs_teacher_classes tc ON ec.class_id = tc.class_id
                    WHERE ec.exam_id = e.id AND tc.teacher_id = ?
                )
                AND (
                    e.subject_id IS NULL
                    OR EXISTS (
                        SELECT 1 FROM rhs_teacher_subjects ts
                        WHERE ts.subject_id = e.subject_id AND ts.teacher_id = ?
                    )
                )
                AND (c.id IS NULL OR c.is_admin_hidden = FALSE)
                ORDER BY e.created_at DESC
            `;
            queryValues = [userId, userId];
        } else {
            // Admin: semua ujian, hanya sembunyikan kategori yang admin-hidden.
            examsQuery = `${baseSelect}
                WHERE (c.id IS NULL OR c.is_admin_hidden = FALSE)
                ORDER BY e.created_at DESC
            `;
            queryValues = [];
        }

        exams = await query({ query: examsQuery, values: queryValues });

        writeMemoryExamCache(listCacheKey, exams);
        if (isRedisReady()) {
            await redis.set(listCacheKey, JSON.stringify(exams), 'EX', EXAM_CACHE_TTL_SECONDS).catch(() => {});
            await redis.sadd('exams:active_list_keys', listCacheKey).catch(() => {});
        }
    }

    return exams;
}

/**
 * Fetches the list of categories based on user role
 */
export async function getCategoriesList(user) {
    if (!user) return [];

    await ensureArchiveSchema();

    const { roleName: role } = user;
    let categoriesQuery = `SELECT id, name, created_by, created_at, is_hidden, is_hidden as isHidden, sort_order, is_admin_hidden, is_admin_hidden as isAdminHidden, COALESCE(is_archived, FALSE) as is_archived, COALESCE(is_archived, FALSE) as isArchived FROM rhs_exam_categories`;
    let queryValues = [];

    if (role === 'student') {
        categoriesQuery += ` WHERE is_admin_hidden = FALSE AND is_hidden = FALSE AND COALESCE(is_archived, FALSE) = FALSE`;
    } else if (role !== 'admin') {
        categoriesQuery += ` WHERE is_admin_hidden = FALSE`;
    }
    categoriesQuery += ` ORDER BY sort_order ASC, created_at ASC`;

    return await query({ query: categoriesQuery, values: queryValues });
}
