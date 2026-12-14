/**
 * Helper origin publik.
 *
 * Aplikasi berjalan di dalam container / di belakang reverse proxy (Nginx,
 * Cloudflare Tunnel, dsb). Di lingkungan seperti itu `request.url` bisa berisi
 * alamat bind internal seperti `http://0.0.0.0:3000`, dan alamat itu TIDAK
 * bisa dibuka oleh browser siswa (net::ERR_CONNECTION_REFUSED).
 *
 * Semua URL yang dikirim ke browser (redirect, deep-link RushlessSafer, SEB)
 * harus memakai origin publik yang benar. Helper di file ini menjadi satu-
 * satunya sumber kebenaran untuk hal tersebut, baik di server (route handler,
 * proxy/middleware) maupun di client (window.location.origin).
 */

const LOOPBACK_HOSTNAMES = new Set([
    '0.0.0.0',
    '127.0.0.1',
    'localhost',
    '::1',
    '[::1]',
]);

function firstHeaderValue(value) {
    if (!value) return null;
    // Header proxy bisa berisi daftar: "a.example.com, b.example.com".
    const first = String(value).split(',')[0].trim();
    return first || null;
}

/**
 * Apakah hostname menunjuk ke alamat loopback / bind address.
 * Dipakai untuk menolak `0.0.0.0` dan `127.0.0.1` agar tidak pernah
 * bocor ke browser siswa.
 */
export function isLoopbackHostname(hostname) {
    if (!hostname) return true;
    return LOOPBACK_HOSTNAMES.has(String(hostname).trim().toLowerCase());
}

function normalizeProtocol(value) {
    const proto = String(value || '').trim().toLowerCase().replace(/:$/, '');
    if (proto === 'http' || proto === 'https') return proto;
    return null;
}

/**
 * Ubah nilai env / host menjadi origin kanonik (`https://domain`).
 * Mengembalikan null kalau tidak valid atau mengarah ke loopback.
 */
export function normalizeOrigin(value) {
    if (!value) return null;
    const raw = String(value).trim();
    if (!raw) return null;

    try {
        // Izinkan env diisi tanpa skema, mis. "ujian.sekolah.sch.id".
        const withProtocol = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw)
            ? raw
            : `https://${raw}`;
        const parsed = new URL(withProtocol);

        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
        if (isLoopbackHostname(parsed.hostname)) return null;
        // Buang path/query/hash: origin hanya skema + host + port.
        return parsed.origin;
    } catch {
        return null;
    }
}

/**
 * Bangun origin dari header host + proto. Header host bisa berisi port
 * (contoh: `ujian.sekolah.sch.id:8443`), jadi validasi lewat URL.
 */
export function originFromHost(hostValue, protocolValue) {
    const host = firstHeaderValue(hostValue);
    if (!host) return null;
    // Tolak karakter yang tidak mungkin valid di host header.
    if (/[\s/\\@]/.test(host)) return null;

    const proto = normalizeProtocol(protocolValue) || 'https';
    const origin = normalizeOrigin(`${proto}://${host}`);
    if (!origin) return null;

    // Jangan biarkan header memaksa skema aneh.
    const parsed = new URL(origin);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return origin;
}

function originFromRequestUrl(url) {
    try {
        const parsed = new URL(url);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
        if (isLoopbackHostname(parsed.hostname)) return null;
        return parsed.origin;
    } catch {
        return null;
    }
}

function protocolFromRequestUrl(url) {
    try {
        return normalizeProtocol(new URL(url).protocol);
    } catch {
        return null;
    }
}

/**
 * Tentukan origin publik sebuah request dengan urutan prioritas:
 *
 * 1. `NEXT_PUBLIC_APP_URL` / `APP_URL` (kalau diisi dan bukan alamat loopback).
 *    Nilai loopback di-skip karena hanya berguna untuk internal, bukan browser.
 * 2. `x-forwarded-host` + `x-forwarded-proto` (divalidasi bukan 0.0.0.0/127.0.0.1).
 * 3. Header `host` (divalidasi bukan 0.0.0.0/127.0.0.1).
 * 4. Origin dari `request.url`, dengan 0.0.0.0 diganti localhost agar tetap
 *    bisa dipakai saat development lokal.
 */
