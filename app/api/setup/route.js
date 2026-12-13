import { NextResponse } from 'next/server';
import { ensureDatabaseReady } from '@/app/lib/db';

/**
 * Endpoint kompatibilitas manual. Semua pekerjaan kini terpusat di
 * ensureDatabaseReady() yang juga dijalankan otomatis saat startup dan
 * sebelum query pertama.
 */
export async function GET() {
  try {
    const result = await ensureDatabaseReady();
    return NextResponse.json({
      success: true,
      mode: result.freshInstall ? 'fresh-install' : 'schema-sync',
      migrated: Boolean(result.migrated),
      messages: [
        result.migrated
          ? 'Schema sync idempoten selesai. Backup pra-migrasi dibuat sebelum perubahan.'
          : 'Database sudah siap. Tidak ada perubahan skema yang diperlukan.',
      ],
    });
  } catch (error) {
    console.error('[api/setup] ensureDatabaseReady gagal:', error);
    return NextResponse.json({
      success: false,
      message: 'Database setup/migration failed.',
      error: error.message,
    }, { status: 500 });
  }
}
