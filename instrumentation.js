/**
 * Next.js instrumentation — menangkap error global (unhandled) dari server,
 * route handler, dan render, lalu menyimpannya ke activity log (level error)
 * supaya terlihat di halaman /dashboard/activity-logs.
 */

function installProcessGuards() {
    if (globalThis.__rushlessProcessGuards) return;
    globalThis.__rushlessProcessGuards = true;
    const nodeProcess = globalThis.process;

    nodeProcess.on('unhandledRejection', (reason) => {
        // Jangan biarkan rejection kecil menjatuhkan worker di tengah ujian.
        console.error('[ProcessGuard] unhandledRejection:', reason?.stack || reason);
        import('@/app/lib/logger')
            .then(({ logSystemError }) => logSystemError(
                reason instanceof Error ? reason : new Error(String(reason)),
                { action: 'SYSTEM_UNHANDLED_REJECTION', context: { kind: 'unhandledRejection' } },
            ))
            .catch(() => {});
    });

    nodeProcess.on('uncaughtException', (error) => {
        // Catat, tetapi jangan process.exit(): PM2 restart di puncak ujian
        // justru memutus semua koneksi siswa.
        console.error('[ProcessGuard] uncaughtException:', error?.stack || error);
        import('@/app/lib/logger')
            .then(({ logSystemError }) => logSystemError(error, {
                action: 'SYSTEM_UNCAUGHT_EXCEPTION',
                context: { kind: 'uncaughtException' },
            }))
            .catch(() => {});
    });
}

function installGracefulShutdown() {
    if (globalThis.__rushlessShutdownHooks) return;
    globalThis.__rushlessShutdownHooks = true;
    const nodeProcess = globalThis.process;

    let shuttingDown = false;
    const shutdown = async (signal) => {
        if (shuttingDown) return;
        shuttingDown = true;
        console.log(`[Shutdown] ${signal} diterima: flush buffer jawaban & log ke MariaDB...`);

        const forceExit = setTimeout(() => {
            console.warn('[Shutdown] Batas waktu flush tercapai; keluar.');
            nodeProcess.exit(0);
        }, 8000);
        if (typeof forceExit.unref === 'function') forceExit.unref();

        try {
            const [{ flushDirtyExamAnswers }, { flushExamLogs, flushActivityLogs }, logFallback, dbModule] = await Promise.all([
                import('@/app/lib/exam-buffer'),
                import('@/app/lib/logger'),
                import('@/app/lib/log-fallback'),
                import('@/app/lib/db'),
            ]);
            const query = dbModule.query;

            const results = await Promise.allSettled([
                flushDirtyExamAnswers(),
                flushExamLogs(),
                flushActivityLogs(),
                logFallback.flushFallbackActivity(query),
            ]);
            const failed = results.filter((r) => r.status === 'rejected').length;
            console.log(`[Shutdown] Flush selesai${failed ? ` (${failed} gagal)` : ''}.`);
            await dbModule.closePool().catch(() => {});
        } catch (err) {
            console.error('[Shutdown] Flush error:', err?.message || err);
        } finally {
            clearTimeout(forceExit);
            nodeProcess.exit(0);
        }
    };

    nodeProcess.on('SIGTERM', () => shutdown('SIGTERM'));
    nodeProcess.on('SIGINT', () => shutdown('SIGINT'));
}

export async function register() {
    if (process.env.NEXT_RUNTIME === 'nodejs') {
        installProcessGuards();
        installGracefulShutdown();
        try {
            const { ensureDatabaseReady } = await import('@/app/lib/db');
            await ensureDatabaseReady();
            console.log('[Instrumentation] Auto-init & auto-migrate database selesai.');
        } catch (err) {
            console.warn('[Instrumentation] Auto-init database belum berhasil (akan dicoba lagi lewat query):', err?.message || err);
        }

        try {
            const { ensureActivityLogsSchema } = await import('@/app/lib/activity-log-schema');
            await ensureActivityLogsSchema();
        } catch (err) {
            console.warn('[Instrumentation] Gagal menyiapkan skema activity log:', err?.message || err);
        }
    }
}

export async function onRequestError(error, request, context) {
    try {
        const { logSystemError } = await import('@/app/lib/logger');
        const runtime = context?.runtime || 'unknown';
        const pathname = request?.path || (request?.page ? `/server-components/${request.page}` : null);
        const search = request?.searchParams || '';

        await logSystemError(error, {
            action: 'SYSTEM_REQUEST_ERROR',
            context: {
                runtime,
                pathname,
                search,
                routerKind: context?.routerKind || null,
                routeType: context?.routeType || null,
                renderSource: context?.renderSource || null,
                revalidateReason: context?.revalidateReason || null
            },
            statusCode: 500
        });
    } catch (logErr) {
        console.error('[Instrumentation] Gagal menulis request error log:', logErr?.message || logErr);
    }
}