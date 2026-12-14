import { NextResponse } from 'next/server';
import { getPublicOrigin } from '@/app/lib/url';

/**
 * Middleware for license enforcement and routing logic.
 *
 * CATATAN PERFORMA: middleware berjalan di Edge Runtime, jadi tidak bisa
 * memakai mysql2. Karena itu status lisensi diambil lewat HTTP internal.
 * Hasilnya di-cache sebentar di memory edge supaya tidak satu request HTTP
 * (plus satu query DB) per request pengguna.
 */
// Cache hasil cek valid selama 5 menit: ribuan request ujian tidak perlu
// membanjiri endpoint lisensi internal (yang menyentuh DB) secara bersamaan.
const LICENSE_CACHE_TTL_MS = 5 * 60 * 1000;
// Grace period: kalau endpoint internal sedang timeout sementara padahal
// lisensi terverifikasi valid dalam 15 menit terakhir, ujian yang sedang
// berjalan tidak boleh terputus oleh 403.
const LICENSE_GRACE_MS = 15 * 60 * 1000;
// Hasil grace di-cache singkat supaya kita cepat mencoba cek ulang begitu
// layanan internal pulih, tanpa memperpanjang jendela grace.
const LICENSE_GRACE_CACHE_TTL_MS = 60 * 1000;
// Batas waktu self-fetch internal. Tanpa ini, satu request yang menggantung
// (mis. app belum siap / port salah) membuat SEMUA request dashboard ikut
// menggantung dan browser hanya menampilkan spinner tanpa akhir.
const LICENSE_FETCH_TIMEOUT_MS = 5000;
const LICENSE_CACHE_KEY = '__rushlessLicenseCache';
const INTERNAL_LICENSE_URL = (process.env.INTERNAL_APP_URL || 'http://127.0.0.1:3000').replace(/\/+$/, '');
const INTERNAL_LICENSE_SECRET =
    process.env.LICENSE_INTERNAL_SECRET ||
    process.env.INTERNAL_API_SECRET ||
    'rushless-internal-license';

function readLicenseCache() {
    try {
        const entry = globalThis[LICENSE_CACHE_KEY];
        if (!entry) return null;
        if (Date.now() >= entry.expiresAt) return null;
        return entry.value;
    } catch {
        return null;
    }
}

function readLastVerifiedValidAt() {
    try {
        return Number(globalThis[LICENSE_CACHE_KEY]?.verifiedAt) || 0;
    } catch {
        return 0;
    }
}

function writeLicenseCache(value, ttlMs = LICENSE_CACHE_TTL_MS, verifiedAt = null) {
    try {
        const now = Date.now();
        globalThis[LICENSE_CACHE_KEY] = {
            value,
            expiresAt: now + ttlMs,
            // verifiedAt hanya bergerak saat verifikasi internal benar-benar
            // berhasil. Hasil grace memakai verifiedAt lama sehingga grace
            // tidak pernah diperpanjang sendiri.
            verifiedAt: verifiedAt ?? (value === true ? now : readLastVerifiedValidAt()),
        };
    } catch {
        // Cache hanya bersifat optimal; kalau gagal, diabaikan saja.
    }
}

function withinLicenseGracePeriod() {
    const verifiedAt = readLastVerifiedValidAt();
    return verifiedAt > 0 && Date.now() - verifiedAt <= LICENSE_GRACE_MS;
}

function clearLicenseCache() {
    try {
        globalThis[LICENSE_CACHE_KEY] = null;
    } catch {
        // Abaikan kegagalan cache.
    }
}

/**
 * Menjalankan seluruh aturan middleware.
 */
