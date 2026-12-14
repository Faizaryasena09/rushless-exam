import { query } from '@/app/lib/db';
import { NextResponse } from 'next/server';
import crypto from 'crypto';
import { cookies } from 'next/headers';
import { getPublicOrigin, originFromHost } from '@/app/lib/url';

export async function GET(request, { params }) {
    const { id: examId } = await params;
    const { searchParams } = new URL(request.url);
    const token = searchParams.get('token');

    if (!token) {
        return NextResponse.json({ message: 'Token is required' }, { status: 400 });
    }

    try {
        // 1. Validate the temporary launch token
        const tokenRows = await query({
            query: 'SELECT user_id, expires_at FROM rhs_launch_tokens WHERE token = ?',
            values: [token]
        });

        if (tokenRows.length === 0 || new Date() > new Date(tokenRows[0].expires_at)) {
            return NextResponse.json({ message: 'Invalid or expired token' }, { status: 401 });
        }

        const userId = tokenRows[0].user_id;

        // 2. Fetch emergency password (quit password)
        const settingsRows = await query({
            query: "SELECT setting_value FROM rhs_web_settings WHERE setting_key = 'app_emergency_password'",
            values: []
        });
        const rawPassword = settingsRows[0]?.setting_value || '123456'; // Fallback to default if not set
        const hashedQuitPassword = crypto.createHash('sha256').update(rawPassword).digest('hex');

        // 3. Generate a NEW handoff token for the actual SEB startURL
        const handoffToken = crypto.randomBytes(32).toString('hex');
        const expiresAt = new Date(Date.now() + 5 * 60 * 1000); // 5 mins
        await query({
            query: 'INSERT INTO rhs_launch_tokens (token, user_id, expires_at) VALUES (?, ?, ?)',
            values: [handoffToken, userId, expiresAt]
        });

        // 4. Do not immediately delete the launch token, as SEB often performs a 
        // HEAD request followed by a GET request which would fail if deleted.
        // It will expire naturally in 5 minutes.

        // 5. Construct the PList XML
        const reqUrl = new URL(request.url);
        const configParams = reqUrl.searchParams;

        // Gunakan origin publik yang benar. `clientProtocol`/`clientHost`
        // dikirim browser asli, tetapi tetap divalidasi agar tidak berisi
        // 0.0.0.0 / 127.0.0.1 (alamat bind internal container).
        const clientProtocol = configParams.get('clientProtocol');
        const clientHost = configParams.get('clientHost');

        const publicOrigin = getPublicOrigin(request);
        const clientOrigin = originFromHost(clientHost, clientProtocol);
        const origin = clientOrigin || publicOrigin;

        // Pass an absolute redirect URL so the handoff route never resolves
        // against the internal request URL (which can be http://0.0.0.0:3000).
        const absoluteRedirect = `${origin}/dashboard/exams/kerjakan/${examId}`;
        const startURL = `${origin}/api/auth/handoff?token=${handoffToken}&amp;redirect=${encodeURIComponent(absoluteRedirect)}`;
        const quitURL = `${origin}/seb-quit-signal`;

        console.log(`\n========== SEB CONFIG GENERATION ==========`);
        console.log(`Requested Domain: ${reqUrl.host}`);
        console.log(`Client Protocol (from Chrome): ${clientProtocol}`);
        console.log(`Client Host (from Chrome): ${clientHost}`);
        console.log(`Public Origin: ${origin}`);
        console.log(`Final StartURL embedded: ${startURL}`);
        console.log(`===========================================\n`);

        const xmlContent = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.EN">
<plist version="1.0">
<dict>
	<key>URLFilterEnable</key>
	<false/>
	<key>URLFilterEnableContentFilter</key>
	<false/>
	<key>allowQuit</key>
	<true/>
	<key>allowReload</key>
	<true/>
	<key>browserViewMode</key>
	<integer>0</integer>
	<key>hashedQuitPassword</key>
	<string>${hashedQuitPassword}</string>
	<key>ignoreExitKeys</key>
	<true/>
	<key>monitorSecondScreen</key>
	<true/>
	<key>newBrowserWindowAllow</key>
	<true/>
	<key>showNavigationButtons</key>
	<false/>
	<key>showQuitContextMenuItem</key>
	<true/>
	<key>prohibitQuit</key>
	<false/>
	<key>sendBrowserExamKey</key>
	<true/>
	<key>startURL</key>
	<string>${startURL}</string>
	<key>quitURL</key>
	<string>${quitURL}</string>
</dict>
</plist>`;

        // 6. Gzip the XML content and prepend 'plnd' prefix
        // This is the strict standard format for unencrypted SEB files.
        const zlib = require('zlib');
        const compressedXml = zlib.gzipSync(Buffer.from(xmlContent, 'utf-8'));
        const prefix = Buffer.from('plnd', 'utf-8');
        const payload = Buffer.concat([prefix, compressedXml]);

        return new Response(payload, {
            headers: {
                'Content-Type': 'application/seb',
                'Content-Disposition': `attachment; filename="exam_${examId}.seb"`,
            },
        });

    } catch (error) {
        console.error('Failed to generate SEB config:', error);
        return NextResponse.json({ message: 'Internal Server Error' }, { status: 500 });
    }
}
