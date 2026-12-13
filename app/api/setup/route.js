import { NextResponse } from 'next/server';
import { getIronSession } from 'iron-session';
import { cookies } from 'next/headers';
import { sessionOptions } from '@/app/lib/session';
import {
  query,
  setupDatabase,
  ensureArchiveSchema,
  ensureBankSchema,
  ensureLicenseSchema,
} from '@/app/lib/db';
import { validateUserSession } from '@/app/lib/auth';

async function getSession(request) {
  const cookieStore = await cookies();
  return await getIronSession(cookieStore, sessionOptions);
}

/**
 * Cek kolom lewat INFORMATION_SCHEMA, lalu tambahkan hanya jika belum ada.
 * Semua error per-kolom ditelan agar migrasi lama tidak menggagalkan setup.
 */
async function addColumnIfMissing(conn, tableName, columnName, columnDefinition) {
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
    console.log(`[setup] Lewati kolom ${tableName}.${columnName}: ${error.message}`);
    return false;
  }
}

async function createTableIfMissing(sql) {
  try {
    await query({ query: sql, values: [] });
    return true;
  } catch (error) {
    // Tabel yang belum bisa dibuat karena dependency lama tidak boleh
    // menggagalkan migrasi tabel/kolom lain atau menyentuh data eksisting.
    console.log(`[setup] Lewati CREATE TABLE: ${error.message}`);
    return false;
  }
}

/**
 * Zero data-loss schema sync:
 * - CREATE TABLE IF NOT EXISTS untuk tabel fitur yang belum ada.
 * - ADD COLUMN hanya jika kolom belum ada.
 * - Tidak ada INSERT IGNORE admin, DELETE, UPDATE, DROP, atau MODIFY.
 */
export async function syncSchemaSafely() {
  const messages = [];
  let addedColumns = 0;
  let createdTables = 0;

  const featureTables = [
    `CREATE TABLE IF NOT EXISTS rhs_subjects (
      id INT AUTO_INCREMENT PRIMARY KEY,
      name VARCHAR(255) NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS rhs_teacher_subjects (
      teacher_id INT NOT NULL,
      subject_id INT NOT NULL,
      PRIMARY KEY (teacher_id, subject_id),
      FOREIGN KEY (teacher_id) REFERENCES rhs_users(id) ON DELETE CASCADE,
      FOREIGN KEY (subject_id) REFERENCES rhs_subjects(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS rhs_exam_categories (
      id INT AUTO_INCREMENT PRIMARY KEY,
      name VARCHAR(255) NOT NULL,
      created_by INT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      is_hidden BOOLEAN NOT NULL DEFAULT FALSE,
      sort_order INT DEFAULT 0,
      is_admin_hidden BOOLEAN DEFAULT FALSE,
      is_archived TINYINT(1) NOT NULL DEFAULT 0,
      FOREIGN KEY (created_by) REFERENCES rhs_users(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS rhs_exam_logs (
      id INT AUTO_INCREMENT PRIMARY KEY,
      attempt_id INT NOT NULL,
      action_type VARCHAR(50) NOT NULL,
      description TEXT,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      fallback_id VARCHAR(100) NULL,
      FOREIGN KEY (attempt_id) REFERENCES rhs_exam_attempts(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS rhs_exam_classes (
      exam_id INT NOT NULL,
      class_id INT NOT NULL,
      PRIMARY KEY (exam_id, class_id),
      FOREIGN KEY (exam_id) REFERENCES rhs_exams(id) ON DELETE CASCADE,
      FOREIGN KEY (class_id) REFERENCES rhs_classes(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS rhs_question_bank_folders (
      id INT AUTO_INCREMENT PRIMARY KEY,
      name VARCHAR(255) NOT NULL,
      parent_id INT DEFAULT NULL,
      created_by INT NULL,
      sort_order INT DEFAULT 0,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      is_public_to_teachers TINYINT(1) NOT NULL DEFAULT 0,
      FOREIGN KEY (parent_id) REFERENCES rhs_question_bank_folders(id) ON DELETE CASCADE,
      FOREIGN KEY (created_by) REFERENCES rhs_users(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS rhs_question_bank (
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
    )`,
    `CREATE TABLE IF NOT EXISTS rhs_teacher_classes (
      teacher_id INT NOT NULL,
      class_id INT NOT NULL,
      PRIMARY KEY (teacher_id, class_id),
      FOREIGN KEY (teacher_id) REFERENCES rhs_users(id) ON DELETE CASCADE,
      FOREIGN KEY (class_id) REFERENCES rhs_classes(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS rhs_web_settings (
      setting_key VARCHAR(100) PRIMARY KEY,
      setting_value TEXT,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS rhs_settings (
      setting_key VARCHAR(255) PRIMARY KEY,
      setting_value VARCHAR(255) NOT NULL,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS rhs_license (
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
    )`,
    `CREATE TABLE IF NOT EXISTS rhs_launch_tokens (
      token VARCHAR(255) PRIMARY KEY,
      user_id INT NOT NULL,
      expires_at DATETIME NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES rhs_users(id) ON DELETE CASCADE
    )`,
  ];

  for (const sql of featureTables) {
    const created = await createTableIfMissing(sql);
    if (created) createdTables += 1;
  }

  // Tabel/kolom fitur arsip, bank soal hybrid, dan lisensi.
  await ensureArchiveSchema();
  await ensureBankSchema();
  await ensureLicenseSchema();

  const columns = [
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
    ['rhs_exam_questions', 'scoring_strategy', 'VARCHAR(50) NOT NULL DEFAULT \'standard\''],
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
  ];

  for (const [table, column, definition] of columns) {
    if (await addColumnIfMissing(query, table, column, definition)) {
      addedColumns += 1;
    }
  }

  messages.push(`Schema sync selesai. Tabel dibuat: ${createdTables}, kolom ditambahkan: ${addedColumns}.`);
  return messages;
}

