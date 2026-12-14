import { NextResponse } from 'next/server';
import { getIronSession } from 'iron-session';
import { cookies } from 'next/headers';
import { sessionOptions } from '@/app/lib/session';
import { query } from '@/app/lib/db';
import { validateUserSession } from '@/app/lib/auth';
import { autoSubmitAttemptIfExpired } from '@/app/lib/auto-submit';
import { subscribe, unsubscribe } from '@/app/lib/redis-pubsub';
import { logExamActivity } from '@/app/lib/logger';
import redis, { isRedisReady } from '@/app/lib/redis';
import { getExamSettings } from '@/app/lib/exams';
import '@/app/lib/auto-submit-scheduler'; // ensure background auto-submit scanner runs

// Helper to calculate remaining time
function calculateRemainingSeconds(settings, attempt, now_ts) {
    let examEndTime_ts;
    if (settings.timer_mode === 'async') {
        examEndTime_ts = attempt.start_time_ts + (settings.duration_minutes * 60) + ((attempt.time_extension || 0) * 60);
    } else {
        examEndTime_ts = settings.end_time_ts + ((attempt.time_extension || 0) * 60);
    }
    const remaining = Math.floor(examEndTime_ts - now_ts);
    return remaining > 0 ? remaining : 0;
}

export const dynamic = 'force-dynamic';

