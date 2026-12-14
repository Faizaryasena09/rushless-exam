#!/usr/bin/env node
// =============================================================================
// Rushless Exam — Benchmark Runner (Windows / cross-platform)
// -----------------------------------------------------------------------------
// Menjalankan tests/benchmark.k6.js dengan Grafana k6 secara otomatis:
//   1. Cek k6 terpasang (tampilkan perintah instalasi bila belum).
//   2. Cek server target https://benchrush.kodealab.web.id hidup.
//   3. Baca konfigurasi dari .env / .env.local.
//   4. Jalankan k6 dan tampilkan ringkasan hasil yang mudah dibaca.
//
// Target default: https://benchrush.kodealab.web.id
// Override: BASE_URL atau TARGET_URL (environment variable).
//
// Pemakaian:
//   npm run benchmark
//   MAX_VUS=500 TOTAL_STUDENTS=500 npm run benchmark   (PowerShell: $env:MAX_VUS=500)
// =============================================================================

import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SUMMARY_FILE = path.join(ROOT, 'tests', 'benchmark-summary.json');
const K6_SCRIPT = 'tests/benchmark.k6.js';

const DEFAULTS = {
  BASE_URL: 'https://benchrush.kodealab.web.id',
  ADMIN_USER: 'admin',
  ADMIN_PASS: 'admin',
  TOTAL_STUDENTS: '2500',
  MAX_VUS: '2500',
  STUDENT_PASS: 'BenchPass123!',
};

const colors = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  red: '\x1b[31m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  cyan: '\x1b[36m',
};

function paint(color, text) {
  return `${colors[color] || ''}${text}${colors.reset}`;
}

function logStep(text) {
  console.log(`${paint('cyan', '›')} ${text}`);
}

function fail(text) {
  console.error(`\n${paint('red', '✗')} ${text}\n`);
  process.exit(1);
}

// ---------------------------------------------------------------------------
// .env loader (tanpa dependency tambahan)
// ---------------------------------------------------------------------------
function parseEnvFile(filePath) {
  const result = {};
  if (!existsSync(filePath)) return result;

  const content = readFileSync(filePath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    let line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('export ')) line = line.slice(7).trim();

    const eq = line.indexOf('=');
    if (eq <= 0) continue;

    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();

    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    result[key] = value;
  }
  return result;
}

function loadConfig() {
  // Precedence: process.env > .env.local > .env > defaults
  const baseEnv = parseEnvFile(path.join(ROOT, '.env'));
  const localEnv = parseEnvFile(path.join(ROOT, '.env.local'));
  const fileEnv = { ...baseEnv, ...localEnv };

  const config = {};
  for (const key of Object.keys(DEFAULTS)) {
    const fromProcess = process.env[key];
    config[key] = fromProcess !== undefined ? fromProcess : (fileEnv[key] !== undefined ? fileEnv[key] : DEFAULTS[key]);
  }

  // TARGET_URL adalah alias BASE_URL (dukungan override benchmark lama).
  const targetOverride = process.env.TARGET_URL || fileEnv.TARGET_URL;
  if (!process.env.BASE_URL && !fileEnv.BASE_URL && targetOverride) {
    config.BASE_URL = targetOverride;
  }
  if (typeof config.BASE_URL === 'string') {
    config.BASE_URL = config.BASE_URL.trim().replace(/\/+$/, '');
  }

  // Teruskan seluruh env file agar fleksibel (mis. IMPORT_CHUNK).
  return { ...fileEnv, ...config, ...pickProcessBenchEnv() };
}

function pickProcessBenchEnv() {
  const extra = {};
  for (const key of ['IMPORT_CHUNK', 'SKIP_PRECLEAN', 'RUN_ID']) {
    if (process.env[key] !== undefined) extra[key] = process.env[key];
  }
  return extra;
}

// ---------------------------------------------------------------------------
// Cek k6
// ---------------------------------------------------------------------------
function findK6() {
  const finder = process.platform === 'win32' ? 'where' : 'which';
  const found = spawnSync(finder, ['k6'], { encoding: 'utf8', shell: false });
  if (found.status === 0 && found.stdout) {
    const first = found.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)[0];
    if (first && existsSync(first)) return first;
  }

  // Fallback: coba langsung (PATH).
  const direct = spawnSync('k6', ['version'], { encoding: 'utf8', shell: true });
  if (direct.status === 0) return 'k6';
  return null;
}

