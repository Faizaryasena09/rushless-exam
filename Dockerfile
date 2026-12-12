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

# Zona waktu default. Ini hanya DEFAULT - selalu bisa ditimpa saat runtime
# lewat environment variable (docker-compose env_file / Coolify env vars).
# Untuk lokasi lain, cukup set TZ=<nama IANA> di Coolify tanpa rebuild image.
ENV TZ=Asia/Jakarta
# Default untuk timezone tampilan di aplikasi (app/lib/timezone.js).
# Bisa ditimpa lewat setting "Zona Waktu" di Admin Tools.
ENV APP_TIMEZONE=Asia/Jakarta
# Lokasi seed HWID persisten. Mount volume ke /app/data di production.
ENV HWID_DATA_DIR=/app/data

# Install PM2 globally, Redis, dan data zona waktu.
# tzdata dibutuhkan agar TZ di atas benar-benar dipakai untuk tanggal/waktu.
RUN npm install pm2 -g && \
    apt-get update -qq && \
    apt-get install -y -qq --no-install-recommends redis-server tzdata && \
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

# Sertakan CLI operasional agar perintah `rhsls` selalu tersedia di container.
COPY --chown=nextjs:nodejs scripts/rhsls.js ./rhsls.js
COPY --chown=nextjs:nodejs scripts/rhsls ./rhsls
RUN chmod +x /app/rhsls.js && \
    ln -sf /app/rhsls.js /usr/local/bin/rhsls

# Pastikan folder public/uploads dan data HWID ada, dimiliki user runtime,
# dan bisa ditulis. Tidak ada COPY setelah blok ini yang menimpa ownership.
RUN mkdir -p /app/public/uploads /app/data /app/data/redis && \
    chown -R nextjs:nodejs /app/data /app/public/uploads && \
    chmod -R 775 /app/data /app/public/uploads

USER nextjs

EXPOSE 3000
ENV PORT 3000

CMD ["pm2-runtime", "ecosystem.config.js"]