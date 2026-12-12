import { NextResponse } from 'next/server';
import { getIronSession } from 'iron-session';
import { cookies } from 'next/headers';
import { sessionOptions } from '@/app/lib/session';
import { query, transaction, ensureBankSchema } from '@/app/lib/db';
import { validateUserSession } from '@/app/lib/auth';
import { getFolderAccess } from '@/app/lib/bank-access';
import { teacherOwnsExam } from '@/app/lib/exam-access';
import { invalidateExamCache, recalculateExamScores, distributeExamPoints } from '@/app/lib/exams';
import { logFromRequest } from '@/app/lib/logger';
import { assertActiveLicense } from '@/app/lib/license-guard';

async function getSession(request) {
  const cookieStore = await cookies();
  return await getIronSession(cookieStore, sessionOptions);
}

export async function POST(request) {
  const session = await getSession(request);
  if (!session.user || !await validateUserSession(session) || session.user.roleName === 'student') {
    return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
  }

  const licenseBlock = await assertActiveLicense();
  if (licenseBlock) return licenseBlock;

  const schemaReady = await ensureBankSchema();
  if (!schemaReady) {
    return NextResponse.json({ message: 'Skema Bank Soal belum siap.' }, { status: 500 });
  }

  try {
    const { mode, examId, folderId, questionIds } = await request.json();

    if (mode === 'exam_to_bank') {
      if (!examId || !folderId || !Array.isArray(questionIds) || questionIds.length === 0) {
        return NextResponse.json({ message: 'Missing required fields for exam_to_bank' }, { status: 400 });
      }

      const targetFolder = await getFolderAccess(folderId, session.user);
      if (!targetFolder || !targetFolder.canWrite) {
        return NextResponse.json({ message: 'Forbidden: folder tujuan tidak dapat ditulisi.' }, { status: 403 });
      }

      if (session.user.roleName === 'teacher' && !await teacherOwnsExam(session.user.id, examId)) {
        return NextResponse.json({ message: 'Forbidden: ujian asal bukan milik Anda.' }, { status: 403 });
      }

      await transaction(async (tQuery) => {
        for (const qId of questionIds) {
          // Fetch question from exam
          const sourceQ = await tQuery({
            query: `SELECT * FROM rhs_exam_questions WHERE id = ? AND exam_id = ?`,
            values: [qId, examId]
          });

          if (sourceQ.length > 0) {
            const q = sourceQ[0];
            // Insert into bank
            await tQuery({
              query: `INSERT INTO rhs_question_bank (
                folder_id, question_text, options, matrix_items, correct_option, question_type, points, scoring_strategy, scoring_metadata, created_by
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
              values: [
                folderId,
                q.question_text,
                typeof q.options === 'string' ? q.options : JSON.stringify(q.options),
                q.matrix_items ? (typeof q.matrix_items === 'string' ? q.matrix_items : JSON.stringify(q.matrix_items)) : null,
                q.correct_option,
                q.question_type,
                q.points,
                q.scoring_strategy,
                typeof q.scoring_metadata === 'string' ? q.scoring_metadata : JSON.stringify(q.scoring_metadata),
                session.user.id
              ]
            });
          }
        }
      });

      logFromRequest(request, session, 'BANK_TRANSFER_TO_BANK', 'info', {
        examId,
        folderId,
        count: questionIds.length
      });

      return NextResponse.json({ message: `${questionIds.length} questions exported to bank successfully` });

    } else if (mode === 'bank_to_exam') {
      if (!examId || !Array.isArray(questionIds) || questionIds.length === 0) {
        return NextResponse.json({ message: 'Missing required fields for bank_to_exam' }, { status: 400 });
      }

      if (session.user.roleName === 'teacher' && !await teacherOwnsExam(session.user.id, examId)) {
        return NextResponse.json({ message: 'Forbidden: ujian tujuan bukan milik Anda.' }, { status: 403 });
      }

      const ids = questionIds
        .map(id => Number.parseInt(id, 10))
        .filter(id => Number.isInteger(id) && id > 0);
      if (ids.length !== questionIds.length) {
        return NextResponse.json({ message: 'Daftar soal tidak valid.' }, { status: 400 });
      }

      const placeholders = ids.map(() => '?').join(',');
      const sourceQuestions = await query({
        query: `SELECT id, folder_id FROM rhs_question_bank WHERE id IN (${placeholders})`,
        values: ids,
      });
      if (sourceQuestions.length !== ids.length) {
        return NextResponse.json({ message: 'Satu atau lebih soal bank tidak ditemukan.' }, { status: 404 });
      }

      for (const source of sourceQuestions) {
        const access = await getFolderAccess(source.folder_id, session.user);
        if (!access || !access.canView) {
          return NextResponse.json({ message: 'Forbidden: Anda tidak dapat membaca satu atau lebih soal bank.' }, { status: 403 });
        }
      }

      await transaction(async (tQuery) => {
        // Get current max sort_order for the exam
        const maxSortResult = await tQuery({
          query: `SELECT MAX(sort_order) as maxSort FROM rhs_exam_questions WHERE exam_id = ?`,
          values: [examId]
        });
        let nextSort = (maxSortResult[0].maxSort || 0) + 1;

        for (const qId of questionIds) {
          // Fetch from bank
          const sourceQ = await tQuery({
            query: `SELECT * FROM rhs_question_bank WHERE id = ?`,
            values: [qId]
          });

          if (sourceQ.length > 0) {
            const q = sourceQ[0];
            // Insert into exam questions
            await tQuery({
              query: `INSERT INTO rhs_exam_questions (
                exam_id, question_text, options, matrix_items, correct_option, question_type, points, scoring_strategy, scoring_metadata, sort_order
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
              values: [
                examId,
                q.question_text,
                typeof q.options === 'string' ? q.options : JSON.stringify(q.options),
                q.matrix_items ? (typeof q.matrix_items === 'string' ? q.matrix_items : JSON.stringify(q.matrix_items)) : null,
                q.correct_option,
                q.question_type,
                q.points,
                q.scoring_strategy,
                typeof q.scoring_metadata === 'string' ? q.scoring_metadata : JSON.stringify(q.scoring_metadata),
                nextSort++
              ]
            });
          }
        }
      });

      // Post-import logic (Cache invalidation & Score recalculation)
      await invalidateExamCache(examId);
      
      const examSettings = await query({
        query: 'SELECT auto_distribute FROM rhs_exams WHERE id = ?',
        values: [examId],
      });

      if (examSettings.length > 0 && examSettings[0].auto_distribute) {
        await distributeExamPoints(examId);
      }
      await recalculateExamScores(examId);
      await invalidateExamCache(examId);

      logFromRequest(request, session, 'BANK_TRANSFER_TO_EXAM', 'info', {
        examId,
        count: questionIds.length
      });

      return NextResponse.json({ message: `${questionIds.length} questions imported from bank successfully` });

    } else {
      return NextResponse.json({ message: 'Invalid mode' }, { status: 400 });
    }

  } catch (error) {
    console.error('Error in bank transfer:', error);
    return NextResponse.json({ message: 'Internal Server Error', error: error.message }, { status: 500 });
  }
}
