import { NextResponse } from 'next/server';
import { getIronSession } from 'iron-session';
import { cookies } from 'next/headers';
import { sessionOptions } from '@/app/lib/session';
import { validateUserSession } from '@/app/lib/auth';
import {
    getLocalLicense,
    saveLocalLicense,
    syncLicenseStore,
    checkLicenseStatus,
    getLicenseExpiryInfo,
    getUserUsage,
} from '@/app/lib/license';
import { formatMySQLDate } from '@/app/lib/logger';
import {
    getHWID,
    getRequestCode,
    decodeLicenseFile,
    verifyLicenseEnvelope,
} from '@/app/lib/crypto';
import { query } from '@/app/lib/db';
import bcrypt from 'bcryptjs';
import fs from 'fs';
import path from 'path';

const MAX_LICENSE_CONTENT_LENGTH = 1024 * 1024 * 2;

async function getSession() {
    const cookieStore = await cookies();
    const session = await getIronSession(cookieStore, sessionOptions);
    if (!session.user) return null;
    const isValid = await validateUserSession(session);
    if (!isValid) return null;
    return session;
}

/**
 * GET: Returns local status and HWID. Tidak ada request jaringan keluar.
 */
export async function GET(req) {
    const session = await getSession();
    if (!session || !session.user) {
        return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
    }

    const isAdmin = session.user.roleName === 'admin';
    const { searchParams } = new URL(req.url);
    const action = searchParams.get('action');

    if (action === 'get-request-code') {
        if (!isAdmin) return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
        const requestCode = getRequestCode();
        return NextResponse.json({ success: true, requestCode });
    }

    const hwid = getHWID();
    const usage = await getUserUsage();

    // Lazy integrity check: verifikasi Ed25519 lokal sebelum menampilkan status.
    const integrity = await checkLicenseStatus();
    if (!integrity.valid) {
        return NextResponse.json({
            success: false,
            status: integrity.status || 'inactive',
            mode: integrity.mode || 'unlicensed',
            reason: integrity.reason || null,
            usage,
            ...(isAdmin ? { hwid } : {}),
        });
    }

    const local = await getLocalLicense();

    if (!isAdmin) {
        return NextResponse.json({
            status: local.status,
            mode: 'active',
            kuota: local.kuota,
            paket: local.paket,
            expiry: local.expiry,
            days_left: integrity.days_left,
            usage,
        });
    }

    return NextResponse.json({
        hwid,
        status: local.status,
        mode: 'active',
        pj: local.pj,
        pj_email: local.pj_email || local.email,
        instansi: local.instansi,
        kuota: local.kuota,
        paket: local.paket,
        expiry: local.expiry,
        days_left: integrity.days_left,
        usage,
        server_status: 'offline',
        last_check: local.last_check
    });
}

/**
 * POST: Aktivasi file .rhslcs dan refresh lokal. Full offline.
 */
