import { NextResponse } from 'next/server';
import { getIronSession } from 'iron-session';
import { cookies } from 'next/headers';
import { sessionOptions } from '@/app/lib/session';
import { validateUserSessionFast } from '@/app/lib/auth';import { assertActiveLicense } from '@/app/lib/license-guard';
import { pulsePresence } from '@/app/lib/presence';

export const dynamic = 'force-dynamic';

function parseExamId(raw) {
    if (raw === undefined || raw === null || raw === '') return null;
    const value = Number.parseInt(String(raw), 10);
    return Number.isInteger(value) && value > 0 ? value : null;
}

/**
 * POST /api/online
 * Body: { examId?: number }
 *
 * Heartbeat ringan untuk siswa yang sedang ujian. Saat Redis aktif tidak ada
 * query MySQL sama sekali (SETEX online:{userId} + SADD online:exam:{examId}).
 */
export async function POST(request) {
    const cookieStore = await cookies();
    const session = await getIronSession(cookieStore, sessionOptions);

    if (!session.user || !session.user.id || !(await validateUserSessionFast(session))) {
        return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
    }

    const licenseBlock = await assertActiveLicense();
    if (licenseBlock) return licenseBlock;

    let examId = null;
    try {
        const body = await request.json();
        examId = parseExamId(body?.examId);
    } catch {
        // Body kosong tetap valid: heartbeat global tanpa konteks ujian.
    }

    try {
        const source = await pulsePresence({ userId: session.user.id, examId });
        return NextResponse.json({ ok: true, source, examId }, { status: 200 });
    } catch (error) {
        return NextResponse.json(
            { message: 'Failed to record heartbeat', error: error.message },
            { status: 500 }
        );
    }
}
