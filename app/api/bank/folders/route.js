import { NextResponse } from 'next/server';
import { getIronSession } from 'iron-session';
import { cookies } from 'next/headers';
import { sessionOptions } from '@/app/lib/session';
import { query, ensureBankSchema } from '@/app/lib/db';
import { validateUserSession } from '@/app/lib/auth';
import { getFolderAccess } from '@/app/lib/bank-access';
import { logFromRequest } from '@/app/lib/logger';
import { assertActiveLicense } from '@/app/lib/license-guard';

async function getSession(request) {
  const cookieStore = await cookies();
  return await getIronSession(cookieStore, sessionOptions);
}

function folderWithAccess(row, user) {
  const isAdmin = user.roleName === 'admin';
  const isLegacy = Number(row.is_legacy) === 1;
  const isOwner = Number(row.is_owner) === 1;
  const isAdminOwned = Number(row.is_admin_owned) === 1;
  const isPublic = Number(row.is_public_to_teachers) === 1;
  const isShared = Number(row.is_shared) === 1;
  const shareCanEdit = row.share_can_edit !== null && Number(row.share_can_edit) === 1;
  const canView = isAdmin || isLegacy || isAdminOwned || isOwner || isPublic || isShared;
  const canWrite = isAdmin || isOwner || shareCanEdit || isLegacy || isAdminOwned;
  const canEditAnyQuestion = isAdmin || isOwner || shareCanEdit;

  return {
    ...row,
    is_public_to_teachers: isPublic,
    access: {
      can_view: canView,
      can_write: canWrite,
      can_edit_any_question: canEditAnyQuestion,
      can_manage_share: isAdmin || isOwner,
      is_owner: isOwner,
      is_legacy: isLegacy,
      is_admin_owned: isAdminOwned,
      is_public: isPublic,
      is_shared: isShared,
      share_can_edit: shareCanEdit,
    },
  };
}

// GET handler to fetch folders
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

  try {
    let whereClause = '';
    const values = [session.user.id, session.user.id, session.user.id];

    if (session.user.roleName === 'teacher') {
      whereClause = `
        WHERE f.created_by IS NULL
           OR f.created_by = ?
           OR EXISTS (
             SELECT 1 FROM rhs_users ua
             WHERE ua.id = f.created_by AND ua.role = 'admin'
           )
           OR f.is_public_to_teachers = 1
           OR EXISTS (
             SELECT 1 FROM rhs_bank_folder_shares sx
             WHERE sx.folder_id = f.id AND sx.shared_with_user_id = ?
           )
      `;
      values.push(session.user.id, session.user.id);
    }

    const folders = await query({
      query: `
        SELECT f.*,
               (f.created_by IS NULL) AS is_legacy,
               (f.created_by = ?) AS is_owner,
               EXISTS (
                 SELECT 1 FROM rhs_users ua
                 WHERE ua.id = f.created_by AND ua.role = 'admin'
               ) AS is_admin_owned,
               EXISTS (
                 SELECT 1 FROM rhs_bank_folder_shares s
                 WHERE s.folder_id = f.id AND s.shared_with_user_id = ?
               ) AS is_shared,
               (
                 SELECT MAX(s.can_edit) FROM rhs_bank_folder_shares s
                 WHERE s.folder_id = f.id AND s.shared_with_user_id = ?
               ) AS share_can_edit
        FROM rhs_question_bank_folders f
        ${whereClause}
        ORDER BY f.sort_order ASC, f.name ASC
      `,
      values,
    });

    return NextResponse.json(folders.map(row => folderWithAccess(row, session.user)));
  } catch (error) {
    console.error('Error fetching bank folders:', error);
    return NextResponse.json({ message: 'Internal Server Error' }, { status: 500 });
  }
}

// POST handler to create a folder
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
    const { name, parent_id } = await request.json();
    if (!name || name.trim() === '') {
      return NextResponse.json({ message: 'Folder name is required' }, { status: 400 });
    }

    if (parent_id) {
      const parentAccess = await getFolderAccess(parent_id, session.user);
      if (!parentAccess || !parentAccess.canWrite) {
        return NextResponse.json({ message: 'Forbidden: folder induk tidak dapat diubah.' }, { status: 403 });
      }
    }

    const result = await query({
      query: `INSERT INTO rhs_question_bank_folders (name, parent_id, created_by) VALUES (?, ?, ?)`,
      values: [name.trim(), parent_id || null, session.user.id]
    });

    logFromRequest(request, session, 'BANK_FOLDER_CREATE', 'info', {
      folderId: result.insertId,
      name: name.trim(),
      parentId: parent_id || null
    });

    return NextResponse.json({ id: result.insertId, name: name.trim(), parent_id: parent_id || null }, { status: 201 });
  } catch (error) {
    console.error('Error creating bank folder:', error);
    return NextResponse.json({ message: 'Internal Server Error' }, { status: 500 });
  }
}

// PUT handler to update a folder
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
    const { id, name, parent_id } = await request.json();
    if (!id || !name || name.trim() === '') {
      return NextResponse.json({ message: 'Invalid data' }, { status: 400 });
    }

    const access = await getFolderAccess(id, session.user);
    if (!access || !access.canManageShare) {
      return NextResponse.json({ message: 'Unauthorized' }, { status: 403 });
    }

    if (parent_id) {
      if (Number(parent_id) === Number(id)) {
        return NextResponse.json({ message: 'Folder tidak boleh menjadi induk dirinya sendiri.' }, { status: 400 });
      }
      const parentAccess = await getFolderAccess(parent_id, session.user);
      if (!parentAccess || !parentAccess.canWrite) {
        return NextResponse.json({ message: 'Forbidden: folder induk tidak dapat diubah.' }, { status: 403 });
      }
    }

    await query({
      query: `UPDATE rhs_question_bank_folders SET name = ?, parent_id = ? WHERE id = ?`,
      values: [name.trim(), parent_id || null, id]
    });

    logFromRequest(request, session, 'BANK_FOLDER_UPDATE', 'info', {
      folderId: id,
      name: name.trim()
    });

    return NextResponse.json({ message: 'Folder updated successfully' });
  } catch (error) {
    console.error('Error updating bank folder:', error);
    return NextResponse.json({ message: 'Internal Server Error' }, { status: 500 });
  }
}

// DELETE handler to remove a folder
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
  const id = searchParams.get('id');

  if (!id) {
    return NextResponse.json({ message: 'Folder ID is required' }, { status: 400 });
  }

  try {
    const access = await getFolderAccess(id, session.user);
    if (!access || !access.canManageShare) {
      return NextResponse.json({ message: 'Forbidden: Anda hanya dapat menghapus folder milik sendiri.' }, { status: 403 });
    }

    await query({
      query: `DELETE FROM rhs_question_bank_folders WHERE id = ?`,
      values: [id]
    });

    logFromRequest(request, session, 'BANK_FOLDER_DELETE', 'warn', {
      folderId: id
    });

    return NextResponse.json({ message: 'Folder deleted successfully' });
  } catch (error) {
    console.error('Error deleting bank folder:', error);
    return NextResponse.json({ message: 'Internal Server Error' }, { status: 500 });
  }
}
