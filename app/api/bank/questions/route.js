import { NextResponse } from 'next/server';
import { getIronSession } from 'iron-session';
import { cookies } from 'next/headers';
import { sessionOptions } from '@/app/lib/session';
import { query, ensureBankSchema } from '@/app/lib/db';
import { validateUserSession } from '@/app/lib/auth';
import { getFolderAccess, canEditQuestion } from '@/app/lib/bank-access';
import { MATRIX_TYPE, normalizeMatrixItems } from '@/app/lib/matrix';
import { logFromRequest } from '@/app/lib/logger';
import { assertActiveLicense } from '@/app/lib/license-guard';

async function getSession(request) {
  const cookieStore = await cookies();
  return await getIronSession(cookieStore, sessionOptions);
}

function parsePositiveId(value) {
  const id = Number.parseInt(value, 10);
  return Number.isInteger(id) && id > 0 ? id : null;
}

// GET handler to fetch questions in a folder
export async function GET(request) {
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

  const { searchParams } = new URL(request.url);
  const folderId = parsePositiveId(searchParams.get('folder_id'));

  if (!folderId) {
    return NextResponse.json({ message: 'Folder ID is required' }, { status: 400 });
  }

  try {
    const access = await getFolderAccess(folderId, session.user);
    if (!access) {
      return NextResponse.json({ message: 'Folder not found' }, { status: 404 });
    }
    if (!access.canView) {
      return NextResponse.json({ message: 'Forbidden: folder tidak dapat diakses.' }, { status: 403 });
    }

    const questions = await query({
      query: `SELECT * FROM rhs_question_bank WHERE folder_id = ? ORDER BY created_at DESC`,
      values: [folderId]
    });

    return NextResponse.json(questions.map(question => ({
      ...question,
      can_edit: canEditQuestion(access, question, session.user.id),
    })));
  } catch (error) {
    console.error('Error fetching bank questions:', error);
    return NextResponse.json({ message: 'Internal Server Error' }, { status: 500 });
  }
}

