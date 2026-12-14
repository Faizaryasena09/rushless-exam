import bcrypt from 'bcryptjs';

/**
 * Helper terpusat untuk hashing password + progressive re-hashing.
 *
 * Kenapa cost factor dibedakan per role?
 * Saat 1.000 siswa login bersamaan, bcrypt cost 10 membuat CPU i3-1215U
 * tersendat. Siswa memakai cost 9 (masih aman untuk password ujian, ~2x lebih
 * ringan), sedangkan admin/guru tetap cost 10. Hash lama cost 10 milik siswa
 * otomatis dimigrasikan ke cost 9 setelah login sukses (transparent).
 */
const STUDENT_ROLES = new Set(['student', 'siswa']);
const BCRYPT_MIN_ROUNDS = 4;
const BCRYPT_MAX_ROUNDS = 15;

function parseRounds(value, fallback) {
    const parsed = Number.parseInt(value, 10);
    return Number.isFinite(parsed) && parsed >= BCRYPT_MIN_ROUNDS && parsed <= BCRYPT_MAX_ROUNDS
        ? parsed
        : fallback;
}

export function getTargetBcryptRounds(role) {
    const normalized = String(role || '').toLowerCase().trim();
    if (STUDENT_ROLES.has(normalized)) {
        return parseRounds(process.env.BCRYPT_STUDENT_ROUNDS, 9);
    }
    return parseRounds(process.env.BCRYPT_STAFF_ROUNDS, 10);
}

export async function hashPassword(plainPassword, role = 'student') {
    return bcrypt.hash(String(plainPassword), getTargetBcryptRounds(role));
}

function readRounds(storedHash) {
    try {
        return bcrypt.getRounds(storedHash);
    } catch {
        // Hash legacy / format tidak dikenal: anggap perlu verifikasi normal.
        return 0;
    }
}

/**
 * Verifikasi password dan (bila perlu) re-hash di belakang layar.
 *
 * Re-hash bersifat fire-and-forget: respons login tidak menunggu bcrypt baru
 * selesai, jadi latensi login tetap rendah. Error upgrade hanya dicatat dan
 * tidak pernah menggagalkan login.
 *
 * Aturan upgrade:
 *  - Siswa: rounds != target (mis. hash lama 10 -> target 9) -> re-hash.
 *  - Staff: hanya upgrade saat rounds < target; tidak pernah menurunkan
 *    keamanan hash yang sudah lebih kuat.
 *
 * @returns {Promise<boolean>} true bila password cocok.
 */
export async function verifyAndUpgradePassword({
    userId,
    role,
    plainPassword,
    storedHash,
    updateHashFn,
} = {}) {
    if (!storedHash) return false;

    const matches = await bcrypt.compare(String(plainPassword), String(storedHash));
    if (!matches) return false;

    const targetRounds = getTargetBcryptRounds(role);
    const currentRounds = readRounds(storedHash);
    const isStudent = STUDENT_ROLES.has(String(role || '').toLowerCase().trim());
    const needsUpgrade = isStudent
        ? currentRounds !== targetRounds
        : currentRounds < targetRounds;

    if (!needsUpgrade || typeof updateHashFn !== 'function' || !userId) {
        return true;
    }

    // Fire-and-forget: jangan menahan request login.
    void (async () => {
        const upgradedHash = await bcrypt.hash(String(plainPassword), targetRounds);
        await updateHashFn(upgradedHash);
    })().catch((error) => {
        console.error('[Password] Gagal re-hash password user:', userId, error?.message || error);
    });

    return true;
}
