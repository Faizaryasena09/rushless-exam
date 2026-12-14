# Stage 1: Install dependencies
FROM public.ecr.aws/docker/library/node:20-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

# Stage 2: Build the application (PASTIKAN ADA "AS builder")
FROM public.ecr.aws/docker/library/node:20-alpine AS builder
WORKDIR /app
# Ambil node_modules dari stage deps
COPY --from=deps /app/node_modules ./node_modules
COPY . .
ENV NEXT_TELEMETRY_DISABLED 1
RUN npm run build

# Stage 3: Production runner
FROM public.ecr.aws/docker/library/node:20-bookworm-slim AS runner
WORKDIR /app

ENV NODE_ENV production
ENV NEXT_TELEMETRY_DISABLED 1
# libuv threadpool lebih besar agar bcrypt/crypto/DNS/file I/O tidak antre di 4 thread.
ENV UV_THREADPOOL_SIZE=16

# Zona waktu default. Ini hanya DEFAULT - selalu bisa ditimpa saat runtime
# lewat environment variable (docker-compose env_file / Coolify env vars).
# Untuk lokasi lain, cukup set TZ=<nama IANA> di Coolify tanpa rebuild image.
ENV TZ=Asia/Jakarta
# Default untuk timezone tampilan di aplikasi (app/lib/timezone.js).
# Bisa ditimpa lewat setting "Zona Waktu" di Admin Tools.
ENV APP_TIMEZONE=Asia/Jakarta
# Lokasi seed HWID persisten. Mount volume ke /app/data di production.
ENV HWID_DATA_DIR=/app/data

# Install PM2 globally, Redis, mysqldump, dan data zona waktu.
# tzdata dibutuhkan agar TZ di atas benar-benar dipakai untuk tanggal/waktu.
# default-mysql-client menyediakan mysqldump untuk backup pra-migrasi yang
# cepat; tanpa ini aplikasi memakai backup pure Node yang lambat pada DB besar.
# gosu dipakai entrypoint untuk turun dari root ke user nextjs setelah
# memperbaiki owner volume (lihat blok USER di bawah).
RUN npm install pm2 -g && \
    apt-get update -qq && \
    apt-get install -y -qq --no-install-recommends redis-server tzdata default-mysql-client gosu && \
    apt-get clean && rm -rf /var/lib/apt/lists/*

# Runtime user deterministik: nextjs:nodejs (UID/GID 1001).
# UID/GID ini harus cocok dengan owner volume host /var/lib/rushless-data/*.
RUN groupadd --system --gid 1001 nodejs && \
    useradd --system --uid 1001 --gid nodejs --create-home --home-dir /home/nextjs --shell /usr/sbin/nologin nextjs
ENV HOME=/home/nextjs

# COPY DARI STAGE "builder" (Harus sesuai dengan nama AS di stage 2)
COPY --from=builder --chown=nextjs:nodejs /app/public ./public
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static

# Copy ecosystem config
COPY --chown=nextjs:nodejs ecosystem.config.js ./
# Preload tuning HTTP (keep-alive/headers/maxConnections) untuk standalone server.
COPY --chown=nextjs:nodejs http-server-tuning.js ./

# Entrypoint: siapkan /app/data/redis dan fallback bila volume root:root.
COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN sed -i 's/\r$//' /usr/local/bin/docker-entrypoint.sh && \
    chmod 755 /usr/local/bin/docker-entrypoint.sh

# Sertakan CLI operasional agar perintah `rhsls` selalu tersedia di container.
COPY --chown=nextjs:nodejs scripts/rhsls.js ./rhsls.js
COPY --chown=nextjs:nodejs scripts/rhsls ./rhsls

# Dependency khusus CLI (standalone output tidak selalu menyertakan mysql2/ioredis).
RUN mkdir -p /app/cli-deps && \
    cd /app/cli-deps && \
    npm init -y >/dev/null 2>&1 && \
    npm install --omit=dev --no-audit --no-fund \
      mysql2@^3.15.3 ioredis@^5.10.0 adm-zip@^0.5.16 bcryptjs@^3.0.3

# Prioritaskan dependency CLI lengkap di /app/rhsls/node_modules.
# Ini mencegah Node memakai paket parsial dari standalone /app/node_modules.
RUN mkdir -p /app/rhsls/node_modules && \
    ln -sfn /app/cli-deps/node_modules/ioredis /app/rhsls/node_modules/ioredis && \
    ln -sfn /app/cli-deps/node_modules/mysql2 /app/rhsls/node_modules/mysql2 && \
    ln -sfn /app/cli-deps/node_modules/adm-zip /app/rhsls/node_modules/adm-zip && \
    ln -sfn /app/cli-deps/node_modules/bcryptjs /app/rhsls/node_modules/bcryptjs

# Wrapper agar NODE_PATH hanya berlaku untuk rhsls, bukan server Next.js.
RUN chmod +x /app/rhsls.js && \
    printf '%s\n' '#!/bin/sh' 'NODE_PATH=/app/cli-deps/node_modules exec node /app/rhsls.js "$@"' > /usr/local/bin/rhsls && \
    chmod 755 /usr/local/bin/rhsls

# Pastikan folder runtime (uploads, data HWID, Redis, dan logs fallback) ada,
# dimiliki user runtime, dan bisa ditulis. Tidak ada COPY setelah blok ini
# yang menimpa ownership.
RUN mkdir -p /app/data/redis /app/public/uploads /app/backups /app/logs /app/logs/system && \
    chown -R nextjs:nodejs /app/data /app/public/uploads /app/backups /app/logs && \
    chmod -R 775 /app/data /app/public/uploads /app/backups /app/logs

# Container start sebagai root HANYA agar entrypoint bisa memperbaiki owner
# volume host (mis. /var/lib/rushless-data/uploads yang ter-mount root:root).
# Entrypoint langsung turun ke user nextjs (UID 1001) lewat gosu sebelum
# aplikasi/PM2 dijalankan, jadi proses runtime tetap non-root.
# Tanpa ini, folder upload tidak bisa ditulis dan import soal gagal EACCES.
USER root

EXPOSE 3000
ENV PORT 3000
# Docker otomatis mengisi HOSTNAME dengan ID container. Next.js standalone
# memakai env itu sebagai alamat bind, sehingga 127.0.0.1:3000 tidak listen
# dan cek lisensi internal di proxy.js gagal ECONNREFUSED. Paksa bind ke
# semua interface supaya self-fetch internal tetap bisa diakses.
ENV HOSTNAME=0.0.0.0

ENTRYPOINT ["/usr/local/bin/docker-entrypoint.sh"]
CMD ["pm2-runtime", "ecosystem.config.js"]