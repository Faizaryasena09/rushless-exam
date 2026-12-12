// Rahasia penanda tangan cookie sesi.
//
// WAJIB diset di environment variable pada produksi:
//   SESSION_SECRET=$(openssl rand -base64 48)
//
// Di produksi, aplikasi MENOLAK berjalan tanpa SESSION_SECRET yang kuat.
// Nilai fallback di bawah hanya untuk development agar tidak broke.
const FALLBACK_SECRET = 'a_super_secret_password_that_is_at_least_32_char_long';

const envSecret = process.env.SESSION_SECRET;
const isProduction = process.env.NODE_ENV === 'production';
// Saat `next build`, env runtime produksi belum tentu tersedia. Lewati
// pengecekan ketat pada fase build agar proses build tidak gagal; pengecekan
// tetap berlaku saat server benar-benar dijalankan.
const isBuildPhase = process.env.NEXT_PHASE === 'phase-production-build';

if (isProduction && !isBuildPhase) {
  const secret = typeof envSecret === 'string' ? envSecret : '';
  if (!secret || secret.length < 32 || secret === FALLBACK_SECRET) {
    throw new Error(
      '[SECURITY] SESSION_SECRET wajib diset di environment produksi, minimal 32 karakter, ' +
      'dan tidak boleh memakai nilai fallback default.'
    );
  }
}

const sessionSecret = envSecret || FALLBACK_SECRET;

const usingFallback = !envSecret;

if (usingFallback && !isProduction) {
  console.warn(
    '[SECURITY] SESSION_SECRET tidak diset. Memakai nilai fallback untuk development. ' +
    'Jangan gunakan nilai ini di produksi.'
  );
}

// secure: true hanya boleh aktif kalau aplikasi benar-benar berjalan di HTTPS,
// kalau tidak cookie tidak akan terkirim sama sekali dan semua user logout.
const useSecureCookie = process.env.SESSION_SECURE_COOKIE === 'true';

export const sessionOptions = {
  password: sessionSecret,
  cookieName: 'rushless-exam-session',
  cookieOptions: {
    secure: useSecureCookie,
    sameSite: 'lax', // Allow lax for redirection flows
    httpOnly: true,
  },
};