export async function proxy(req) {
    const { pathname } = req.nextUrl;

    // 1. Bypass static files and essential endpoints
    const isStatic = pathname.startsWith('/_next') || 
                    pathname.startsWith('/public') || 
                    pathname.startsWith('/api/media') || 
                    pathname.includes('.') || 
                    pathname.startsWith('/api/web-settings') ||
                    pathname.startsWith('/Logo'); // Custom logo paths

    if (isStatic) return NextResponse.next();

    // 2. Bypass essential login and license paths
    const bypassPaths = [
        '/',
        '/api/login',
        '/api/user-session',
        '/api/license/status', 
        '/api/license',
        '/api/users',
        '/api/setup',
        '/dashboard/license',
        '/support'
    ];

    const isBypassed = bypassPaths.some((bp) => (
        bp === '/'
            ? pathname === '/'
            : (pathname === bp || pathname.startsWith(`${bp}/`))
    ));

    if (isBypassed) {
        return NextResponse.next();
    }

    // 3. Check License Status
    // Cache hasilnya supaya tidak memanggil API internal (yang menyentuh DB)
    // untuk setiap request. Hasil valid di-cache 5 menit; kegagalan sementara
    // memakai grace period 15 menit dari verifikasi valid terakhir.
    let valid = readLicenseCache();
    let licenseReason = null;
    if (valid === null) {
        try {
            // Alamat internal tetap: jangan memakai req.nextUrl.origin karena
            // berasal dari header Host yang bisa dipalsukan klien.
            const res = await fetch(`${INTERNAL_LICENSE_URL}/api/license/status`, {
                headers: {
                    'x-internal-license-check': '1',
                    'x-internal-license-secret': INTERNAL_LICENSE_SECRET,
                },
                cache: 'no-store',
                signal: AbortSignal.timeout(LICENSE_FETCH_TIMEOUT_MS),
            });

            if (res.ok) {
                const body = await res.json();
                valid = body.valid === true;
                licenseReason = body.reason || body.status || null;
                // Hanya status valid yang di-cache. Status invalid selalu
                // dicek langsung agar upload .rhslcs baru langsung efektif.
                if (valid) writeLicenseCache(true);
                else clearLicenseCache();
            } else if (withinLicenseGracePeriod()) {
                // Endpoint internal sedang bermasalah (mis. 502/503 saat
                // puncak beban). Jangan putuskan ujian yang sedang berjalan.
                console.warn(`[License] Internal check HTTP ${res.status}; memakai grace period.`);
                valid = true;
                writeLicenseCache(true, LICENSE_GRACE_CACHE_TTL_MS, readLastVerifiedValidAt());
            } else {
                // Fail-closed: internal check gagal tanpa riwayat valid.
                valid = false;
                licenseReason = `Internal license check failed (HTTP ${res.status})`;
            }
        } catch (error) {
            if (withinLicenseGracePeriod()) {
                // Timeout/jaringan sementara: lisensi valid 15 menit terakhir,
                // jadi biarkan siswa melanjutkan ujian tanpa 403.
                console.warn('[License] Internal check timeout; memakai grace period.');
                valid = true;
                writeLicenseCache(true, LICENSE_GRACE_CACHE_TTL_MS, readLastVerifiedValidAt());
            } else {
                console.error('Middleware license check failed:', error);
                valid = false;
                licenseReason = 'Internal license check failed';
            }
        }
    }

    if (valid === false) {
        // API harus membalas JSON, bukan redirect HTML (mencegah res.json()
        // menerima <!DOCTYPE html>).
        if (pathname.startsWith('/api')) {
            if (pathname.startsWith('/api/license') || pathname.startsWith('/api/users')) {
                return NextResponse.next();
            }
            return NextResponse.json({
                error: 'LISENSI_TIDAK_AKTIF',
                code: 'LICENSE_REQUIRED',
                reason: licenseReason || 'Lisensi tidak aktif',
            }, { status: 403 });
        }

        // Dashboard diarahkan ke halaman aktivasi lisensi.
        if (pathname.startsWith('/dashboard')) {
            const target = '/dashboard/license';
            if (pathname !== target) {
                return NextResponse.redirect(new URL(target, getPublicOrigin(req)));
            }
            return NextResponse.next();
        }

        // For other routes (like students taking exams), redirect to login.
        if (pathname !== '/') {
            return NextResponse.redirect(new URL('/', getPublicOrigin(req)));
        }
    }

    return NextResponse.next();
}

export const config = {
    matcher: [
        /*
         * Match all request paths except for the ones starting with:
         * - _next/static (static files)
         * - _next/image (image optimization files)
         * - favicon.ico (favicon file)
         */
        '/((?!_next/static|_next/image|favicon.ico).*)',
    ],
};
