import { NextResponse } from 'next/server';
import { getIronSession } from 'iron-session';
import { cookies } from 'next/headers';
import { sessionOptions } from '@/app/lib/session';
import { query, transaction, ensureBankSchema } from '@/app/lib/db';
import { validateUserSession } from '@/app/lib/auth';
import { getFolderAccess } from '@/app/lib/bank-access';
import { logFromRequest } from '@/app/lib/logger';

async function getSession() {
  const cookieStore = await cookies();
  return await getIronSession(cookieStore, sessionOptions);
}

async function requireFolderManager(folderId, session) {
  const access = await getFolderAccess(folderId, session.user);
  if (!access) return { error: NextResponse.json({ message: 'Folder tidak ditemukan.' }, { status: 404 }) };
  if (!access.canManageShare) {
    return { error: NextResponse.json({ message: 'Forbidden: hanya admin atau pemilik folder yang dapat mengatur share.' }, { status: 403 }) };
  }
  return { access };
}

// GET: detail share sebuah folder + daftar guru yang bisa dipilih.
export async function GET(request) {
  const session = await getSession();
  if (!session.user || !await validateUserSession(session) || session.user.roleName === 'student') {
    return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
  }

  const schemaReady = await ensureBankSchema();
  if (!schemaReady) {
    return NextResponse.json({ message: 'Skema Bank Soal belum siap.' }, { status: 500 });
  }

  const { searchParams } = new URL(request.url);
  const folderId = searchParams.get('folder_id');
  const { access, error } = await requireFolderManager(folderId, session);
  if (error) return error;

  const shares = await query({
    query: `
      SELECT s.shared_with_user_id, s.can_edit, u.username, u.name
      FROM rhs_bank_folder_shares s
      INNER JOIN rhs_users u ON u.id = s.shared_with_user_id
      WHERE s.folder_id = ?
      ORDER BY u.name ASC, u.username ASC
    `,
    values: [folderId],
  });

  const teachers = await query({
    query: `SELECT id, username, name FROM rhs_users WHERE role = 'teacher' ORDER BY name ASC, username ASC`,
  });

  return NextResponse.json({
    folder: {
      id: access.folder.id,
      name: access.folder.name,
      is_public_to_teachers: Number(access.folder.is_public_to_teachers) === 1,
    },
    shares: shares.map(row => ({
      user_id: row.shared_with_user_id,
      username: row.username,
      name: row.name,
      can_edit: Number(row.can_edit) === 1,
    })),
    teachers,
  });
}

// PUT: ganti konfigurasi share folder (publik + daftar guru).
export async function PUT(request) {
  const session = await getSession();
  if (!session.user || !await validateUserSession(session) || session.user.roleName === 'student') {
    return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
  }

  const schemaReady = await ensureBankSchema();
  if (!schemaReady) {
    return NextResponse.json({ message: 'Skema Bank Soal belum siap.' }, { status: 500 });
  }

  try {
    const body = await request.json();
    const folderId = Number.parseInt(body.folderId, 10);
    if (!Number.isInteger(folderId) || folderId <= 0) {
      return NextResponse.json({ message: 'Folder ID tidak valid.' }, { status: 400 });
    }

    const { access, error } = await requireFolderManager(folderId, session);
    if (error) return error;

    const isPublic = Boolean(body.is_public_to_teachers);
    const rawShares = Array.isArray(body.shares) ? body.shares : [];
    const normalized = new Map();

    for (const item of rawShares) {
      const userId = Number.parseInt(item?.user_id ?? item?.teacher_id, 10);
      if (!Number.isInteger(userId) || userId <= 0) continue;
      normalized.set(userId, Boolean(item.can_edit));
    }

    let validUserIds = new Set();
    if (normalized.size > 0) {
      const ids = [...normalized.keys()];
      const placeholders = ids.map(() => '?').join(',');
      const users = await query({
        query: `SELECT id FROM rhs_users WHERE id IN (${placeholders}) AND role = 'teacher'`,
        values: ids,
      });
      validUserIds = new Set(users.map(row => Number(row.id)));
    }

    await transaction(async (txQuery) => {
      await txQuery({
        query: 'UPDATE rhs_question_bank_folders SET is_public_to_teachers = ? WHERE id = ?',
        values: [isPublic ? 1 : 0, folderId],
      });

      await txQuery({
        query: 'DELETE FROM rhs_bank_folder_shares WHERE folder_id = ?',
        values: [folderId],
      });

      const rows = [...normalized.entries()].filter(([userId]) => validUserIds.has(userId));
      if (rows.length > 0) {
        const placeholders = rows.map(() => '(?, ?, ?)').join(',');
        const values = [];
        rows.forEach(([userId, canEdit]) => {
          values.push(folderId, userId, canEdit ? 1 : 0);
        });
        await txQuery({
          query: `INSERT INTO rhs_bank_folder_shares (folder_id, shared_with_user_id, can_edit) VALUES ${placeholders}`,
          values,
        });
      }
    });

    logFromRequest(request, session, 'BANK_FOLDER_SHARE_UPDATE', 'info', {
      folderId,
      isPublic,
      sharedCount: validUserIds.size,
      ownerId: access.folder.created_by || null,
    });

    return NextResponse.json({ message: 'Pengaturan share folder berhasil disimpan.' });
  } catch (error) {
    console.error('Error updating bank folder share:', error);
    return NextResponse.json({ message: 'Internal Server Error' }, { status: 500 });
  }
}
