/* global __ENV, __VU, __ITER */
// =============================================================================
// Rushless Exam — End-to-End Load & Stress Benchmark (Grafana k6)
// -----------------------------------------------------------------------------
// Skenario realistis 2 menit per siswa:
//   setup()    -> provisioning admin: kelas + siswa massal + ujian + 10 soal
//   default()  -> 1 VU = 1 siswa unik:
//                 login -> user-session -> GET exams -> GET settings
//                 -> start-attempt -> GET questions + GET temporary-answer
//                 -> loop 120 detik (sleep 3..6 dtk): heartbeat online,
//                    autosave temporary-answer, log navigasi, status/timer
//                 -> submit -> logout
//   teardown() -> auto-cleanup total (ujian, siswa, kelas, key Redis)
//
// Kontrak API mengikuti kode aplikasi saat ini:
//   POST   /api/login
//   POST   /api/logout
//   POST   /api/classes                          { className }
//   POST   /api/users/import                     [{ username, name, password, role, class_name }]
//   GET    /api/users?classId=...&search=...
//   DELETE /api/users                            { id } | { classId }
//   DELETE /api/classes                          { id }
//   POST   /api/exams                            { exam_name, description, allowed_classes }
//   POST   /api/exams/settings                   { examId, timerMode, ... }
//   POST   /api/exams/questions                  { examId, questionText, options, ... }
//   GET    /api/exams
//   GET    /api/user-session
//   GET    /api/exams/settings?exam_id=...
//   POST   /api/exams/start-attempt              { examId, token }
//   GET    /api/exams/questions?examId=...
//   GET    /api/exams/temporary-answer?exam_id=...
//   POST   /api/exams/temporary-answer           { examId, questionId, selectedOption }
//   POST   /api/online                           { examId }
//   POST   /api/exams/logs                       { attemptId, actionType, description }
//   GET    /api/exams/attempt-details?exam_id=...
//   POST   /api/exams/update-attempt             { attemptId, examId, lastQuestionIndex }
//   POST   /api/exams/submit                     { examId, attemptId, answers }
//   DELETE /api/exams?id=...
// =============================================================================

import http from 'k6/http';
import { check, sleep, fail } from 'k6';
import { Trend, Counter, Rate } from 'k6/metrics';

const DEFAULT_BASE_URL = 'https://benchrush.kodealab.web.id';
const BASE_URL = (__ENV.BASE_URL || __ENV.TARGET_URL || DEFAULT_BASE_URL).replace(/\/+$/, '');
const ADMIN_USER = __ENV.ADMIN_USER || 'admin';
const ADMIN_PASS = __ENV.ADMIN_PASS || 'admin';
const STUDENT_PASS = __ENV.STUDENT_PASS || 'BenchPass123!';
const TOTAL_STUDENTS = toInt(__ENV.TOTAL_STUDENTS, 1000);
const MAX_VUS = toInt(__ENV.MAX_VUS, 1000);
// Satu VU memakai satu akun unik. Jangan pernah melampaui jumlah siswa,
// kalau tidak beberapa VU akan berebut akun yang sama (single-session login).
const VU_TARGET = Math.min(MAX_VUS, TOTAL_STUDENTS);
const QUESTION_COUNT = 10;
// Durasi ujian per VU (detik). Default 2 menit sesuai skenario realistis.
const EXAM_DURATION_SECONDS = toInt(__ENV.EXAM_DURATION_SECONDS, 120);
const RUN_ID = __ENV.RUN_ID || String(Date.now());
const PREFIX = `BENCH_AUTO_${RUN_ID}`;
const CLASS_NAME = `${PREFIX}_CLASS`;
const EXAM_NAME = `${PREFIX}_EXAM`;
const IMPORT_CHUNK = toInt(__ENV.IMPORT_CHUNK, 100);
const SKIP_PRECLEAN = String(__ENV.SKIP_PRECLEAN || '0') === '1';

// Skala stage mengikuti MAX_VUS. Dengan MAX_VUS=1000 hasilnya:
// 200 -> 400 -> 700 -> 1000.
const SCALE = VU_TARGET / 1000;
const stageTarget = (base, isLast) => (isLast ? VU_TARGET : Math.max(1, Math.round(base * SCALE)));

export const options = {
  setupTimeout: '30m',
  teardownTimeout: '30m',
  scenarios: {
    exam_storm: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [
        { duration: '15s', target: stageTarget(300, false) },
        { duration: '20s', target: stageTarget(700, false) },
        { duration: '20s', target: stageTarget(1000, true) },
        { duration: '125s', target: VU_TARGET },
        { duration: '10s', target: 0 },
      ],
      gracefulRampDown: '20s',
      gracefulStop: '30s',
      tags: { scenario: 'exam_storm' },
    },
  },
  summaryTrendStats: ['avg', 'min', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
};

