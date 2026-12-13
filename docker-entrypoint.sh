#!/bin/sh
set -u

# Direktori runtime yang harus tersedia sebelum PM2/Redis start.
DATA_REDIS_DIR="/app/data/redis"
UPLOADS_DIR="/app/public/uploads"
LOGS_DIR="/app/logs"

# Jika container dijalankan sebagai root (default image: USER root), rapikan
# owner volume sekali di awal, lalu langsung turun ke user runtime nextjs.
# Ini yang membuat bind-mount host yang ter-mount root:root (mis.
# /var/lib/rushless-data/uploads) tetap bisa ditulis aplikasi, sehingga
# import soal / upload gambar tidak gagal dengan EACCES.
# Sisa entrypoint & PM2 berjalan sebagai nextjs (UID 1001), bukan root.
if [ "$(id -u)" = "0" ]; then
  mkdir -p "$DATA_REDIS_DIR" "$UPLOADS_DIR" "$LOGS_DIR" /app/backups 2>/dev/null || true
  chown -R nextjs:nodejs /app/data "$UPLOADS_DIR" "$LOGS_DIR" /app/backups 2>/dev/null || true
  chmod -R ug+rwX /app/data "$UPLOADS_DIR" "$LOGS_DIR" /app/backups 2>/dev/null || true

  if command -v gosu >/dev/null 2>&1; then
    # Ulangi entrypoint ini sebagai nextjs agar semua cek writability di bawah
    # diuji dengan user yang sebenarnya dipakai aplikasi.
    exec gosu nextjs:nodejs "$0" "$@"
  else
    echo "[entrypoint] WARNING: gosu tidak ditemukan, container tetap berjalan sebagai root." >&2
  fi
fi

ensure_writable_dir() {
  dir="$1"
  if mkdir -p "$dir" 2>/dev/null && [ -w "$dir" ]; then
    return 0
  fi
  return 1
}

# 1) Coba direktori persisten utama.
if ensure_writable_dir "$DATA_REDIS_DIR"; then
  REDIS_DIR="$DATA_REDIS_DIR"
else
  # 2) Fallback yang tetap berada di dalam container dan pasti milik nextjs.
  if ensure_writable_dir "$LOGS_DIR/redis"; then
    REDIS_DIR="$LOGS_DIR/redis"
  else
    # 3) Fallback terakhir bila /app/logs juga tidak bisa ditulis.
    REDIS_DIR="/tmp/rushless-redis"
    ensure_writable_dir "$REDIS_DIR" || true
  fi
  echo "[entrypoint] WARNING: $DATA_REDIS_DIR tidak bisa ditulis (volume kemungkinan root:root)." >&2
  echo "[entrypoint] Redis memakai fallback: $REDIS_DIR" >&2
  echo "[entrypoint] Untuk persistensi, jalankan di host:" >&2
  echo "  sudo chown -R 1001:1001 /var/lib/rushless-data/data /var/lib/rushless-data/uploads" >&2
fi

export REDIS_DIR

# Pastikan folder upload/logs juga siap bila memungkinkan.
ensure_writable_dir "$UPLOADS_DIR" || echo "[entrypoint] WARNING: $UPLOADS_DIR tidak bisa ditulis." >&2
ensure_writable_dir "$LOGS_DIR" || echo "[entrypoint] WARNING: $LOGS_DIR tidak bisa ditulis." >&2

# Folder backup pra-migrasi. Bila /app/backups tidak writable (mis. volume
# di-mount root:root), arahkan ke /tmp lewat RHSLS_BACKUP_DIR agar
# auto-migrasi tetap bisa membuat backup.
BACKUPS_DIR="/app/backups"
if ensure_writable_dir "$BACKUPS_DIR"; then
  : "${RHSLS_BACKUP_DIR:=$BACKUPS_DIR}"
else
  echo "[entrypoint] WARNING: $BACKUPS_DIR tidak bisa ditulis, backup memakai /tmp/rushless-backups." >&2
  : "${RHSLS_BACKUP_DIR:=/tmp/rushless-backups}"
fi
export RHSLS_BACKUP_DIR

exec "$@"
