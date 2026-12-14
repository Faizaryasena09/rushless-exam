import { NextResponse } from 'next/server';
import { getIronSession } from 'iron-session';
import { cookies } from 'next/headers';
import { sessionOptions } from '@/app/lib/session';
import { query, transaction } from '@/app/lib/db';
import { archiveTempAnswers } from '@/app/lib/temp-archive';
import { publish } from '@/app/lib/redis-pubsub';
import { logActivity, logFromRequest } from '@/app/lib/logger';
import redis, { isRedisReady } from '@/app/lib/redis';
import { validateUserSession } from '@/app/lib/auth';
import { assertActiveLicense } from '@/app/lib/license-guard';

async function getSession(request) {
    const cookieStore = await cookies();
    return await getIronSession(cookieStore, sessionOptions);
}

/**
 * Cek online status yang konsisten dengan sumber kebenaran.
 * Saat Redis aktif, heartbeat hanya menulis ke Redis (MySQL last_activity stale),
 * jadi Redis harus diperiksa lebih dulu.
 */
async function checkUserOnline(userId) {
    if (isRedisReady()) {
        const online = await redis.exists(`online:${userId}`).catch(() => null);
        if (online !== null) return online === 1;
    }

    const rows = await query({
        query: 'SELECT (last_activity > NOW() - INTERVAL 20 SECOND) as is_online FROM rhs_users WHERE id = ?',
        values: [userId],
    });

    return rows.length > 0 && !!rows[0].is_online;
}

/**
 * Filter daftar userId → returns Set userId yang ONLINE.
 * Fallback ke MySQL bila Redis tidak tersedia.
 */
async function filterOnlineUsers(userIds) {
    const online = new Set();
    if (!userIds || userIds.length === 0) return online;

    if (isRedisReady()) {
        const pipeline = redis.pipeline();
        userIds.forEach(id => pipeline.exists(`online:${id}`));
        const results = await pipeline.exec().catch(() => null);
        if (results) {
            userIds.forEach((id, i) => { if (results[i]?.[1] === 1) online.add(id); });
            return online;
        }
    }

    const rows = await query({
        query: `SELECT id FROM rhs_users
                WHERE id IN (${userIds.map(() => '?').join(',')})
                AND last_activity > NOW() - INTERVAL 20 SECOND`,
        values: userIds,
    }).catch(() => []);
    rows.forEach(r => online.add(r.id));
    return online;
}

/**
 * Teacher hanya boleh mengontrol siswa yang berada di kelas yang diampu.
 * Relasi: rhs_users.class_id -> rhs_teacher_classes.class_id.
 */
async function teacherManagesUser(teacherId, userId) {
    const rows = await query({
        query: `
            SELECT 1 FROM rhs_users u
            INNER JOIN rhs_teacher_classes tc ON tc.class_id = u.class_id
            WHERE u.id = ? AND tc.teacher_id = ?
            LIMIT 1
        `,
        values: [userId, teacherId],
    });
    return rows.length > 0;
}

/**
 * Teacher hanya boleh mengontrol attempt milik siswa di kelas yang diampu.
 */
async function teacherManagesAttempt(teacherId, attemptId) {
    const rows = await query({
        query: `
            SELECT 1 FROM rhs_exam_attempts ea
            INNER JOIN rhs_users u ON u.id = ea.user_id
            INNER JOIN rhs_teacher_classes tc ON tc.class_id = u.class_id
            WHERE ea.id = ? AND tc.teacher_id = ?
            LIMIT 1
        `,
        values: [attemptId, teacherId],
    });
    return rows.length > 0;
}