// ---------------------------------------------------------------------------
// Metrik kustom per langkah
// ---------------------------------------------------------------------------
const stepLogin = new Trend('step_login_ms', true);
const stepSession = new Trend('step_session_ms', true);
const stepList = new Trend('step_list_ms', true);
const stepSettings = new Trend('step_settings_ms', true);
const stepStart = new Trend('step_start_ms', true);
const stepQuestions = new Trend('step_questions_ms', true);
const stepTempLoad = new Trend('step_temp_load_ms', true);
const stepStatus = new Trend('step_status_ms', true);
const stepUpdateAttempt = new Trend('step_update_attempt_ms', true);
const stepAutosave = new Trend('step_autosave_ms', true);
const stepOnline = new Trend('step_online_ms', true);
const stepExamLog = new Trend('step_exam_log_ms', true);
const stepSubmit = new Trend('step_submit_ms', true);
const stepLogout = new Trend('step_logout_ms', true);

const flowSuccess = new Rate('benchmark_flow_success');
const flowsCompleted = new Counter('benchmark_flows_completed');
const failedFlows = new Counter('benchmark_flow_failed');
const successLogin = new Rate('success_login');
const successSession = new Rate('success_session');
const successList = new Rate('success_list');
const successSettings = new Rate('success_settings');
const successStart = new Rate('success_start');
const successQuestions = new Rate('success_questions');
const successTempLoad = new Rate('success_temp_load');
const successOnline = new Rate('success_online');
const successAutosave = new Rate('success_autosave');
const successExamLog = new Rate('success_exam_log');
const successStatus = new Rate('success_status');
const successUpdateAttempt = new Rate('success_update_attempt');
const successSubmit = new Rate('success_submit');
const successLogout = new Rate('success_logout');

