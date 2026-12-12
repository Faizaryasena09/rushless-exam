pipeline {
    agent any

    parameters {
        // Zona waktu bisa diubah per-build tanpa edit Jenkinsfile.
        // Kosongkan untuk memakai default (Asia/Jakarta) atau nilai dari
        // credential RUSHLESS_APP_TIMEZONE bila ada.
        string(
            name: 'APP_TIMEZONE',
            defaultValue: '',
            description: 'Zona waktu aplikasi (IANA). Contoh: Asia/Jakarta, Asia/Makassar. Kosongkan untuk default.'
        )
    }

    environment {
        DOCKER_IMAGE = 'rushless-exam'
        DOCKER_TAG = "latest"

        // Hanya setting DB yang memakai Jenkins Credentials.
        DB_HOST = credentials('RUSHLESS_DB_HOST')
        DB_USER = credentials('RUSHLESS_DB_USER')
        DB_PASSWORD = credentials('RUSHLESS_DB_PASSWORD')
        DB_NAME = credentials('RUSHLESS_DB_NAME')

        // Non-DB di-hardcode agar pipeline tidak gagal karena credential hilang.
        NODE_ENV = 'production'
        REDIS_URL = 'redis://127.0.0.1:6379'
        SESSION_SECRET = 'rls_2026_prod_session_secret_change_this_48chars_minimum'
        SESSION_SECURE_COOKIE = 'false'
        // Public key Ed25519 bawaan (base64 SubjectPublicKeyInfo).
        LICENSE_PUBLIC_KEY = 'MCowBQYDK2VwAyEAfUYg5DI6RGYx1t9hOC6DPr+03ZhRy9vyj5VHmG9NuQQ='
        LICENSE_INTERNAL_SECRET = 'rushless-internal-license'

        // URL internal/public di-hardcode untuk deployment ini.
        INTERNAL_APP_URL = 'http://127.0.0.1:3000'
        APP_URL = 'http://127.0.0.1:3000'
        NEXT_PUBLIC_APP_URL = 'http://127.0.0.1:3000'

        // Kosongkan untuk memakai default Asia/Jakarta.
        // Nilai di-hardcode di sini (bukan variabel lain) supaya tidak bergantung
        // pada resolusi variabel antar baris di dalam blok environment.
        TZ = "${params.APP_TIMEZONE?.trim() ?: 'Asia/Jakarta'}"
        APP_TIMEZONE = "${params.APP_TIMEZONE?.trim() ?: 'Asia/Jakarta'}"
    }

    stages {
        stage('Checkout') {
            steps {
                checkout scm
            }
        }

        stage('Prepare Environment') {
            steps {
                sh '''
                # Validasi zona waktu sebelum dipakai, supaya build gagal cepat
                # daripada deploy aplikasi dengan TZ ngawur.
                #
                # Sengaja pakai 'node -e' satu baris (bukan heredoc):
                # - single-quote mencegah interpolasi shell
                # - tidak ada penutup heredoc yang bisa salah spasi
                #
                # Kalau TZ kosong -> hanya peringatan (pakai default sistem).
                # Kalau TZ diisi tapi TIDAK dikenal -> build GAGAL.
                node -e 'const tz=(process.env.TZ||"").trim();if(!tz){console.warn("[tz] TZ kosong, memakai zona waktu sistem");process.exit(0)}try{new Intl.DateTimeFormat("en-US",{timeZone:tz}).format(new Date(0));console.log("[tz] Zona waktu OK:",tz)}catch(e){console.error("[tz] ZONA WAKTU TIDAK VALID:",tz);process.exit(1)}'

                # Jenkins hanya fokus membuat file .env
                cat > .env <<EOF
DB_USER=${DB_USER}
DB_PASSWORD=${DB_PASSWORD}
DB_HOST=${DB_HOST}
DB_NAME=${DB_NAME}
NODE_ENV=${NODE_ENV}
REDIS_HOST=127.0.0.1
REDIS_URL=${REDIS_URL}
SESSION_SECRET=${SESSION_SECRET}
SESSION_SECURE_COOKIE=${SESSION_SECURE_COOKIE}
INTERNAL_APP_URL=${INTERNAL_APP_URL}
APP_URL=${APP_URL}
NEXT_PUBLIC_APP_URL=${NEXT_PUBLIC_APP_URL}
LICENSE_PUBLIC_KEY=${LICENSE_PUBLIC_KEY}
LICENSE_INTERNAL_SECRET=${LICENSE_INTERNAL_SECRET}
TZ=${TZ}
APP_TIMEZONE=${APP_TIMEZONE}
EOF
                # Bersihkan karakter \\r (Windows) agar tidak merusak variabel env
                tr -d '\\r' < .env > .env.tmp && mv .env.tmp .env

                echo "--- .env ---"
                # Sembunyikan semua kredensial saat mencetak log build.
                sed \
                  -e 's/^DB_PASSWORD=.*/DB_PASSWORD=***/' \
                  -e 's/^SESSION_SECRET=.*/SESSION_SECRET=***/' \
                  -e 's/^LICENSE_PUBLIC_KEY=.*/LICENSE_PUBLIC_KEY=***/' \
                  -e 's/^LICENSE_INTERNAL_SECRET=.*/LICENSE_INTERNAL_SECRET=***/' \
                  -e 's/^REDIS_URL=.*/REDIS_URL=***/' \
                  .env
                '''
            }
        }

        stage('Build Docker Image') {
            steps {
                sh "docker build -t ${DOCKER_IMAGE}:${DOCKER_TAG} ."
            }
        }

        stage('Deploy') {
            steps {
                // Docker Compose akan otomatis menggunakan folder yang sudah kita siapkan di host
                sh 'docker compose up -d --build --remove-orphans'
            }
        }
    }

    post {
        success {
            echo 'Build Rushless Exam Successful!'
        }
        failure {
            echo 'Build Rushless Exam Failed.'
        }
        cleanup {
            cleanWs()
        }
    }
}