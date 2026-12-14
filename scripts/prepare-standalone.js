'use strict';

/**
 * Siapkan output Next.js standalone untuk dijalankan di workspace lokal
 * (Windows/Linux non-Docker).
 *
 * Next standalone TIDAK menyalin `.next/static` dan `public` secara otomatis.
 * Tanpa langkah ini halaman akan 404 untuk CSS/JS/aset. Script ini mencari
 * server.js standalone (mendukung standalone di root maupun nested karena
 * workspace root Next bisa berada di folder induk), lalu menyalin aset ke
 * direktori yang sama dengan server.js tersebut.
 */

const fs = require('fs');
const path = require('path');

const cwd = process.cwd();
const standaloneRoot = path.join(cwd, '.next', 'standalone');

function firstExisting(candidates) {
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) return candidate;
    } catch {
      // lanjut kandidat berikutnya
    }
  }
  return null;
}

function findStandaloneServer() {
  return firstExisting([
    path.join(standaloneRoot, 'server.js'),
    path.join(standaloneRoot, path.basename(cwd), 'server.js'),
  ]);
}

function copyDir(from, to) {
  if (!fs.existsSync(from)) {
    console.warn(`[prepare-standalone] Sumber tidak ada, dilewati: ${from}`);
    return false;
  }
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.rmSync(to, { recursive: true, force: true });
  fs.cpSync(from, to, { recursive: true, force: true });
  console.log(`[prepare-standalone] Disalin: ${from} -> ${to}`);
  return true;
}

const serverFile = findStandaloneServer();
if (!serverFile) {
  console.warn(
    '[prepare-standalone] .next/standalone/server.js tidak ditemukan. ' +
      'Jalankan `npm run build` terlebih dahulu.',
  );
  process.exit(0);
}

const standaloneDir = path.dirname(serverFile);
console.log(`[prepare-standalone] Standalone server: ${serverFile}`);

copyDir(
  path.join(cwd, '.next', 'static'),
  path.join(standaloneDir, '.next', 'static'),
);

copyDir(
  path.join(cwd, 'public'),
  path.join(standaloneDir, 'public'),
);

// Salin file env lokal bila ada, agar runtime standalone memakai konfigurasi
// yang sama dengan workspace (tidak menimpa env PM2/docker).
const envFile = path.join(cwd, '.env.local');
if (fs.existsSync(envFile)) {
  fs.copyFileSync(envFile, path.join(standaloneDir, '.env.local'));
  console.log('[prepare-standalone] .env.local disalin ke standalone.');
}

console.log('[prepare-standalone] Selesai.');
