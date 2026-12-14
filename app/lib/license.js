import fs from 'fs';
import path from 'path';
import { getHWID, verifyLicenseEnvelope } from './crypto';
import { query, ensureLicenseSchema } from './db';
import { publish, subscribe } from './redis-pubsub';

const LICENSE_FILE = path.join(process.cwd(), 'license_status.json');

// License dibaca pada SETIAP request (lewat middleware) tapi isinya nyaris
// tidak pernah berubah. Tanpa cache, tiap request menembak MySQL 1-2x hanya
// untuk cek lisensi. Cache di-memory per worker dengan TTL 5 menit;
// `invalidateLicenseCache()` dipanggil setiap kali lisensi ditulis supaya
// perubahan tetap langsung terasa.
const LICENSE_CACHE_TTL_MS = Number.parseInt(process.env.LICENSE_CACHE_TTL_MS, 10) || 5 * 60 * 1000;
const EVALUATION_CACHE_TTL_MS = 10_000;
const LAST_SEEN_WRITE_INTERVAL_MS = 60_000;
const LICENSE_CHANGE_CHANNEL = 'license_change';

const licenseCache = {
    entry: null,
    expiresAt: 0,
};

const evaluationCache = {
    entry: null,
    expiresAt: 0,
    generation: 0,
};

let evaluationPromise = null;
let lastSeenHighWater = 0;
let lastSeenWriteAt = 0;
let cacheGeneration = 0;

const evaluationMetrics = {
    cacheHits: 0,
    cacheMisses: 0,
    verifications: 0,
    lastSeenWrites: 0,
};

export function getLicenseEvaluationMetrics() {
    return { ...evaluationMetrics };
}

function readCache() {
    if (!licenseCache.entry) return null;
    if (Date.now() >= licenseCache.expiresAt) {
        licenseCache.entry = null;
        licenseCache.expiresAt = 0;
        return null;
    }
    return licenseCache.entry;
}

function writeCache(value, ttlMs = LICENSE_CACHE_TTL_MS) {
    licenseCache.entry = value;
    licenseCache.expiresAt = Date.now() + ttlMs;
}

export function invalidateLicenseCache() {
    licenseCache.entry = null;
    licenseCache.expiresAt = 0;
    evaluationCache.entry = null;
    evaluationCache.expiresAt = 0;
    evaluationCache.generation += 1;
    cacheGeneration += 1;
}

// PM2 berjalan dalam mode cluster. In-memory cache di worker lain tidak
// otomatis tahu saat admin mengaktifkan lisensi. Satu event Redis cukup untuk
// membersihkan cache di semua worker supaya aktivasi langsung terasa.
let licenseInvalidationBound = false;
function bindLicenseInvalidation() {
    if (licenseInvalidationBound) return;
    try {
        subscribe(LICENSE_CHANGE_CHANNEL, () => {
            invalidateLicenseCache();
        });
        licenseInvalidationBound = true;
    } catch (error) {
        console.error('[License] Failed to subscribe license invalidation:', error);
    }
}

/**
 * Reads the local license status from the database.
 * Includes a one-time migration from license_status.json if DB is empty.
 */
export async function getLocalLicense() {
    try {
        await ensureLicenseSchema();

        // Data lisensi di-cache supaya query ini tidak jalan tiap request.
        // Naiknya kondisi `status`/`signature` selalu memanggil
        // invalidateLicenseCache() lebih dulu, jadi cache tidak pernah basi.
        const cached = readCache();
        if (cached) return cached;

        const results = await query({
            query: 'SELECT * FROM rhs_license WHERE id = 1'
        });

        if (results && results.length > 0) {
            writeCache(results[0]);
            return results[0];
        }

        // Migration logic: If DB is empty, check for the legacy JSON file
        if (fs.existsSync(LICENSE_FILE)) {
            try {
                const legacyData = JSON.parse(fs.readFileSync(LICENSE_FILE, 'utf8'));
                if (legacyData && legacyData.status) {
                    // Migrate to DB
                    await saveLocalLicense(legacyData, { notify: false });
                    console.log('[License] Successfully migrated license from file to database.');
                    // Note: We don't delete the file immediately for safety, 
                    // but we will prioritize the DB from now on.
                    invalidateLicenseCache();
                    writeCache(legacyData);
                    return legacyData;
                }
            } catch (err) {
                console.error('[License] Failed to migrate legacy license file:', err);
            }
        }

        return { status: 'inactive' };
    } catch (error) {
        console.error('[License] Database error while fetching license:', error);
        return { status: 'inactive' };
    }
}