function printK6InstallHelp() {
  console.error(`
${paint('yellow', 'Grafana k6 belum terpasang.')}

Instal terlebih dahulu (Windows 11):

  ${paint('bold', 'winget install k6 --source winget')}

Alternatif:
  choco install k6
  scoop install k6

Setelah terpasang, buka terminal baru lalu jalankan lagi:
  ${paint('bold', 'npm run benchmark')}
`);
}

// ---------------------------------------------------------------------------
// Cek server
// ---------------------------------------------------------------------------
async function checkServer(baseUrl) {
  logStep(`Mengecek server target ${baseUrl} ...`);
  try {
    // Beri waktu lebih untuk kompilasi pertama `next dev`.
    const res = await fetch(baseUrl, { signal: AbortSignal.timeout(30000) });
    // Status apa pun berarti server hidup (halaman root bisa redirect/200).
    if (res.status >= 500) {
      fail(`Server merespons HTTP ${res.status}. Pastikan aplikasi berjalan normal.`);
    }
    console.log(`  ${paint('green', '✓')} Server aktif (HTTP ${res.status}).`);
  } catch (error) {
    fail(
      `Target ${baseUrl} tidak dapat dihubungi.\n` +
        `  Pastikan domain/HTTPS aktif, atau override target lokal: ` +
        `${paint('bold', '$env:BASE_URL="http://localhost:3000"')}\n` +
        `  Detail: ${error.message}`,
    );
  }
}

// ---------------------------------------------------------------------------
// Jalankan k6
// ---------------------------------------------------------------------------
function runK6(k6Path, env) {
  rmSync(SUMMARY_FILE, { force: true });

  logStep('Menjalankan benchmark k6 (provisioning → load → cleanup)...');
  console.log(`${paint('dim', '------------------------------------------------------------')}`);

  const args = ['run', K6_SCRIPT];

  return new Promise((resolve) => {
    const child = spawn(k6Path, args, {
      cwd: ROOT,
      env,
      stdio: 'inherit',
      // Fallback 'k6' butuh shell agar Windows mencari k6.exe via PATH/PATHEXT.
      shell: k6Path === 'k6',
    });

    const forward = (signal) => {
      try {
        child.kill(signal);
      } catch {
        /* ignore */
      }
    };
    process.on('SIGINT', () => forward('SIGINT'));
    process.on('SIGTERM', () => forward('SIGTERM'));

    child.on('error', (error) => {
      console.error(`Gagal menjalankan k6: ${error.message}`);
      resolve({ code: 1, error });
    });
    child.on('close', (code) => resolve({ code: code ?? 1 }));
  });
}

// ---------------------------------------------------------------------------
// Ringkasan hasil
// ---------------------------------------------------------------------------
function readSummary() {
  if (!existsSync(SUMMARY_FILE)) return null;
  try {
    return JSON.parse(readFileSync(SUMMARY_FILE, 'utf8'));
  } catch {
    return null;
  }
}