export async function POST(req) {
    const session = await getSession();
    if (!session || !session.user || session.user.roleName !== 'admin') {
        return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
    }

    try {
        const body = await req.json();
        const { action, content, password } = body;

        if (action === 'upload') {
            if (typeof content !== 'string' || content.trim() === '') {
                return NextResponse.json({ success: false, message: 'File lisensi kosong.' }, { status: 400 });
            }
            if (Buffer.byteLength(content, 'utf8') > MAX_LICENSE_CONTENT_LENGTH) {
                return NextResponse.json({ success: false, message: 'File lisensi terlalu besar.' }, { status: 413 });
            }

            let licenseData;
            try {
                licenseData = decodeLicenseFile(content);
            } catch (error) {
                return NextResponse.json({
                    success: false,
                    message: `Format file .rhslcs tidak valid: ${error.message}`
                }, { status: 400 });
            }

            if (licenseData.alg && licenseData.alg !== 'Ed25519') {
                return NextResponse.json({
                    success: false,
                    message: 'Algoritma lisensi tidak didukung. Gunakan Ed25519.'
                }, { status: 400 });
            }

            const verification = verifyLicenseEnvelope(licenseData);
            if (!verification.valid) {
                return NextResponse.json({
                    success: false,
                    message: `Tanda tangan lisensi tidak valid (${verification.reason}).`
                }, { status: 400 });
            }

            const hwid = getHWID();
            if (!licenseData.hwid || String(licenseData.hwid).trim().toLowerCase() !== String(hwid).trim().toLowerCase()) {
                return NextResponse.json({
                    success: false,
                    message: 'Lisensi tidak cocok dengan HWID mesin ini.'
                }, { status: 400 });
            }

            const expiry = licenseData.expiry || 'None';
            const expiryInfo = getLicenseExpiryInfo(expiry);
            if (!expiryInfo.valid) {
                return NextResponse.json({
                    success: false,
                    message: expiryInfo.status === 'expired'
                        ? 'Lisensi sudah kedaluwarsa.'
                        : 'Tanggal kedaluwarsa lisensi tidak valid.'
                }, { status: 400 });
            }

            const now = Date.now();
            const existing = await getLocalLicense();
            const lastSeen = Number(existing?.license_last_seen_ts) || 0;
            if (lastSeen > now) {
                return NextResponse.json({
                    success: false,
                    message: 'Clock rollback detected: jam server lebih mundur dari lisensi terakhir yang tercatat.'
                }, { status: 409 });
            }

            await saveLocalLicense({
                status: 'active',
                pj: licenseData.pj || 'Tanpa Nama',
                pj_email: licenseData.pj_email || licenseData.email || '',
                instansi: licenseData.instansi || 'General',
                kuota: Number.parseInt(licenseData.kuota, 10) === -1
                    ? -1
                    : (Number.parseInt(licenseData.kuota, 10) || 0),
                paket: licenseData.paket || 'Ed25519',
                expiry,
                signature: licenseData.signature,
                hwid,
                license_last_seen_ts: now,
                days_left: expiryInfo.daysLeft,
                last_check: formatMySQLDate(),
                server_status: 'offline',
            });

            const status = await checkLicenseStatus();
            if (!status.valid) {
                return NextResponse.json({
                    success: false,
                    message: `Lisensi gagal diverifikasi ulang (${status.reason || status.status}).`
                }, { status: 400 });
            }

            return NextResponse.json({
                success: true,
                message: 'Lisensi offline Ed25519 berhasil diaktifkan.'
            });
        }

        if (action === 'check') {
            const result = await syncLicenseStore();
            return NextResponse.json({
                success: result.valid,
                status: result.status,
                reason: result.reason || null,
                days_left: result.days_left,
                result,
            });
        }

        if (action === 'deactivate') {
            if (!password) return NextResponse.json({ message: 'Password required' }, { status: 400 });

            const userId = session.user.id;
            const users = await query({
                query: 'SELECT password FROM rhs_users WHERE id = ?',
                values: [userId]
            });

            if (users.length === 0) return NextResponse.json({ message: 'User not found' }, { status: 404 });
            const user = users[0];

            const isPasswordValid = await bcrypt.compare(password, user.password);
            if (!isPasswordValid) {
                return NextResponse.json({ success: false, message: 'Invalid admin password' }, { status: 401 });
            }

            await saveLocalLicense({ status: 'inactive' });

            const legacyFile = path.join(process.cwd(), 'license_status.json');
            if (fs.existsSync(legacyFile)) {
                fs.unlinkSync(legacyFile);
            }

            return NextResponse.json({ success: true, message: 'License detached successfully' });
        }

        return NextResponse.json({ message: 'Invalid action' }, { status: 400 });
    } catch (error) {
        console.error('API License Error:', error);
        return NextResponse.json({ message: 'Error processing request' }, { status: 500 });
    }
}
