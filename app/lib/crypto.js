import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execSync } from 'node:child_process';

// --- CONFIGURATION & KEYS ---
const HWID_PASSWORD = "rushlessexam";
const LICENSE_PASSWORD = "Rush1esEx4m";
const AES_ALGORITHM = 'aes-256-gcm';

// Public key Ed25519 bawaan aplikasi (sumber: tools/license-gen/public_key.pem).
// Private key TIDAK pernah disimpan di aplikasi. Override via LICENSE_PUBLIC_KEY
// bila deployment memakai key pair baru.
const DEFAULT_LICENSE_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAfUYg5DI6RGYx1t9hOC6DPr+03ZhRy9vyj5VHmG9NuQQ=
-----END PUBLIC KEY-----`;

const MAX_LICENSE_FILE_BYTES = 1024 * 1024;

const HWID_KEY = crypto.createHash('sha256').update(HWID_PASSWORD).digest();
const LICENSE_KEY = crypto.createHash('sha256').update(LICENSE_PASSWORD).digest();

const LICENSE_SECRET = "rushless_hardware_hmac_secret_2024";

// --- CORE AES-256-GCM LOGIC ---

/**
 * Standard AES-256-GCM Encryption
 * Format: IV.AuthTag.Ciphertext
 */
export function encrypt(text, key = LICENSE_KEY) {
  if (!text) return null;
  try {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv(AES_ALGORITHM, key, iv);
    
    let encrypted = cipher.update(text, 'utf8', 'base64');
    encrypted += cipher.final('base64');
    
    const authTag = cipher.getAuthTag().toString('base64');
    return `${iv.toString('base64')}.${authTag}.${encrypted}`;
  } catch (error) {
    console.error('Encryption Error:', error);
    return null;
  }
}

/**
 * Standard AES-256-GCM Decryption
 */
export function decrypt(encryptedText, key = LICENSE_KEY) {
  if (!encryptedText) return null;
  try {
    const parts = encryptedText.split('.');
    if (parts.length !== 3) return null;

    const [ivBase64, authTagBase64, encryptedBase64] = parts;
    const iv = Buffer.from(ivBase64, 'base64');
    const authTag = Buffer.from(authTagBase64, 'base64');
    
    const decipher = crypto.createDecipheriv(AES_ALGORITHM, key, iv);
    decipher.setAuthTag(authTag);
    
    let decrypted = decipher.update(encryptedBase64, 'base64', 'utf8');
    decrypted += decipher.final('utf8');
    return decrypted;
  } catch (error) {
    // console.error('Decryption error:', error.message);
    return null;
  }
}

// --- OFFLINE ED25519 LICENSE ENVELOPE ---

function normalizePublicKeyPem(value) {
  let raw = String(value || '').trim();
  if (
    (raw.startsWith('"') && raw.endsWith('"')) ||
    (raw.startsWith("'") && raw.endsWith("'"))
  ) {
    raw = raw.slice(1, -1).trim();
  }
  raw = raw.replace(/\\n/g, '\n').trim();
  if (!raw) return '';
  if (raw.includes('-----BEGIN PUBLIC KEY-----')) return raw;
  const lines = raw.replace(/\s+/g, '').match(/.{1,64}/g) || [];
  return `-----BEGIN PUBLIC KEY-----\n${lines.join('\n')}\n-----END PUBLIC KEY-----`;
}

export function getLicensePublicKeyPem() {
  return normalizePublicKeyPem(process.env.LICENSE_PUBLIC_KEY || DEFAULT_LICENSE_PUBLIC_KEY);
}

/**
 * Bentuk payload yang ditandatangani issue_license.py:
 * json.dumps(payload, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
 */
export function buildLicensePayloadObject(data) {
  const kuota = Number.parseInt(data?.kuota, 10);
  return {
    expiry: String(data?.expiry ?? 'None'),
    hwid: String(data?.hwid ?? ''),
    instansi: String(data?.instansi ?? ''),
    kuota: Number.isFinite(kuota) ? kuota : 0,
    paket: String(data?.paket ?? ''),
    pj: String(data?.pj ?? ''),
    pj_email: String(data?.pj_email ?? data?.email ?? ''),
    version: Number.parseInt(data?.version, 10) || 2,
  };
}

export function canonicalLicensePayload(data) {
  return JSON.stringify(buildLicensePayloadObject(data));
}

/**
 * Verifikasi murni tanda tangan Ed25519 terhadap envelope .rhslcs.
 * Tidak melakukan request jaringan.
 */
export function verifyLicenseEnvelope(data, options = {}) {
  try {
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      return { valid: false, reason: 'invalid payload' };
    }
    if (data.alg && data.alg !== 'Ed25519') {
      return { valid: false, reason: 'unsupported algorithm' };
    }
    if (!data.signature || typeof data.signature !== 'string') {
      return { valid: false, reason: 'missing signature' };
    }

    const signature = Buffer.from(data.signature, 'base64');
    if (signature.length !== 64) {
      return { valid: false, reason: 'invalid signature' };
    }

    const publicKeyPem = normalizePublicKeyPem(options.publicKeyPem || getLicensePublicKeyPem());
    const publicKey = crypto.createPublicKey(publicKeyPem);
    const canonical = canonicalLicensePayload(data);
    const valid = crypto.verify(
      null,
      Buffer.from(canonical, 'utf8'),
      publicKey,
      signature
    );

    return {
      valid,
      reason: valid ? 'ok' : 'invalid signature',
      canonical,
      payload: buildLicensePayloadObject(data),
    };
  } catch {
    return { valid: false, reason: 'invalid signature' };
  }
}

/**
 * Decode file .rhslcs: base64(JSON) atau JSON mentah.
 * Batas ukuran mencegah file raksasa masuk ke memori.
 */
export function decodeLicenseFile(content) {
  if (typeof content !== 'string' || content.trim() === '') {
    throw new Error('License file is empty.');
  }
  if (Buffer.byteLength(content, 'utf8') > MAX_LICENSE_FILE_BYTES * 2) {
    throw new Error('License file is too large.');
  }

  const trimmed = content.trim();
  let jsonText = trimmed;

  if (!trimmed.startsWith('{')) {
    const raw = Buffer.from(trimmed, 'base64');
    if (raw.length === 0 || raw.length > MAX_LICENSE_FILE_BYTES) {
      throw new Error('License file is too large or invalid.');
    }
    jsonText = raw.toString('utf8');
  }

  const data = JSON.parse(jsonText);
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('License payload must be a JSON object.');
  }
  return data;
}

// --- LICENSE SIGNING LOGIC ---

/**
 * Signs a license payload using AES-GCM (Encrypted Token).
 */
export function signLicense(data) {
  const text = typeof data === 'string' ? data : JSON.stringify(data);
  return encrypt(text);
}

/**
 * Verifies and decrypts an AES-GCM token.
 */
export function verifyLicense(token) {
  try {
    const decrypted = decrypt(token);
    if (!decrypted) return null;
    try {
        return JSON.parse(decrypted);
    } catch (e) {
        return decrypted; // Return as string if not JSON
    }
  } catch (e) {
    return null;
  }
}

/**
 * Helper to build the standardized license payload string for signature integrity.
 */
export function buildLicensePayload(pj, pj_email, instansi, kuota, paket, expiry, hwid) {
    const finalKuota = parseInt(kuota) === -1 ? -1 : (parseInt(kuota) || 1);
    const finalPaket = paket || 'Basic';
    
    return [
      pj || 'Tanpa Nama',
      pj_email || '',
      instansi || 'General',
      finalKuota,
      finalPaket,
      expiry || 'None',
      hwid
    ].join('|');
}

/**
 * High-level signature generation for the main system.
 */
export function generateSignature(pj, pj_email, instansi, kuota, paket, expiry, hwid) {
    const payload = buildLicensePayload(pj, pj_email, instansi, kuota, paket, expiry, hwid);
    return signLicense(payload);
}

// --- LEGACY / CUSTOM SIGNATURE LOGIC ---

/**
 * Generates a custom signature hash including license metadata and HWID.
 * (Used for Database Activation Key)
 */
export function generateCustomSignature(hwid, pj, instansi, kuota, expiry) {
  if (!hwid) return null;
  
  const sourceString = `${pj || ''}|${instansi || ''}|${kuota || ''}|${expiry || ''}|${hwid}`;
  const separators = ['-rushh-', '-less-', '-less-', '-exx-', '-amm'];
  let modifiedString = '';
  
  for (let i = 0; i < sourceString.length; i++) {
    modifiedString += sourceString[i];
    if (i < sourceString.length - 1) {
      modifiedString += separators[i % separators.length];
    }
  }

  return crypto.createHash('sha256').update(modifiedString).digest('hex');
}

/**
 * Generates a deterministic activation key based on license ID and hardware ID.
 */
export function generateActivationKey(licenseId, hardwareId) {
  return crypto
    .createHmac('sha256', LICENSE_SECRET)
    .update(`${licenseId}:${hardwareId}`)
    .digest('hex')
    .toUpperCase()
    .slice(0, 24);
}

// --- HWID & REQUEST CODE LOGIC (PRESERVED) ---

const HWID_SEED_FILENAME = '.instance_hwid_seed';

function getHwidDataDir() {
    return process.env.HWID_DATA_DIR
        ? path.resolve(process.env.HWID_DATA_DIR)
        : path.join(process.cwd(), 'data');
}

function getHwidSeedPath() {
    return process.env.HWID_SEED_FILE
        ? path.resolve(process.env.HWID_SEED_FILE)
        : path.join(getHwidDataDir(), HWID_SEED_FILENAME);
}

function readTrimmedFile(filePath) {
    try {
        if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) return null;
        const value = fs.readFileSync(filePath, 'utf8').trim();
        return value || null;
    } catch {
        return null;
    }
}

function readLinuxMachineId() {
    const files = [
        '/etc/machine-id',
        '/var/lib/dbus/machine-id',
        '/sys/class/dmi/id/product_uuid',
    ];
    for (const file of files) {
        const value = readTrimmedFile(file);
        if (value) return value;
    }
    return null;
}

function readExistingHwidSeed() {
    return readTrimmedFile(getHwidSeedPath());
}

/**
 * Seed persisten adalah sumber utama HWID container.
 * Dibuat sekali dari machine-id (atau UUID acak bila machine-id tidak ada),
 * lalu disimpan di volume data agar tetap sama lintas rebuild/recreate.
 */
function ensureLinuxHwidSeed() {
    const existing = readExistingHwidSeed();
    if (existing) return existing;

    const seedPath = getHwidSeedPath();
    // Prioritaskan machine-id stabil; fallback acak hanya jika tidak tersedia.
    const base = readLinuxMachineId() || crypto.randomUUID().toUpperCase();
    try {
        fs.mkdirSync(path.dirname(seedPath), { recursive: true });
        fs.writeFileSync(seedPath, `${base}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
        return base;
    } catch (error) {
        // Race: proses lain mungkin sudah membuat seed lebih dulu.
        const raced = readExistingHwidSeed();
        if (raced) return raced;
        console.error('HWID seed write error:', error.message);
        return base;
    }
}

