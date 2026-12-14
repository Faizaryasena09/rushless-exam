import mysql from "mysql2/promise";
import mysqlBase from "mysql2";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { spawn } from "node:child_process";
import { recordInfraError } from "./log-fallback";
import { timeZoneOffsetLabel } from "./timezone";

function toPositiveInt(value, fallback) {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function toNonNegativeInt(value, fallback) {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

// PENTING: nilai-nilai di bawah bisa dikali jumlah worker PM2 (`instances`).
// Total koneksi ke MySQL = DB_POOL_LIMIT x jumlah instance.
// Jaga totalnya di bawah `max_connections` MySQL (default 151).
// Pool diperbesar ke 150 untuk menahan puncak beban ujian serentak. Pastikan
// jumlah worker PM2 dikurangi (mis. 1 instance) atau `max_connections` MariaDB
// dinaikkan, karena 2 x 150 saja sudah melewati default 151.
const POOL_SIZE = toPositiveInt(process.env.DB_POOL_LIMIT, 150);
// queueLimit 0 = antrean tak terbatas. Permintaan yang menunggu koneksi
// diantrekan sampai pool punya slot kosong, sehingga request ujian tidak
// langsung gagal "Queue limit reached" saat puncak beban. Risikonya: lonjakan
// ekstrem bisa menumpuk Promise di memory, jadi tetap batasi pool/instance.
const QUEUE_LIMIT = toNonNegativeInt(process.env.DB_QUEUE_LIMIT, 0);
const MAX_IDLE = toPositiveInt(process.env.DB_MAX_IDLE, POOL_SIZE);
const IDLE_TIMEOUT = toPositiveInt(process.env.DB_IDLE_TIMEOUT, 60000);

const dbConfig = {
  host: process.env.DB_HOST,
  port: toPositiveInt(process.env.DB_PORT, 3306),
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
  waitForConnections: true,
  // Batasi koneksi fisik per worker (bisa dikali jumlah instance PM2).
  connectionLimit: POOL_SIZE,
  // Batas antrean tunggu. 0 = tanpa batas: request menunggu koneksi sampai
  // ada slot kosong, bukan langsung gagal saat puncak beban ujian.
  queueLimit: QUEUE_LIMIT,
  // Buang koneksi yang menganggur agar tidak menahan slot / threshold MySQL.
  maxIdle: MAX_IDLE,
  idleTimeout: IDLE_TIMEOUT,
  enableKeepAlive: true,
  keepAliveInitialDelay: 10000,
  connectTimeout: 10000, // 10 seconds timeout for new connections
  charset: "utf8mb4",
  multipleStatements: false,

  // PENTING: kolom DATETIME di aplikasi ini bersifat "naive" (tanpa info
  // zona waktu). Tanpa opsi ini, mysql2 menganggap nilainya sebagai waktu
  // lokal lalu mengubahnya jadi objek Date dalam UTC. Akibatnya nilai yang
  // sama bergeser 7 jam di server berzona WIB sebelum sampai ke browser
  // (contoh: tersimpan 08:00, tampil & tersimpan ulang jadi 01:00).
  //
  // Dengan dateStrings: true, DATETIME dikirim apa adanya sebagai string
  // dan tidak pernah digeser. timezone saat ditampilkan-atasi di sisi klien
  // (app/lib/timezone.js) dan di UI pengaturan.
  dateStrings: true,
};

let lastPoolErrorAt = 0;

// Zona waktu sesi MySQL. Nilai DATETIME di aplikasi ini bersifat naive, jadi
// UNIX_TIMESTAMP(start_time) hanya benar kalau MySQL menafsirkan string itu di
// zona yang sama dengan zona aplikasi. Tanpa baris ini, batas waktu ujian
// bergeser sebesar selisih zona server DB versus zona aplikasi (7 jam untuk
// MySQL yang jalan di UTC).
const DB_TIME_ZONE = timeZoneOffsetLabel();

function createPool() {
  const instance = mysql.createPool(dbConfig);

  // Dijalankan sekali per koneksi fisik, sebelum query pertama.
  instance.pool.on("connection", (conn) => {
    conn.query(`SET time_zone = '${DB_TIME_ZONE}'`, (err) => {
      if (err) {
        console.warn(`[DB] Gagal set time_zone sesi: ${err?.message}`);
      }
    });
    // ALTER TABLE yang menunggu metadata lock bisa menggantung hampir tanpa
    // batas (default MySQL ~1 tahun) saat ada transaksi lain masih terbuka.
    // Batasi agar migrasi gagal cepat, bukan menahan advisory lock selamanya.
    conn.query("SET SESSION lock_wait_timeout = 120", (err) => {
      if (err) {
        console.warn(`[DB] Gagal set lock_wait_timeout sesi: ${err?.message}`);
      }
    });
  });

  // Tanpa listener 'error', error koneksi dari pool akan jadi unhandled
  // 'error' event dan menjatuhkan seluruh proses Node.
  instance.on("error", (error) => {
    const now = Date.now();
    if (now - lastPoolErrorAt < 30000) return;
    lastPoolErrorAt = now;
    console.warn(
      `[DB] Pool connection error: ${error?.code || ""} ${error?.message}`.trim(),
    );
  });

  return instance;
}

// Cache pool di globalThis: Next.js (Turbopack/webpack) mengevaluasi ulang modul
// ini setiap hot-reload di dev, sehingga tanpa cache setiap reload membuat pool
// baru dan pool lama tidak pernah ditutup (koneksi bocor sampai max_connections).
const pool =
  globalThis.__rushlessExamDbPool ??
  (globalThis.__rushlessExamDbPool = createPool());

export function getPoolStats() {
  return {
    connectionLimit: POOL_SIZE,
    queueLimit: QUEUE_LIMIT,
    maxIdle: MAX_IDLE,
    idleTimeout: IDLE_TIMEOUT,
    free: pool.pool?._freeConnections?.length ?? null,
    queued: pool.pool?._connectionQueue?.length ?? null,
  };
}

let poolClosing = null;

// Dipanggil PM2 saat graceful reload/restart supaya worker tidak dibunuh
// di tengah query dan koneksi ditutup dengan rapi.
export function closePool() {
  if (!poolClosing) {
    poolClosing = pool.end().catch((error) => {
      console.warn(`[DB] Gagal menutup pool: ${error?.message}`);
    });
  }
  return poolClosing;
}

if (process.env.NODE_ENV === "production" && !globalThis.__rushlessShutdownHooks) {
  for (const signal of ["SIGTERM", "SIGINT"]) {
    process.once(signal, () => {
      closePool().finally(() => process.exit(0));
    });
  }
}

// Error transient yang layak dicoba ulang. Sengaja TIDAK memasukkan
// ER_CON_COUNT_ERROR / "Too many connections": saat server sudah penuh,
// mencoba connect lagi justru memperparah beban. Untuk kasus itu kita
// kembalikan 503 supaya client mundur (backoff).
const RETRYABLE_CODES = new Set([
  "PROTOCOL_CONNECTION_LOST",
  "ECONNRESET",
  "EPIPE",
  "ETIMEDOUT",
  "ENOTFOUND",
  "EHOSTUNREACH",
  "PROTOCOL_SEQUENCE_TIMEOUT",
  "PROTOCOL_ENQUEUE_AFTER_QUIT",
  "PROTOCOL_ENQUEUE_AFTER_FATAL_ERROR",
  "PROTOCOL_ENQUEUE_AFTER_DESTROY",
]);

const OVERLOAD_CODES = new Set(["ER_CON_COUNT_ERROR", "ER_TOO_MANY_USER_CONNECTIONS"]);

// Error yang berarti "server tidak bisa menerima koneksi saat ini" —
// dicatat sebagai error infrastruktur (bukan error aplikasi biasa).
function reportDbFailure(normalized, original) {
    const code = original?.code;
    const errno = original?.errno;
    const isOverload = OVERLOAD_CODES.has(code) || errno === 1040 || errno === 1203;
    const isConnection = isRetryable(original) || code === "ECONNREFUSED" || code === "DB_POOL_BUSY" || code === "DB_POOL_CLOSED";
    if (!isOverload && !isConnection) return;

    recordInfraError(isOverload ? 'mysql-connection-overloaded' : 'mysql-connection-failed', original, {
        errno: errno ?? null,
        code: code ?? null,
        poolQueueLimit: getPoolStats().queueLimit ?? null
    });
}

function isRetryable(error) {
  if (!error) return false;
  if (OVERLOAD_CODES.has(error.code)) return false;
  if (error.errno === 1040) return false; // Too many connections
  if (RETRYABLE_CODES.has(error.code)) return true;
  if (error.errno === 2013 || error.errno === 1053 || error.errno === 2006) {
    return true;
  }
  const message = error.message || "";
  return (
    message.includes("Lost connection") ||
    message.includes("Connection lost") ||
    message.includes("Connection ended") ||
    message.includes("read ECONNRESET")
  );
}

// Jaga error.code / errno tetap tersedia: banyak route memeriksa
// err.code === "ER_DUP_ENTRY" dsb. Kalau dibungkus jadi Error baru,
// properties itu hilang dan deteksi error ikut gagal.
function normalizeError(error) {
  if (!error || typeof error !== "object") return new Error(String(error));
  if (error instanceof Error && error.code !== undefined && error.rushlessNormalized) {
    return error;
  }
  const wrapped = new Error(error.message || "Database error");
  wrapped.name = error.name || "Error";
  wrapped.code = error.code;
  wrapped.errno = error.errno;
  wrapped.sqlState = error.sqlState;
  wrapped.sql = error.sql;
  wrapped.sqlMessage = error.sqlMessage;
  wrapped.fatal = error.fatal;
  wrapped.rushlessNormalized = true;

  if (error.message === "Queue limit reached.") {
    wrapped.code = "DB_POOL_BUSY";
    wrapped.status = 503;
    wrapped.message =
      "Server sedang sibuk - database penuh. Silakan coba beberapa saat lagi.";
  } else if (error.message === "Pool is closed.") {
    wrapped.code = "DB_POOL_CLOSED";
    wrapped.status = 503;
  } else if (isRetryable(error) && error.code === undefined) {
    wrapped.status = 503;
  } else if (OVERLOAD_CODES.has(error.code) || error.errno === 1040) {
    wrapped.status = 503;
  }

  return wrapped;
}

// Low-level query. Dipakai internal migrasi agar tidak memicu ensureDatabaseReady()
// secara rekursif. Kode aplikasi wajib memakai `query()` di bawah.
async function queryRaw({ query, values = [], one = false }) {
  for (let attempt = 0; attempt < 2; attempt++) {
    let connection;
    try {
      connection = await pool.getConnection();
      const [results] = await connection.execute(query, values);
      if (one) {
        return (Array.isArray(results) && results.length > 0) ? results[0] : null;
      }
      return results;
    } catch (error) {
      const normalized = normalizeError(error);
      if (attempt === 0 && isRetryable(error)) {
        continue;
      }
      // Re-throw the error to be caught by the calling function
      reportDbFailure(normalized, error);
      throw normalized;
    } finally {
      if (connection) connection.release();
    }
  }
}

// Wrapper publik: memastikan database & skema siap sebelum query pertama.
export async function query(args) {
  if (!args?.bypassReady) {
    await ensureDatabaseReady();
  }
  return queryRaw(args);
}

// ---------------------------------------------------------------------------
// Auto-initialize & auto-migrate (additive only)
// ---------------------------------------------------------------------------
// Daftar CREATE TABLE IF NOT EXISTS. Tidak ada DROP/TRUNCATE/MODIFY destruktif.
const SCHEMA_TABLES = [
  {
    name: 'rhs_classes',
    sql: `CREATE TABLE IF NOT EXISTS rhs_classes (
      id INT AUTO_INCREMENT PRIMARY KEY,
      class_name VARCHAR(255) NOT NULL UNIQUE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  },
  {
    name: 'rhs_users',
    sql: `CREATE TABLE IF NOT EXISTS rhs_users (
      id INT AUTO_INCREMENT PRIMARY KEY,
      username VARCHAR(255) NOT NULL UNIQUE,
      password VARCHAR(255) NOT NULL,
      role ENUM('admin', 'teacher', 'student') NOT NULL,
      class_id INT,
      session_id VARCHAR(255),
      last_activity DATETIME,
      is_locked BOOLEAN NOT NULL DEFAULT FALSE,
      is_online_realtime BOOLEAN DEFAULT 0,
      last_login DATETIME NULL DEFAULT NULL,
      name VARCHAR(255) NULL,
      createdAt TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      failed_login_attempts INT DEFAULT 0,
      locked_until TIMESTAMP NULL DEFAULT NULL,
      refresh_requested_at TIMESTAMP NULL DEFAULT NULL,
      FOREIGN KEY (class_id) REFERENCES rhs_classes(id) ON DELETE SET NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  },
  {
    name: 'rhs_exams',
    sql: `CREATE TABLE IF NOT EXISTS rhs_exams (
      id INT AUTO_INCREMENT PRIMARY KEY,
      exam_name VARCHAR(255) NOT NULL,
      description TEXT,
      timer_mode ENUM('sync', 'async') NOT NULL DEFAULT 'sync',
      duration_minutes INT DEFAULT 60,
      max_attempts INT DEFAULT 1,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      shuffle_questions BOOLEAN NOT NULL DEFAULT FALSE,
      shuffle_answers BOOLEAN NOT NULL DEFAULT FALSE,
      min_time_minutes INT DEFAULT 0,
      is_hidden BOOLEAN NOT NULL DEFAULT FALSE,
      scoring_mode ENUM('percentage', 'raw') NOT NULL DEFAULT 'raw',
      total_target_score FLOAT DEFAULT 100,
      auto_distribute TINYINT(1) DEFAULT 1,
      category_id INT DEFAULT NULL,
      subject_id INT DEFAULT NULL,
      is_archived TINYINT(1) NOT NULL DEFAULT 0,
      archived_at DATETIME NULL DEFAULT NULL,
      allow_calculator TINYINT(1) NOT NULL DEFAULT 0,
      allow_scratchpad TINYINT(1) NOT NULL DEFAULT 0
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  },
  {
    name: 'rhs_exam_settings',
    sql: `CREATE TABLE IF NOT EXISTS rhs_exam_settings (
      id INT AUTO_INCREMENT PRIMARY KEY,
      exam_id INT NOT NULL UNIQUE,
      start_time DATETIME,
      end_time DATETIME,
      require_seb BOOLEAN DEFAULT FALSE,
      seb_config_key VARCHAR(255),
      show_instructions BOOLEAN DEFAULT FALSE,
      instruction_type ENUM('template', 'custom') DEFAULT 'template',
      custom_instructions TEXT,
      show_result BOOLEAN DEFAULT FALSE,
      show_analysis BOOLEAN DEFAULT FALSE,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      require_safe_browser BOOLEAN DEFAULT FALSE,
      require_all_answered TINYINT(1) NOT NULL DEFAULT 0,
      require_token TINYINT(1) NOT NULL DEFAULT 0,
      token_type ENUM('static', 'auto') NOT NULL DEFAULT 'static',
      current_token VARCHAR(10) NULL DEFAULT NULL,
      violation_action ENUM('abaikan', 'peringatan', 'kunci') NOT NULL DEFAULT 'abaikan',
      require_geschool TINYINT(1) NOT NULL DEFAULT 0,
      geschool_exit_password VARCHAR(255) NULL DEFAULT NULL,
      FOREIGN KEY (exam_id) REFERENCES rhs_exams(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  },
  {
    name: 'rhs_exam_questions',
    sql: `CREATE TABLE IF NOT EXISTS rhs_exam_questions (
      id INT AUTO_INCREMENT PRIMARY KEY,
      exam_id INT NOT NULL,
      question_text TEXT NOT NULL,
      options JSON,
      matrix_items JSON,
      correct_option VARCHAR(255) NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      sort_order INT DEFAULT 0,
      question_type ENUM('multiple_choice','multiple_choice_complex','true_false','true_false_matrix','essay','matching') NOT NULL DEFAULT 'multiple_choice',
      points FLOAT NOT NULL DEFAULT 1.0,
      scoring_strategy VARCHAR(50) NOT NULL DEFAULT 'standard',
      scoring_metadata JSON NULL,
      FOREIGN KEY (exam_id) REFERENCES rhs_exams(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  },
  {
    name: 'rhs_exam_attempts',
    sql: `CREATE TABLE IF NOT EXISTS rhs_exam_attempts (
      id INT PRIMARY KEY AUTO_INCREMENT,
      user_id INT NOT NULL,
      exam_id INT NOT NULL,
      start_time DATETIME NOT NULL,
      end_time DATETIME,
      status ENUM('in_progress', 'completed') NOT NULL DEFAULT 'in_progress',
      doubtful_questions JSON NULL,
      last_question_index INT NOT NULL DEFAULT 0,
      score FLOAT NULL,
      time_extension INT NOT NULL DEFAULT 0,
      is_violation_locked TINYINT(1) NOT NULL DEFAULT 0,
      INDEX (user_id, exam_id),
      FOREIGN KEY (user_id) REFERENCES rhs_users(id) ON DELETE CASCADE,
      FOREIGN KEY (exam_id) REFERENCES rhs_exams(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  },
  {
    name: 'rhs_student_answer',
    sql: `CREATE TABLE IF NOT EXISTS rhs_student_answer (
      id INT AUTO_INCREMENT PRIMARY KEY,
      user_id INT NOT NULL,
      exam_id INT NOT NULL,
      attempt_id INT NOT NULL,
      question_id INT NOT NULL,
      selected_option TEXT NOT NULL,
      is_correct BOOLEAN NOT NULL,
      score_earned FLOAT NOT NULL DEFAULT 0,
      submitted_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      manual_score FLOAT NULL DEFAULT NULL,
      graded_by INT NULL DEFAULT NULL,
      graded_at DATETIME NULL DEFAULT NULL,
      grading_note TEXT NULL DEFAULT NULL,
      FOREIGN KEY (user_id) REFERENCES rhs_users(id) ON DELETE CASCADE,
      FOREIGN KEY (exam_id) REFERENCES rhs_exams(id) ON DELETE CASCADE,
      FOREIGN KEY (question_id) REFERENCES rhs_exam_questions(id) ON DELETE CASCADE,
      FOREIGN KEY (attempt_id) REFERENCES rhs_exam_attempts(id) ON DELETE CASCADE,
      UNIQUE KEY unique_attempt_question (attempt_id, question_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  },
  {
    name: 'rhs_temporary_answer',
    sql: `CREATE TABLE IF NOT EXISTS rhs_temporary_answer (
      id INT AUTO_INCREMENT PRIMARY KEY,
      user_id INT NOT NULL,
      exam_id INT NOT NULL,
      question_id INT NOT NULL,
      selected_option TEXT,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES rhs_users(id) ON DELETE CASCADE,
      FOREIGN KEY (exam_id) REFERENCES rhs_exams(id) ON DELETE CASCADE,
      FOREIGN KEY (question_id) REFERENCES rhs_exam_questions(id) ON DELETE CASCADE,
      UNIQUE KEY unique_answer (user_id, exam_id, question_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  },
  {
    name: 'rhs_temporary_answer_archive',
    sql: `CREATE TABLE IF NOT EXISTS rhs_temporary_answer_archive (
      id INT AUTO_INCREMENT PRIMARY KEY,
      attempt_id INT NOT NULL,
      user_id INT NOT NULL,
      exam_id INT NOT NULL,
      question_id INT NOT NULL,
      selected_option TEXT,
      answer_source VARCHAR(32) NOT NULL DEFAULT 'submit',
      username VARCHAR(255),
      student_name VARCHAR(255),
      exam_name VARCHAR(255),
      class_name VARCHAR(255),
      created_at DATETIME NULL DEFAULT NULL,
      archived_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uniq_attempt_question (attempt_id, question_id),
      INDEX idx_archived_at (archived_at),
      INDEX idx_user (user_id),
      INDEX idx_exam (exam_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  },
  {
    name: 'rhs_answer_restore_backup',
    sql: `CREATE TABLE IF NOT EXISTS rhs_answer_restore_backup (
      id INT AUTO_INCREMENT PRIMARY KEY,
      attempt_id INT NOT NULL,
      user_id INT NOT NULL,
      exam_id INT NOT NULL,
      question_id INT NOT NULL,
      selected_option TEXT,
      is_correct BOOLEAN NOT NULL DEFAULT 0,
      score_earned FLOAT NOT NULL DEFAULT 0,
      restored_by VARCHAR(255),
      restore_mode VARCHAR(20),
      is_undone TINYINT(1) NOT NULL DEFAULT 0,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_attempt (attempt_id),
      INDEX idx_created (created_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  },
  {
    name: 'rhs_deleted_exams_archive',
    sql: `CREATE TABLE IF NOT EXISTS rhs_deleted_exams_archive (
      id INT AUTO_INCREMENT PRIMARY KEY,
      original_exam_id INT NOT NULL,
      exam_name VARCHAR(255) NOT NULL,
      subject_name VARCHAR(255) NULL,
      exam_data LONGTEXT NOT NULL,
      settings_data LONGTEXT NULL,
      classes_data LONGTEXT NULL,
      questions_data LONGTEXT NOT NULL,
      attempts_data LONGTEXT NOT NULL,
      student_answers_data LONGTEXT NOT NULL,
      question_count INT NOT NULL DEFAULT 0,
      attempt_count INT NOT NULL DEFAULT 0,
      deleted_by VARCHAR(255) NULL,
      deleted_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      restored_exam_id INT NULL DEFAULT NULL,
      restored_at DATETIME NULL DEFAULT NULL,
      restored_by VARCHAR(255) NULL DEFAULT NULL,
      INDEX idx_original_exam (original_exam_id),
      INDEX idx_deleted_at (deleted_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  },
  {
    name: 'rhs_launch_tokens',
    sql: `CREATE TABLE IF NOT EXISTS rhs_launch_tokens (
      token VARCHAR(255) PRIMARY KEY,
      user_id INT NOT NULL,
      expires_at DATETIME NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES rhs_users(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  },
  {
    name: 'rhs_activity_logs',
    sql: `CREATE TABLE IF NOT EXISTS rhs_activity_logs (
      id INT AUTO_INCREMENT PRIMARY KEY,
      user_id INT,
      username VARCHAR(255),
      ip_address VARCHAR(45),
      action VARCHAR(100) NOT NULL,
      level ENUM('info', 'warn', 'error') NOT NULL DEFAULT 'info',
      details TEXT,
      request_id VARCHAR(64),
      method VARCHAR(10),
      path VARCHAR(255),
      status_code SMALLINT,
      user_agent VARCHAR(512),
      error_name VARCHAR(255),
      stack_trace MEDIUMTEXT,
      duration_ms INT,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_created_at (created_at),
      INDEX idx_level (level),
      INDEX idx_user_id (user_id),
      INDEX idx_action (action),
      INDEX idx_request_id (request_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  },
  {
    name: 'rhs_license',
    sql: `CREATE TABLE IF NOT EXISTS rhs_license (
      id INT PRIMARY KEY DEFAULT 1,
      status VARCHAR(50) DEFAULT 'inactive',
      pj VARCHAR(255),
      pj_email VARCHAR(255),
      instansi VARCHAR(255),
      kuota INT DEFAULT 0,
      paket VARCHAR(50),
      expiry VARCHAR(50),
      signature TEXT,
      last_check TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      server_status VARCHAR(50) DEFAULT 'offline',
      hwid VARCHAR(255) NULL,
      license_last_seen_ts BIGINT NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  },
  {
    name: 'rhs_subjects',
    sql: `CREATE TABLE IF NOT EXISTS rhs_subjects (
      id INT AUTO_INCREMENT PRIMARY KEY,
      name VARCHAR(255) NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  },
  {
    name: 'rhs_teacher_subjects',
    sql: `CREATE TABLE IF NOT EXISTS rhs_teacher_subjects (
      teacher_id INT NOT NULL,
      subject_id INT NOT NULL,
      PRIMARY KEY (teacher_id, subject_id),
      FOREIGN KEY (teacher_id) REFERENCES rhs_users(id) ON DELETE CASCADE,
      FOREIGN KEY (subject_id) REFERENCES rhs_subjects(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  },
  {
    name: 'rhs_exam_categories',
    sql: `CREATE TABLE IF NOT EXISTS rhs_exam_categories (
      id INT AUTO_INCREMENT PRIMARY KEY,
      name VARCHAR(255) NOT NULL,
      created_by INT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      is_hidden BOOLEAN NOT NULL DEFAULT FALSE,
      sort_order INT DEFAULT 0,
      is_admin_hidden BOOLEAN DEFAULT FALSE,
      is_archived TINYINT(1) NOT NULL DEFAULT 0,
      FOREIGN KEY (created_by) REFERENCES rhs_users(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  },
  {
    name: 'rhs_exam_logs',
    sql: `CREATE TABLE IF NOT EXISTS rhs_exam_logs (
      id INT AUTO_INCREMENT PRIMARY KEY,
      attempt_id INT NOT NULL,
      action_type VARCHAR(50) NOT NULL,
      description TEXT,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      fallback_id VARCHAR(100) NULL,
      FOREIGN KEY (attempt_id) REFERENCES rhs_exam_attempts(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  },
  {
    name: 'rhs_exam_classes',
    sql: `CREATE TABLE IF NOT EXISTS rhs_exam_classes (
      exam_id INT NOT NULL,
      class_id INT NOT NULL,
      PRIMARY KEY (exam_id, class_id),
      FOREIGN KEY (exam_id) REFERENCES rhs_exams(id) ON DELETE CASCADE,
      FOREIGN KEY (class_id) REFERENCES rhs_classes(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  },
  {
    name: 'rhs_question_bank_folders',
    sql: `CREATE TABLE IF NOT EXISTS rhs_question_bank_folders (
      id INT AUTO_INCREMENT PRIMARY KEY,
      name VARCHAR(255) NOT NULL,
      parent_id INT DEFAULT NULL,
      created_by INT NULL,
      sort_order INT DEFAULT 0,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      is_public_to_teachers TINYINT(1) NOT NULL DEFAULT 0,
      FOREIGN KEY (parent_id) REFERENCES rhs_question_bank_folders(id) ON DELETE CASCADE,
      FOREIGN KEY (created_by) REFERENCES rhs_users(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  },
  {
    name: 'rhs_question_bank',
    sql: `CREATE TABLE IF NOT EXISTS rhs_question_bank (
      id INT AUTO_INCREMENT PRIMARY KEY,
      folder_id INT NOT NULL,
      question_text TEXT NOT NULL,
      options JSON,
      matrix_items JSON,
      correct_option TEXT,
      question_type VARCHAR(50) NOT NULL DEFAULT 'multiple_choice',
      points DECIMAL(10,2) DEFAULT 1.0,
      scoring_strategy VARCHAR(50) DEFAULT 'standard',
      scoring_metadata JSON,
      created_by INT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      FOREIGN KEY (folder_id) REFERENCES rhs_question_bank_folders(id) ON DELETE CASCADE,
      FOREIGN KEY (created_by) REFERENCES rhs_users(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  },
  {
    name: 'rhs_teacher_classes',
    sql: `CREATE TABLE IF NOT EXISTS rhs_teacher_classes (
      teacher_id INT NOT NULL,
      class_id INT NOT NULL,
      PRIMARY KEY (teacher_id, class_id),
      FOREIGN KEY (teacher_id) REFERENCES rhs_users(id) ON DELETE CASCADE,
      FOREIGN KEY (class_id) REFERENCES rhs_classes(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  },
  {
    name: 'rhs_web_settings',
    sql: `CREATE TABLE IF NOT EXISTS rhs_web_settings (
      setting_key VARCHAR(100) PRIMARY KEY,
      setting_value TEXT,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  },
  {
    name: 'rhs_settings',
    sql: `CREATE TABLE IF NOT EXISTS rhs_settings (
      setting_key VARCHAR(255) PRIMARY KEY,
      setting_value VARCHAR(255) NOT NULL,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  },
  {
    name: 'rhs_user_ui_prefs',
    sql: `CREATE TABLE IF NOT EXISTS rhs_user_ui_prefs (
      user_id INT NOT NULL,
      pref_key VARCHAR(100) NOT NULL,
      pref_value TEXT NULL,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      PRIMARY KEY (user_id, pref_key),
      INDEX idx_user_prefs (user_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  },
  {
    name: 'rhs_bank_folder_shares',
    sql: `CREATE TABLE IF NOT EXISTS rhs_bank_folder_shares (
      id INT AUTO_INCREMENT PRIMARY KEY,
      folder_id INT NOT NULL,
      shared_with_user_id INT NOT NULL,
      can_edit TINYINT(1) NOT NULL DEFAULT 0,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uniq_bank_folder_share (folder_id, shared_with_user_id),
      INDEX idx_bank_share_user (shared_with_user_id),
      FOREIGN KEY (folder_id) REFERENCES rhs_question_bank_folders(id) ON DELETE CASCADE,
      FOREIGN KEY (shared_with_user_id) REFERENCES rhs_users(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  },
  {
    name: 'rhs_exam_minutes',
    sql: `CREATE TABLE IF NOT EXISTS rhs_exam_minutes (
      id INT AUTO_INCREMENT PRIMARY KEY,
      exam_id INT NOT NULL,
      class_name VARCHAR(255) NULL DEFAULT NULL,
      room_name VARCHAR(255) NULL DEFAULT NULL,
      proctor_name VARCHAR(255) NULL DEFAULT NULL,
      exam_date VARCHAR(255) NULL DEFAULT NULL,
      exam_time VARCHAR(255) NULL DEFAULT NULL,
      subject_name VARCHAR(255) NULL DEFAULT NULL,
      session_name VARCHAR(255) NULL DEFAULT NULL,
      letter_number VARCHAR(255) NULL DEFAULT NULL,
      expected_count INT NOT NULL DEFAULT 0,
      present_count INT NOT NULL DEFAULT 0,
      absent_count INT NOT NULL DEFAULT 0,
      absent_details LONGTEXT NULL,
      incident_notes TEXT NULL,
      status ENUM('DRAFT', 'FINAL') NOT NULL DEFAULT 'DRAFT',
      submitted_by INT NULL DEFAULT NULL,
      finalized_at DATETIME NULL DEFAULT NULL,
      version INT NOT NULL DEFAULT 1,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      INDEX idx_minutes_exam (exam_id),
      INDEX idx_minutes_class (exam_id, class_name),
      INDEX idx_minutes_status (status),
      FOREIGN KEY (exam_id) REFERENCES rhs_exams(id) ON DELETE CASCADE,
      FOREIGN KEY (submitted_by) REFERENCES rhs_users(id) ON DELETE SET NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  },
  {
    name: 'rhs_exam_minutes_operators',
    sql: `CREATE TABLE IF NOT EXISTS rhs_exam_minutes_operators (
      id INT AUTO_INCREMENT PRIMARY KEY,
      exam_id INT NOT NULL,
      user_id INT NOT NULL,
      assigned_by INT NULL DEFAULT NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uniq_minutes_operator (exam_id, user_id),
      INDEX idx_minutes_operator_user (user_id),
      FOREIGN KEY (exam_id) REFERENCES rhs_exams(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES rhs_users(id) ON DELETE CASCADE,
      FOREIGN KEY (assigned_by) REFERENCES rhs_users(id) ON DELETE SET NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  },
  {
    name: 'rhs_exam_rooms',
    sql: `CREATE TABLE IF NOT EXISTS rhs_exam_rooms (
      id INT AUTO_INCREMENT PRIMARY KEY,
      name VARCHAR(255) NOT NULL,
      location VARCHAR(255) NULL DEFAULT NULL,
      wave_name VARCHAR(255) NULL DEFAULT NULL,
      capacity INT NOT NULL DEFAULT 30,
      notes TEXT NULL,
      seating_layout LONGTEXT NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      INDEX idx_exam_rooms_wave (wave_name)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  },
  {
    name: 'rhs_exam_room_members',
    sql: `CREATE TABLE IF NOT EXISTS rhs_exam_room_members (
      id INT AUTO_INCREMENT PRIMARY KEY,
      room_id INT NOT NULL,
      user_id INT NOT NULL,
      participant_number VARCHAR(100) NULL DEFAULT NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uniq_room_member_user (user_id),
      UNIQUE KEY uniq_room_member_number (room_id, participant_number),
      INDEX idx_room_member_room (room_id),
      FOREIGN KEY (room_id) REFERENCES rhs_exam_rooms(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES rhs_users(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  },
];

const SCHEMA_COLUMNS = [
  ['rhs_users', 'session_id', 'VARCHAR(255) NULL'],
  ['rhs_users', 'last_activity', 'DATETIME NULL'],
  ['rhs_users', 'is_locked', 'BOOLEAN NOT NULL DEFAULT FALSE'],
  ['rhs_users', 'name', 'VARCHAR(255) NULL'],
  ['rhs_users', 'refresh_requested_at', 'TIMESTAMP NULL DEFAULT NULL'],
  ['rhs_users', 'is_online_realtime', 'BOOLEAN DEFAULT 0'],
  ['rhs_users', 'last_login', 'DATETIME NULL DEFAULT NULL'],
  ['rhs_users', 'failed_login_attempts', 'INT DEFAULT 0'],
  ['rhs_users', 'locked_until', 'TIMESTAMP NULL DEFAULT NULL'],

  ['rhs_exams', 'shuffle_questions', 'BOOLEAN NOT NULL DEFAULT FALSE'],
  ['rhs_exams', 'shuffle_answers', 'BOOLEAN NOT NULL DEFAULT FALSE'],
  ['rhs_exams', 'timer_mode', "ENUM('sync','async') NOT NULL DEFAULT 'sync'"],
  ['rhs_exams', 'duration_minutes', 'INT DEFAULT 60'],
  ['rhs_exams', 'min_time_minutes', 'INT DEFAULT 0'],
  ['rhs_exams', 'max_attempts', 'INT DEFAULT 1'],
  ['rhs_exams', 'is_hidden', 'BOOLEAN NOT NULL DEFAULT FALSE'],
  ['rhs_exams', 'scoring_mode', "ENUM('percentage','raw') NOT NULL DEFAULT 'raw'"],
  ['rhs_exams', 'total_target_score', 'FLOAT DEFAULT 100'],
  ['rhs_exams', 'auto_distribute', 'TINYINT(1) DEFAULT 1'],
  ['rhs_exams', 'category_id', 'INT DEFAULT NULL'],
  ['rhs_exams', 'subject_id', 'INT DEFAULT NULL'],
  ['rhs_exams', 'is_archived', 'TINYINT(1) NOT NULL DEFAULT 0'],
  ['rhs_exams', 'archived_at', 'DATETIME NULL DEFAULT NULL'],
  ['rhs_exams', 'allow_calculator', 'TINYINT(1) NOT NULL DEFAULT 0'],
  ['rhs_exams', 'allow_scratchpad', 'TINYINT(1) NOT NULL DEFAULT 0'],

  ['rhs_exam_settings', 'require_safe_browser', 'BOOLEAN DEFAULT FALSE'],
  ['rhs_exam_settings', 'require_seb', 'BOOLEAN DEFAULT FALSE'],
  ['rhs_exam_settings', 'seb_config_key', 'VARCHAR(255) NULL'],
  ['rhs_exam_settings', 'show_instructions', 'BOOLEAN DEFAULT FALSE'],
  ['rhs_exam_settings', 'instruction_type', "ENUM('template','custom') DEFAULT 'template'"],
  ['rhs_exam_settings', 'custom_instructions', 'TEXT NULL'],
  ['rhs_exam_settings', 'show_result', 'BOOLEAN DEFAULT FALSE'],
  ['rhs_exam_settings', 'show_analysis', 'BOOLEAN DEFAULT FALSE'],
  ['rhs_exam_settings', 'require_all_answered', 'TINYINT(1) NOT NULL DEFAULT 0'],
  ['rhs_exam_settings', 'require_token', 'TINYINT(1) NOT NULL DEFAULT 0'],
  ['rhs_exam_settings', 'token_type', "ENUM('static','auto') NOT NULL DEFAULT 'static'"],
  ['rhs_exam_settings', 'current_token', 'VARCHAR(10) NULL DEFAULT NULL'],
  ['rhs_exam_settings', 'violation_action', "ENUM('abaikan','peringatan','kunci') NOT NULL DEFAULT 'abaikan'"],
  ['rhs_exam_settings', 'require_geschool', 'TINYINT(1) NOT NULL DEFAULT 0'],
  ['rhs_exam_settings', 'geschool_exit_password', 'VARCHAR(255) NULL DEFAULT NULL'],

  ['rhs_exam_attempts', 'doubtful_questions', 'JSON NULL'],
  ['rhs_exam_attempts', 'last_question_index', 'INT NOT NULL DEFAULT 0'],
  ['rhs_exam_attempts', 'end_time', 'DATETIME NULL'],
  ['rhs_exam_attempts', 'score', 'FLOAT NULL'],
  ['rhs_exam_attempts', 'time_extension', 'INT NOT NULL DEFAULT 0'],
  ['rhs_exam_attempts', 'is_violation_locked', 'TINYINT(1) NOT NULL DEFAULT 0'],

  ['rhs_exam_questions', 'sort_order', 'INT DEFAULT 0'],
  ['rhs_exam_questions', 'question_type', "ENUM('multiple_choice','multiple_choice_complex','true_false','true_false_matrix','essay','matching') NOT NULL DEFAULT 'multiple_choice'"],
  ['rhs_exam_questions', 'matrix_items', 'JSON NULL'],
  ['rhs_exam_questions', 'points', 'FLOAT NOT NULL DEFAULT 1.0'],
  ['rhs_exam_questions', 'scoring_strategy', "VARCHAR(50) NOT NULL DEFAULT 'standard'"],
  ['rhs_exam_questions', 'scoring_metadata', 'JSON NULL'],

  ['rhs_student_answer', 'attempt_id', 'INT NULL'],
  ['rhs_student_answer', 'score_earned', 'FLOAT NOT NULL DEFAULT 0'],
  ['rhs_student_answer', 'manual_score', 'FLOAT NULL DEFAULT NULL'],
  ['rhs_student_answer', 'graded_by', 'INT NULL DEFAULT NULL'],
  ['rhs_student_answer', 'graded_at', 'DATETIME NULL DEFAULT NULL'],
  ['rhs_student_answer', 'grading_note', 'TEXT NULL DEFAULT NULL'],

  ['rhs_exam_categories', 'is_hidden', 'BOOLEAN NOT NULL DEFAULT FALSE'],
  ['rhs_exam_categories', 'sort_order', 'INT DEFAULT 0'],
  ['rhs_exam_categories', 'is_admin_hidden', 'BOOLEAN DEFAULT FALSE'],
  ['rhs_exam_categories', 'is_archived', 'TINYINT(1) NOT NULL DEFAULT 0'],

  ['rhs_question_bank_folders', 'is_public_to_teachers', 'TINYINT(1) NOT NULL DEFAULT 0'],
  ['rhs_question_bank_folders', 'sort_order', 'INT DEFAULT 0'],
  ['rhs_question_bank', 'matrix_items', 'JSON NULL'],
  ['rhs_license', 'hwid', 'VARCHAR(255) NULL'],
  ['rhs_license', 'license_last_seen_ts', 'BIGINT NULL'],
  ['rhs_exam_logs', 'fallback_id', 'VARCHAR(100) NULL'],

  ['rhs_exam_rooms', 'seating_layout', 'LONGTEXT NULL'],
  ['rhs_exam_minutes', 'exam_date', 'VARCHAR(255) NULL DEFAULT NULL'],
  ['rhs_exam_minutes', 'exam_time', 'VARCHAR(255) NULL DEFAULT NULL'],
  ['rhs_exam_minutes', 'subject_name', 'VARCHAR(255) NULL DEFAULT NULL'],
  ['rhs_exam_minutes', 'session_name', 'VARCHAR(255) NULL DEFAULT NULL'],
  ['rhs_exam_minutes', 'letter_number', 'VARCHAR(255) NULL DEFAULT NULL'],
  ['rhs_exam_minutes', 'version', 'INT NOT NULL DEFAULT 1'],
];

let ensureDatabaseReadyPromise = globalThis.__rhsDbReadyPromise || null;

// Lock auto-migrasi. Nama lock ikut nama database supaya beberapa instalasi
// yang berbagi satu server MySQL tidak saling mengunci (GET_LOCK bersifat
// server-wide, bukan per-database). Batas panjang nama lock MySQL = 64 char.
const SCHEMA_LOCK_NAME = (() => {
  const base = `rhs_schema_lock:${dbConfig.database || 'default'}`;
  return base.length > 64 ? base.slice(0, 64) : base;
})();
// Detik menunggu GET_LOCK per percobaan.
const SCHEMA_LOCK_TIMEOUT = toPositiveInt(process.env.DB_MIGRATION_LOCK_TIMEOUT, 20);
// Jumlah percobaan ulang bila lock sedang dipegang worker lain.
const SCHEMA_LOCK_RETRIES = toNonNegativeInt(process.env.DB_MIGRATION_LOCK_RETRIES, 6);
const SCHEMA_LOCK_RETRY_DELAY_MS = toPositiveInt(process.env.DB_MIGRATION_LOCK_RETRY_DELAY_MS, 2000);
// Batas waktu perintah mysqldump. Tanpa ini, mysqldump yang menggantung akan
// menahan advisory lock selamanya dan memblokir semua worker lain.
const BACKUP_COMMAND_TIMEOUT_MS = toPositiveInt(process.env.DB_BACKUP_TIMEOUT_MS, 5 * 60 * 1000);
// Jalur darurat: lewati backup pra-migrasi (mis. DB sangat besar dan backup
// butuh puluhan menit). Migrasi yang dijalankan aplikasi ini hanya additive
// (CREATE TABLE IF NOT EXISTS / ADD COLUMN), jadi tidak menghapus data.
const SKIP_MIGRATION_BACKUP = String(process.env.DB_SKIP_MIGRATION_BACKUP || '').trim() === '1';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function schemaNeedsMigration(plan) {
  return plan.missingTables.length > 0 || plan.missingColumns.length > 0;
}

// Baca rencana skema; buat database/tabel dasar bila masih kosong. Aman
// dijalankan tanpa lock karena semua DDL dasarnya idempotent (IF NOT EXISTS).
async function loadSchemaState() {
  let plan;
  let freshInstall = false;

  try {
    plan = await getSchemaPlan();
  } catch (error) {
    const databaseMissing = error?.code === 'ER_BAD_DB_ERROR' || error?.errno === 1049;
    if (!databaseMissing) throw error;
    await setupDatabase();
    freshInstall = true;
    plan = await getSchemaPlan();
  }

  if (plan.existingTableCount === 0) {
    await setupDatabase();
    freshInstall = true;
    plan = await getSchemaPlan();
  }

  return { plan, freshInstall };
}

async function tryAcquireSchemaLock(connection) {
  const [rows] = await connection.query('SELECT GET_LOCK(?, ?) AS locked', [SCHEMA_LOCK_NAME, SCHEMA_LOCK_TIMEOUT]);
  return Number(rows?.[0]?.locked) === 1;
}

async function releaseSchemaLock(connection) {
  try {
    await connection.query('SELECT RELEASE_LOCK(?)', [SCHEMA_LOCK_NAME]);
  } catch { /* abaikan */ }
}

// Untuk log diagnostik: siapa yang sedang memegang advisory lock dan apa yang
// dikerjakannya. Tanpa ini, "lock dipakai worker lain" tidak memberi petunjuk
// apakah pemegangnya sedang backup, ALTER, atau session zombie.
async function describeSchemaLockHolder() {
  try {
    const lockRows = await queryRaw({
      query: 'SELECT IS_USED_LOCK(?) AS holder_id',
      values: [SCHEMA_LOCK_NAME],
    });
    const holderId = lockRows?.[0]?.holder_id;
    if (!holderId) return null;

    const processRows = await queryRaw({
      query: `SELECT ID, USER, HOST, DB, COMMAND, TIME, STATE, LEFT(INFO, 160) AS INFO
              FROM information_schema.PROCESSLIST WHERE ID = ?`,
      values: [holderId],
    });
    const proc = processRows?.[0];
    if (!proc) return `connection #${holderId}`;

    const info = proc.INFO ? String(proc.INFO).replace(/\s+/g, ' ').trim() : proc.STATE || '';
    return `connection #${proc.ID} (${proc.COMMAND}, ${proc.TIME}s)${info ? `: ${info}` : ''}`;
  } catch {
    return null;
  }
}

async function getSchemaPlan() {
  const [tableRows, columnRows] = await Promise.all([
    queryRaw({
      query: `SELECT TABLE_NAME FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = DATABASE()`,
    }),
    queryRaw({
      query: `SELECT TABLE_NAME, COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE()`,
    }),
  ]);

  const existingTables = new Set(tableRows.map((row) => row.TABLE_NAME));
  const existingColumns = new Set(columnRows.map((row) => `${row.TABLE_NAME}.${row.COLUMN_NAME}`));

  return {
    existingTableCount: existingTables.size,
    missingTables: SCHEMA_TABLES.filter((table) => !existingTables.has(table.name)),
    missingColumns: SCHEMA_COLUMNS.filter(([table, column]) => !existingColumns.has(`${table}.${column}`)),
  };
}

async function runSafeSchemaSync(plan) {
  for (const table of plan.missingTables) {
    try {
      await queryRaw({ query: table.sql });
      console.log(`[ensureDatabaseReady] Tabel dibuat: ${table.name}`);
    } catch (error) {
      console.warn(`[ensureDatabaseReady] Gagal membuat tabel ${table.name}: ${error.message}`);
    }
  }

  for (const [table, column, definition] of plan.missingColumns) {
    const added = await addColumnIfMissing(queryRaw, table, column, definition);
    if (added) {
      console.log(`[ensureDatabaseReady] Kolom ditambahkan: ${table}.${column}`);
    }
  }
}

function migrationBackupDir() {
  const configured = (process.env.RHSLS_BACKUP_DIR || '').trim();
  const baseDir = configured
    ? (path.isAbsolute(configured) ? configured : path.resolve(process.cwd(), configured))
    : path.join(process.cwd(), 'backups');
  return path.join(baseDir, 'migrations');
}

// Folder backup bisa saja tidak writable (mis. root filesystem container
// di-mount read-only atau direktori /app dimiliki user lain). Coba lokasi
// utama dulu, lalu jatuh ke temp dir supaya auto-migrasi tidak mati total.
function ensureWritableBackupDir() {
  const primary = migrationBackupDir();
  const candidates = [
    primary,
    path.join(os.tmpdir(), 'rushless-backups', 'migrations'),
  ];

  let lastError;
  for (const dir of candidates) {
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.accessSync(dir, fs.constants.W_OK);
      if (dir !== primary) {
        console.warn(`[backup] Folder backup ${primary} tidak bisa ditulis (${lastError?.code || 'EACCES'}). Memakai ${dir}. Set RHSLS_BACKUP_DIR ke folder writable agar backup persisten.`);
      }
      return dir;
    } catch (error) {
      lastError = error;
    }
  }

  throw new Error(`${lastError?.message || 'tidak ada folder backup yang writable'} (dicoba: ${candidates.join(', ')})`);
}

function rotateMigrationBackups(dirName) {
  try {
    const files = fs.readdirSync(dirName)
      .filter((name) => name.startsWith('pre-migrate-') && name.endsWith('.sql.gz'))
      .map((name) => {
        const full = path.join(dirName, name);
        return { full, mtime: fs.statSync(full).mtimeMs };
      })
      .sort((a, b) => b.mtime - a.mtime);

    for (const file of files.slice(10)) {
      try {
        fs.unlinkSync(file.full);
      } catch (error) {
        console.warn(`[backup] Gagal menghapus backup lama ${file.full}: ${error.message}`);
      }
    }
  } catch (error) {
    console.warn(`[backup] Rotasi backup gagal: ${error.message}`);
  }
}

function buildMysqldumpArgs() {
  return [
    '--host', String(dbConfig.host || '127.0.0.1'),
    '--port', String(dbConfig.port || 3306),
    '--user', String(dbConfig.user || ''),
    '--single-transaction',
    '--quick',
    '--skip-lock-tables',
    '--routines',
    '--events',
    '--default-character-set=utf8mb4',
    String(dbConfig.database || ''),
  ];
}

async function createMysqldumpBackup(targetPath) {
  return new Promise((resolve, reject) => {
    const out = fs.createWriteStream(targetPath);
    const gzip = zlib.createGzip();
    const child = spawn('mysqldump', buildMysqldumpArgs(), {
      env: { ...process.env, MYSQL_PWD: String(dbConfig.password || '') },
    });

    let stderr = '';
    let exitCode = null;
    let fileFinished = false;
    let settled = false;
    let timer = null;

    const clearTimer = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    };
    const fail = (error) => {
      if (settled) return;
      settled = true;
      clearTimer();
      try { out.destroy(); } catch { /* abaikan */ }
      reject(error);
    };
    const maybeResolve = () => {
      if (settled) return;
      if (exitCode === 0 && fileFinished) {
        settled = true;
        clearTimer();
        resolve();
      }
    };

    timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch { /* abaikan */ }
      fail(new Error(`mysqldump melebihi batas waktu ${Math.round(BACKUP_COMMAND_TIMEOUT_MS / 1000)}s`));
    }, BACKUP_COMMAND_TIMEOUT_MS);
    if (typeof timer.unref === 'function') timer.unref();

    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    child.on('error', (error) => fail(error));
    child.on('close', (code) => {
      exitCode = code;
      if (code !== 0) {
        fail(new Error(stderr.trim() || `mysqldump keluar dengan kode ${code}`));
        return;
      }
      maybeResolve();
    });
    out.on('error', (error) => fail(error));
    out.on('finish', () => {
      fileFinished = true;
      maybeResolve();
    });
    child.stdout.pipe(gzip).pipe(out);
  });
}

async function writeChunk(stream, chunk) {
  if (!stream.write(chunk)) {
    await new Promise((resolve) => stream.once('drain', resolve));
  }
}

async function createNodeBackup(targetPath) {
  const tables = await queryRaw({ query: 'SHOW TABLES' });
  const tableNames = tables
    .map((row) => Object.values(row)[0])
    .filter((name) => typeof name === 'string' && name.startsWith('rhs_'));

  const out = fs.createWriteStream(targetPath);
  const gzip = zlib.createGzip();
  gzip.pipe(out);

  try {
    await writeChunk(gzip, `-- Rushless Exam pure-Node backup\n-- Generated: ${new Date().toISOString()}\nSET NAMES utf8mb4;\nSET FOREIGN_KEY_CHECKS=0;\n\n`);
    const batchSize = 500;

    for (const tableName of tableNames) {
      console.log(`[backup] Menyalin tabel ${tableName} ...`);
      const escapedTable = mysqlBase.escapeId(tableName);
      const createRows = await queryRaw({ query: `SHOW CREATE TABLE ${escapedTable}` });
      const createSql = createRows[0]?.['Create Table'];
      if (!createSql) continue;

      await writeChunk(gzip, `DROP TABLE IF EXISTS ${escapedTable};\n${createSql};\n\n`);

      const columnsRows = await queryRaw({ query: `SHOW COLUMNS FROM ${escapedTable}` });
      const columns = columnsRows.map((row) => row.Field);
      const escapedColumns = columns.map((column) => mysqlBase.escapeId(column)).join(', ');

      let offset = 0;
      while (true) {
        const rows = await queryRaw({
          query: `SELECT * FROM ${escapedTable} LIMIT ? OFFSET ?`,
          values: [batchSize, offset],
        });
        if (!Array.isArray(rows) || rows.length === 0) break;

        const values = rows.map((row) => `(${columns.map((column) => mysqlBase.escape(row[column])).join(', ')})`).join(',\n');
        await writeChunk(gzip, `INSERT INTO ${escapedTable} (${escapedColumns}) VALUES\n${values};\n\n`);
        if (rows.length < batchSize) break;
        offset += batchSize;
      }
    }

    await writeChunk(gzip, 'SET FOREIGN_KEY_CHECKS=1;\n');
    await new Promise((resolve, reject) => {
      gzip.end();
      out.on('finish', resolve);
      out.on('error', reject);
      gzip.on('error', reject);
    });
  } catch (error) {
    gzip.destroy();
    out.destroy();
    try {
      if (fs.existsSync(targetPath)) fs.unlinkSync(targetPath);
    } catch { /* abaikan */ }
    throw error;
  }
}

export async function createPreMigrationBackup() {
  const dirName = ensureWritableBackupDir();
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const targetPath = path.join(dirName, `pre-migrate-${timestamp}.sql.gz`);
  const startedAt = Date.now();

  try {
    console.log(`[backup] Mulai backup pra-migrasi ke ${targetPath} ...`);
    try {
      await createMysqldumpBackup(targetPath);
      if (!fs.existsSync(targetPath) || fs.statSync(targetPath).size === 0) {
        throw new Error('mysqldump menghasilkan file kosong');
      }
      console.log(`[backup] Backup migrasi dibuat via mysqldump: ${targetPath} (${Math.round((Date.now() - startedAt) / 1000)}s)`);
    } catch (dumpError) {
      try {
        if (fs.existsSync(targetPath)) fs.unlinkSync(targetPath);
      } catch { /* abaikan */ }
      console.warn(`[backup] mysqldump tidak tersedia/gagal (${dumpError.message}). Memakai fallback pure Node.`);
      await createNodeBackup(targetPath);
      console.log(`[backup] Backup migrasi dibuat via pure Node: ${targetPath} (${Math.round((Date.now() - startedAt) / 1000)}s)`);
    }

    rotateMigrationBackups(dirName);
    return targetPath;
  } catch (error) {
    console.error(`[backup] GAGAL membuat backup pra-migrasi setelah ${Math.round((Date.now() - startedAt) / 1000)}s: ${error.message}`);
    console.error('[backup] ALTER TABLE dibatalkan demi keamanan data existing.');
    throw new Error(`Backup pra-migrasi gagal: ${error.message}`);
  }
}

async function ensureDatabaseExists() {
  try {
    await queryRaw({ query: 'SELECT 1' });
    return;
  } catch (error) {
    const databaseMissing = error?.code === 'ER_BAD_DB_ERROR' || error?.errno === 1049;
    if (!databaseMissing) throw error;
  }

  // Database belum ada. Lock di level server (tanpa memilih database) supaya
  // beberapa instance tidak membuat database secara bersamaan.
  const serverConnection = await mysql.createConnection({
    host: dbConfig.host,
    port: dbConfig.port,
    user: dbConfig.user,
    password: dbConfig.password,
    connectTimeout: dbConfig.connectTimeout,
    charset: 'utf8mb4',
  });
  let lockAcquired = false;
  try {
    lockAcquired = await tryAcquireSchemaLock(serverConnection);
    if (!lockAcquired) {
      throw new Error(`Tidak dapat memperoleh advisory lock ${SCHEMA_LOCK_NAME} saat membuat database.`);
    }
    await serverConnection.query(`CREATE DATABASE IF NOT EXISTS ${mysqlBase.escapeId(String(dbConfig.database || ''))}`);
  } finally {
    if (lockAcquired) {
      await releaseSchemaLock(serverConnection);
    }
    try {
      await serverConnection.end();
    } catch { /* abaikan */ }
  }
}

async function runEnsureDatabaseReady() {
  await ensureDatabaseExists();

  // Jalur cepat: kalau skema sudah lengkap, tidak perlu lock sama sekali.
  // Ini mencegah worker yang sehat ikut gagal hanya karena worker lain
  // sedang memegang lock migrasi.
  let state = await loadSchemaState();
  if (!schemaNeedsMigration(state.plan)) {
    return { success: true, freshInstall: state.freshInstall, migrated: false };
  }

  let lockConnection;
  let lockAcquired = false;

  try {
    // Koneksi khusus untuk advisory lock, bukan dari pool. Kalau lock memakai
    // koneksi pool lalu proses migrasi butuh koneksi pool lain (backup,
    // ALTER TABLE), pool kecil (mis. DB_POOL_SIZE=1) bisa deadlock: lock
    // ditahan selamanya dan semua worker lain gagal GET_LOCK.
    lockConnection = await mysql.createConnection({
      host: dbConfig.host,
      port: dbConfig.port,
      user: dbConfig.user,
      password: dbConfig.password,
      connectTimeout: dbConfig.connectTimeout,
      charset: 'utf8mb4',
    });

    for (let attempt = 0; attempt <= SCHEMA_LOCK_RETRIES; attempt += 1) {
      // Cek ulang sebelum menunggu: worker lain mungkin baru selesai migrasi.
      state = await loadSchemaState();
      if (!schemaNeedsMigration(state.plan)) {
        return { success: true, freshInstall: state.freshInstall, migrated: false };
      }

      lockAcquired = await tryAcquireSchemaLock(lockConnection);
      if (lockAcquired) break;

      if (attempt < SCHEMA_LOCK_RETRIES) {
        const waitMs = SCHEMA_LOCK_RETRY_DELAY_MS * (attempt + 1);
        const holder = await describeSchemaLockHolder();
        console.warn(`[ensureDatabaseReady] Lock ${SCHEMA_LOCK_NAME} sedang dipakai worker lain${holder ? ` oleh ${holder}` : ''}. Coba lagi dalam ${Math.round(waitMs / 1000)}s (${attempt + 1}/${SCHEMA_LOCK_RETRIES}).`);
        await sleep(waitMs);
      }
    }

    if (!lockAcquired) {
      throw new Error(`Tidak dapat memperoleh MySQL advisory lock ${SCHEMA_LOCK_NAME} setelah ${SCHEMA_LOCK_RETRIES + 1} percobaan (${SCHEMA_LOCK_TIMEOUT}s per percobaan).`);
    }

    // Rencana bisa berubah selama menunggu lock; baca ulang di dalam lock.
    state = await loadSchemaState();
    if (!schemaNeedsMigration(state.plan)) {
      return { success: true, freshInstall: state.freshInstall, migrated: false };
    }

    const { plan, freshInstall } = state;

    // Database existing yang akan diubah wajib memiliki backup valid.
    if (!freshInstall && plan.existingTableCount > 0) {
      if (SKIP_MIGRATION_BACKUP) {
        console.warn('[ensureDatabaseReady] PERINGATAN: backup pra-migrasi dilewati karena DB_SKIP_MIGRATION_BACKUP=1.');
      } else {
        await createPreMigrationBackup();
      }
    }

    await runSafeSchemaSync(plan);
    console.log(`[ensureDatabaseReady] Migrasi selesai: ${plan.missingTables.length} tabel, ${plan.missingColumns.length} kolom.`);
    return { success: true, freshInstall, migrated: true };
  } finally {
    if (lockConnection) {
      if (lockAcquired) {
        await releaseSchemaLock(lockConnection);
      }
      try {
        await lockConnection.end();
      } catch { /* abaikan */ }
    }
  }
}

export async function ensureDatabaseReady() {
  if (globalThis.__rhsDbReadyPromise) {
    return globalThis.__rhsDbReadyPromise;
  }

  const promise = runEnsureDatabaseReady();
  globalThis.__rhsDbReadyPromise = promise;
  ensureDatabaseReadyPromise = promise;

  promise.catch((error) => {
    if (globalThis.__rhsDbReadyPromise === promise) {
      globalThis.__rhsDbReadyPromise = null;
      ensureDatabaseReadyPromise = null;
    }
    console.warn(`[ensureDatabaseReady] Gagal: ${error?.message || error}`);
  });

  return promise;
}

export function getDatabaseReadyPromise() {
  return ensureDatabaseReadyPromise;
}

/**
 * Memastikan kolom/tabel untuk fitur Arsip & preferensi UI sudah ada.
 * Dipanggil otomatis agar tidak harus menjalankan /api/setup manual.
 * Hasilnya di-cache per proses supaya tidak menambah query di setiap request.
 */
let archiveSchemaPromise = null;

export async function ensureArchiveSchema() {
  if (!archiveSchemaPromise) {
    archiveSchemaPromise = (async () => {
      try {
        await queryRaw({ query: `ALTER TABLE rhs_exams ADD COLUMN IF NOT EXISTS is_archived TINYINT(1) NOT NULL DEFAULT 0` });
        await queryRaw({ query: `ALTER TABLE rhs_exams ADD COLUMN IF NOT EXISTS archived_at DATETIME NULL DEFAULT NULL` });
        await queryRaw({ query: `ALTER TABLE rhs_exam_categories ADD COLUMN IF NOT EXISTS is_archived TINYINT(1) NOT NULL DEFAULT 0` });
        await queryRaw({
          query: `CREATE TABLE IF NOT EXISTS rhs_user_ui_prefs (
            user_id INT NOT NULL,
            pref_key VARCHAR(100) NOT NULL,
            pref_value TEXT NULL,
            updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
            PRIMARY KEY (user_id, pref_key),
            INDEX idx_user_prefs (user_id)
          ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`
        });
        return true;
      } catch (error) {
        // Feature ini bersifat non-kritis: biarkan query berikutnya yang decides
        console.error('[ensureArchiveSchema] Gagal menyiapkan skema arsip:', error.message);
        return false;
      }
    })();
  }
  return archiveSchemaPromise;
}

/**
 * Migrasi idempoten untuk sistem kepemilikan hybrid Bank Soal.
 * - Menambah flag share publik pada folder.
 * - Membuat tabel share per-guru (view/edit).
 * - Membuat created_by boleh NULL agar data lama tetap terbaca sebagai legacy.
 * Hasil di-cache per proses, jadi query migrasi tidak jalan di setiap request.
 */
let bankSchemaPromise = null;

export async function ensureBankSchema() {
  if (!bankSchemaPromise) {
    bankSchemaPromise = (async () => {
      try {
        const folderPublicColumn = await queryRaw({
          query: "SHOW COLUMNS FROM rhs_question_bank_folders LIKE 'is_public_to_teachers'",
        });
        if (folderPublicColumn.length === 0) {
          await queryRaw({
            query: `ALTER TABLE rhs_question_bank_folders
                    ADD COLUMN is_public_to_teachers TINYINT(1) NOT NULL DEFAULT 0`,
          });
        }

        // Nullable dibuat opsional: beberapa versi MySQL menolak MODIFY kolom
        // yang masih dipakai foreign key. Kalau gagal, fitur share tetap jalan;
        // data lama yang sudah NULL tetap terbaca.
        try {
          const folderCreatorColumn = await queryRaw({
            query: "SHOW COLUMNS FROM rhs_question_bank_folders LIKE 'created_by'",
          });
          if (folderCreatorColumn.length > 0 && folderCreatorColumn[0].Null === 'NO') {
            await queryRaw({
              query: 'ALTER TABLE rhs_question_bank_folders MODIFY COLUMN created_by INT NULL',
            });
          }
        } catch (error) {
          console.warn('[ensureBankSchema] created_by folder tetap NOT NULL:', error.message);
        }

        try {
          const bankCreatorColumn = await queryRaw({
            query: "SHOW COLUMNS FROM rhs_question_bank LIKE 'created_by'",
          });
          if (bankCreatorColumn.length > 0 && bankCreatorColumn[0].Null === 'NO') {
            await queryRaw({
              query: 'ALTER TABLE rhs_question_bank MODIFY COLUMN created_by INT NULL',
            });
          }
        } catch (error) {
          console.warn('[ensureBankSchema] created_by soal tetap NOT NULL:', error.message);
        }

        await queryRaw({
          query: `CREATE TABLE IF NOT EXISTS rhs_bank_folder_shares (
            id INT AUTO_INCREMENT PRIMARY KEY,
            folder_id INT NOT NULL,
            shared_with_user_id INT NOT NULL,
            can_edit TINYINT(1) NOT NULL DEFAULT 0,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            UNIQUE KEY uniq_bank_folder_share (folder_id, shared_with_user_id),
            INDEX idx_bank_share_user (shared_with_user_id),
            FOREIGN KEY (folder_id) REFERENCES rhs_question_bank_folders(id) ON DELETE CASCADE,
            FOREIGN KEY (shared_with_user_id) REFERENCES rhs_users(id) ON DELETE CASCADE
          ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
        });

        return true;
      } catch (error) {
        console.error('[ensureBankSchema] Gagal menyiapkan skema Bank Soal:', error.message);
        return false;
      }
    })();
  }
  return bankSchemaPromise;
}

/**
 * Tabel Administrasi Ujian: Berita Acara dan penunjukan operator.
 * Idempoten, dipanggil lazy oleh route /api/administrasi/* supaya instalasi
 * lama tetap bisa memakai fitur ini tanpa menjalankan setup manual.
 */
let administrasiSchemaPromise = null;

export async function ensureAdministrasiSchema() {
  if (!administrasiSchemaPromise) {
    administrasiSchemaPromise = (async () => {
      try {
        await queryRaw({
          query: `CREATE TABLE IF NOT EXISTS rhs_exam_minutes (
            id INT AUTO_INCREMENT PRIMARY KEY,
            exam_id INT NOT NULL,
            class_name VARCHAR(255) NULL DEFAULT NULL,
            room_name VARCHAR(255) NULL DEFAULT NULL,
            proctor_name VARCHAR(255) NULL DEFAULT NULL,
            exam_date VARCHAR(255) NULL DEFAULT NULL,
            exam_time VARCHAR(255) NULL DEFAULT NULL,
            subject_name VARCHAR(255) NULL DEFAULT NULL,
            session_name VARCHAR(255) NULL DEFAULT NULL,
            letter_number VARCHAR(255) NULL DEFAULT NULL,
            expected_count INT NOT NULL DEFAULT 0,
            present_count INT NOT NULL DEFAULT 0,
            absent_count INT NOT NULL DEFAULT 0,
            absent_details LONGTEXT NULL,
            incident_notes TEXT NULL,
            status ENUM('DRAFT', 'FINAL') NOT NULL DEFAULT 'DRAFT',
            submitted_by INT NULL DEFAULT NULL,
            finalized_at DATETIME NULL DEFAULT NULL,
            version INT NOT NULL DEFAULT 1,
            created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
            INDEX idx_minutes_exam (exam_id),
            INDEX idx_minutes_class (exam_id, class_name),
            INDEX idx_minutes_status (status),
            FOREIGN KEY (exam_id) REFERENCES rhs_exams(id) ON DELETE CASCADE,
            FOREIGN KEY (submitted_by) REFERENCES rhs_users(id) ON DELETE SET NULL
          ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
        });

        await addColumnIfMissing(query, 'rhs_exam_minutes', 'exam_date', 'VARCHAR(255) NULL DEFAULT NULL');
        await addColumnIfMissing(query, 'rhs_exam_minutes', 'exam_time', 'VARCHAR(255) NULL DEFAULT NULL');
        await addColumnIfMissing(query, 'rhs_exam_minutes', 'subject_name', 'VARCHAR(255) NULL DEFAULT NULL');
        await addColumnIfMissing(query, 'rhs_exam_minutes', 'session_name', 'VARCHAR(255) NULL DEFAULT NULL');
        await addColumnIfMissing(query, 'rhs_exam_minutes', 'letter_number', 'VARCHAR(255) NULL DEFAULT NULL');
        await addColumnIfMissing(query, 'rhs_exam_minutes', 'version', 'INT NOT NULL DEFAULT 1');

        // Denah tempat duduk ruang ujian. LONGTEXT agar layout JSON kompleks
        // (kursi, posisi meja guru, pengaturan cetak) aman tersimpan.
        await addColumnIfMissing(query, 'rhs_exam_rooms', 'seating_layout', 'LONGTEXT NULL');

        await queryRaw({
          query: `CREATE TABLE IF NOT EXISTS rhs_exam_minutes_operators (
            id INT AUTO_INCREMENT PRIMARY KEY,
            exam_id INT NOT NULL,
            user_id INT NOT NULL,
            assigned_by INT NULL DEFAULT NULL,
            created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            UNIQUE KEY uniq_minutes_operator (exam_id, user_id),
            INDEX idx_minutes_operator_user (user_id),
            FOREIGN KEY (exam_id) REFERENCES rhs_exams(id) ON DELETE CASCADE,
            FOREIGN KEY (user_id) REFERENCES rhs_users(id) ON DELETE CASCADE,
            FOREIGN KEY (assigned_by) REFERENCES rhs_users(id) ON DELETE SET NULL
          ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
        });

        return true;
      } catch (error) {
        console.error('[ensureAdministrasiSchema] Gagal menyiapkan skema administrasi ujian:', error.message);
        return false;
      }
    })();
  }
  return administrasiSchemaPromise;
}

/**
 * Helper migrasi kolom yang aman: cek INFORMATION_SCHEMA dulu, lalu tambah
 * hanya bila belum ada. Semua error ditelan agar proses lain tetap berjalan.
 */
export async function addColumnIfMissing(conn, tableName, columnName, columnDefinition) {
  try {
    const existing = await conn({
      query: `
        SELECT 1
        FROM INFORMATION_SCHEMA.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE()
          AND TABLE_NAME = ?
          AND COLUMN_NAME = ?
        LIMIT 1
      `,
      values: [tableName, columnName],
    });
    if (existing.length > 0) return false;

    const safeTable = `\`${String(tableName).replace(/`/g, '``')}\``;
    const safeColumn = `\`${String(columnName).replace(/`/g, '``')}\``;
    await conn({
      query: `ALTER TABLE ${safeTable} ADD COLUMN ${safeColumn} ${columnDefinition}`,
      values: [],
    });
    return true;
  } catch (error) {
    console.log(`[db] Lewati kolom ${tableName}.${columnName}: ${error.message}`);
    return false;
  }
}

/**
 * Kolom koreksi manual esai. Dipanggil lazy oleh jalur submit/penilaian agar
 * database lama tetap aman tanpa harus menjalankan /api/setup manual.
 */
let manualGradingSchemaPromise = null;

export async function ensureManualGradingSchema() {
  if (!manualGradingSchemaPromise) {
    manualGradingSchemaPromise = (async () => {
      try {
        await addColumnIfMissing(query, 'rhs_student_answer', 'manual_score', 'FLOAT NULL DEFAULT NULL');
        await addColumnIfMissing(query, 'rhs_student_answer', 'graded_by', 'INT NULL DEFAULT NULL');
        await addColumnIfMissing(query, 'rhs_student_answer', 'graded_at', 'DATETIME NULL DEFAULT NULL');
        await addColumnIfMissing(query, 'rhs_student_answer', 'grading_note', 'TEXT NULL DEFAULT NULL');
        return true;
      } catch (error) {
        console.error('[ensureManualGradingSchema] Gagal menyiapkan kolom nilai manual:', error.message);
        return false;
      }
    })();
  }
  return manualGradingSchemaPromise;
}

/**
 * Kolom alat bantu ujian. Default 0 agar semua ujian lama tetap nonaktif.
 * Idempoten; aman dipanggil berulang kali.
 */
let examToolkitSchemaPromise = null;

export async function ensureExamToolkitSchema() {
  if (!examToolkitSchemaPromise) {
    examToolkitSchemaPromise = (async () => {
      try {
        await addColumnIfMissing(query, 'rhs_exams', 'allow_calculator', 'TINYINT(1) NOT NULL DEFAULT 0');
        await addColumnIfMissing(query, 'rhs_exams', 'allow_scratchpad', 'TINYINT(1) NOT NULL DEFAULT 0');
        const verified = await queryRaw({
          query: `
            SELECT COLUMN_NAME
            FROM INFORMATION_SCHEMA.COLUMNS
            WHERE TABLE_SCHEMA = DATABASE()
              AND TABLE_NAME = 'rhs_exams'
              AND COLUMN_NAME IN ('allow_calculator', 'allow_scratchpad')
          `,
        });
        return Array.isArray(verified) && verified.length === 2;
      } catch (error) {
        console.error('[ensureExamToolkitSchema] Gagal menyiapkan kolom alat bantu:', error.message);
        return false;
      }
    })();
  }
  return examToolkitSchemaPromise;
}

/**
 * Migrasi idempoten tabel lisensi: kolom HWID dan timestamp anti-rollback.
 */
let licenseSchemaPromise = null;

export async function ensureLicenseSchema() {
  if (!licenseSchemaPromise) {
    licenseSchemaPromise = (async () => {
      try {
        const columns = await queryRaw({ query: 'SHOW COLUMNS FROM rhs_license' });
        const names = new Set(columns.map((column) => column.Field));

        if (!names.has('hwid')) {
          await queryRaw({
            query: 'ALTER TABLE rhs_license ADD COLUMN hwid VARCHAR(255) NULL',
          });
        }
        if (!names.has('license_last_seen_ts')) {
          await queryRaw({
            query: 'ALTER TABLE rhs_license ADD COLUMN license_last_seen_ts BIGINT NULL',
          });
        }

        return true;
      } catch (error) {
        console.error('[ensureLicenseSchema] Gagal menyiapkan skema lisensi:', error.message);
        return false;
      }
    })();
  }
  return licenseSchemaPromise;
}

// Function to execute a transaction with automatic deadlock retry
export async function transaction(callback, retries = 3) {
  await ensureDatabaseReady();
  for (let i = 0; i < retries; i++) {
    let connection;
    let started = false;
    try {
      connection = await pool.getConnection();
      await connection.beginTransaction();
      started = true;

      const transactionQuery = async ({ query, values = [], one = false }) => {
        const [results] = await connection.execute(query, values);
        if (one) {
          return (Array.isArray(results) && results.length > 0) ? results[0] : null;
        }
        return results;
      };

      const result = await callback(transactionQuery);
      await connection.commit();
      return result;
    } catch (error) {
      // Rollback hanya mungkin kalau transaksi sempat dimulai. Kalau gagal di
      // `getConnection`/`beginTransaction`, koneksi bisa saja sudah diputus
      // server dan rollback-nya justru melempar error baru.
      if (connection && started) {
        try {
          await connection.rollback();
        } catch {
          // abaikan: koneksi sudah tidak valid
        }
      }

      // Check for Deadlock (ER_LOCK_DEADLOCK: 1213)
      const isDeadlock =
        error.message.includes("Deadlock") ||
        error.code === "ER_LOCK_DEADLOCK" ||
        error.errno === 1213;

      if (isDeadlock && i < retries - 1) {
        // Random backoff to desynchronize retrying threads
        const delay = Math.floor(Math.random() * 500) + i * 500;
        console.warn(
          `[DB] Deadlock detected. Retrying transaction (Attempt ${i + 2}/${retries}) in ${delay}ms...`,
        );
        await new Promise((resolve) => setTimeout(resolve, delay));
        continue;
      }

      // Koneksi hilang di tengah transaksi: belum ada data yang ter-commit,
      // jadi aman untuk dicoba ulang dengan koneksi baru.
      if (!started && i < retries - 1 && isRetryable(error)) {
        await new Promise((resolve) => setTimeout(resolve, 100 * (i + 1)));
        continue;
      }

      throw normalizeError(error);
    } finally {
      if (connection) connection.release();
    }
  }
}

// Special function for the one-time setup
export async function setupDatabase() {
  let serverConnection;
  try {
    // 1. Connect to the server
    serverConnection = await mysql.createConnection({
      host: dbConfig.host,
      port: dbConfig.port,
      user: dbConfig.user,
      password: dbConfig.password,
      connectTimeout: dbConfig.connectTimeout,
    });

    // 2. Create the database if it doesn't exist
    await serverConnection.query(
      `CREATE DATABASE IF NOT EXISTS \`${dbConfig.database}\``,
    );
    console.log(`Database ${dbConfig.database} created or already exists.`);

    // Close server connection
    await serverConnection.end();

    // 3. Use the pool for setting up tables
    let connection;
    try {
      connection = await pool.getConnection();

      await connection.query(`
              CREATE TABLE IF NOT EXISTS rhs_classes (
                id INT AUTO_INCREMENT PRIMARY KEY,
                class_name VARCHAR(255) NOT NULL UNIQUE
              )
          `);
      console.log('Table "rhs_classes" created or already exists.');

      await connection.query(`
              CREATE TABLE IF NOT EXISTS rhs_users (
                id INT AUTO_INCREMENT PRIMARY KEY,
                username VARCHAR(255) NOT NULL UNIQUE,
                password VARCHAR(255) NOT NULL,
                role ENUM('admin', 'teacher', 'student') NOT NULL,
                class_id INT,
                session_id VARCHAR(255),
                last_activity DATETIME,
                is_locked BOOLEAN NOT NULL DEFAULT FALSE,
                is_online_realtime BOOLEAN DEFAULT 0,
                last_login DATETIME NULL DEFAULT NULL,
                createdAt TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (class_id) REFERENCES rhs_classes(id) ON DELETE SET NULL
              )
          `);
      console.log('Table "rhs_users" created or already exists.');

      // Check if any user exists, if not create default admin
      const [users] = await connection.query(
        "SELECT COUNT(*) as count FROM rhs_users",
      );
      if (users[0].count === 0) {
        // Password is 'admin' hashed with bcrypt
        const hashedPassword = "$2b$10$Bip8Jha67dJS2knb5Hd6T.DZI97ugPxUtGwC7qgMpbTFtd4OmHk0e";

        await connection.query(
          `
            INSERT INTO rhs_users (username, password, role) 
            VALUES ('admin', ?, 'admin')
        `,
          [hashedPassword],
        );
        console.log("Default admin user created: admin / admin");
      }

      // Create the 'rhs_exams' table
      await connection.query(`
              CREATE TABLE IF NOT EXISTS rhs_exams (
                id INT AUTO_INCREMENT PRIMARY KEY,
                exam_name VARCHAR(255) NOT NULL,
                description TEXT,
                timer_mode ENUM('sync', 'async') NOT NULL DEFAULT 'sync',
                duration_minutes INT DEFAULT 60,
                max_attempts INT DEFAULT 1,
                is_archived TINYINT(1) NOT NULL DEFAULT 0,
                archived_at DATETIME NULL DEFAULT NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
              )
          `);
      console.log('Table "rhs_exams" created or already exists.');

      // Create the 'rhs_exam_settings' table
      await connection.query(`
              CREATE TABLE IF NOT EXISTS rhs_exam_settings (
                id INT AUTO_INCREMENT PRIMARY KEY,
                exam_id INT NOT NULL UNIQUE,
                start_time DATETIME,
                end_time DATETIME,
                require_seb BOOLEAN DEFAULT FALSE,
                seb_config_key VARCHAR(255),
                show_instructions BOOLEAN DEFAULT FALSE,
                instruction_type ENUM('template', 'custom') DEFAULT 'template',
                custom_instructions TEXT,
                show_result BOOLEAN DEFAULT FALSE,
                show_analysis BOOLEAN DEFAULT FALSE,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                FOREIGN KEY (exam_id) REFERENCES rhs_exams(id) ON DELETE CASCADE
              )
          `);
      console.log('Table "rhs_exam_settings" created or already exists.');

    // Migration: Ensure 'require_safe_browser' exists (for existing tables)
    try {
      await connection.query(`
            ALTER TABLE rhs_exam_settings
            ADD COLUMN require_safe_browser BOOLEAN DEFAULT FALSE;
        `);
      console.log("Column 'require_safe_browser' added to rhs_exam_settings");
    } catch (err) {
      // Ignore error if column already exists (Error 1060: Duplicate column name)
      if (err.code !== "ER_DUP_FIELDNAME") {
        console.log("Note: " + err.message);
      }
    }

    try {
      await connection.query(`
            ALTER TABLE rhs_exam_settings
            ADD COLUMN require_seb BOOLEAN DEFAULT FALSE,
            ADD COLUMN seb_config_key VARCHAR(255);
        `);
      console.log(
        "Columns 'require_seb' and 'seb_config_key' added to rhs_exam_settings",
      );
    } catch (err) {
      if (err.code !== "ER_DUP_FIELDNAME") {
        console.log("Note: " + err.message);
      }
    }

    // Migration: Instruction flags and Results flags
    try {
      await connection.query(`
            ALTER TABLE rhs_exam_settings
            ADD COLUMN show_instructions BOOLEAN DEFAULT FALSE,
            ADD COLUMN instruction_type ENUM('template', 'custom') DEFAULT 'template',
            ADD COLUMN custom_instructions TEXT,
            ADD COLUMN show_result BOOLEAN DEFAULT FALSE,
            ADD COLUMN show_analysis BOOLEAN DEFAULT FALSE;
        `);
      console.log(
        "Columns instructions and results added to rhs_exam_settings",
      );
    } catch (err) {
      if (err.code !== "ER_DUP_FIELDNAME") {
        console.log("Note: " + err.message);
      }
    }

    // Create the 'rhs_exam_questions' table
    await connection.query(`
            CREATE TABLE IF NOT EXISTS rhs_exam_questions (
              id INT AUTO_INCREMENT PRIMARY KEY,
              exam_id INT NOT NULL,
              question_text TEXT NOT NULL,
              options JSON,
              matrix_items JSON,
              correct_option VARCHAR(255) NOT NULL,
              created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
              updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
              FOREIGN KEY (exam_id) REFERENCES rhs_exams(id) ON DELETE CASCADE
            )
        `);
    console.log('Table "rhs_exam_questions" created or already exists.');

    // Migration: Ensure 'sort_order' column exists for question reordering
    try {
      await connection.query(`
            ALTER TABLE rhs_exam_questions
            ADD COLUMN sort_order INT DEFAULT 0;
        `);
      console.log("Column 'sort_order' added to rhs_exam_questions");
    } catch (err) {
      if (err.code !== "ER_DUP_FIELDNAME") {
        console.log("Note: " + err.message);
      }
    }

    await connection.query(`
            CREATE TABLE IF NOT EXISTS rhs_exam_attempts (
                id INT PRIMARY KEY AUTO_INCREMENT,
                user_id INT NOT NULL,
                exam_id INT NOT NULL,
                start_time DATETIME NOT NULL,
                end_time DATETIME,
                status ENUM('in_progress', 'completed') NOT NULL DEFAULT 'in_progress',
                INDEX (user_id, exam_id),
                FOREIGN KEY (user_id) REFERENCES rhs_users(id) ON DELETE CASCADE,
                FOREIGN KEY (exam_id) REFERENCES rhs_exams(id) ON DELETE CASCADE
            );
        `);
    console.log('Table "rhs_exam_attempts" created or already exists.');

    await connection.query(`
            CREATE TABLE IF NOT EXISTS rhs_student_answer (
              id INT AUTO_INCREMENT PRIMARY KEY,
              user_id INT NOT NULL,
              exam_id INT NOT NULL,
              attempt_id INT NOT NULL,
              question_id INT NOT NULL,
              selected_option TEXT NOT NULL,
              is_correct BOOLEAN NOT NULL,
              score_earned FLOAT NOT NULL DEFAULT 0,
              submitted_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
              FOREIGN KEY (user_id) REFERENCES rhs_users(id) ON DELETE CASCADE,
              FOREIGN KEY (exam_id) REFERENCES rhs_exams(id) ON DELETE CASCADE,
              FOREIGN KEY (question_id) REFERENCES rhs_exam_questions(id) ON DELETE CASCADE,
              FOREIGN KEY (attempt_id) REFERENCES rhs_exam_attempts(id) ON DELETE CASCADE,
              UNIQUE KEY unique_attempt_question (attempt_id, question_id)
            )
        `);
    console.log('Table "rhs_student_answer" created or already exists.');

    await connection.query(`
            CREATE TABLE IF NOT EXISTS rhs_temporary_answer (
              id INT AUTO_INCREMENT PRIMARY KEY,
              user_id INT NOT NULL,
              exam_id INT NOT NULL,
              question_id INT NOT NULL,
              selected_option TEXT,
              created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
              updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
              FOREIGN KEY (user_id) REFERENCES rhs_users(id) ON DELETE CASCADE,
              FOREIGN KEY (exam_id) REFERENCES rhs_exams(id) ON DELETE CASCADE,
              FOREIGN KEY (question_id) REFERENCES rhs_exam_questions(id) ON DELETE CASCADE,
              UNIQUE KEY unique_answer (user_id, exam_id, question_id)
            )
        `);
    console.log('Table "rhs_temporary_answer" created or already exists.');

    // Arsip jawaban sementara (aman, dibersihkan otomatis setelah 30 hari).
    // Sengaja TANPA foreign key supaya tetap tersimpan walaupun attempt/ujian/user dihapus.
    await connection.query(`
            CREATE TABLE IF NOT EXISTS rhs_temporary_answer_archive (
              id INT AUTO_INCREMENT PRIMARY KEY,
              attempt_id INT NOT NULL,
              user_id INT NOT NULL,
              exam_id INT NOT NULL,
              question_id INT NOT NULL,
              selected_option TEXT,
              answer_source VARCHAR(32) NOT NULL DEFAULT 'submit',
              username VARCHAR(255),
              student_name VARCHAR(255),
              exam_name VARCHAR(255),
              class_name VARCHAR(255),
              created_at DATETIME NULL DEFAULT NULL,
              archived_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
              UNIQUE KEY uniq_attempt_question (attempt_id, question_id),
              INDEX idx_archived_at (archived_at),
              INDEX idx_user (user_id),
              INDEX idx_exam (exam_id)
            )
        `);
    console.log('Table "rhs_temporary_answer_archive" created or already exists.');

    // Backup jawaban sebelum pemulihan (supaya restore bisa di-undo).
    // Tanpa FK agar tetap ada walau attempt dihapus.
    await connection.query(`
            CREATE TABLE IF NOT EXISTS rhs_answer_restore_backup (
              id INT AUTO_INCREMENT PRIMARY KEY,
              attempt_id INT NOT NULL,
              user_id INT NOT NULL,
              exam_id INT NOT NULL,
              question_id INT NOT NULL,
              selected_option TEXT,
              is_correct BOOLEAN NOT NULL DEFAULT 0,
              score_earned FLOAT NOT NULL DEFAULT 0,
              restored_by VARCHAR(255),
              restore_mode VARCHAR(20),
              is_undone TINYINT(1) NOT NULL DEFAULT 0,
              created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
              INDEX idx_attempt (attempt_id),
              INDEX idx_created (created_at)
            )
        `);
    console.log('Table "rhs_answer_restore_backup" created or already exists.');

    // Arsip ujian terhapus (tanpa FK agar bisa memulihkan ujian + soal + nilai).
    await connection.query(`
            CREATE TABLE IF NOT EXISTS rhs_deleted_exams_archive (
              id INT AUTO_INCREMENT PRIMARY KEY,
              original_exam_id INT NOT NULL,
              exam_name VARCHAR(255) NOT NULL,
              subject_name VARCHAR(255) NULL,
              exam_data LONGTEXT NOT NULL,
              settings_data LONGTEXT NULL,
              classes_data LONGTEXT NULL,
              questions_data LONGTEXT NOT NULL,
              attempts_data LONGTEXT NOT NULL,
              student_answers_data LONGTEXT NOT NULL,
              question_count INT NOT NULL DEFAULT 0,
              attempt_count INT NOT NULL DEFAULT 0,
              deleted_by VARCHAR(255) NULL,
              deleted_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
              restored_exam_id INT NULL DEFAULT NULL,
              restored_at DATETIME NULL DEFAULT NULL,
              restored_by VARCHAR(255) NULL DEFAULT NULL,
              INDEX idx_original_exam (original_exam_id),
              INDEX idx_deleted_at (deleted_at)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
        `);
    console.log('Table "rhs_deleted_exams_archive" created or already exists.');

    // Create the 'rhs_launch_tokens' table for RushlessSafer handoff
    await connection.query(`
            CREATE TABLE IF NOT EXISTS rhs_launch_tokens (
                token VARCHAR(255) PRIMARY KEY,
                user_id INT NOT NULL,
                expires_at DATETIME NOT NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (user_id) REFERENCES rhs_users(id) ON DELETE CASCADE
            )
        `);
    console.log('Table "rhs_launch_tokens" created or already exists.');

    // Create the 'rhs_activity_logs' table for activity logging
    await connection.query(`
            CREATE TABLE IF NOT EXISTS rhs_activity_logs (
                id INT AUTO_INCREMENT PRIMARY KEY,
                user_id INT,
                username VARCHAR(255),
                ip_address VARCHAR(45),
                action VARCHAR(100) NOT NULL,
                level ENUM('info', 'warn', 'error') NOT NULL DEFAULT 'info',
                details TEXT,
                request_id VARCHAR(64),
                method VARCHAR(10),
                path VARCHAR(255),
                status_code SMALLINT,
                user_agent VARCHAR(512),
                error_name VARCHAR(255),
                stack_trace MEDIUMTEXT,
                duration_ms INT,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                INDEX idx_created_at (created_at),
                INDEX idx_level (level),
                INDEX idx_user_id (user_id),
                INDEX idx_action (action),
                INDEX idx_request_id (request_id)
            )
        `);
    console.log('Table "rhs_activity_logs" created or already exists.');
 
     // Create the 'rhs_license' table for license storage
     await connection.query(`
             CREATE TABLE IF NOT EXISTS rhs_license (
                 id INT PRIMARY KEY DEFAULT 1,
                 status VARCHAR(50) DEFAULT 'inactive',
                 pj VARCHAR(255),
                 pj_email VARCHAR(255),
                 instansi VARCHAR(255),
                 kuota INT DEFAULT 0,
                 paket VARCHAR(50),
                 expiry VARCHAR(50),
                 signature TEXT,
                 last_check TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                 server_status VARCHAR(50) DEFAULT 'offline',
                 hwid VARCHAR(255) NULL,
                 license_last_seen_ts BIGINT NULL
             )
         `);
     console.log('Table "rhs_license" created or already exists.');

    // Migration: Add brute force columns to rhs_users
    try {
      await connection.query(
        `ALTER TABLE rhs_users ADD COLUMN failed_login_attempts INT DEFAULT 0`,
      );
      console.log("Column 'failed_login_attempts' added to rhs_users");
    } catch (err) {
      if (err.code !== "ER_DUP_FIELDNAME") console.log("Note: " + err.message);
    }
    try {
      await connection.query(
        `ALTER TABLE rhs_users ADD COLUMN locked_until TIMESTAMP NULL DEFAULT NULL`,
      );
      console.log("Column 'locked_until' added to rhs_users");
    } catch (err) {
      if (err.code !== "ER_DUP_FIELDNAME") console.log("Note: " + err.message);
    }
    try {
      await connection.query(
        `ALTER TABLE rhs_users ADD COLUMN refresh_requested_at TIMESTAMP NULL DEFAULT NULL`,
      );
      console.log("Column 'refresh_requested_at' added to rhs_users");
    } catch (err) {
      if (err.code !== "ER_DUP_FIELDNAME") console.log("Note: " + err.message);
    }

    try {
      await connection.query(
        `ALTER TABLE rhs_users ADD COLUMN is_online_realtime BOOLEAN DEFAULT 0`,
      );
      console.log("Column 'is_online_realtime' added to rhs_users");
    } catch (err) {
      if (err.code !== "ER_DUP_FIELDNAME") console.log("Note: " + err.message);
    }

    // Migration: Add last_login to rhs_users (session control monitoring)
    try {
      await connection.query(
        `ALTER TABLE rhs_users ADD COLUMN last_login DATETIME NULL DEFAULT NULL`,
      );
      console.log("Column 'last_login' added to rhs_users");
    } catch (err) {
      if (err.code !== "ER_DUP_FIELDNAME") console.log("Note: " + err.message);
    }

    // Migration: Jawaban panjang (essay / matching JSON) tidak boleh terpotong
    try {
      await connection.query(
        `ALTER TABLE rhs_temporary_answer MODIFY COLUMN selected_option TEXT NULL DEFAULT NULL`,
      );
      console.log("Column 'selected_option' widened to TEXT in rhs_temporary_answer");
    } catch (err) {
      console.log("Note: " + err.message);
    }
    try {
      await connection.query(
        `ALTER TABLE rhs_student_answer MODIFY COLUMN selected_option TEXT NOT NULL`,
      );
      console.log("Column 'selected_option' widened to TEXT in rhs_student_answer");
    } catch (err) {
      console.log("Note: " + err.message);
    }
    try {
      await connection.query(
        `ALTER TABLE rhs_student_answer ADD COLUMN IF NOT EXISTS score_earned FLOAT NOT NULL DEFAULT 0`,
      );
      console.log("Column 'score_earned' ensured in rhs_student_answer");
    } catch (err) {
      if (err.code !== "ER_DUP_FIELDNAME") console.log("Note: " + err.message);
    }

    // Migration: UNIQUE (attempt_id, question_id) supaya INSERT selalu idempotent
    try {
      // Bersihkan duplikat lama terlebih dahulu
      await connection.query(
        `DELETE a FROM rhs_student_answer a
         JOIN rhs_student_answer b
           ON a.attempt_id = b.attempt_id
          AND a.question_id = b.question_id
          AND a.id > b.id`,
      );
      await connection.query(
        `ALTER TABLE rhs_student_answer ADD UNIQUE KEY unique_attempt_question (attempt_id, question_id)`,
      );
      console.log("Unique key 'unique_attempt_question' added to rhs_student_answer");
    } catch (err) {
      if (err.code !== "ER_DUP_KEYNAME" && err.code !== "ER_DUP_FIELDNAME") console.log("Note: " + err.message);
    }

    // Migration: Add require_all_answered to rhs_exam_settings
    try {
      await connection.query(
        `ALTER TABLE rhs_exam_settings ADD COLUMN require_all_answered TINYINT(1) NOT NULL DEFAULT 0`,
      );
      console.log("Column 'require_all_answered' added to rhs_exam_settings");
    } catch (err) {
      if (err.code !== "ER_DUP_FIELDNAME") console.log("Note: " + err.message);
    }

    // Migration: Add Token feature columns to rhs_exam_settings
    try {
      await connection.query(
        `ALTER TABLE rhs_exam_settings ADD COLUMN require_token TINYINT(1) NOT NULL DEFAULT 0`,
      );
      console.log("Column 'require_token' added to rhs_exam_settings");
    } catch (err) {
      if (err.code !== "ER_DUP_FIELDNAME") console.log("Note: " + err.message);
    }
    try {
      await connection.query(
        `ALTER TABLE rhs_exam_settings ADD COLUMN token_type ENUM('static', 'auto') NOT NULL DEFAULT 'static'`,
      );
      console.log("Column 'token_type' added to rhs_exam_settings");
    } catch (err) {
      if (err.code !== "ER_DUP_FIELDNAME") console.log("Note: " + err.message);
    }
    try {
      await connection.query(
        `ALTER TABLE rhs_exam_settings ADD COLUMN current_token VARCHAR(10) NULL DEFAULT NULL`,
      );
      console.log("Column 'current_token' added to rhs_exam_settings");
    } catch (err) {
      if (err.code !== "ER_DUP_FIELDNAME") console.log("Note: " + err.message);
    }

    // Migration: Add Geschool Secure Mode columns
    try {
      await connection.query(
        `ALTER TABLE rhs_exam_settings 
         ADD COLUMN require_geschool TINYINT(1) NOT NULL DEFAULT 0,
         ADD COLUMN geschool_exit_password VARCHAR(255) NULL DEFAULT NULL`,
      );
      console.log("Columns 'require_geschool' and 'geschool_exit_password' added to rhs_exam_settings");
    } catch (err) {
      if (err.code !== "ER_DUP_FIELDNAME") console.log("Note: " + err.message);
    }

    // Migration: Fitur Arsip (exam & kategori bisa diarsipkan)
    try {
      await connection.query(
        `ALTER TABLE rhs_exams ADD COLUMN is_archived TINYINT(1) NOT NULL DEFAULT 0`,
      );
      console.log("Column 'is_archived' added to rhs_exams");
    } catch (err) {
      if (err.code !== "ER_DUP_FIELDNAME") console.log("Note: " + err.message);
    }
    try {
      await connection.query(
        `ALTER TABLE rhs_exams ADD COLUMN archived_at DATETIME NULL DEFAULT NULL`,
      );
      console.log("Column 'archived_at' added to rhs_exams");
    } catch (err) {
      if (err.code !== "ER_DUP_FIELDNAME") console.log("Note: " + err.message);
    }
    try {
      await connection.query(
        `ALTER TABLE rhs_exam_categories ADD COLUMN is_archived TINYINT(1) NOT NULL DEFAULT 0`,
      );
      console.log("Column 'is_archived' added to rhs_exam_categories");
    } catch (err) {
      if (err.code !== "ER_DUP_FIELDNAME") console.log("Note: " + err.message);
    }

    // Migration: Tabel preferensi UI per user (mis. accordion kategori yang terbuka)
    try {
      await connection.query(
        `CREATE TABLE IF NOT EXISTS rhs_user_ui_prefs (
            user_id INT NOT NULL,
            pref_key VARCHAR(100) NOT NULL,
            pref_value TEXT NULL,
            updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
            PRIMARY KEY (user_id, pref_key),
            INDEX idx_user_prefs (user_id)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      );
      console.log("Table 'rhs_user_ui_prefs' ensured");
    } catch (err) {
      console.log("Note: " + err.message);
    }

    // Tabel Administrasi Ujian (Berita Acara + operator yang ditunjuk)
    try {
      await connection.query(`
        CREATE TABLE IF NOT EXISTS rhs_exam_minutes (
          id INT AUTO_INCREMENT PRIMARY KEY,
          exam_id INT NOT NULL,
          class_name VARCHAR(255) NULL DEFAULT NULL,
          room_name VARCHAR(255) NULL DEFAULT NULL,
          proctor_name VARCHAR(255) NULL DEFAULT NULL,
          exam_date VARCHAR(255) NULL DEFAULT NULL,
          exam_time VARCHAR(255) NULL DEFAULT NULL,
          subject_name VARCHAR(255) NULL DEFAULT NULL,
          session_name VARCHAR(255) NULL DEFAULT NULL,
          letter_number VARCHAR(255) NULL DEFAULT NULL,
          expected_count INT NOT NULL DEFAULT 0,
          present_count INT NOT NULL DEFAULT 0,
          absent_count INT NOT NULL DEFAULT 0,
          absent_details LONGTEXT NULL,
          incident_notes TEXT NULL,
          status ENUM('DRAFT', 'FINAL') NOT NULL DEFAULT 'DRAFT',
          submitted_by INT NULL DEFAULT NULL,
          finalized_at DATETIME NULL DEFAULT NULL,
          version INT NOT NULL DEFAULT 1,
          created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
          INDEX idx_minutes_exam (exam_id),
          INDEX idx_minutes_class (exam_id, class_name),
          INDEX idx_minutes_status (status),
          FOREIGN KEY (exam_id) REFERENCES rhs_exams(id) ON DELETE CASCADE,
          FOREIGN KEY (submitted_by) REFERENCES rhs_users(id) ON DELETE SET NULL
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
      `);
      await connection.query(`
        CREATE TABLE IF NOT EXISTS rhs_exam_minutes_operators (
          id INT AUTO_INCREMENT PRIMARY KEY,
          exam_id INT NOT NULL,
          user_id INT NOT NULL,
          assigned_by INT NULL DEFAULT NULL,
          created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          UNIQUE KEY uniq_minutes_operator (exam_id, user_id),
          INDEX idx_minutes_operator_user (user_id),
          FOREIGN KEY (exam_id) REFERENCES rhs_exams(id) ON DELETE CASCADE,
          FOREIGN KEY (user_id) REFERENCES rhs_users(id) ON DELETE CASCADE,
          FOREIGN KEY (assigned_by) REFERENCES rhs_users(id) ON DELETE SET NULL
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
      `);
      console.log("Tables 'rhs_exam_minutes' dan 'rhs_exam_minutes_operators' ensured");
    } catch (err) {
      console.log("Note: " + err.message);
    }

    } finally {
      if (connection) connection.release();
    }
    return { success: true };
  } catch (error) {
    console.error("Database setup failed:", error.message);
    throw new Error(`Database setup failed: ${error.message}`);
  } finally {
    if (serverConnection) {
      try {
        await serverConnection.end();
      } catch (e) {
        console.error("Error closing server connection:", e.message);
      }
    }
  }
}

// Function to reset the entire database
export async function resetDatabase() {
  let serverConnection;
  try {
    // 1. Connect to the server
    serverConnection = await mysql.createConnection({
      host: dbConfig.host,
      port: dbConfig.port,
      user: dbConfig.user,
      password: dbConfig.password,
      connectTimeout: dbConfig.connectTimeout,
    });

    // 2. Drop the database if it exists
    await serverConnection.query(
      `DROP DATABASE IF EXISTS \`${dbConfig.database}\``,
    );
    console.log(`Database ${dbConfig.database} dropped.`);

    // 3. Recreate the database
    await serverConnection.query(
      `CREATE DATABASE \`${dbConfig.database}\``,
    );
    console.log(`Database ${dbConfig.database} recreated.`);

    // Close server connection
    await serverConnection.end();

    // 4. Run the setup to create tables and default admin
    await setupDatabase();
    
    return { success: true };
  } catch (error) {
    console.error("Database reset failed:", error.message);
    if (serverConnection) await serverConnection.end();
    throw new Error(`Database reset failed: ${error.message}`);
  }
}