/**
 * Saves the license status to the database.
 */
export async function saveLocalLicense(data, { notify = true } = {}) {
    try {
        await ensureLicenseSchema();
        invalidateLicenseCache();

        // Jangan pernah menurunkan timestamp anti-rollback. syncLicenseStore
        // kadang membawa nilai lama dari baris DB; kalau ditulis apa adanya,
        // perlindungan clock rollback jadi melemah.
        const incomingLastSeen = Number(data.license_last_seen_ts);
        const nextLastSeen = Number.isFinite(incomingLastSeen) && incomingLastSeen > 0
            ? Math.max(incomingLastSeen, lastSeenHighWater)
            : null;

        await query({
            query: `
                INSERT INTO rhs_license (
                    id, status, pj, pj_email, instansi, kuota, paket, expiry, signature,
                    last_check, server_status, hwid, license_last_seen_ts
                ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON DUPLICATE KEY UPDATE
                    status = VALUES(status),
                    pj = VALUES(pj),
                    pj_email = VALUES(pj_email),
                    instansi = VALUES(instansi),
                    kuota = VALUES(kuota),
                    paket = VALUES(paket),
                    expiry = VALUES(expiry),
                    signature = VALUES(signature),
                    last_check = VALUES(last_check),
                    server_status = VALUES(server_status),
                    hwid = VALUES(hwid),
                    license_last_seen_ts = VALUES(license_last_seen_ts)
            `,
            values: [
                data.status || 'inactive',
                data.pj || '',
                data.pj_email || '',
                data.instansi || '',
                data.kuota ?? 0,
                data.paket || 'Basic',
                data.expiry || 'None',
                data.signature || '',
                data.last_check ? data.last_check.replace('T', ' ').slice(0, 19) : new Date().toISOString().slice(0, 19).replace('T', ' '),
                data.server_status || 'offline',
                data.hwid || null,
                nextLastSeen
            ]
        });
        lastSeenHighWater = Math.max(lastSeenHighWater, nextLastSeen || 0);
        lastSeenWriteAt = Date.now();

        if (notify) {
            publish(LICENSE_CHANGE_CHANNEL, { at: Date.now() });
        }
    } catch (error) {
        console.error('[License] Failed to save license to database:', error);
    } finally {
        // Pastikan cache evaluasi tidak menyajikan status lama setelah aktivasi.
        invalidateLicenseCache();
    }
}

export function getLicenseExpiryInfo(expiry, now = Date.now()) {
    if (!expiry || String(expiry).trim() === '' || String(expiry).trim() === 'None') {
        return { valid: true, daysLeft: -1, expiryMs: null };
    }

    const text = String(expiry).trim();
    let expiryMs;

    const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
    if (dateOnly) {
        expiryMs = Date.UTC(
            Number(dateOnly[1]),
            Number(dateOnly[2]) - 1,
            Number(dateOnly[3]),
            23, 59, 59, 999
        );
    } else {
        expiryMs = Date.parse(text);
    }

    if (!Number.isFinite(expiryMs)) {
        return { valid: false, status: 'invalid_expiry', daysLeft: -1, expiryMs: null };
    }

    const daysLeft = Math.ceil((expiryMs - now) / (1000 * 60 * 60 * 24));
    if (now > expiryMs) {
        return { valid: false, status: 'expired', daysLeft, expiryMs };
    }

    return { valid: true, daysLeft, expiryMs };
}

/**
 * Evaluasi murni (tanpa I/O) untuk memudahkan pengujian anti-clock-rollback.
 */
