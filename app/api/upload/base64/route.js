import { NextResponse } from 'next/server';
import fs from 'fs/promises';
import path from 'path';
import crypto from 'crypto';
import { getIronSession } from 'iron-session';
import { cookies } from 'next/headers';
import { sessionOptions } from '@/app/lib/session';
import { validateUserSession } from '@/app/lib/auth';

// Batas ukuran gambar (5 MB).
const MAX_FILE_SIZE = 5 * 1024 * 1024;

/**
 * Deteksi tipe gambar dari magic bytes. Mengembalikan ekstensi kanonik
 * (png/jpg/gif/webp) atau null bila isi bukan gambar yang diizinkan.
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

    const { data } = await request.json();
    if (!data || typeof data !== 'string') {
      return NextResponse.json({ success: false, message: 'No image data found.' }, { status: 400 });
    }

    // The data is a Base64 string, e.g., "data:image/png;base64,iVBORw0KGgo..."
    const matches = data.match(/^data:(image\/[a-z]+);base64,(.+)$/);
    if (!matches || matches.length !== 3) {
      return NextResponse.json({ success: false, message: 'Invalid Base64 image format.' }, { status: 400 });
    }

    const base64Data = matches[2];
    const buffer = Buffer.from(base64Data, 'base64');

    if (buffer.length === 0) {
      return NextResponse.json({ success: false, message: 'File kosong.' }, { status: 400 });
    }

    // 2. Batasi ukuran.
    if (buffer.length > MAX_FILE_SIZE) {
      return NextResponse.json({ success: false, message: 'File terlalu besar. Maksimal 5 MB.' }, { status: 413 });
    }

    // 3. Validasi magic bytes — hanya gambar asli.
    const extension = detectImageExtension(buffer);
    if (!extension) {
      return NextResponse.json(
        { success: false, message: 'Format file tidak didukung. Gunakan PNG, JPG, WEBP, atau GIF.' },
        { status: 400 }
      );
    }

    // 4. Nama acak (UUID).
    const filename = `${crypto.randomUUID()}.${extension}`;
    const uploadDir = path.resolve(process.cwd(), 'public', 'uploads', 'questions');

    // Ensure directory exists
    await fs.mkdir(uploadDir, { recursive: true });

    // 5. Pastikan target berada di dalam folder upload.
    const filePath = path.resolve(uploadDir, filename);
    if (!filePath.startsWith(uploadDir + path.sep)) {
      return NextResponse.json({ success: false, message: 'Invalid path' }, { status: 400 });
    }

    // Write the file to the public directory
    await fs.writeFile(filePath, buffer);

    const publicUrl = `/api/media/questions/${filename}`;

    // Format response tetap sama persis.
    return NextResponse.json({ success: true, url: publicUrl });

  } catch (error) {
    console.error('Base64 image upload failed:', error);
    return NextResponse.json({ success: false, message: 'Image upload failed.', error: error.message }, { status: 500 });
  }
}