export function getPublicOrigin(request) {
    const envOrigin =
        normalizeOrigin(process.env.NEXT_PUBLIC_APP_URL) ||
        normalizeOrigin(process.env.APP_URL);
    if (envOrigin) return envOrigin;

    const headers = request?.headers;
    const requestUrl = request?.url || request?.nextUrl?.href || '';
    const forwardedProto = firstHeaderValue(headers?.get?.('x-forwarded-proto'));
    const fallbackProtocol = forwardedProto || protocolFromRequestUrl(requestUrl) || 'https';

    const forwardedOrigin = originFromHost(
        headers?.get?.('x-forwarded-host'),
        fallbackProtocol
    );
    if (forwardedOrigin) return forwardedOrigin;

    const hostOrigin = originFromHost(headers?.get?.('host'), fallbackProtocol);
    if (hostOrigin) return hostOrigin;

    const requestOrigin = originFromRequestUrl(requestUrl);
    if (requestOrigin) return requestOrigin;

    // Fallback terakhir: jangan pernah mengembalikan 0.0.0.0.
    try {
        const parsed = new URL(requestUrl);
        if (parsed.hostname === '0.0.0.0') {
            parsed.hostname = 'localhost';
            return parsed.origin;
        }
        return parsed.origin;
    } catch {
        return 'http://localhost:3000';
    }
}

/**
 * Bangun URL absolut dari path relatif berdasarkan origin publik request.
 */
export function buildPublicUrl(request, path = '/') {
    return new URL(path, getPublicOrigin(request)).toString();
}

/**
 * Daftar hostname yang dianggap "milik aplikasi ini" untuk keperluan
 * validasi redirect absolut (mis. startURL SEB).
 */
function allowedRedirectOrigins(request) {
    const requestUrl = request?.url || request?.nextUrl?.href || '';
    const headers = request?.headers;
    const proto =
        firstHeaderValue(headers?.get?.('x-forwarded-proto')) ||
        protocolFromRequestUrl(requestUrl) ||
        'https';

    return new Set([
        getPublicOrigin(request),
        originFromHost(headers?.get?.('x-forwarded-host'), proto),
        originFromHost(headers?.get?.('host'), proto),
        originFromRequestUrl(requestUrl),
    ].filter(Boolean).map((origin) => new URL(origin).origin));
}

function isAllowedAbsoluteRedirect(request, url) {
    try {
        const parsed = new URL(url);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
        // Jangan pernah izinkan redirect absolut ke alamat loopback/internal.
        if (isLoopbackHostname(parsed.hostname)) return false;
        return allowedRedirectOrigins(request).has(parsed.origin);
    } catch {
        return false;
    }
}

/**
 * Validasi & normalisasi URL redirect agar selalu menunjuk ke origin publik.
 *
 * - Path relatif (`/dashboard/...`) diubah menjadi absolut memakai origin publik.
 * - URL absolut hanya diterima jika hostname-nya milik aplikasi ini.
 * - Protocol-relative (`//evil.com`), backslash, dan karakter kontrol ditolak.
 *
 * Kalau nilai tidak aman, kembalikan `defaultPath` di origin publik.
 */
export function resolvePublicRedirect(request, raw, defaultPath = '/dashboard') {
    const origin = getPublicOrigin(request);
    const fallback = new URL(defaultPath, origin).toString();

    if (raw === null || raw === undefined) return fallback;
    if (typeof raw !== 'string') return fallback;

    const value = raw.trim();
    if (!value) return fallback;

    // Backslash & karakter kontrol (termasuk \r \n \t \0).
    if (/[\u0000-\u001F\u007F\\]/.test(value)) return fallback;

    // Protocol-relative (`//evil.com`) selalu ditolak.
    if (value.startsWith('//')) return fallback;

    // URL berprotokol: hanya http(s) yang hostname-nya milik aplikasi.
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(value)) {
        if (!isAllowedAbsoluteRedirect(request, value)) return fallback;
        return new URL(value).toString();
    }

    // Hanya path internal yang diawali satu '/'.
    if (!value.startsWith('/')) return fallback;

    return new URL(value, origin).toString();
}

/**
 * Origin yang aman dipakai di client. Sama seperti getPublicOrigin, tapi
 * sumber utamanya `window.location`. Kalau halaman terlanjur dibuka lewat
 * 0.0.0.0 / 127.0.0.1, pakai env publik sebagai pengganti.
 */
export function getClientOrigin() {
    const envOrigin =
        normalizeOrigin(process.env.NEXT_PUBLIC_APP_URL) ||
        normalizeOrigin(process.env.APP_URL);

    if (typeof window === 'undefined' || !window.location) {
        return envOrigin || '';
    }

    const { origin, hostname } = window.location;
    if (origin && !isLoopbackHostname(hostname)) return origin;
    return envOrigin || origin || '';
}