export function evaluateLicenseRecord(local, options = {}) {
    const now = Number.isFinite(Number(options.now)) ? Number(options.now) : Date.now();
    const currentHwid = options.hwid || getHWID();

    if (!local || local.status !== 'active' || !local.signature) {
        return { valid: false, status: 'inactive', reason: 'license inactive' };
    }

    const lastSeen = Number(local.license_last_seen_ts) || 0;
    if (lastSeen > now) {
        return { valid: false, status: 'clock_rollback', reason: 'clock rollback detected' };
    }

    if (!local.hwid || String(local.hwid).trim().toLowerCase() !== String(currentHwid).trim().toLowerCase()) {
        return { valid: false, status: 'invalid_hwid', reason: 'HWID mismatch' };
    }

    const verification = verifyLicenseEnvelope({
        expiry: local.expiry,
        hwid: local.hwid,
        instansi: local.instansi,
        kuota: local.kuota,
        paket: local.paket,
        pj: local.pj,
        pj_email: local.pj_email,
        version: local.version || 2,
        signature: local.signature,
    }, { publicKeyPem: options.publicKeyPem });

    if (!verification.valid) {
        return {
            valid: false,
            status: 'invalid_signature',
            reason: verification.reason || 'invalid signature',
        };
    }

    const expiryInfo = getLicenseExpiryInfo(local.expiry, now);
    if (!expiryInfo.valid) {
        return {
            valid: false,
            status: expiryInfo.status,
            reason: expiryInfo.status === 'expired' ? 'license expired' : 'invalid expiry',
            days_left: expiryInfo.daysLeft,
        };
    }

    return {
        valid: true,
        status: 'active',
        days_left: expiryInfo.daysLeft,
        kuota: Number(local.kuota),
        paket: local.paket,
    };
}

/**
 * Evaluasi lisensi lengkap: signature Ed25519, HWID, expiry, clock rollback.
 * Selalu memperbarui license_last_seen_ts maju saat valid.
 */
export async function getLicenseEvaluation(options = {}) {
    bindLicenseInvalidation();
    const now = Number.isFinite(Number(options.now)) ? Number(options.now) : Date.now();

    // Fast path: cache evaluasi 10 detik. Clock rollback tetap dicek pada
    // setiap panggilan memakai high-water mark in-memory.
    if (evaluationCache.entry && now < evaluationCache.expiresAt) {
        evaluationMetrics.cacheHits += 1;
        const seen = Math.max(Number(evaluationCache.entry.lastSeenTs) || 0, lastSeenHighWater);
        if (seen > now) {
            return {
                ...evaluationCache.entry.result,
                valid: false,
                status: 'clock_rollback',
                reason: 'clock rollback detected',
            };
        }
        lastSeenHighWater = Math.max(lastSeenHighWater, now);
        return evaluationCache.entry.result;
    }

    if (evaluationPromise) return evaluationPromise;

    const generation = cacheGeneration;
    evaluationMetrics.cacheMisses += 1;

    evaluationPromise = (async () => {
        const local = await getLocalLicense();
        const dbLastSeen = Number(local?.license_last_seen_ts) || 0;
        const highWater = Math.max(dbLastSeen, lastSeenHighWater);

        if (highWater > now) {
            const result = {
                valid: false,
                status: 'clock_rollback',
                reason: 'clock rollback detected',
                mode: local?.signature ? 'clock_rollback' : 'unlicensed',
                local,
            };
            if (generation === cacheGeneration) {
                evaluationCache.entry = { result, lastSeenTs: highWater };
                evaluationCache.expiresAt = now + EVALUATION_CACHE_TTL_MS;
            }
            return result;
        }

        evaluationMetrics.verifications += 1;
        const status = evaluateLicenseRecord(
            { ...local, license_last_seen_ts: highWater },
            { now, hwid: getHWID() }
        );

        let result;
        if (status.valid) {
            lastSeenHighWater = Math.max(lastSeenHighWater, now);

            // Throttle UPDATE agar tidak berebut row-lock dengan penyimpanan
            // jawaban siswa. Pengecekan rollback tetap setiap evaluasi.
            if (now - lastSeenWriteAt >= LAST_SEEN_WRITE_INTERVAL_MS) {
                lastSeenWriteAt = now;
                evaluationMetrics.lastSeenWrites += 1;
                await query({
                    query: 'UPDATE rhs_license SET license_last_seen_ts = ? WHERE id = 1',
                    values: [now],
                }).catch(() => {});
            }

            result = { ...status, mode: 'active', local };
        } else {
            // Lisensi dianggap "unlicensed" jika belum pernah ada file aktif.
            const hasInstalledLicense = Boolean(local && local.status === 'active' && local.signature);
            result = {
                ...status,
                mode: hasInstalledLicense ? status.status : 'unlicensed',
                local,
            };
        }

        if (generation === cacheGeneration) {
            evaluationCache.entry = {
                result,
                lastSeenTs: Math.max(highWater, lastSeenHighWater),
            };
            evaluationCache.expiresAt = now + EVALUATION_CACHE_TTL_MS;
        }

        return result;
    })();

    try {
        return await evaluationPromise;
    } finally {
        evaluationPromise = null;
    }
}

