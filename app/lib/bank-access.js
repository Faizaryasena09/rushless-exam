import { query } from './db';

function toId(value) {
  const id = Number.parseInt(value, 10);
  return Number.isInteger(id) && id > 0 ? id : null;
}

/**
 * Hak akses folder Bank Soal (hybrid ownership):
 * - admin: penuh.
 * - created_by IS NULL: data legacy, semua guru boleh melihat.
 * - created_by = user.id: pemilik penuh.
 * - is_public_to_teachers = 1: semua guru boleh melihat.
 * - rhs_bank_folder_shares: view (can_edit=0) atau edit (can_edit=1).
 */
export async function getFolderAccess(folderId, user) {
  const id = toId(folderId);
  if (!id || !user?.id) return null;

  const rows = await query({
    query: `
      SELECT f.*,
             (f.created_by IS NULL) AS is_legacy,
             (f.created_by = ?) AS is_owner,
             EXISTS (
               SELECT 1 FROM rhs_users u
               WHERE u.id = f.created_by AND u.role = 'admin'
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
      WHERE f.id = ?
      LIMIT 1
    `,
    values: [user.id, user.id, user.id, id],
  });

  if (rows.length === 0) return null;

  const folder = rows[0];
  const isAdmin = user.roleName === 'admin';
  const isLegacy = Number(folder.is_legacy) === 1;
  const isOwner = Number(folder.is_owner) === 1;
  const isAdminOwned = Number(folder.is_admin_owned) === 1;
  const isPublic = Number(folder.is_public_to_teachers) === 1;
  const isShared = Number(folder.is_shared) === 1;
  const shareCanEdit = folder.share_can_edit !== null && Number(folder.share_can_edit) === 1;

  const canView = isAdmin || isLegacy || isAdminOwned || isOwner || isPublic || isShared;
  // Folder legacy/admin tetap bisa ditambahi soal agar alur bank lama tidak
  // patah. Edit/hapus soal lama tetap dibatasi ke pembuat soal/admin/share edit.
  const canWrite = isAdmin || isOwner || shareCanEdit || isLegacy || isAdminOwned;
  const canEditAnyQuestion = isAdmin || isOwner || shareCanEdit;

  return {
    folder,
    isAdmin,
    isLegacy,
    isOwner,
    isAdminOwned,
    isPublic,
    isShared,
    shareCanEdit,
    canView,
    canWrite,
    canEditAnyQuestion,
    canManageShare: isAdmin || isOwner,
  };
}

/**
 * Daftar folder yang boleh dilihat guru. Admin tidak dibatasi (return null).
 */
export async function getAccessibleFolderIds(user) {
  if (!user?.id || user.roleName === 'admin') return null;

  const rows = await query({
    query: `
      SELECT f.id
      FROM rhs_question_bank_folders f
      WHERE f.created_by IS NULL
         OR f.created_by = ?
         OR EXISTS (
           SELECT 1 FROM rhs_users u
           WHERE u.id = f.created_by AND u.role = 'admin'
         )
         OR f.is_public_to_teachers = 1
         OR EXISTS (
           SELECT 1 FROM rhs_bank_folder_shares s
           WHERE s.folder_id = f.id AND s.shared_with_user_id = ?
         )
    `,
    values: [user.id, user.id],
  });

  return rows.map(row => Number(row.id));
}

export function canEditQuestion(access, question, userId) {
  if (!access || !question) return false;
  if (access.canEditAnyQuestion) return true;
  return Number(question.created_by) === Number(userId);
}