// ---------------------------------------------------------------------------
// Util
// ---------------------------------------------------------------------------
function toInt(value, fallback) {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function snippet(value, max) {
  const text = String(value === undefined || value === null ? '' : value);
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function cookiesToHeader(cookies) {
  const parts = [];
  if (!cookies) return '';
  for (const name in cookies) {
    const list = cookies[name];
    if (list && list.length > 0) parts.push(`${name}=${list[0].value}`);
  }
  return parts.join('; ');
}

function jsonParams(jar, step, timeout) {
  const params = {
    headers: {
      'Content-Type': 'application/json',
      // Sinkron dengan target HTTPS; cookie jar k6 mengikuti domain BASE_URL.
      Origin: BASE_URL,
      Referer: `${BASE_URL}/`,
    },
    tags: { step: step || 'unknown' },
  };
  if (jar) params.jar = jar;
  if (timeout) params.timeout = timeout;
  return params;
}

function parseJsonBody(res) {
  try {
    return res.json();
  } catch {
    return null;
  }
}

function isTransientStatus(status) {
  return !status || status === 0 || status === 429 || status >= 500;
}

/**
 * Retry dengan exponential backoff + jitter untuk error sementara.
 * Tujuannya mencegah VU membuat badai reconnect saat server sesaat sibuk.
 */
function callWithRetry(fn, attempts = 2) {
  let res = null;
  for (let i = 0; i < attempts; i++) {
    try {
      res = fn();
    } catch {
      res = null;
    }
    if (res && !isTransientStatus(res.status)) return res;
    if (i < attempts - 1) {
      const backoff = Math.min(8, 2 ** i) + Math.random() * 2;
      sleep(backoff);
    }
  }
  return res;
}

// ---------------------------------------------------------------------------
// FASE 1 — setup(): auto-provisioning admin
// ---------------------------------------------------------------------------
export function setup() {
  if (!ADMIN_USER || !ADMIN_PASS) {
    fail('ADMIN_USER dan ADMIN_PASS wajib diisi (env atau .env.local).');
  }

  console.log(`[setup] Target          : ${BASE_URL}`);
  console.log(`[setup] Run ID          : ${RUN_ID}`);
  console.log(`[setup] Siswa           : ${TOTAL_STUDENTS}`);
  console.log(`[setup] Puncak VUs      : ${VU_TARGET}${VU_TARGET !== MAX_VUS ? ` (dibatasi jumlah siswa)` : ''}`);

  const adminJar = http.cookieJar();

  // 1. Login admin
  const loginRes = http.post(
    `${BASE_URL}/api/login`,
    JSON.stringify({ username: ADMIN_USER, password: ADMIN_PASS }),
    jsonParams(adminJar, 'setup_login', '60s'),
  );
  if (loginRes.status !== 200) {
    if (loginRes.status === 409) {
      fail(
        `Login admin gagal (HTTP 409): sesi admin "${ADMIN_USER}" masih aktif di browser/perangkat lain. ` +
          'Logout sesi admin tersebut, atau jalankan benchmark dengan akun admin khusus, misalnya: ' +
          '$env:ADMIN_USER="bench_admin"; $env:ADMIN_PASS="password"; npm run benchmark',
      );
    }
    fail(`Login admin gagal (HTTP ${loginRes.status}): ${snippet(loginRes.body, 500)}`);
  }
  const adminCookie = cookiesToHeader(loginRes.cookies);
  if (!adminCookie) {
    fail('Login admin berhasil tetapi cookie sesi tidak ditemukan.');
  }
  console.log('[setup] Login admin     : OK');

  // 2. Bersihkan sisa benchmark lama (opsional, aman: hanya prefix BENCH_AUTO_)
  if (!SKIP_PRECLEAN) {
    cleanupStaleBenchmarks(adminJar);
  }

  // 3. Buat kelas benchmark
  const classRes = http.post(
    `${BASE_URL}/api/classes`,
    JSON.stringify({ className: CLASS_NAME }),
    jsonParams(adminJar, 'setup_class', '60s'),
  );
  if (classRes.status !== 201) {
    fail(`Gagal membuat kelas (HTTP ${classRes.status}): ${snippet(classRes.body, 500)}`);
  }
  const classId = parseJsonBody(classRes)?.id;
  if (!classId) fail('Respons pembuatan kelas tidak berisi id.');
  console.log(`[setup] Kelas dibuat    : #${classId} (${CLASS_NAME})`);

  // 4. Buat siswa massal lewat bulk import (per chunk, agar tidak timeout)
  importStudentsInChunks(adminJar, CLASS_NAME);

  // 5. Ambil daftar siswa aktual dari kelas
  const usersRes = http.get(
    `${BASE_URL}/api/users?classId=${classId}`,
    { jar: adminJar, tags: { step: 'setup_users' }, timeout: '3m' },
  );
  const users = parseJsonBody(usersRes);
  if (usersRes.status !== 200 || !Array.isArray(users)) {
    fail(`Gagal mengambil user kelas (HTTP ${usersRes.status}): ${snippet(usersRes.body, 500)}`);
  }
  const students = users
    .filter((u) => u && u.role === 'student')
    .map((u) => ({ id: u.id, username: u.username, password: STUDENT_PASS }))
    .sort((a, b) => a.id - b.id);

  if (students.length < TOTAL_STUDENTS) {
    fail(
      `Hanya ${students.length}/${TOTAL_STUDENTS} siswa yang tersedia. ` +
        'Kemungkinan kuota lisensi pengguna penuh atau username benchmark sudah dipakai. ' +
        'Periksa kuota lisensi lalu jalankan ulang (sisa data akan dibersihkan otomatis).',
    );
  }
  console.log(`[setup] Siswa siap      : ${students.length}`);

  // 6. Buat ujian
  const examRes = http.post(
    `${BASE_URL}/api/exams`,
    JSON.stringify({
      exam_name: EXAM_NAME,
      description: `Auto benchmark ${RUN_ID}`,
      require_safe_browser: false,
      require_seb: false,
      allowed_classes: [classId],
      allow_calculator: false,
      allow_scratchpad: false,
    }),
    jsonParams(adminJar, 'setup_exam', '2m'),
  );
  if (examRes.status !== 201) {
    fail(`Gagal membuat ujian (HTTP ${examRes.status}): ${snippet(examRes.body, 500)}`);
  }
  const examId = parseJsonBody(examRes)?.examId;
  if (!examId) fail('Respons pembuatan ujian tidak berisi examId.');
  console.log(`[setup] Ujian dibuat    : #${examId}`);

  // 7. Atur setting ujian: async, 30 menit, tanpa token/safe browser,
  //    maxAttempts=0 (unlimited) agar sisa attempt dari run sebelumnya tidak
  //    memblokir alur; setiap VU tetap hanya menjalankan satu alur.
  const settingsRes = http.post(
    `${BASE_URL}/api/exams/settings`,
    JSON.stringify({
      examId,
      timerMode: 'async',
      durationMinutes: 30,
      minTimeMinutes: 0,
      maxAttempts: 0,
      scoringMode: 'raw',
      totalTargetScore: 100,
      autoDistribute: false,
      shuffleQuestions: false,
      shuffleAnswers: false,
      requireSafeBrowser: false,
      requireSeb: false,
      requireGeschool: false,
      showInstructions: false,
      showResult: true,
      showAnalysis: false,
      requireAllAnswered: false,
      requireToken: false,
      tokenType: 'static',
      currentToken: '',
      violationAction: 'abaikan',
      allowedClasses: [classId],
      allowCalculator: false,
      allowScratchpad: false,
    }),
    jsonParams(adminJar, 'setup_settings', '2m'),
  );
  if (settingsRes.status !== 200) {
    fail(`Gagal menyimpan setting ujian (HTTP ${settingsRes.status}): ${snippet(settingsRes.body, 500)}`);
  }
  console.log('[setup] Setting ujian   : async / 30 menit / tanpa token');

  // 8. Tambah 10 soal pilihan ganda
  const questionIds = [];
  for (let i = 1; i <= QUESTION_COUNT; i++) {
    const questionRes = http.post(
      `${BASE_URL}/api/exams/questions`,
      JSON.stringify({
        examId,
        questionText: `Benchmark Q${i}: ${PREFIX}`,
        options: {
          A: `Pilihan A soal ${i}`,
          B: `Pilihan B soal ${i}`,
          C: `Pilihan C soal ${i}`,
          D: `Pilihan D soal ${i}`,
        },
        correctOption: 'A',
        questionType: 'multiple_choice',
        points: 1,
        scoringStrategy: 'standard',
      }),
      jsonParams(adminJar, 'setup_question', '2m'),
    );
    const body = parseJsonBody(questionRes);
    if (questionRes.status !== 201 || !body?.id) {
      fail(`Gagal menambah soal #${i} (HTTP ${questionRes.status}): ${snippet(questionRes.body, 500)}`);
    }
    questionIds.push(body.id);
  }
  console.log(`[setup] Soal ditambah   : ${questionIds.length}`);

  console.log('[setup] Provisioning selesai. Memulai beban ujian...');

  return {
    baseUrl: BASE_URL,
    runId: RUN_ID,
    prefix: PREFIX,
    adminCookie,
    classId,
    examId,
    questionIds,
    students,
  };
}

function cleanupStaleBenchmarks(adminJar) {
  console.log('[setup] Memeriksa sisa benchmark lama...');

  // Hapus ujian lama lebih dulu (attempt & jawaban ikut terhapus via cascade).
  const examsRes = http.get(`${BASE_URL}/api/exams`, {
    jar: adminJar,
    tags: { step: 'setup_preclean' },
    timeout: '2m',
  });
  const examsBody = parseJsonBody(examsRes);
  const examList = examsBody && Array.isArray(examsBody.exams) ? examsBody.exams : [];
  let deletedExams = 0;
  for (const exam of examList) {
    if (String(exam.exam_name || '').startsWith('BENCH_AUTO_')) {
      const delRes = http.del(`${BASE_URL}/api/exams?id=${exam.id}`, null, {
        jar: adminJar,
        tags: { step: 'setup_preclean' },
        timeout: '15m',
      });
      if (delRes.status >= 200 && delRes.status < 300) deletedExams++;
    }
  }
  if (deletedExams > 0) console.log(`[setup] Sisa ujian lama  : ${deletedExams} dihapus`);

  // Hapus user & kelas lama.
  const classesRes = http.get(`${BASE_URL}/api/classes`, {
    jar: adminJar,
    tags: { step: 'setup_preclean' },
    timeout: '2m',
  });
  const classList = parseJsonBody(classesRes);
  let deletedClasses = 0;
  if (Array.isArray(classList)) {
    for (const cls of classList) {
      if (!String(cls.class_name || '').startsWith('BENCH_AUTO_')) continue;
      http.del(`${BASE_URL}/api/users`, JSON.stringify({ classId: cls.id }), jsonParams(adminJar, 'setup_preclean', '10m'));
      const delClass = http.del(`${BASE_URL}/api/classes`, JSON.stringify({ id: cls.id }), jsonParams(adminJar, 'setup_preclean', '2m'));
      if (delClass.status >= 200 && delClass.status < 300) deletedClasses++;
    }
  }
  if (deletedClasses > 0) console.log(`[setup] Sisa kelas lama  : ${deletedClasses} dihapus`);
}

function importStudentsInChunks(adminJar, className) {
  const totalChunks = Math.ceil(TOTAL_STUDENTS / IMPORT_CHUNK);
  console.log(`[setup] Import siswa    : ${TOTAL_STUDENTS} akun dalam ${totalChunks} chunk`);

  for (let chunk = 0; chunk < totalChunks; chunk++) {
    const start = chunk * IMPORT_CHUNK + 1;
    const end = Math.min(TOTAL_STUDENTS, (chunk + 1) * IMPORT_CHUNK);
    const rows = [];
    for (let i = start; i <= end; i++) {
      rows.push({
        username: `bench_siswa_${i}`,
        name: `Bench Siswa ${i}`,
        password: STUDENT_PASS,
        role: 'student',
        class_name: className,
      });
    }

    const res = http.post(
      `${BASE_URL}/api/users/import`,
      JSON.stringify(rows),
      jsonParams(adminJar, 'setup_import', '10m'),
    );
    const body = parseJsonBody(res);

    if (res.status === 403) {
      fail(
        `Import siswa ditolak (lisensi/kuota pengguna): ${snippet(res.body, 800)}. ` +
          'Aktifkan lisensi valid atau kurangi TOTAL_STUDENTS.',
      );
    }
    if (res.status !== 200) {
      fail(`Import siswa gagal (HTTP ${res.status}): ${snippet(res.body, 800)}`);
    }
    if (body && body.successCount === 0 && body.failedCount > 0) {
      fail(
        `Import siswa tidak membuat satu pun akun. Contoh error: ` +
          `${snippet(JSON.stringify(body.errors || []), 800)}`,
      );
    }
    console.log(`[setup] Import siswa    : ${end}/${TOTAL_STUDENTS} selesai (sukses ${body?.successCount ?? '?'})`);
  }
}

// ---------------------------------------------------------------------------
// FASE 2 — default(): satu VU = satu siswa unik, alur ujian penuh
// ---------------------------------------------------------------------------
export default function examStormFlow(data) {
  // Satu VU = satu siswa unik. K6 memakai ulang VU yang sama untuk iterasi
  // berikutnya; tanpa guard ini 1.000 VU akan mengulang alur 28.000+ kali dan
  // menghabiskan port TCP Windows. Iterasi pertama saja yang menjalankan ujian.
  if (__ITER > 0) {
    sleep(1);
    return;
  }

  if (!data || !Array.isArray(data.students) || data.students.length === 0) {
    fail('Data setup tidak valid: daftar siswa kosong.');
  }

  const base = data.baseUrl || BASE_URL;
  const student = data.students[(__VU - 1) % data.students.length];
  const jar = http.cookieJar();
  const success = runStudentFlow(base, data, student, jar);
  flowSuccess.add(success);
  if (success) {
    flowsCompleted.add(1);
  } else {
    failedFlows.add(1);
  }

  // Jeda singkat setelah logout agar koneksi sisa menutup bersih sebelum
  // teardown() login sebagai admin untuk cleanup.
  sleep(3);
}

function runStudentFlow(base, data, student, jar) {
  const examId = Number(data.examId);

  // 1. LOGIN (retry singkat bila sesi lama belum sepenuhnya terhapus)
  const loginStart = Date.now();
  let loginRes = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    loginRes = http.post(
      `${base}/api/login`,
      JSON.stringify({ username: student.username, password: student.password }),
      jsonParams(jar, 'login', '30s'),
    );
    if (loginRes.status === 200) break;
    if (loginRes.status === 409 && attempt < 2) {
      sleep((2 ** attempt) + Math.random() * 2);
      continue;
    }
    break;
  }
  stepLogin.add(Date.now() - loginStart);
  successLogin.add(loginRes && loginRes.status === 200);
  if (!check(loginRes, { 'login: HTTP 200': (r) => r.status === 200 })) {
    return false;
  }

  // 2. CEK SESI AKTIF (dipakai DashboardLayout / halaman ujian)
  const sessionStart = Date.now();
  const sessionRes = callWithRetry(() => http.get(`${base}/api/user-session`, {
    jar,
    tags: { step: 'user_session' },
    timeout: '30s',
  }));
  stepSession.add(Date.now() - sessionStart);
  successSession.add(sessionRes && sessionRes.status === 200);
  check(sessionRes, { 'user session: HTTP 200': (r) => r.status === 200 });

  // 3. DAFTAR UJIAN
  const listStart = Date.now();
  const listRes = callWithRetry(() => http.get(`${base}/api/exams`, { jar, tags: { step: 'list_exams' }, timeout: '30s' }));
  stepList.add(Date.now() - listStart);
  successList.add(listRes && listRes.status === 200);
  const listBody = parseJsonBody(listRes);
  if (!check(listRes, { 'list exams: HTTP 200': (r) => r.status === 200 }) || !listBody || !Array.isArray(listBody.exams)) {
    return false;
  }

  // 4. LOAD KONFIGURASI UJIAN (halaman ujian memanggil settings sebelum mulai)
  const settingsStart = Date.now();
  const settingsRes = callWithRetry(() => http.get(`${base}/api/exams/settings?exam_id=${examId}`, {
    jar,
    tags: { step: 'exam_settings' },
    timeout: '30s',
  }));
  stepSettings.add(Date.now() - settingsStart);
  successSettings.add(settingsRes && settingsRes.status === 200);
  check(settingsRes, { 'exam settings: HTTP 200': (r) => r.status === 200 });

  // 5. MULAI UJIAN
  const startStart = Date.now();
  const startRes = callWithRetry(() => http.post(
    `${base}/api/exams/start-attempt`,
    JSON.stringify({ examId, token: '' }),
    jsonParams(jar, 'start_attempt', '30s'),
  ));
  stepStart.add(Date.now() - startStart);
  successStart.add(startRes && (startRes.status === 200 || startRes.status === 201));
  const startBody = parseJsonBody(startRes);
  const attemptId = startBody && startBody.attempt ? startBody.attempt.id : null;
  if (!check(startRes, { 'start attempt: 200/201': (r) => r.status === 200 || r.status === 201 }) || !attemptId) {
    return false;
  }

  // 6. AMBIL DAFTAR SOAL + JAWABAN SEMENTARA (load awal ruang ujian)
  const qStart = Date.now();
  const qRes = callWithRetry(() => http.get(`${base}/api/exams/questions?examId=${examId}`, {
    jar,
    tags: { step: 'questions' },
    timeout: '30s',
  }));
  stepQuestions.add(Date.now() - qStart);
  successQuestions.add(qRes && qRes.status === 200);
  const qBody = parseJsonBody(qRes);
  const questions = Array.isArray(qBody) && qBody.length > 0
    ? qBody
    : (data.questionIds || []).map((id) => ({ id }));

  const tempStart = Date.now();
  const tempRes = callWithRetry(() => http.get(`${base}/api/exams/temporary-answer?exam_id=${examId}`, {
    jar,
    tags: { step: 'temporary_load' },
    timeout: '30s',
  }));
  stepTempLoad.add(Date.now() - tempStart);
  successTempLoad.add(tempRes && tempRes.status === 200);
  check(tempRes, { 'temporary answer load: HTTP 200': (r) => r.status === 200 });

  // 7. SIMULASI UJIAN 2 MENIT (sampai submit)
  // Loop ini meniru siswa sungguhan: jawab soal, autosave, heartbeat online,
  // dan log navigasi dengan jeda 3..6 detik sampai durasi ujian habis.
  const answers = {};
  const totalQuestions = Math.min(QUESTION_COUNT, questions.length);
  if (totalQuestions === 0) {
    http.post(`${base}/api/logout`, null, { jar, tags: { step: 'logout' }, timeout: '30s' });
    return false;
  }
  const examEndsAt = Date.now() + (EXAM_DURATION_SECONDS * 1000);
  let questionIndex = 0;
  let navIndex = 0;

  while (Date.now() < examEndsAt) {
    const question = questions[questionIndex % totalQuestions];
    questionIndex += 1;
    const optionKey = Array.isArray(question.options) && question.options.length > 0
      ? question.options[Math.floor(Math.random() * question.options.length)].originalKey
      : 'A';

    // Autosave jawaban (buffered di Redis)
    const saveStart = Date.now();
    const saveRes = http.post(
      `${base}/api/exams/temporary-answer`,
      JSON.stringify({ examId, questionId: question.id, selectedOption: optionKey }),
      jsonParams(jar, 'temporary_answer', '30s'),
    );
    stepAutosave.add(Date.now() - saveStart);
    successAutosave.add(saveRes && saveRes.status === 200);
    check(saveRes, { 'temporary answer: HTTP 200': (r) => r.status === 200 });
    answers[question.id] = optionKey;

    // Heartbeat online (Redis SETEX, tanpa query DB)
    const onlineStart = Date.now();
    const onlineRes = http.post(
      `${base}/api/online`,
      JSON.stringify({ examId }),
      jsonParams(jar, 'online', '30s'),
    );
    stepOnline.add(Date.now() - onlineStart);
    successOnline.add(onlineRes && onlineRes.status === 200);
    check(onlineRes, { 'online heartbeat: HTTP 200': (r) => r.status === 200 });

    // Status/timer ujian (endpoint yang dipakai polling klien real).
    const statusStart = Date.now();
    const statusRes = http.get(`${base}/api/exams/attempt-details?exam_id=${examId}`, {
      jar,
      tags: { step: 'attempt_status' },
      timeout: '30s',
    });
    stepStatus.add(Date.now() - statusStart);
    successStatus.add(statusRes && statusRes.status === 200);
    check(statusRes, { 'attempt status: HTTP 200': (r) => r.status === 200 });

    // Simpan posisi soal (dipanggil klien saat berpindah soal).
    const updateStart = Date.now();
    const updateRes = http.post(
      `${base}/api/exams/update-attempt`,
      JSON.stringify({ attemptId, examId, lastQuestionIndex: questionIndex }),
      jsonParams(jar, 'update_attempt', '30s'),
    );
    stepUpdateAttempt.add(Date.now() - updateStart);
    successUpdateAttempt.add(updateRes && updateRes.status === 200);
    check(updateRes, { 'update attempt: HTTP 200': (r) => r.status === 200 });

    // Log navigasi ujian (buffered Redis List)
    navIndex += 1;
    const logStart = Date.now();
    const logRes = http.post(
      `${base}/api/exams/logs`,
      JSON.stringify({
        attemptId,
        actionType: 'NAVIGATE',
        description: `Pindah soal ke #${question.id} (iterasi ${navIndex})`,
      }),
      jsonParams(jar, 'exam_log', '30s'),
    );
    stepExamLog.add(Date.now() - logStart);
    successExamLog.add(logRes && logRes.status === 200);
    check(logRes, { 'exam log: HTTP 200': (r) => r.status === 200 });

    // Jeda realistis 3–6 detik antar aktivitas.
    sleep(3 + Math.random() * 3);
  }

  // 8. SUBMIT
  const submitStart = Date.now();
  const submitRes = callWithRetry(() => http.post(
    `${base}/api/exams/submit`,
    JSON.stringify({ examId, attemptId, answers }),
    jsonParams(jar, 'submit', '45s'),
  ), 2);
  stepSubmit.add(Date.now() - submitStart);
  successSubmit.add(submitRes && submitRes.status === 200);
  const submitOk = check(submitRes, { 'submit: HTTP 200': (r) => r.status === 200 });
  if (!submitOk) {
    // Tetap logout agar sesi tidak menggantung.
    http.post(`${base}/api/logout`, null, { jar, tags: { step: 'logout' }, timeout: '30s' });
    return false;
  }

  // 9. LOGOUT
  const logoutStart = Date.now();
  const logoutRes = http.post(`${base}/api/logout`, null, {
    jar,
    tags: { step: 'logout' },
    timeout: '30s',
  });
  stepLogout.add(Date.now() - logoutStart);
  successLogout.add(logoutRes && logoutRes.status === 200);
  check(logoutRes, { 'logout: HTTP 200': (r) => r.status === 200 });

  return true;
}

// ---------------------------------------------------------------------------
// FASE 3 — teardown(): auto-cleanup total + verifikasi 0 user benchmark
// ---------------------------------------------------------------------------
export function teardown(data) {
  if (!data || !data.classId) {
    console.warn('[teardown] Data setup tidak tersedia; cleanup dilewati.');
    return;
  }

  const base = data.baseUrl || BASE_URL;
  console.log('[teardown] Memulai cleanup total...');

  // 1. Login ulang admin dengan sesi segar.
  //    Logout sesi lama dulu agar tidak terkena aturan single-session.
  let adminCookie = data.adminCookie || '';
  if (adminCookie) {
    http.post(`${base}/api/logout`, null, {
      headers: { Cookie: adminCookie },
      tags: { step: 'teardown_logout' },
      timeout: '30s',
    });
  }

  const adminJar = http.cookieJar();
  const loginRes = http.post(
    `${base}/api/login`,
    JSON.stringify({ username: ADMIN_USER, password: ADMIN_PASS }),
    jsonParams(adminJar, 'teardown_login', '60s'),
  );

  const useFreshJar = loginRes.status === 200;
  if (useFreshJar) {
    const freshCookie = cookiesToHeader(loginRes.cookies);
    if (freshCookie) adminCookie = freshCookie;
    console.log('[teardown] Login admin segar: OK');
  } else if (adminCookie) {
    console.warn(
      `[teardown] Login ulang gagal (HTTP ${loginRes.status}); memakai cookie admin dari setup.`,
    );
  } else {
    fail(`Cleanup tidak bisa login admin (HTTP ${loginRes.status}): ${snippet(loginRes.body, 500)}`);
  }

  const auth = { tags: { step: 'teardown_cleanup' }, timeout: '15m' };
  if (useFreshJar) {
    auth.jar = adminJar;
  } else {
    auth.headers = { Cookie: adminCookie };
  }
  const authJson = { ...auth, headers: { ...(auth.headers || {}), 'Content-Type': 'application/json' } };

  // 2. Hapus ujian benchmark (attempt + jawaban ikut terhapus via cascade)
  if (data.examId) {
    const delExam = http.del(`${base}/api/exams?id=${data.examId}`, null, auth);
    if (delExam.status >= 200 && delExam.status < 300) {
      console.log(`[teardown] Ujian #${data.examId} dihapus.`);
    } else {
      console.warn(`[teardown] Gagal hapus ujian (HTTP ${delExam.status}): ${snippet(delExam.body, 300)}`);
    }
  }

  // 3. Hapus seluruh siswa benchmark di kelas ini
  const delUsers = http.del(
    `${base}/api/users`,
    JSON.stringify({ classId: data.classId }),
    authJson,
  );
  if (delUsers.status >= 200 && delUsers.status < 300) {
    const body = parseJsonBody(delUsers);
    console.log(`[teardown] Siswa dihapus: ${body?.deletedCount ?? '?'} (kelas #${data.classId}).`);
  } else {
    console.warn(`[teardown] Gagal hapus siswa (HTTP ${delUsers.status}): ${snippet(delUsers.body, 300)}`);
  }

  // 4. Hapus kelas benchmark
  const delClass = http.del(
    `${base}/api/classes`,
    JSON.stringify({ id: data.classId }),
    authJson,
  );
  if (delClass.status >= 200 && delClass.status < 300) {
    console.log(`[teardown] Kelas #${data.classId} dihapus.`);
  } else {
    console.warn(`[teardown] Gagal hapus kelas (HTTP ${delClass.status}): ${snippet(delClass.body, 300)}`);
  }

  // 5. Verifikasi akhir: 0 user benchmark tersisa
  let remaining = fetchRemainingBenchUsers(base, auth);
  if (remaining.length > 0) {
    console.warn(`[teardown] Masih ada ${remaining.length} user benchmark; mencoba hapus per akun...`);
    for (const user of remaining) {
      http.del(`${base}/api/users`, JSON.stringify({ id: user.id }), authJson);
    }
    remaining = fetchRemainingBenchUsers(base, auth);
  }

  if (remaining.length === 0) {
    console.log('[teardown] VERIFIKASI BERSIH: 0 user benchmark tersisa di database. ✅');
  } else {
    console.error(`[teardown] PERINGATAN: ${remaining.length} user benchmark masih tersisa.`);
    console.error(`[teardown] Contoh: ${remaining.slice(0, 5).map((u) => u.username).join(', ')}`);
  }
}

function fetchRemainingBenchUsers(base, auth) {
  const res = http.get(`${base}/api/users?search=bench_siswa_`, {
    ...auth,
    tags: { step: 'teardown_verify' },
    timeout: '3m',
  });
  const body = parseJsonBody(res);
  if (res.status !== 200 || !Array.isArray(body)) return [];
  return body.filter((u) => String(u.username || '').startsWith('bench_siswa_'));
}

// ---------------------------------------------------------------------------
// Ringkasan kustom: tulis JSON untuk runner + cetak teks ringkas
// ---------------------------------------------------------------------------
export function handleSummary(data) {
  const metrics = data.metrics || {};
  const value = (name, stat) => {
    const m = metrics[name];
    return m && m.values ? m.values[stat] : undefined;
  };
  const num = (v, fallback) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);

  const totalRequests = num(value('http_reqs', 'count'), 0);
  const rps = num(value('http_reqs', 'rate'), 0);
  const p95 = num(value('http_req_duration', 'p(95)'), 0);
  const failedRate = num(value('http_req_failed', 'rate'), 0);
  const iterations = num(value('iterations', 'count'), 0);
  const iterRate = num(value('iterations', 'rate'), 0);
  const iterAvgMs = num(value('iteration_duration', 'avg'), 0);
  const capacity = iterRate > 0 && iterAvgMs > 0
    ? iterRate * (iterAvgMs / 1000)
    : (iterations > 0 && totalRequests > 0 ? (rps / (totalRequests / iterations)) * (iterAvgMs / 1000) : 0);

  const fmt = (v) => (typeof v === 'number' && Number.isFinite(v) ? v.toFixed(0) : 'n/a');
  const pct = (name) => {
    const v = value(name, 'rate');
    return typeof v === 'number' && Number.isFinite(v) ? `${(v * 100).toFixed(2)}%` : 'n/a';
  };
  const lines = [
    '',
    '============================================================',
    ' RUSHLESS EXAM — BENCHMARK SUMMARY (k6)',
    '============================================================',
    ` Total request        : ${totalRequests}`,
    ` Throughput           : ${rps.toFixed(2)} req/s`,
    ` P95 response time    : ${fmt(p95)} ms`,
    ` Failed request rate  : ${(failedRate * 100).toFixed(2)}%`,
    ` Iterasi selesai      : ${iterations}`,
    ` Rata-rata durasi flow: ${fmt(iterAvgMs)} ms`,
    ` Estimasi kapasitas   : ~${Math.round(capacity)} user serentak`,
    '------------------------------------------------------------',
    ' P95 per langkah (ms)',
    `   login      : ${fmt(value('step_login_ms', 'p(95)'))}`,
    `   session    : ${fmt(value('step_session_ms', 'p(95)'))}`,
    `   list exams : ${fmt(value('step_list_ms', 'p(95)'))}`,
    `   settings   : ${fmt(value('step_settings_ms', 'p(95)'))}`,
    `   start      : ${fmt(value('step_start_ms', 'p(95)'))}`,
    `   questions  : ${fmt(value('step_questions_ms', 'p(95)'))}`,
    `   temp load  : ${fmt(value('step_temp_load_ms', 'p(95)'))}`,
    `   status     : ${fmt(value('step_status_ms', 'p(95)'))}`,
    `   update att.: ${fmt(value('step_update_attempt_ms', 'p(95)'))}`,
    `   autosave   : ${fmt(value('step_autosave_ms', 'p(95)'))}`,
    `   online     : ${fmt(value('step_online_ms', 'p(95)'))}`,
    `   exam log   : ${fmt(value('step_exam_log_ms', 'p(95)'))}`,
    `   submit     : ${fmt(value('step_submit_ms', 'p(95)'))}`,
    `   logout     : ${fmt(value('step_logout_ms', 'p(95)'))}`,
    '------------------------------------------------------------',
    ' Keberhasilan per endpoint',
    `   login      : ${pct('success_login')}`,
    `   session    : ${pct('success_session')}`,
    `   list exams : ${pct('success_list')}`,
    `   settings   : ${pct('success_settings')}`,
    `   start      : ${pct('success_start')}`,
    `   questions  : ${pct('success_questions')}`,
    `   temp load  : ${pct('success_temp_load')}`,
    `   online     : ${pct('success_online')}`,
    `   autosave   : ${pct('success_autosave')}`,
    `   exam log   : ${pct('success_exam_log')}`,
    `   status     : ${pct('success_status')}`,
    `   update att.: ${pct('success_update_attempt')}`,
    `   submit     : ${pct('success_submit')}`,
    `   logout     : ${pct('success_logout')}`,
    '============================================================',
    '',
  ];

  return {
    'tests/benchmark-summary.json': JSON.stringify(data, null, 2),
    stdout: lines.join('\n'),
  };
}
