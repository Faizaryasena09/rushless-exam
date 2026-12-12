import { NextResponse } from 'next/server';
import { decryptHWID } from '@/app/lib/crypto';
import { getIronSession } from 'iron-session';
import { cookies } from 'next/headers';
import { sessionOptions } from '@/app/lib/session';
import { validateUserSession } from '@/app/lib/auth';

const MAX_REQUEST_CODE_LENGTH = 4096;

export async function POST(req) {
    try {
        const cookieStore = await cookies();
        const session = await getIronSession(cookieStore, sessionOptions);

        // Admin + sesi masih valid.
        if (!session.user || session.user.roleName !== 'admin' || !await validateUserSession(session)) {
            return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
        }

        const body = await req.json();
        const { action } = body;

        if (action === 'decrypt') {
            const encryptedHwid = body.data;
            if (typeof encryptedHwid !== 'string' || encryptedHwid.length > MAX_REQUEST_CODE_LENGTH) {
                return NextResponse.json({ success: false, message: 'Invalid encrypted data' }, { status: 400 });
            }
            const hwid = decryptHWID(encryptedHwid);
            if (!hwid) return NextResponse.json({ success: false, message: 'Invalid encrypted data' }, { status: 400 });
            return NextResponse.json({ success: true, hwid });
        }

        if (action === 'generate') {
            // Private key tidak boleh berada di server aplikasi.
            return NextResponse.json({
                success: false,
                message: 'Penerbitan lisensi offline dilakukan di mesin issuer dengan tools/license-gen/issue_license.py.'
            }, { status: 410 });
        }

        return NextResponse.json({ message: 'Invalid action' }, { status: 400 });
    } catch (error) {
        console.error('License tool error:', error);
        return NextResponse.json({ message: 'Internal server error' }, { status: 500 });
    }
}
