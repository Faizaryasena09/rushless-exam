import { query, ensureAdministrasiSchema } from './db';
import { teacherOwnsExam } from './exam-access';

/**
 * Daftar user id yang ditunjuk sebagai Operator Berita Acara pada satu ujian.
 */
export async function getExamMinutesOperatorIds(examId) {
  await ensureAdministrasiSchema();
  const rows = await query({
    query: 'SELECT user_id FROM rhs_exam_minutes_operators WHERE exam_id = ? ORDER BY user_id ASC',
    values: [examId],
  });
  return rows.map((row) => Number(row.user_id));
}

/**
 * Admin selalu boleh. Guru hanya boleh jika ia mengampu salah satu kelas ujian
 * (dianggap guru pembuat/pengelola) atau ditunjuk Admin sebagai operator.
 */
export async function canManageExamAdministration(user, examId) {
  if (!user) return false;
  if (user.roleName === 'admin') return true;
  if (user.roleName !== 'teacher') return false;

  const id = Number.parseInt(examId, 10);
  if (!Number.isInteger(id) || id <= 0) return false;

  await ensureAdministrasiSchema();

  const operatorRows = await query({
    query: 'SELECT 1 FROM rhs_exam_minutes_operators WHERE exam_id = ? AND user_id = ? LIMIT 1',
    values: [id, user.id],
  });
  if (operatorRows.length > 0) return true;

  return teacherOwnsExam(user.id, id);
}

export async function isExamMinutesOperator(examId, userId) {
  await ensureAdministrasiSchema();
  const rows = await query({
    query: 'SELECT 1 FROM rhs_exam_minutes_operators WHERE exam_id = ? AND user_id = ? LIMIT 1',
    values: [examId, userId],
  });
  return rows.length > 0;
}

export async function getExamAdministrationMeta(examId) {
  const rows = await query({
    query: `
      SELECT e.id, e.exam_name, e.timer_mode, e.duration_minutes,
             s.start_time, s.end_time,
             subj.name AS subject_name
      FROM rhs_exams e
      LEFT JOIN rhs_exam_settings s ON s.exam_id = e.id
      LEFT JOIN rhs_subjects subj ON subj.id = e.subject_id
      WHERE e.id = ?
      LIMIT 1
    `,
    values: [examId],
  });
  return rows[0] || null;
}

export async function getExamClasses(examId) {
  return query({
    query: `
      SELECT c.id, c.class_name
      FROM rhs_exam_classes ec
      INNER JOIN rhs_classes c ON c.id = ec.class_id
      WHERE ec.exam_id = ?
      ORDER BY c.class_name ASC
    `,
    values: [examId],
  });
}

/**
 * Peserta = siswa yang kelasnya terdaftar pada ujian. Status kehadiran
 * diturunkan dari ada/tidaknya attempt (sesi pengerjaan) pada ujian itu.
 */
export async function getExamParticipants(examId, classId = null, roomId = null) {
  const values = [examId, examId];
  let classFilter = '';
  let roomJoin = '';

  if (Number.isInteger(roomId) && roomId > 0) {
    roomJoin = ' INNER JOIN rhs_exam_room_members erm ON erm.user_id = u.id AND erm.room_id = ?';
    values.push(roomId);
  }
  if (classId) {
    classFilter = ' AND u.class_id = ?';
    values.push(classId);
  }

  const rows = await query({
    query: `
      SELECT
        u.id,
        u.username,
        u.name,
        u.class_id,
        c.class_name,
        a.first_start,
        a.last_end,
        a.attempt_count,
        a.completed_count
      FROM rhs_users u
      INNER JOIN rhs_exam_classes ec ON ec.class_id = u.class_id AND ec.exam_id = ?
      LEFT JOIN rhs_classes c ON c.id = u.class_id
      LEFT JOIN (
        SELECT user_id,
               MIN(start_time) AS first_start,
               MAX(end_time) AS last_end,
               COUNT(*) AS attempt_count,
               SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completed_count
        FROM rhs_exam_attempts
        WHERE exam_id = ?
        GROUP BY user_id
      ) a ON a.user_id = u.id${roomJoin}
      WHERE u.role = 'student'${classFilter}
      ORDER BY c.class_name ASC, COALESCE(u.name, u.username) ASC
    `,
    values,
  });

  return rows.map((row) => ({
    ...row,
    attemptCount: Number(row.attempt_count) || 0,
    completedCount: Number(row.completed_count) || 0,
    present: Number(row.attempt_count) > 0,
  }));
}