function metricValue(data, name, stat) {
  const metric = data?.metrics?.[name];
  const value = metric?.values?.[stat];
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function fmtNumber(value, digits = 0) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 'n/a';
  return value.toLocaleString('id-ID', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

function printSummary(summary, config) {
  if (!summary) {
    console.warn(
      `\n${paint('yellow', 'Ringkasan JSON tidak ditemukan.')} ` +
        'Benchmark mungkin dihentikan sebelum selesai (Ctrl+C).',
    );
    return;
  }

  const totalRequests = metricValue(summary, 'http_reqs', 'count');
  const rps = metricValue(summary, 'http_reqs', 'rate');
  const p95 = metricValue(summary, 'http_req_duration', 'p(95)');
  const p99 = metricValue(summary, 'http_req_duration', 'p(99)');
  const failedRate = metricValue(summary, 'http_req_failed', 'rate');
  const iterations = metricValue(summary, 'iterations', 'count');
  const iterRate = metricValue(summary, 'iterations', 'rate');
  const iterAvg = metricValue(summary, 'iteration_duration', 'avg');
  const vusMax = metricValue(summary, 'vus_max', 'max');

  let capacity = 0;
  if (typeof iterRate === 'number' && typeof iterAvg === 'number') {
    capacity = iterRate * (iterAvg / 1000);
  } else if (
    typeof rps === 'number' &&
    typeof iterations === 'number' &&
    typeof totalRequests === 'number' &&
    iterations > 0 &&
    typeof iterAvg === 'number'
  ) {
    capacity = (rps / (totalRequests / iterations)) * (iterAvg / 1000);
  }

  const steps = [
    ['Login', 'step_login_ms'],
    ['Daftar ujian', 'step_list_ms'],
    ['Mulai ujian', 'step_start_ms'],
    ['Ambil soal', 'step_questions_ms'],
    ['Autosave jawaban', 'step_autosave_ms'],
    ['Submit', 'step_submit_ms'],
    ['Logout', 'step_logout_ms'],
  ];

  const line = '='.repeat(62);
  console.log(`\n${paint('bold', line)}`);
  console.log(paint('bold', ' RINGKASAN BENCHMARK — RUSHLESS EXAM'));
  console.log(paint('bold', line));
  console.log(` ${paint('bold', 'Total request')}        : ${fmtNumber(totalRequests)}`);
  console.log(` ${paint('bold', 'Throughput')}           : ${fmtNumber(rps, 2)} req/s`);
  console.log(` ${paint('bold', 'P95 response time')}    : ${fmtNumber(p95, 0)} ms`);
  console.log(` ${paint('bold', 'P99 response time')}    : ${fmtNumber(p99, 0)} ms`);
  console.log(` ${paint('bold', 'Failed request rate')}  : ${fmtNumber((failedRate || 0) * 100, 2)}%`);
  console.log(` ${paint('bold', 'Iterasi selesai')}      : ${fmtNumber(iterations)}`);
  const effectiveTarget = Math.min(Number(config.MAX_VUS) || 0, Number(config.TOTAL_STUDENTS) || 0);
  console.log(` ${paint('bold', 'VUs puncak')}           : ${fmtNumber(vusMax)} / target ${fmtNumber(effectiveTarget)}`);
  console.log(` ${paint('bold', 'Rata-rata flow')}       : ${fmtNumber(iterAvg, 0)} ms`);
  console.log(
    ` ${paint('bold', 'Estimasi kapasitas')}   : ${paint('green', `~${fmtNumber(Math.round(capacity))} user serentak`)}`,
  );
  console.log(paint('dim', '-'.repeat(62)));
  console.log(paint('bold', ' P95 per langkah (ms)'));
  for (const [label, metricName] of steps) {
    console.log(`   ${label.padEnd(18)}: ${fmtNumber(metricValue(summary, metricName, 'p(95)'), 0)}`);
  }
  console.log(paint('bold', line));
  console.log(
    `${paint('dim', ' File JSON lengkap:')} tests/benchmark-summary.json\n`,
  );
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
async function main() {
  console.log(`\n${paint('bold', 'Rushless Exam — End-to-End Load & Stress Benchmark')}\n`);

  const k6Path = findK6();
  if (!k6Path) {
    printK6InstallHelp();
    process.exit(1);
  }
  const version = spawnSync(k6Path, ['version'], { encoding: 'utf8', shell: k6Path === 'k6' });
  const versionText = (version.stdout || version.stderr || '').split(/\r?\n/).filter(Boolean)[0] || 'k6';
  logStep(`k6 ditemukan: ${versionText.trim()}`);

  const config = loadConfig();
  await checkServer(config.BASE_URL);

  if (config.ADMIN_USER === DEFAULTS.ADMIN_USER && config.ADMIN_PASS === DEFAULTS.ADMIN_PASS) {
    console.warn(
      `${paint('yellow', '⚠')} ADMIN_USER/ADMIN_PASS tidak diset; memakai fallback ` +
        `${paint('bold', `${DEFAULTS.ADMIN_USER}/${DEFAULTS.ADMIN_PASS}`)}. ` +
        'Set di .env.local bila berbeda.',
    );
  }

  const env = {
    ...process.env,
    ...config,
    RUN_ID: config.RUN_ID || String(Date.now()),
  };

  logStep(
    `Konfigurasi: ${config.TOTAL_STUDENTS} siswa, puncak ${config.MAX_VUS} VUs, ` +
      `admin "${config.ADMIN_USER}"`,
  );

  const result = await runK6(k6Path, env);
  const summary = readSummary();
  printSummary(summary, config);

  if (result.code !== 0) {
    if (!summary) {
      console.error(`${paint('red', '✗')} k6 keluar dengan kode ${result.code}.`);
    } else {
      console.warn(
        `${paint('yellow', '⚠')} k6 keluar dengan kode ${result.code}, tetapi ringkasan berhasil dibaca.`,
      );
    }
    process.exit(result.code);
  }

  console.log(`${paint('green', '✓')} Benchmark selesai. Cleanup otomatis sudah dijalankan.\n`);
}

main().catch((error) => {
  fail(`Terjadi kesalahan tak terduga: ${error.stack || error.message}`);
});
