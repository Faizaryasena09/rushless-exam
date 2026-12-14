const fs = require("fs");
const path = require("path");

// PENTING untuk koneksi database:
// Setiap worker PM2 membuat POOL mysql2 sendiri.
// Total koneksi MySQL = instances x DB_POOL_LIMIT.
// Kalau `instances: "max"` dipakai bersama pool yang besar, MySQL akan
// mengembalikan "Too many connections" (ER_CON_COUNT_ERROR).
// Linux/Docker: 4 worker CPU. Windows: 1 fork (named-pipe IPC cluster rentan
// connectex/socket reset pada beban >800 koneksi lokal).
const DB_CONNECTION_BUDGET = Number.parseInt(process.env.DB_CONNECTION_BUDGET, 10) || 136;
const WEB_INSTANCES = Math.max(
  1,
  Number.parseInt(process.env.WEB_INSTANCES, 10) || 4,
);

// Deteksi environment:
//  - Docker/container Linux: /app/server.js (Next standalone) + redis-server.
//  - Windows/local: .next/standalone/server.js bila ada (fork 1 instance di
//    Windows, cluster 4 di Linux). Fallback ke custom server.js/next binary.
//    Redis lokal dijalankan terpisah (jangan panggil redis-server Linux di Windows).
const IS_WINDOWS = process.platform === "win32";
const LOCAL_NEXT_BIN = path.join(__dirname, "node_modules", "next", "dist", "bin", "next");
const HAS_LOCAL_NEXT = fs.existsSync(LOCAL_NEXT_BIN);
const CUSTOM_SERVER = path.join(__dirname, "server.js");
const HAS_CUSTOM_SERVER = fs.existsSync(CUSTOM_SERVER);
const IS_DOCKER = !IS_WINDOWS && fs.existsSync("/app/server.js");

// Next bisa menaruh standalone di root workspace atau di subfolder bernama
// folder proyek (tergantung workspace root yang dideteksi Turbopack).
function findStandaloneServer() {
  const standaloneRoot = path.join(process.cwd(), ".next", "standalone");
  const candidates = [
    path.join(standaloneRoot, "server.js"),
    path.join(standaloneRoot, path.basename(process.cwd()), "server.js"),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

const STANDALONE_SERVER = IS_DOCKER ? null : findStandaloneServer();
const NODE_INSTANCES = IS_WINDOWS ? 1 : WEB_INSTANCES;
const DB_POOL_LIMIT =
  process.env.DB_POOL_LIMIT ||
  String(Math.max(1, Math.floor(DB_CONNECTION_BUDGET / NODE_INSTANCES)));
const DB_QUEUE_LIMIT = process.env.DB_QUEUE_LIMIT || "0";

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

const REDIS_DIR = IS_DOCKER ? pickRedisDir() : (process.env.REDIS_DIR || null);

// Beri waktu worker menyelesaikan query yang sedang berjalan sebelum PM2
// membunuhnya, supaya tidak ada koneksi yang terpotong di tengah jalan.
const KILL_TIMEOUT = Number.parseInt(process.env.KILL_TIMEOUT, 10) || 10000;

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

const dockerNodeOptions = [
  process.env.NODE_OPTIONS || "",
  "--max-old-space-size=2048",
  "--require /app/http-server-tuning.js",
].filter(Boolean).join(" ").trim();

const mainApp = IS_DOCKER
  ? {
      name: "rushless-exam",
      script: "/app/server.js",
      cwd: "/app",
      instances: WEB_INSTANCES,
      exec_mode: "cluster",
      kill_timeout: KILL_TIMEOUT,
      listen_timeout: 15000,
      wait_ready: false,
      env: {
        NODE_ENV: "production",
        PORT: 3000,
        // Docker mengisi HOSTNAME dengan ID container; Next standalone akan
        // bind ke alamat itu sehingga 127.0.0.1:3000 tidak bisa diakses.
        HOSTNAME: "0.0.0.0",
        TZ: TZ,
        APP_TIMEZONE: APP_TIMEZONE,
        DB_POOL_LIMIT: DB_POOL_LIMIT,
        DB_QUEUE_LIMIT: DB_QUEUE_LIMIT,
        DB_MAX_IDLE: process.env.DB_MAX_IDLE || DB_POOL_LIMIT,
        DB_IDLE_TIMEOUT: process.env.DB_IDLE_TIMEOUT || "60000",
        KEEP_ALIVE_TIMEOUT: "65000",
        HEADERS_TIMEOUT: "66000",
        MAX_CONNECTIONS: "0",
        UV_THREADPOOL_SIZE: "16",
        NODE_OPTIONS: dockerNodeOptions,
      },
    }
  : {
      name: "rushless-exam",
      // Prioritas: output Next standalone (wajib karena output: "standalone").
      // Fallback: custom server.js, lalu binary Next.
      script: STANDALONE_SERVER || (HAS_CUSTOM_SERVER ? CUSTOM_SERVER : LOCAL_NEXT_BIN),
      args: STANDALONE_SERVER || HAS_CUSTOM_SERVER
        ? undefined
        : "start -p 3000 --keepAliveTimeout 65000",
      interpreter: "node",
      cwd: process.cwd(),
      instances: NODE_INSTANCES,
      exec_mode: IS_WINDOWS ? "fork" : "cluster",
      kill_timeout: KILL_TIMEOUT,
      listen_timeout: 15000,
      wait_ready: false,
      env: {
        NODE_ENV: "production",
        PORT: 3000,
        HOSTNAME: "0.0.0.0",
        TZ: TZ,
        APP_TIMEZONE: APP_TIMEZONE,
        DB_POOL_LIMIT: DB_POOL_LIMIT,
        DB_QUEUE_LIMIT: DB_QUEUE_LIMIT,
        DB_MAX_IDLE: process.env.DB_MAX_IDLE || DB_POOL_LIMIT,
        DB_IDLE_TIMEOUT: process.env.DB_IDLE_TIMEOUT || "60000",
        KEEP_ALIVE_TIMEOUT: "65000",
        HEADERS_TIMEOUT: "66000",
        MAX_CONNECTIONS: "0",
        UV_THREADPOOL_SIZE: "16",
        NODE_OPTIONS: `${process.env.NODE_OPTIONS || ""} --max-old-space-size=2048 --require ./http-server-tuning.js`
          .trim(),
      },
    };

const apps = [mainApp];

// redis-server hanya dijalankan di container Linux. Di Windows/local,
// Redis harus sudah berjalan terpisah (Memurai, Docker, atau service).
if (IS_DOCKER) {
  apps.push({
    name: "redis-server",
    script: "redis-server",
    args: `--bind 127.0.0.1 --dir ${REDIS_DIR} --save '' --appendonly yes --appendfsync no`,
    exec_mode: "fork",
  });
}

module.exports = { apps };