/**
 * Validates the license status fully offline.
 */
export async function checkLicenseStatus() {
    return getLicenseEvaluation();
}

/**
 * Hitung limit user berdasarkan mode lisensi.
 * - unlicensed: maksimal 2 user TOTAL.
 * - invalid/expired/mismatch/rollback: limit 0.
 * - active: kuota siswa dari payload (-1 = unlimited).
 */
export function evaluateUserLimit(evaluation, {
    totalUsers = 0,
    students = 0,
    additionalCount = 1,
    role = 'student',
} = {}) {
    const add = Math.max(0, Number(additionalCount) || 0);

    if (evaluation?.valid) {
        const limit = Number(evaluation.kuota);
        if (role !== 'student') {
            return {
                allowed: true,
                mode: 'active',
                limit: Number.isFinite(limit) ? limit : -1,
                current: students,
                unit: 'student',
                unlimited: !Number.isFinite(limit) || limit < 0,
            };
        }
        if (!Number.isFinite(limit) || limit < 0) {
            return {
                allowed: true,
                mode: 'active',
                limit: -1,
                current: students,
                unit: 'student',
                unlimited: true,
            };
        }
        return {
            allowed: students + add <= limit,
            mode: 'active',
            limit,
            current: students,
            unit: 'student',
            unlimited: false,
            reason: 'Kuota siswa lisensi sudah penuh',
        };
    }

    if (evaluation?.mode === 'unlicensed') {
        return {
            allowed: totalUsers + add <= 2,
            mode: 'unlicensed',
            limit: 2,
            current: totalUsers,
            unit: 'user',
            unlimited: false,
            reason: 'Mode belum dilisensi maksimal 2 user',
        };
    }

    return {
        allowed: false,
        mode: evaluation?.mode || 'invalid',
        limit: 0,
        current: totalUsers,
        unit: 'user',
        unlimited: false,
        reason: evaluation?.reason || 'Lisensi tidak aktif atau bermasalah',
    };
}

export async function getUserUsage() {
    const evaluation = await getLicenseEvaluation();
    const [totalRows, studentRows] = await Promise.all([
        query({ query: 'SELECT COUNT(*) AS count FROM rhs_users' }),
        query({ query: "SELECT COUNT(*) AS count FROM rhs_users WHERE role = 'student'" }),
    ]);
    const totalUsers = Number(totalRows?.[0]?.count) || 0;
    const students = Number(studentRows?.[0]?.count) || 0;
    const limit = evaluateUserLimit(evaluation, {
        totalUsers,
        students,
        additionalCount: 0,
        role: 'student',
    });

    return {
        ...limit,
        totalUsers,
        students,
        status: evaluation.status,
        valid: evaluation.valid,
        reason: limit.reason || evaluation.reason || null,
    };
}

/**
 * Cek apakah boleh menambah user. Role non-student tidak memakai kuota siswa
 * pada mode active, tetapi tetap dihitung pada mode unlicensed.
 */
export async function canAddUsers(additionalCount = 1, options = {}) {
    const evaluation = await getLicenseEvaluation();
    const role = options.role || 'student';
    const [totalRows, studentRows] = await Promise.all([
        query({ query: 'SELECT COUNT(*) AS count FROM rhs_users' }),
        query({ query: "SELECT COUNT(*) AS count FROM rhs_users WHERE role = 'student'" }),
    ]);

    return evaluateUserLimit(evaluation, {
        totalUsers: Number(totalRows?.[0]?.count) || 0,
        students: Number(studentRows?.[0]?.count) || 0,
        additionalCount,
        role,
    });
}

export async function canAddStudents(count = 1) {
    return canAddUsers(count, { role: 'student' });
}

/**
 * Performs activation against the server (Legacy - redirect to new flow if possible).
 */
export async function activateLicense(licenseIdFromUser) {
    // This is no longer the primary way. 
    // New flow uses file upload which is handled in the route directly for now.
    return { success: false, message: 'Please use the new License File (.rhslcs) activation flow.' };
}

/**
 * Local-only refresh. Tidak ada request jaringan keluar sama sekali.
 */
export async function syncLicenseStore() {
    const status = await checkLicenseStatus();
    if (status.valid) {
        const local = await getLocalLicense();
        await saveLocalLicense({
            ...local,
            days_left: status.days_left,
            server_status: 'offline',
            last_check: new Date().toISOString(),
        }, { notify: false });
    }
    return status;
}
