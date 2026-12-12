import { NextResponse } from 'next/server';
import { getLicenseEvaluation } from './license';

/**
 * Guard langsung untuk route operasional. Mengembalikan NextResponse 403
 * bila lisensi tidak valid; null bila lolos.
 */
export async function assertActiveLicense() {
    const evaluation = await getLicenseEvaluation();
    if (evaluation.valid) return null;

    return NextResponse.json({
        error: 'LISENSI_TIDAK_AKTIF',
        code: 'LICENSE_REQUIRED',
        reason: evaluation.reason || evaluation.status || 'Lisensi tidak aktif',
        mode: evaluation.mode,
    }, { status: 403 });
}
