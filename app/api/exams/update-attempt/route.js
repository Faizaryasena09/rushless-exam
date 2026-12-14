import { NextResponse } from 'next/server';
import { getIronSession } from 'iron-session';
import { cookies } from 'next/headers';
import { sessionOptions } from '@/app/lib/session';
import { query } from '@/app/lib/db';
import redis, { isRedisReady } from '@/app/lib/redis';

async function getSession(request) {
    const cookieStore = await cookies();
    return await getIronSession(cookieStore, sessionOptions);
}

// POST handler to update attempt state (doubtful questions, current index)
export async function POST(request) {
  const session = await getSession(request);

  if (!session.user || !session.user.id) {
    return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
  }

  try {
    const { attemptId, examId, doubtfulQuestions, lastQuestionIndex } = await request.json();

    if (!attemptId) {
      return NextResponse.json({ message: 'Attempt ID is required' }, { status: 400 });
    }

    const fieldsToUpdate = [];
    const values = [];

    if (doubtfulQuestions !== undefined) {
        fieldsToUpdate.push('doubtful_questions = ?');
        values.push(JSON.stringify(doubtfulQuestions));
    }

    if (lastQuestionIndex !== undefined) {
        fieldsToUpdate.push('last_question_index = ?');
        values.push(lastQuestionIndex);
    }

    if (fieldsToUpdate.length === 0) {
        return NextResponse.json({ message: 'No fields to update' }, { status: 400 });
    }

    values.push(attemptId, session.user.id);

    const sql = `
        UPDATE rhs_exam_attempts 
        SET ${fieldsToUpdate.join(', ')} 
        WHERE id = ? AND user_id = ? AND status = 'in_progress'
    `;

    const result = await query({
        query: sql,
        values: values,
    });

    if (result.affectedRows === 0) {
        // Either not found, unauthorized, or already submitted — all are safe to ignore silently
        return NextResponse.json({ message: 'Attempt not found, unauthorized, or already completed.' }, { status: 200 });
    }

    // Sinkronkan cache metadata attempt supaya resume start-attempt tetap
    // akurat tanpa query DB (posisi soal & daftar ragu).
    let resolvedExamId = examId;
    if (!resolvedExamId && isRedisReady()) {
        const rows = await query({
            query: 'SELECT exam_id FROM rhs_exam_attempts WHERE id = ? AND user_id = ? LIMIT 1',
            values: [attemptId, session.user.id],
        }).catch(() => []);
        resolvedExamId = rows?.[0]?.exam_id || null;
    }
    if (resolvedExamId && isRedisReady()) {
        try {
            const metaKey = `exam:attempt-meta:${session.user.id}:${resolvedExamId}`;
            const raw = await redis.get(metaKey);
            if (raw) {
                const meta = JSON.parse(raw);
                if (String(meta.id) === String(attemptId)) {
                    if (doubtfulQuestions !== undefined) {
                        meta.doubtful_questions = doubtfulQuestions;
                    }
                    if (lastQuestionIndex !== undefined) {
                        meta.last_question_index = lastQuestionIndex;
                    }
                    const metaJson = JSON.stringify(meta);
                    await redis.set(metaKey, metaJson, 'EX', 7200);
                    await redis.set(`exam:attempt-meta:${attemptId}`, metaJson, 'EX', 7200);
                }
            }
        } catch {
            // Cache akan diperbarui pada start-attempt berikutnya.
        }
    }

    return NextResponse.json({ message: 'Attempt updated successfully' });

  } catch (error) {
    console.error('Failed to update exam attempt:', error);
    return NextResponse.json({ message: 'An error occurred', error: error.message }, { status: 500 });
  }
}