export async function POST(request) {
    const session = await getSession(request);

    if (!session.user || !['admin', 'teacher'].includes(session.user.roleName) || !await validateUserSession(session)) {
        return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
    }

    const licenseBlock = await assertActiveLicense();
    if (licenseBlock) return licenseBlock;

    try {
        const payload = await request.json();
        const { action, userId, attemptId, minutes } = payload;

        if (!userId && !attemptId && action !== 'add_time_batch' && action !== 'refresh_exams_all') {
            return NextResponse.json({ message: 'Missing parameters' }, { status: 400 });
        }

        // Scoping teacher: semua target harus berada di kelas yang diampu.
        // Admin bebas menjalankan semua aksi seperti semula.
        if (session.user.roleName === 'teacher') {
            const teacherId = session.user.id;
            const forbidden = () => NextResponse.json(
                { message: 'Forbidden: target di luar kelas/ujian yang Anda ampu.' },
                { status: 403 }
            );

            // Aksi global menyentuh semua siswa -> hanya untuk admin.
            if (action === 'force_submit_all' || action === 'refresh_exams_all') {
                return forbidden();
            }

            if (action === 'add_time_batch') {
                const attemptIds = Array.isArray(payload.attemptIds) ? payload.attemptIds : [];
                for (const id of attemptIds) {
                    if (!await teacherManagesAttempt(teacherId, id)) return forbidden();
                }
            } else if (['reset_exam', 'delete_attempt', 'add_time', 'unlock_exam'].includes(action)) {
                if (attemptId && !await teacherManagesAttempt(teacherId, attemptId)) {
                    return forbidden();
                }
            } else if (action === 'force_submit') {
                if (attemptId && !await teacherManagesAttempt(teacherId, attemptId)) {
                    return forbidden();
                }
                if (userId && !await teacherManagesUser(teacherId, userId)) {
                    return forbidden();
                }
            } else if (['force_logout', 'lock_login', 'refresh_exams'].includes(action)) {
                if (userId && !await teacherManagesUser(teacherId, userId)) {
                    return forbidden();
                }
            }
        }

        switch (action) {
            case 'force_logout':
                await query({
                    query: "UPDATE rhs_users SET session_id = NULL, last_activity = '1970-01-01 00:00:00' WHERE id = ?",
                    values: [userId]
                });

                // Clear Redis session cache for immediate invalidation
                if (isRedisReady()) {
                    await redis.del(`session:${userId}`).catch(() => {});
                }

                // Emit force_logout event to trigger real-time redirection to /
                publish('force_logout', { userId });
                
                return NextResponse.json({ message: 'User logged out.' });

            case 'lock_login':
                const lockResult = await query({
                    query: 'UPDATE rhs_users SET is_locked = NOT is_locked WHERE id = ?',
                    values: [userId]
                });
                
                // Fetch the new state to sync with Redis
                const userState = await query({
                    query: 'SELECT is_locked FROM rhs_users WHERE id = ?',
                    values: [userId]
                });

                if (userState.length > 0 && isRedisReady()) {
                    const lockedKey = `user:locked:${userId}`;
                    if (userState[0].is_locked) {
                        await redis.set(lockedKey, '1', 'EX', 3600);
                    } else {
                        await redis.del(lockedKey);
                    }
                }
                logFromRequest(request, session, 'CONTROL_TOGGLE_LOCK', 'warn', {
                    targetUserId: userId,
                    isLocked: !!userState[0]?.is_locked
                });
                return NextResponse.json({ message: 'Login lock toggled.' });

            case 'reset_exam':
                if (!attemptId) return NextResponse.json({ message: 'Attempt ID required' }, { status: 400 });

                // Wrap entire reset in a transaction.
                // FOR UPDATE on SELECT prevents auto-submit from touching this attempt
                // while the reset is in progress, avoiding cascade lock conflicts.
                await transaction(async (txQuery) => {
                    // Step 1: Lock the attempt row and get exam/user info
                    const attemptInfo = await txQuery({
                        query: 'SELECT user_id, exam_id FROM rhs_exam_attempts WHERE id = ? FOR UPDATE',
                        values: [attemptId]
                    });

                    if (attemptInfo.length > 0) {
                        const { user_id, exam_id } = attemptInfo[0];

                        // Step 2: Arsipkan jawaban sementara (aman), baru hapus dari tabel live
                        await archiveTempAnswers(txQuery, {
                            userId: user_id,
                            examId: exam_id,
                            attemptId,
                            reason: 'reset_exam'
                        });
                    }

                    // Step 3: Delete the attempt (cascades to rhs_student_answer)
                    await txQuery({
                        query: 'DELETE FROM rhs_exam_attempts WHERE id = ?',
                        values: [attemptId]
                    });

                    // Step 4: Force logout the student
                    await txQuery({
                        query: "UPDATE rhs_users SET session_id = NULL, last_activity = '1970-01-01 00:00:00' WHERE id = ?",
                        values: [userId]
                    });

                    // Step 5: Invalidate Redis Caches (Attempt & Temp Answers)
                    if (isRedisReady()) {
                        const { user_id, exam_id } = attemptInfo[0];
                        await Promise.all([
                            redis.del(`exam:active-attempt:${user_id}:${exam_id}`),
                            redis.del(`exam:attempt-meta:${user_id}:${exam_id}`),
                            redis.del(`exam:attempt-meta:${attemptId}`),
                            redis.del(`exam:violation-lock:${attemptId}`),
                            redis.del(`exam:submitted:${user_id}:${exam_id}`),
                            redis.del(`exam:attempt-count:${user_id}:${exam_id}`),
                            redis.del(`temp:ans:${user_id}:${exam_id}`),
                            redis.srem(`user:active_exams:${user_id}`, exam_id)
                        ]).catch(() => {});
                    }
                });
                logFromRequest(request, session, 'CONTROL_RESET_EXAM', 'warn', {
                    attemptId,
                    targetUserId: userId
                });
                return NextResponse.json({ message: 'Ujian direset dan siswa dikeluarkan.' });

            case 'delete_attempt':
                if (!attemptId) return NextResponse.json({ message: 'Attempt ID required' }, { status: 400 });

                await transaction(async (txQuery) => {
                    // 1. Get attempt info
                    const attemptInfo = await txQuery({
                        query: 'SELECT user_id, exam_id FROM rhs_exam_attempts WHERE id = ? FOR UPDATE',
                        values: [attemptId]
                    });

                    if (attemptInfo.length > 0) {
                        const { user_id, exam_id } = attemptInfo[0];

                        // 2. Arsipkan jawaban sementara (aman), lalu hapus dari tabel live
                        await archiveTempAnswers(txQuery, {
                            userId: user_id,
                            examId: exam_id,
                            attemptId,
                            reason: 'delete_attempt'
                        });

                        // 3. Delete Attempt (Cascades to answers and logs)
                        await txQuery({
                            query: 'DELETE FROM rhs_exam_attempts WHERE id = ?',
                            values: [attemptId]
                        });

                        // 4. Invalidate Redis Cache
                        if (isRedisReady()) {
                            await Promise.all([
                                redis.del(`exam:active-attempt:${user_id}:${exam_id}`),
                                redis.del(`exam:attempt-meta:${user_id}:${exam_id}`),
                                redis.del(`exam:attempt-meta:${attemptId}`),
                                redis.del(`exam:violation-lock:${attemptId}`),
                                redis.del(`exam:submitted:${user_id}:${exam_id}`),
                            redis.del(`exam:attempt-count:${user_id}:${exam_id}`),
                                redis.del(`temp:ans:${user_id}:${exam_id}`),
                                redis.srem(`user:active_exams:${user_id}`, exam_id)
                            ]).catch(() => {});
                        }
                    }
                });
                logFromRequest(request, session, 'CONTROL_DELETE_ATTEMPT', 'warn', {
                    attemptId,
                    targetUserId: userId || null
                });
                return NextResponse.json({ message: 'Attempt deleted successfully' });

            case 'add_time':
                if (!attemptId || !minutes) return NextResponse.json({ message: 'Params required' }, { status: 400 });
                // Only add time if attempt is still in progress
                const updateResult = await query({
                    query: 'UPDATE rhs_exam_attempts SET time_extension = COALESCE(time_extension, 0) + ? WHERE id = ? AND status = "in_progress"',
                    values: [minutes, attemptId]
                });
                if (updateResult.affectedRows > 0 && isRedisReady()) {
                    // Fetch user/exam ID to clear cache
                    const attemptData = await query({
                        query: 'SELECT user_id, exam_id FROM rhs_exam_attempts WHERE id = ?',
                        values: [attemptId]
                    });
                    if (attemptData.length > 0) {
                        const { user_id, exam_id } = attemptData[0];
                        await redis.del(`exam:attempt-meta:${user_id}:${exam_id}`).catch(() => {});
                    }
                }
                logFromRequest(request, session, 'CONTROL_ADD_TIME', 'info', {
                    attemptId,
                    minutes
                });
                return NextResponse.json({ message: `Menambahkan waktu ${minutes} menit.` });

            case 'add_time_batch':
                const { attemptIds } = payload;
                const batchMinutes = payload.minutes;

                if (!attemptIds || !Array.isArray(attemptIds) || attemptIds.length === 0 || !batchMinutes) {
                    return NextResponse.json({ message: 'Params required' }, { status: 400 });
                }
                
                // Construct the IN clause dynamically
                const placeholders = attemptIds.map(() => '?').join(',');
                const updateValues = [batchMinutes, ...attemptIds];

                const batchUpdateResult = await query({
                    query: `UPDATE rhs_exam_attempts SET time_extension = COALESCE(time_extension, 0) + ? WHERE id IN (${placeholders}) AND status = "in_progress"`,
                    values: updateValues
                });

                if (batchUpdateResult.affectedRows > 0 && isRedisReady()) {
                    // Fetch all affected user/exam pairs to clear caches
                    const affected = await query({
                        query: `SELECT user_id, exam_id FROM rhs_exam_attempts WHERE id IN (${placeholders})`,
                        values: attemptIds
                    });
                    await Promise.all(affected.map(row => 
                        redis.del(`exam:attempt-meta:${row.user_id}:${row.exam_id}`)
                    )).catch(() => {});
                }
                logFromRequest(request, session, 'CONTROL_ADD_TIME_BATCH', 'info', {
                    attemptIdsCount: attemptIds.length,
                    affectedRows: batchUpdateResult.affectedRows,
                    minutes: batchMinutes
                });
                return NextResponse.json({ message: `Menambahkan waktu ${batchMinutes} menit ke ${batchUpdateResult.affectedRows} siswa.` });
            
            case 'refresh_exams':
                if (!userId) return NextResponse.json({ message: 'User ID required' }, { status: 400 });
                
                // Keep DB update as a minor side-effect but focus on EventBus
                await query({
                    query: 'UPDATE rhs_users SET refresh_requested_at = NOW() WHERE id = ?',
                    values: [userId]
                });
                
                // Diagnostic log
                logActivity({
                    userId: session.user.id,
                    username: session.user.username,
                    action: 'REFRESH_ACTION',
                    details: `ID Siswa Target: ${userId}`
                });

                publish('refresh', { userId });
                return NextResponse.json({ message: 'Refresh signal sent to student.' });

            case 'refresh_exams_all':
                await query({
                    query: 'UPDATE rhs_users SET refresh_requested_at = NOW()'
                });

                // Diagnostic log
                logActivity({
                    userId: session.user.id,
                    username: session.user.username,
                    action: 'REFRESH_ALL_ACTION',
                    details: 'Target: Semua Siswa'
                });

                publish('refresh', { userId: 'all' });
                return NextResponse.json({ message: 'Sinyal refresh dikirim ke semua siswa aktif.' });

            case 'force_submit':
                if (!userId || !attemptId) return NextResponse.json({ message: 'Params required' }, { status: 400 });
                
                // 1. Emit SSE signal for real-time submission (best for data integrity)
                publish('force_submit', { userId, attemptId });

                // 2. Server-side fallback: check online status
                // CATATAN: saat Redis aktif, rhs_users.last_activity tidak di-update
                // (hanya disimpan di Redis), jadi WAJIB cek Redis dulu.
                const isUserOnline = await checkUserOnline(userId);
                if (!isUserOnline) {
                    // Student is offline, trigger auto-submit from server
                    const { autoSubmitAttempt } = await import('@/app/lib/auto-submit');
                     
                    const attemptRows = await query({
                        query: `
                            SELECT ea.*, e.timer_mode, e.duration_minutes, UNIX_TIMESTAMP(es.end_time) as end_time_ts
                            FROM rhs_exam_attempts ea
                            JOIN rhs_exams e ON ea.exam_id = e.id
                            LEFT JOIN rhs_exam_settings es ON e.id = es.exam_id
                            WHERE ea.id = ? AND ea.status = 'in_progress'
                        `,
                        values: [attemptId]
                    });

                    if (attemptRows.length > 0) {
                        await autoSubmitAttempt(attemptRows[0]);
                    }
                }

                logFromRequest(request, session, 'CONTROL_FORCE_SUBMIT', 'warn', {
                    targetUserId: userId,
                    attemptId
                });

                return NextResponse.json({ message: 'Sinyal kumpul paksa dikirim.' });

            case 'force_submit_all':
                publish('force_submit', { userId: 'all' });
                
                // Server-side fallback for offline students
                (async () => {
                    try {
                        const { autoSubmitAttempt } = await import('@/app/lib/auto-submit');
                        const offlineAttempts = await query({
                            query: `
                                SELECT ea.*, e.timer_mode, e.duration_minutes, UNIX_TIMESTAMP(es.end_time) as end_time_ts
                                FROM rhs_exam_attempts ea
                                JOIN rhs_exams e ON ea.exam_id = e.id
                                LEFT JOIN rhs_exam_settings es ON e.id = es.exam_id
                                JOIN rhs_users u ON ea.user_id = u.id
                                WHERE ea.status = 'in_progress'
                                AND (u.last_activity IS NULL OR u.last_activity < NOW() - INTERVAL 20 SECOND)
                            `
                        });

                        // Buang yang ternyata masih online (dicek ke Redis)
                        const onlineChecked = await filterOnlineUsers(offlineAttempts.map(a => a.user_id));
                        const trulyOffline = offlineAttempts.filter(a => !onlineChecked.has(a.user_id));

                        for (const attempt of trulyOffline) {
                            await autoSubmitAttempt(attempt);
                        }
                    } catch (e) {
                        console.error("Batch fallback submit failed:", e);
                    }
                })();

                logFromRequest(request, session, 'CONTROL_FORCE_SUBMIT_ALL', 'warn', {
                    target: 'all_in_progress'
                });

                return NextResponse.json({ message: 'Sinyal kumpul paksa dikirim ke semua siswa aktif.' });

            case 'unlock_exam':
                if (!attemptId) return NextResponse.json({ message: 'ID Ujian diperlukan' }, { status: 400 });
                await query({
                    query: 'UPDATE rhs_exam_attempts SET is_violation_locked = 0 WHERE id = ?',
                    values: [attemptId]
                });

                if (isRedisReady()) {
                    await redis.del(`exam:violation-lock:${attemptId}`).catch(() => {});
                }
                
                // Step 4: Log
                await query({
                    query: `INSERT INTO rhs_exam_logs (attempt_id, action_type, description) VALUES (?, 'UNLOCK', 'Kunci pelanggaran ujian dihapus oleh admin')`,
                    values: [attemptId],
                });
                
                // Signal the student to refresh and clear the lock overlay
                publish('refresh', { userId });
                
                logFromRequest(request, session, 'CONTROL_UNLOCK_EXAM', 'warn', {
                    attemptId,
                    targetUserId: userId || null
                });

                return NextResponse.json({ message: 'Kunci pelanggaran ujian dihapus.' });

            default:
                return NextResponse.json({ message: 'Invalid action' }, { status: 400 });
        }

    } catch (error) {
        return NextResponse.json({ message: 'Action failed', error: error.message }, { status: 500 });
    }
}