export async function GET(request) {
    const cookieStore = await cookies();
    const session = await getIronSession(cookieStore, sessionOptions);

    if (!session.user || !await validateUserSession(session)) {
        return new Response('Unauthorized', { status: 401 });
    }

    const { searchParams } = new URL(request.url);
    const examId = searchParams.get('exam_id');

    if (!examId) {
        return new Response('Exam ID required', { status: 400 });
    }

    const userId = session.user.id;

    // We will establish an SSE stream
    let intervalId;
    // Guard flag: prevents a new interval tick from running an auto-submit
    // while the previous tick's auto-submit is still in progress.
    let isSubmitting = false;

    const stream = new ReadableStream({
        async start(controller) {
            const encoder = new TextEncoder();
            let isClosed = false;
            const safeEnqueue = (dataStr) => {
                if (isClosed) return;
                try { 
                    controller.enqueue(encoder.encode(dataStr)); 
                } catch(err) { 
                    isClosed = true; 
                }
            };

            // Get initial server time to ignore previous refresh requests
            const initialNowResult = await query({ query: `SELECT UNIX_TIMESTAMP(NOW()) as start_ts` });
            let lastKnownRefresh_ts = initialNowResult[0].start_ts;
            let currentAttempt = null;

            // Function to mark offline (Connection lost/Tab closed)
            const markOffline = async () => {
                if (session.user.roleName === 'student') {
                    if (isRedisReady()) {
                        await redis.del(`online:${userId}`).catch(() => { });
                    }

                    // Always try to update DB as online indicator for fallback
                    await query({
                        query: "UPDATE rhs_users SET is_online_realtime = 0 WHERE id = ?",
                        values: [userId]
                    }).catch(() => { });

                    console.log(`User ${userId} marked offline from timer-stream (connection lost)`);
                }
            };

            // Function to fetch and send data
            const sendUpdate = async () => {
                if (isClosed) return;
                try {
                    const now_ts = Math.floor(Date.now() / 1000);
                    const redisReady = isRedisReady();

                    // --- Heartbeat: Update Online Status ---
                    if (session.user.roleName === 'student') {
                        if (redisReady) {
                            const pipeline = redis.pipeline();
                            pipeline.set(`online:${userId}`, 1, 'EX', 30);
                            pipeline.set(`last_activity:${userId}`, now_ts, 'EX', 3600);
                            await pipeline.exec().catch(() => { });
                        } else {
                            await query({
                                query: 'UPDATE rhs_users SET last_activity = NOW(), is_online_realtime = 1 WHERE id = ?',
                                values: [userId]
                            }).catch(() => { });
                        }
                    }

                    let settings = null;
                    let attempt = null;

                    // ─── Phase 1: Try Redis/DB via Helper ───
                    settings = await getExamSettings(examId);

                    if (redisReady) {
                        const cachedMeta = await redis.get(`exam:attempt-meta:${userId}:${examId}`).catch(() => null);
                        if (cachedMeta) attempt = JSON.parse(cachedMeta);
                    }

                    if (settings && !attempt) {
                        const attemptResult = await query({
                            query: `
                                SELECT id, status, UNIX_TIMESTAMP(start_time) as start_time_ts, time_extension
                                FROM rhs_exam_attempts 
                                WHERE user_id = ? AND exam_id = ? AND status = 'in_progress'
                            `,
                            values: [userId, examId]
                        });
                        if (attemptResult.length > 0) {
                            attempt = attemptResult[0];
                            // Match the metadata structure
                            const attemptMeta = {
                                id: attempt.id,
                                status: attempt.status,
                                start_time_ts: attempt.start_time_ts,
                                time_extension: attempt.time_extension || 0
                            };
                            if (redisReady) await redis.set(`exam:attempt-meta:${userId}:${examId}`, JSON.stringify(attemptMeta), 'EX', 7200).catch(() => { });
                        }
                    }

                    // ─── Phase 3: Final Validation and Calculation ───
                    if (!settings) {
                        safeEnqueue('data: {"error": "Not found"}\n\n');
                        return;
                    }

                    if (!attempt) {
                        safeEnqueue('data: {"error": "No active attempt"}\n\n');
                        return;
                    }
                    currentAttempt = attempt;

                    const seconds_left = calculateRemainingSeconds(settings, attempt, now_ts);

                    // If timer expired server-side, auto-submit the attempt.
                    // The isSubmitting guard prevents overlapping concurrent submissions
                    // from multiple interval ticks firing close together.
                    if (seconds_left === 0) {
                        let autoSubmitted = false;
                        if (!isSubmitting) {
                            isSubmitting = true;
                            try {
                                autoSubmitted = await autoSubmitAttemptIfExpired(attempt.id, examId, userId);
                            } finally {
                                isSubmitting = false;
                            }
                        }

                        if (autoSubmitted) {
                            // Notify client that the attempt is now completed
                            safeEnqueue(`data: ${JSON.stringify({ seconds_left: 0, status: 'completed', auto_submitted: true })}\n\n`);
                            clearInterval(intervalId);
                            return;
                        }

                        // Auto-submit menunggu grace period jaringan. Jangan klaim
                        // completed lebih awal: biarkan klien yang baru tersambung
                        // mengirim submit + snapshot jawaban terakhirnya dulu.
                        const statusRows = await query({
                            query: 'SELECT status FROM rhs_exam_attempts WHERE id = ? AND user_id = ? LIMIT 1',
                            values: [attempt.id, userId],
                        }).catch(() => []);
                        if (statusRows[0]?.status && statusRows[0].status !== 'in_progress') {
                            safeEnqueue(`data: ${JSON.stringify({ seconds_left: 0, status: 'completed', auto_submitted: true })}\n\n`);
                            clearInterval(intervalId);
                            return;
                        }

                        safeEnqueue(`data: ${JSON.stringify({
                            seconds_left: 0,
                            time_extension: attempt.time_extension,
                            status: 'in_progress',
                            grace_period: true
                        })}\n\n`);
                        return;
                    }

                    const payload = JSON.stringify({
                        seconds_left,
                        time_extension: attempt.time_extension,
                        status: attempt.status
                    });

                    safeEnqueue(`data: ${payload}\n\n`);
                } catch (error) {
                    console.error('SSE Error:', error);
                    safeEnqueue(`data: {"error": "Internal Server Error"}\n\n`);
                }
            };

            // Send initial update instantly
            await sendUpdate();

            // Then send updates every 3 seconds (reduces DB load compared to 1s but feels real-time for time extensions)
            intervalId = setInterval(sendUpdate, 3000);

            // Listen for refresh events from the Control Panel (real-time signaling)
            const onRefresh = async (data) => {
                if (isClosed) return;
                if (data.userId === 'all' || data.userId == userId) {
                    // Diagnostic Log - Visible in Student Log Panel (Log Realtime)
                    if (currentAttempt) {
                        logExamActivity({
                            attemptId: currentAttempt.id,
                            actionType: 'SECURITY',
                            description: '🔄 Refresh dipicu oleh Admin (Real-time SSE Signal)'
                        });
                    }

                    safeEnqueue(`data: ${JSON.stringify({ refresh: true })}\n\n`);
                }
            };
            subscribe('refresh', onRefresh);

            // Listen for force submit events
            const onForceSubmit = async (data) => {
                if (isClosed) return;
                if (data.userId === 'all' || data.userId == userId) {
                    if (currentAttempt) {
                        logExamActivity({
                            attemptId: currentAttempt.id,
                            actionType: 'SECURITY',
                            description: '🚀 Force Submit dipicu oleh Admin (Real-time SSE Signal)'
                        });
                    }

                    safeEnqueue(`data: ${JSON.stringify({ force_submit: true })}\n\n`);
                }
            };
            subscribe('force_submit', onForceSubmit);

            // Listen for violation lock events
            const onViolationLock = async (data) => {
                if (isClosed) return;
                if (data.userId == userId) {
                    safeEnqueue(`data: ${JSON.stringify({ violation_lock: true })}\n\n`);
                }
            };
            subscribe('violation_lock', onViolationLock);

            // Listen for force logout events
            const onForceLogout = async (data) => {
                if (isClosed) return;
                if (data.userId == userId) {
                    safeEnqueue(`data: ${JSON.stringify({ force_logout: true })}\n\n`);
                }
            };
            subscribe('force_logout', onForceLogout);

            // Listen for settings updated events
            const onSettingsUpdated = async (data) => {
                if (isClosed) return;
                if (data.examId == examId) {
                    safeEnqueue(`data: ${JSON.stringify({ settings_updated: true })}\n\n`);
                }
            };
            subscribe('settings_updated', onSettingsUpdated);

            // Store the cleanup function
            this.cleanup = () => {
                isClosed = true;
                clearInterval(intervalId);
                markOffline();
                unsubscribe('refresh', onRefresh);
                unsubscribe('force_submit', onForceSubmit);
                unsubscribe('violation_lock', onViolationLock);
                unsubscribe('force_logout', onForceLogout);
                unsubscribe('settings_updated', onSettingsUpdated);
                try { controller.close(); } catch(e){}
            };

            request.signal.addEventListener('abort', () => {
                if (this.cleanup) this.cleanup();
            });
        },
        cancel() {
            if (this.cleanup) this.cleanup();
        }
    });

    return new Response(stream, {
        headers: {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache, no-transform',
            'Connection': 'keep-alive',
            'X-Accel-Buffering': 'no' // Prevent Nginx buffering if used
        }
    });
}
