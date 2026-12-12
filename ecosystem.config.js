const os = require("os");
const fs = require("fs");

// PENTING untuk koneksi database:
// Setiap worker PM2 di mode cluster membuat POOL mysql2 sendiri.
// Total koneksi MySQL = instances x DB_POOL_SIZE.
// Kalau `instances: "max"` dipakai bersama pool yang besar, MySQL akan
// mengembalikan "Too many connections" (ER_CON_COUNT_ERROR).
//
// Aturan: instances x DB_POOL_SIZE harus jauh di bawah max_connections MySQL
// (default 151). Contoh di bawah: 4 x 15 = 60 koneksi.
const WEB_INSTANCES = Math.max(
  1,
  Number.parseInt(process.env.WEB_INSTANCES, 10) ||
    Math.min(4, os.cpus().length || 2),
);

const DB_POOL_SIZE = process.env.DB_POOL_SIZE || "15";

// Redis membutuhkan direktori kerja yang bisa ditulis user nextjs.
// Volume /app/data dari host bisa saja ter-mount sebagai root:root, jadi
// jangan langsung percaya path default. Pilih kandidat pertama yang writable.
function pickRedisDir() {
  const candidates = [
    process.env.REDIS_DIR,
    "/app/data/redis",
    "/app/logs/redis",
    "/tmp/rushless-redis",
  ].filter(Boolean);

  for (const dir of candidates) {
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.accessSync(dir, fs.constants.W_OK);
      if (dir !== "/app/data/redis") {
        console.warn(`[ecosystem] Redis memakai direktori fallback: ${dir}`);
      }
      return dir;
    } catch (e) {
      // Coba kandidat berikutnya.
    }
  }

  console.warn("[ecosystem] Tidak ada direktori Redis yang writable; memakai /tmp/rushless-redis");
  return "/tmp/rushless-redis";
}

const REDIS_DIR = pickRedisDir();

// Beri waktu worker menyelesaikan query yang sedang berjalan sebelum PM2
// membunuhnya, supaya tidak ada koneksi yang terpotong di tengah jalan.
const KILL_TIMEOUT = Number.parseInt(process.env.KILL_TIMEOUT, 10) || 15000;

// ─── Zona waktu ───────────────────────────────────────────────────────────
// Nilai di sini HANYA default. Sumber kebenaran untuk tampilan di aplikasi
// adalah setting "Zona Waktu" di Admin Tools (app_timezone).
// Kalau env di-set, env yang menang; kalau tidak, default di bawah dipakai
// sehingga perilaku lama tidak berubah sama sekali.
const DEFAULT_TZ = "Asia/Jakarta";

function pickTimezone(value) {
  const tz = typeof value === "string" ? value.trim() : "";
  if (!tz) return DEFAULT_TZ;
  try {
    // Validasi cheaply: runtime harus mengenali nama IANA ini.
    new Intl.DateTimeFormat("en-US", { timeZone: tz }).format(new Date(0));
    return tz;
  } catch (e) {
    console.warn(
      `[ecosystem] Zona waktu "${tz}" tidak dikenali, memakai ${DEFAULT_TZ}`,
    );
    return DEFAULT_TZ;
  }
}

const TZ = pickTimezone(process.env.TZ);
// Default untuk tampilan; APP_TIMEZONE hanya dipakai sebagai nilai awal,
// dan bisa ditimpa lewat setting app_timezone di Admin Tools.
const APP_TIMEZONE = pickTimezone(process.env.APP_TIMEZONE || TZ);

module.exports = {
  apps: [
    {
      name: "rushless-exam",
      script: "server.js",
      cwd: "/app",
      instances: WEB_INSTANCES,
      exec_mode: "cluster",
      kill_timeout: KILL_TIMEOUT,
      listen_timeout: 10000,
      wait_ready: false,
      env: {
        NODE_ENV: "production",
        PORT: 3000,
        // Docker mengisi HOSTNAME dengan ID container; Next standalone akan
        // bind ke alamat itu sehingga 127.0.0.1:3000 tidak bisa diakses.
        HOSTNAME: "0.0.0.0",
        TZ: TZ,
        APP_TIMEZONE: APP_TIMEZONE,
        DB_POOL_SIZE: DB_POOL_SIZE,
        DB_QUEUE_LIMIT: process.env.DB_QUEUE_LIMIT || "5000",
        DB_MAX_IDLE: process.env.DB_MAX_IDLE || DB_POOL_SIZE,
        DB_IDLE_TIMEOUT: process.env.DB_IDLE_TIMEOUT || "60000",
      },
    },
    {
      name: "redis-server",
      script: "redis-server",
      args: `--bind 127.0.0.1 --dir ${REDIS_DIR} --save '' --appendonly yes --appendfsync no`,
      exec_mode: "fork",
    },
  ],
};