/**
 * Modern HWID Retrieval (Cross-platform, stable across Docker rebuilds).
 *
 * Prioritas:
 * 1. Env HWID_ANCHOR (override operasional).
 * 2. data/.instance_hwid_seed (persisten di volume).
 * 3. /etc/machine-id, /var/lib/dbus/machine-id, DMI product_uuid.
 * 4. UUID hardware Windows/macOS (untuk dev lokal).
 *
 * Tidak memakai os.hostname() atau MAC address container.
 */
export function getHWID() {
    try {
        const anchor = String(process.env.HWID_ANCHOR || '').trim();
        if (anchor) return anchor;

        const existingSeed = readExistingHwidSeed();
        if (existingSeed) return existingSeed;

        if (process.platform === 'linux') {
            const seed = ensureLinuxHwidSeed();
            if (seed) return seed;
        }

        if (process.platform === 'win32') {
            try {
                const psOutput = execSync('powershell -command "(Get-CimInstance -Class Win32_ComputerSystemProduct).UUID"', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
                if (psOutput && psOutput.length > 5) return psOutput;
            } catch (e) {}

            try {
                const output = execSync('wmic csproduct get uuid', { stdio: ['ignore', 'pipe', 'ignore'] }).toString();
                const lines = output.split('\n');
                const uuid = lines[1]?.trim();
                if (uuid && uuid !== 'UUID' && uuid !== '') return uuid;
            } catch (e) {}
        } else if (process.platform === 'darwin') {
            try {
                const macOutput = execSync("ioreg -rd1 -c IOPlatformExpertDevice | grep -E '(IOPlatformUUID|uuid)'", { stdio: ['ignore', 'pipe', 'ignore'] }).toString();
                const match = macOutput.match(/\"([0-9a-fA-F-]{36})\"/);
                if (match) return match[1];
            } catch (e) {}
        }
    } catch (error) {
        console.error('HWID Retrieval Error:', error);
    }
    
    // Fallback terakhir TIDAK memakai hostname/MAC container.
    const fallback = `FALLBACK_${process.platform}_${os.arch()}`;
    return crypto.createHash('sha256').update(fallback).digest('hex').toUpperCase();
}

/**
 * Generates the Request Code using AES-256-GCM.
 * (Preserved: Uses HWID_KEY)
 */
export function getRequestCode() {
    const hwid = getHWID();
    return encrypt(hwid, HWID_KEY);
}

/**
 * Decrypts the Request Code in Dashboard Tools.
 * (Preserved: Uses HWID_KEY)
 */
export function decryptHWID(encryptedHwid) {
    return decrypt(encryptedHwid, HWID_KEY);
}

/**
 * Alias for external usage
 */
export function decryptSignature(token) {
    return decrypt(token, LICENSE_KEY);
}
