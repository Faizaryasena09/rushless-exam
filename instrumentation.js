/**
 * Next.js instrumentation — menangkap error global (unhandled) dari server,
 * route handler, dan render, lalu menyimpannya ke activity log (level error)
 * supaya terlihat di halaman /dashboard/activity-logs.
 */
export async function register() {
    if (process.env.NEXT_RUNTIME === 'nodejs') {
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