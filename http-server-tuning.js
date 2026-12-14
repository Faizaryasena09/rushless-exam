'use strict';

/**
 * Preload Node.js (NODE_OPTIONS=--require) untuk production Next standalone.
 * Dipakai Docker/Linux karena server.js hasil build tidak mengekspos objek
 * http.Server. Kita patch http(s).createServer agar setiap server mendapat
 * keep-alive panjang dan koneksi tidak diputus paksa saat beban tinggi.
 */

const http = require('http');
const https = require('https');

const KEEP_ALIVE_TIMEOUT = Number.parseInt(process.env.KEEP_ALIVE_TIMEOUT, 10) || 65000;
const HEADERS_TIMEOUT = Number.parseInt(process.env.HEADERS_TIMEOUT, 10) || 66000;
const MAX_CONNECTIONS = Number.parseInt(process.env.MAX_CONNECTIONS, 10) || 0;

function tuneServer(server) {
  if (!server) return server;
  server.keepAliveTimeout = KEEP_ALIVE_TIMEOUT;
  server.headersTimeout = Math.max(HEADERS_TIMEOUT, KEEP_ALIVE_TIMEOUT + 1000);
  // Node 22 menganggap maxConnections = 0 sebagai "tolak semua koneksi".
  // Gunakan Infinity (benar-benar unlimited) saat nilai 0/tidak di-set.
  server.maxConnections = MAX_CONNECTIONS > 0 ? MAX_CONNECTIONS : Infinity;
  server.requestTimeout = 300000;
  return server;
}

for (const mod of [http, https]) {
  const originalCreateServer = mod.createServer;
  if (typeof originalCreateServer !== 'function') continue;
  mod.createServer = function tunedCreateServer(...args) {
    return tuneServer(originalCreateServer.apply(this, args));
  };
}

console.log(
  `[HTTP Tuning] keepAliveTimeout=${KEEP_ALIVE_TIMEOUT}ms headersTimeout=${Math.max(HEADERS_TIMEOUT, KEEP_ALIVE_TIMEOUT + 1000)}ms maxConnections=${MAX_CONNECTIONS || 'unlimited'}`,
);