// GET handler to perform database setup/migration.
export async function GET(request) {
  const session = await getSession(request);

  let isEmptyDatabase = false;
  try {
    const users = await query({ query: 'SELECT COUNT(*) AS count FROM rhs_users' });
    if (Number(users[0]?.count) === 0) isEmptyDatabase = true;
  } catch (err) {
    const code = err?.code;
    const errno = err?.errno;
    const message = String(err?.message || '');
    const tableMissing =
      code === 'ER_NO_SUCH_TABLE' ||
      errno === 1146 ||
      /Table ['"`]?[^'"`\s]*rhs_users['"`]? doesn't exist/i.test(message) ||
      /Unknown table ['"`]rhs_users/i.test(message);

    if (!tableMissing) {
      console.error('Setup database check failed:', code || errno || message);
      return NextResponse.json({
        message: 'Database tidak tersedia. Periksa koneksi database lalu coba lagi.'
      }, { status: 503 });
    }

    isEmptyDatabase = true;
  }

  const isAdmin = Boolean(
    session.user &&
    session.user.roleName === 'admin' &&
    await validateUserSession(session)
  );

  if (!isEmptyDatabase && !isAdmin) {
    return NextResponse.json({ message: 'Unauthorized: Admin role required.' }, { status: 401 });
  }

  const messages = [];

  if (isEmptyDatabase) {
    try {
      await setupDatabase();
      messages.push('Initial database setup completed.');
    } catch (error) {
      console.error('Initial setup failed:', error);
      return NextResponse.json({
        message: 'Initial database setup failed.',
        error: error.message
      }, { status: 500 });
    }
  }

  try {
    const syncMessages = await syncSchemaSafely();
    messages.push(...syncMessages);
  } catch (error) {
    console.error('Safe schema sync failed:', error);
    return NextResponse.json({
      message: 'Schema sync failed.',
      error: error.message
    }, { status: 500 });
  }

  return NextResponse.json({
    success: true,
    mode: isEmptyDatabase ? 'fresh-install' : 'schema-sync',
    messages,
  });
}
