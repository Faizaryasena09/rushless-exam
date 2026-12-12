import { NextResponse } from 'next/server';
import { getIronSession } from 'iron-session';
import { cookies } from 'next/headers';
import { sessionOptions } from '@/app/lib/session';
import { query } from '@/app/lib/db';

const DEFAULT_REDIRECT = '/dashboard';

/**
 * Hanya izinkan path relatif internal yang diawali satu '/'.
 * Menolak URL absolut (http://, https://), protocol-relative (//),
 * backslash, dan karakter kontrol.
 */
function sanitizeRedirect(raw) {
    if (!raw || typeof raw !== 'string') return DEFAULT_REDIRECT;
    const value = raw.trim();
    if (!value) return DEFAULT_REDIRECT;
    if (!value.startsWith('/')) return DEFAULT_REDIRECT;
    if (value.startsWith('//')) return DEFAULT_REDIRECT;
    // Backslash & karakter kontrol (termasuk \r \n \t \0).
    if (/[\u0000-\u001F\u007F\\]/.test(value)) return DEFAULT_REDIRECT;
    // Tolak bentuk berprotokol (mis. "javascript:", "http:").
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(value)) return DEFAULT_REDIRECT;
    return value;
}

export async function GET(request) {
    const { searchParams } = new URL(request.url);
    const token = searchParams.get('token');
    const redirectUrl = sanitizeRedirect(searchParams.get('redirect'));

    if (!token) {
        return NextResponse.json({ message: 'Token is required' }, { status: 400 });
    }

    try {
        // 1. Validate Token
        const results = await query({
            query: 'SELECT user_id, expires_at FROM rhs_launch_tokens WHERE token = ?',
            values: [token]
        });

        if (results.length === 0) {
            return NextResponse.json({ message: 'Invalid token' }, { status: 401 });
        }

        const { user_id, expires_at } = results[0];

        // 2. Check Expiration
        if (new Date() > new Date(expires_at)) {
            await query({ query: 'DELETE FROM rhs_launch_tokens WHERE token = ?', values: [token] });
            return NextResponse.json({ message: 'Token expired' }, { status: 401 });
        }

        // 3. Get User Details
        const users = await query({
            query: 'SELECT id, username, role, class_id, session_id FROM rhs_users WHERE id = ?',
            values: [user_id]
        });

        if (users.length === 0) {
            await query({ query: 'DELETE FROM rhs_launch_tokens WHERE token = ?', values: [token] });
            return NextResponse.json({ message: 'User not found' }, { status: 404 });
        }
        const user = users[0];

        // 4. Konsumsi token secara atomik (single-use) SEBELUM membuat sesi.
        //    Kalau dua request memakai token yang sama, hanya satu yang
        //    affectedRows === 1; sisanya ditolak sehingga tidak bisa replay.
        const consumed = await query({
            query: 'DELETE FROM rhs_launch_tokens WHERE token = ?',
            values: [token]
        });

        if (!consumed || consumed.affectedRows !== 1) {
            return NextResponse.json({ message: 'Invalid or already used token' }, { status: 401 });
        }

        // 5. Create Session
        const cookieStore = await cookies();
        const session = await getIronSession(cookieStore, sessionOptions);

        session.user = {
            id: user.id,
            username: user.username,
            roleName: user.role, // Assuming role is stored as 'role' in DB but mapped to 'roleName' in session
            class_id: user.class_id,
            session_id: user.session_id, // CRITICAL: Must match DB for validateUserSession
            isLoggedIn: true,
        };
        await session.save();

        // 6. Redirect to Exam/Dashboard
        // IMPORTANT: explicitly create response and set cookie header from session
        // because NextResponse.redirect might sometimes interfere with cookie setting if not handled carefully in Next.js app directory ?? 
        // Actually, session.save() should set the cookie on the store, but let's make sure we return a response that Next.js respects.

        const response = NextResponse.redirect(new URL(redirectUrl, request.url));

        // Explicitly sync the session cookie to the redirect response
        // This ensures compatibility with SEB's internal browser session management
        const sessionCookie = cookieStore.get(sessionOptions.cookieName);
        if (sessionCookie) {
            response.cookies.set(sessionOptions.cookieName, sessionCookie.value, {
                ...sessionOptions.cookieOptions,
                path: '/', // Ensure global availability
            });
        }

        return response;

    } catch (error) {
        console.error('Handoff failed:', error);
        return NextResponse.json({ message: 'Internal Server Error' }, { status: 500 });
    }
}
