import { query } from './db';

/**
 * Guru dianggap memiliki ujian jika salah satu kelas ujian juga kelas yang
 * diampu guru tersebut. Admin tidak memakai helper ini (selalu diizinkan).
 */
export async function teacherOwnsExam(teacherId, examId) {
  const id = Number.parseInt(examId, 10);
  if (!Number.isInteger(id) || id <= 0) return false;

  const rows = await query({
    query: `
      SELECT 1 FROM rhs_exams e
      WHERE e.id = ?
        AND EXISTS (
          SELECT 1 FROM rhs_exam_classes ec
          INNER JOIN rhs_teacher_classes tc ON ec.class_id = tc.class_id
          WHERE ec.exam_id = e.id AND tc.teacher_id = ?
        )
      LIMIT 1
    `,
    values: [id, teacherId],
  });

  return rows.length > 0;
}
