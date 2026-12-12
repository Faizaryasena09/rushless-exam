import { NextResponse } from 'next/server';
import { writeFile, mkdir } from 'fs/promises';
import path from 'path';
import crypto from 'crypto';
import { getIronSession } from 'iron-session';
import { cookies } from 'next/headers';
import { sessionOptions } from '@/app/lib/session';
import { validateUserSession } from '@/app/lib/auth';

// Batas ukuran file (5 MB).
const MAX_FILE_SIZE = 5 * 1024 * 1024;

// Ekstensi yang diizinkan — sengaja menolak svg/html/js dan sejenisnya.
const ALLOWED_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif']);

/**
 * Deteksi tipe gambar dari magic bytes. Mengembalikan ekstensi kanonik
 * (png/jpg/gif/webp) atau null bila isi file bukan gambar yang diizinkan.
 * Ekstensi TIDAK pernah diambil dari nama file klien.
 */
function detectImageExtension(buffer) {
  if (!buffer || buffer.length < 12) return null;

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47 &&
    buffer[4] === 0x0d && buffer[5] === 0x0a && buffer[6] === 0x1a && buffer[7] === 0x0a
  ) {
    return 'png';
  }

  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'jpg';
  }

  // GIF: "GIF87a" / "GIF89a"
  if (
    buffer[0] === 0x47 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x38 &&
    (buffer[4] === 0x37 || buffer[4] === 0x39) && buffer[5] === 0x61
  ) {
    return 'gif';
  }

  // WEBP: "RIFF" .... "WEBP"
  if (
    buffer[0] === 0x52 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x46 &&
    buffer[8] === 0x57 && buffer[9] === 0x45 && buffer[10] === 0x42 && buffer[11] === 0x50
  ) {
    return 'webp';
  }

  return null;
}

export async function POST(request) {
  try {
    // 1. Wajib login & sesi valid.
    const session = await getIronSession(await cookies(), sessionOptions);
    if (!session?.user || !(await validateUserSession(session))) {
      return NextResponse.json({ success: false, message: 'Unauthorized' }, { status: 401 });
    }

    const formData = await request.formData();
    let file = formData.get('files[0]');
    if (!file) {
      file = formData.get('files'); // Fallback for single file
    }
    if (!file) {
      file = formData.get('file'); // Fallback for some paste events
    }

    if (!file || typeof file === 'string' || typeof file.arrayBuffer !== 'function') {
      return NextResponse.json({ success: false, message: 'No file found.' }, { status: 400 });
    }

    // 2. Batasi ukuran sebelum memproses.
    if (typeof file.size === 'number' && file.size > MAX_FILE_SIZE) {
      return NextResponse.json({ success: false, message: 'File terlalu besar. Maksimal 5 MB.' }, { status: 413 });
    }

    const bytes = await file.arrayBuffer();
    const buffer = Buffer.from(bytes);

    if (buffer.length === 0) {
      return NextResponse.json({ success: false, message: 'File kosong.' }, { status: 400 });
    }
    if (buffer.length > MAX_FILE_SIZE) {
      return NextResponse.json({ success: false, message: 'File terlalu besar. Maksimal 5 MB.' }, { status: 413 });
    }

    // 3. Validasi magic bytes — hanya gambar asli dengan ekstensi aman.
    const detectedExt = detectImageExtension(buffer);
    if (!detectedExt || !ALLOWED_EXTENSIONS.has(detectedExt)) {
      return NextResponse.json(
        { success: false, message: 'Format file tidak didukung. Gunakan PNG, JPG, WEBP, atau GIF.' },
        { status: 400 }
      );
    }

    // 4. Nama acak (UUID), bukan nama file klien.
    const filename = `${crypto.randomUUID()}.${detectedExt}`;
    const uploadDir = path.resolve(process.cwd(), 'public', 'uploads', 'questions');

    // Ensure directory exists
    await mkdir(uploadDir, { recursive: true });

    // 5. Pastikan target berada di dalam folder upload.
    const filePath = path.resolve(uploadDir, filename);
    if (!filePath.startsWith(uploadDir + path.sep)) {
      return NextResponse.json({ success: false, message: 'Invalid path' }, { status: 400 });
    }

    // Write the file to the public directory
    await writeFile(filePath, buffer);

    const publicUrl = `/api/media/questions/${filename}`;

    // Jodit expects a specific response format — tetap sama persis.
    return NextResponse.json({
      success: true,
      files: [{
        name: filename,
        url: publicUrl,
        // Jodit may use 'file' as the key for the URL in some versions
        file: publicUrl
      }],
      path: publicUrl,
      baseurl: '/api/media/questions/',
    });

  } catch (error) {
    console.error('Image upload failed:', error);
    return NextResponse.json({ success: false, message: 'Image upload failed.', error: error.message }, { status: 500 });
  }
}
