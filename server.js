'use strict';

/**
 * Custom production server untuk workspace lokal / non-standalone.
 *
 * Next.js default server memakai keepAliveTimeout 5 detik. Pada ujian dengan
 * >1.000 koneksi keep-alive, koneksi klien bisa diputus paksa (ECONNRESET /
 * wsarecv) lalu klien reconnect dan membuat badai koneksi baru. Server ini
 * memakai keep-alive 65 detik dan headers timeout 66 detik agar koneksi aktif
 * tidak diputus di tengah gelombang request.
 *
 * Docker tetap memakai /app/server.js hasil Next standalone; nilai yang sama
 * diterapkan lewat env KEEP_ALIVE_TIMEOUT + http-server-tuning.js.
 */

const http = require('http');
const next = require('next');

const port = Number.parseInt(process.env.PORT, 10) || 3000;
const hostname = process.env.HOSTNAME || '0.0.0.0';
const dev = process.env.NODE_ENV !== 'production';

const app = next({ dev, dir: __dirname });
const handle = app.getRequestHandler();

app.prepare()
  .then(() => {
    const server = http.createServer((req, res) => {
      handle(req, res).catch((err) => {
        console.error('[Server] Request handler error:', err);
        if (!res.headersSent) {
          res.statusCode = 500;
          res.end('Internal Server Error');
        }
      });
    });

    server.keepAliveTimeout = 65000;
    server.headersTimeout = 66000;
    // Node 22 menganggap angka 0 sebagai "tolak semua koneksi"; Infinity
    // adalah nilai yang benar untuk unlimited.
    server.maxConnections = Infinity;
    server.requestTimeout = 300000;

    // Jangan biarkan clientError (koneksi reset saat upload/submit)
    // menjatuhkan proses. Respons 400 hanya jika socket masih bisa ditulis.
    server.on('clientError', (err, socket) => {
      if (err?.code === 'ECONNRESET' || !socket.writable) {
        socket.destroy();
        return;
      }
      socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
    });

    server.listen(port, hostname, () => {
      console.log(`> Rushless Exam siap di http://${hostname}:${port} (keepAlive=65s, maxConnections=unlimited)`);
    });
  })
  .catch((err) => {
    console.error('[Server] Gagal start Next:', err);
    process.exit(1);
  });
