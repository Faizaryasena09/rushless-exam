import { NextResponse } from 'next/server';
import { checkLicenseStatus } from '@/app/lib/license';

export const dynamic = 'force-dynamic';

const INTERNAL_LICENSE_SECRET =
    process.env.LICENSE_INTERNAL_SECRET ||
    process.env.INTERNAL_API_SECRET ||
    'rushless-internal-license';

/**
 * Internal endpoint for middleware to check local license status.
 * Wajib memakai shared secret; tidak bisa diakses publik hanya dengan Host header.
 */
export async function GET(req) {
    const guard = req.headers.get('x-internal-license-check');
    const secret = req.headers.get('x-internal-license-secret');

    if (guard !== '1' || secret !== INTERNAL_LICENSE_SECRET) {
        return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
    }

    const { valid, status, reason } = await checkLicenseStatus();
    return NextResponse.json({ valid, status: status || null, reason: reason || null });
}