// POST handler to create a question in the bank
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
    const { 
      folder_id, 
      question_text, 
      options, 
      matrix_items,
      correct_option, 
      question_type, 
      points, 
      scoring_strategy, 
      scoring_metadata 
    } = await request.json();

    const folderId = parsePositiveId(folder_id);
    if (!folderId || !question_text) {
      return NextResponse.json({ message: 'Missing required fields' }, { status: 400 });
    }

    const access = await getFolderAccess(folderId, session.user);
    if (!access || !access.canWrite) {
      return NextResponse.json({ message: 'Forbidden: folder tidak dapat ditambahi soal.' }, { status: 403 });
    }

    const normalizedMatrixItems = question_type === MATRIX_TYPE ? normalizeMatrixItems(matrix_items) : [];
    const finalScoringMetadata = question_type === MATRIX_TYPE
      ? {
          ...(scoring_metadata && typeof scoring_metadata === 'object' ? scoring_metadata : {}),
          matrixItemIds: normalizedMatrixItems.map(item => item.id),
        }
      : scoring_metadata;

    const result = await query({
      query: `INSERT INTO rhs_question_bank (
        folder_id, question_text, options, matrix_items, correct_option, question_type, points, scoring_strategy, scoring_metadata, created_by
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      values: [
        folderId,
        question_text,
        JSON.stringify(options || {}),
        question_type === MATRIX_TYPE ? JSON.stringify(normalizedMatrixItems) : null,
        correct_option || '',
        question_type || 'multiple_choice',
        points || 1.0,
        scoring_strategy || 'standard',
        finalScoringMetadata ? JSON.stringify(finalScoringMetadata) : null,
        session.user.id
      ]
    });

    logFromRequest(request, session, 'BANK_QUESTION_CREATE', 'info', {
      questionId: result.insertId,
      folderId,
      questionType: question_type || 'multiple_choice'
    });

    return NextResponse.json({ id: result.insertId, message: 'Question added to bank' }, { status: 201 });
  } catch (error) {
    console.error('Error creating bank question:', error);
    return NextResponse.json({ message: 'Internal Server Error' }, { status: 500 });
  }
}

// PUT handler to update a bank question
export async function PUT(request) {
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
    const { 
      id, 
      folder_id, 
      question_text, 
      options, 
      matrix_items,
      correct_option, 
      question_type, 
      points, 
      scoring_strategy, 
      scoring_metadata 
    } = await request.json();

    const questionId = parsePositiveId(id);
    if (!questionId || !question_text) {
      return NextResponse.json({ message: 'Missing required fields' }, { status: 400 });
    }

    const rows = await query({
      query: 'SELECT id, folder_id, created_by FROM rhs_question_bank WHERE id = ?',
      values: [questionId]
    });
    if (rows.length === 0) {
      return NextResponse.json({ message: 'Question not found' }, { status: 404 });
    }

    const current = rows[0];
    const access = await getFolderAccess(current.folder_id, session.user);
    if (!access || !access.canView) {
      return NextResponse.json({ message: 'Forbidden: folder tidak dapat diakses.' }, { status: 403 });
    }
    if (!canEditQuestion(access, current, session.user.id)) {
      return NextResponse.json({ message: 'Forbidden: Anda tidak dapat mengubah soal ini.' }, { status: 403 });
    }

    const targetFolderId = folder_id ? parsePositiveId(folder_id) : Number(current.folder_id);
    if (!targetFolderId) {
      return NextResponse.json({ message: 'Folder tujuan tidak valid.' }, { status: 400 });
    }

    if (Number(targetFolderId) !== Number(current.folder_id)) {
      const targetAccess = await getFolderAccess(targetFolderId, session.user);
      if (!targetAccess || !targetAccess.canWrite) {
        return NextResponse.json({ message: 'Forbidden: folder tujuan tidak dapat ditulisi.' }, { status: 403 });
      }
    }

    const normalizedMatrixItems = question_type === MATRIX_TYPE ? normalizeMatrixItems(matrix_items) : [];
    const finalScoringMetadata = question_type === MATRIX_TYPE
      ? {
          ...(scoring_metadata && typeof scoring_metadata === 'object' ? scoring_metadata : {}),
          matrixItemIds: normalizedMatrixItems.map(item => item.id),
        }
      : scoring_metadata;

    await query({
      query: `UPDATE rhs_question_bank SET 
        folder_id = ?, 
        question_text = ?, 
        options = ?, 
        matrix_items = ?, 
        correct_option = ?, 
        question_type = ?, 
        points = ?, 
        scoring_strategy = ?, 
        scoring_metadata = ? 
        WHERE id = ?`,
      values: [
        targetFolderId,
        question_text,
        JSON.stringify(options || {}),
        question_type === MATRIX_TYPE ? JSON.stringify(normalizedMatrixItems) : null,
        correct_option,
        question_type,
        points,
        scoring_strategy,
        finalScoringMetadata ? JSON.stringify(finalScoringMetadata) : null,
        questionId
      ]
    });

    logFromRequest(request, session, 'BANK_QUESTION_UPDATE', 'info', {
      questionId,
      folderId: targetFolderId
    });

    return NextResponse.json({ message: 'Question updated successfully' });
  } catch (error) {
    console.error('Error updating bank question:', error);
    return NextResponse.json({ message: 'Internal Server Error' }, { status: 500 });
  }
}

// DELETE handler to remove a bank question
export async function DELETE(request) {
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

  const { searchParams } = new URL(request.url);
  const idParam = searchParams.get('id');

  if (!idParam) {
    return NextResponse.json({ message: 'Question ID(s) required' }, { status: 400 });
  }

  const ids = idParam.split(',').map(id => parsePositiveId(id)).filter(id => id !== null);

  if (ids.length === 0) {
    return NextResponse.json({ message: 'Invalid IDs' }, { status: 400 });
  }

  try {
    const placeholders = ids.map(() => '?').join(',');
    const questions = await query({
      query: `SELECT id, folder_id, created_by FROM rhs_question_bank WHERE id IN (${placeholders})`,
      values: ids
    });

    if (questions.length !== ids.length) {
      return NextResponse.json({ message: 'Satu atau lebih soal tidak ditemukan.' }, { status: 404 });
    }

    for (const question of questions) {
      const access = await getFolderAccess(question.folder_id, session.user);
      if (!access || !access.canView || !canEditQuestion(access, question, session.user.id)) {
        return NextResponse.json({ message: 'Forbidden: Anda tidak berhak menghapus satu atau lebih soal ini.' }, { status: 403 });
      }
    }

    await query({
      query: `DELETE FROM rhs_question_bank WHERE id IN (${placeholders})`,
      values: ids
    });

    logFromRequest(request, session, 'BANK_QUESTION_DELETE', 'warn', {
      questionIds: ids,
      deletedCount: ids.length
    });

    return NextResponse.json({ message: `${ids.length} question(s) deleted successfully` });
  } catch (error) {
    console.error('Error deleting bank question:', error);
    return NextResponse.json({ message: 'Internal Server Error' }, { status: 500 });
  }
}
