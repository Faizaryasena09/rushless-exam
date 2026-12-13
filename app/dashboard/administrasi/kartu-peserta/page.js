'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import * as XLSX from 'xlsx';
import { toast } from 'sonner';
import { sanitizeInstitutionName } from '@/app/lib/utils';
import {
  IdCard,
  Download,
  Upload,
  Printer,
  Building2,
  FileSpreadsheet,
  Trash2,
  ImagePlus,
  Users,
  Settings2,
  TriangleAlert,
} from 'lucide-react';

const inputCls =
  'w-full px-3 py-2 text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-indigo-400 dark:focus:border-indigo-600 transition-colors';

const PAPER_SIZES = {
  A4: { label: 'A4 (210 × 297 mm)', pageSize: 'A4 portrait', width: '194mm', height: '281mm', columns: 2, rows: 5 },
  F4: { label: 'F4 / Folio (210 × 330 mm)', pageSize: '210mm 330mm', width: '194mm', height: '314mm', columns: 2, rows: 6 },
  Letter: { label: 'Letter (216 × 279 mm)', pageSize: '216mm 279mm', width: '200mm', height: '263mm', columns: 2, rows: 5 },
  Legal: { label: 'Legal (216 × 356 mm)', pageSize: '216mm 356mm', width: '200mm', height: '340mm', columns: 2, rows: 6 },
};

const DEFAULT_CONFIG = {
  institution: '',
  academicYear: '2026/2027',
  defaultWave: '',
  noteText: 'Harap membawa kartu ini saat ujian berlangsung.',
  headName: '',
  headNip: '',
  signatureDataUrl: '',
};

function pick(row, keys) {
  for (const key of keys) {
    const value = row[key];
    if (value !== undefined && value !== null && String(value).trim() !== '') {
      return String(value).trim();
    }
  }
  return '';
}

function displayCardValue(value) {
  const raw = String(value ?? '').trim();
  return raw && raw !== '-' ? raw : '-';
}

export default function KartuPesertaPage() {
  const router = useRouter();
  const fileInputRef = useRef(null);
  const signatureInputRef = useRef(null);
  const [config, setConfig] = useState(DEFAULT_CONFIG);
  const [branding, setBranding] = useState({ site_name: '', site_logo: '/favicon.ico' });
  const [paperSize, setPaperSize] = useState('A4');
  const [showPhoto, setShowPhoto] = useState(false);
  const [showSignature, setShowSignature] = useState(false);
  const [showAcademicYear, setShowAcademicYear] = useState(false);
  const [showWave, setShowWave] = useState(false);
  const [showRoom, setShowRoom] = useState(true);
  const [showClass, setShowClass] = useState(true);
  const [showNote, setShowNote] = useState(true);
  const [dataWarnings, setDataWarnings] = useState({ total: 0, columns: [] });
  const [rows, setRows] = useState([]);
  const [fileName, setFileName] = useState('');
  const [authorized, setAuthorized] = useState(false);

  const paper = PAPER_SIZES[paperSize] || PAPER_SIZES.A4;
  const cardsPerSheet = paper.columns * paper.rows;

  useEffect(() => {
    let active = true;
    fetch('/api/user-session')
      .then(async (res) => {
        if (!res.ok) {
          router.push('/');
          return null;
        }
        return res.json();
      })
      .then((data) => {
        if (!active || !data?.user) return;
        if (data.user.roleName !== 'admin' && data.user.roleName !== 'teacher') {
          router.push('/dashboard');
          return;
        }
        setAuthorized(true);
      })
      .catch(() => router.push('/'));
    return () => {
      active = false;
    };
  }, [router]);

  useEffect(() => {
    fetch('/api/web-settings?mode=branding')
      .then((res) => res.json())
      .then((data) => {
        setBranding((prev) => ({ ...prev, ...data }));
        setConfig((prev) => ({
          ...prev,
          institution: prev.institution || sanitizeInstitutionName(data?.site_name),
        }));
      })
      .catch(() => {});
  }, []);

  const sheets = useMemo(() => {
    const result = [];
    for (let i = 0; i < rows.length; i += cardsPerSheet) {
      result.push(rows.slice(i, i + cardsPerSheet));
    }
    return result;
  }, [rows, cardsPerSheet]);

  const updateConfig = (key, value) => setConfig((prev) => ({ ...prev, [key]: value }));

  const handleDownloadTemplate = () => {
    const templateRows = [
      {
        'No. Peserta': '001',
        'Nama Lengkap': 'Budi Santoso',
        Kelas: 'XII IPA 1',
        Ruang: 'R-01',
        Gelombang: 'Gelombang 1',
        Username: 'budi.santoso',
        Password: 'contoh-password',
      },
      {
        'No. Peserta': '002',
        'Nama Lengkap': 'Siti Aminah',
        Kelas: 'XII IPA 1',
        Ruang: 'R-01',
        Gelombang: 'Gelombang 1',
        Username: 'siti.aminah',
        Password: 'contoh-password',
      },
    ];
    const guideRows = [
      { kolom: 'No. Peserta', keterangan: 'Nomor peserta dari sekolah. Ditampilkan persis pada badge kartu. Jika kosong akan tampil "-".' },
      { kolom: 'Nama Lengkap', keterangan: 'Nama lengkap siswa yang dicetak pada kartu.' },
      { kolom: 'Kelas', keterangan: 'Kelas siswa, mis. XII IPA 1.' },
      { kolom: 'Ruang', keterangan: 'Ruang ujian, mis. R-01.' },
      { kolom: 'Gelombang', keterangan: 'Opsional. Gelombang/sesi ujian siswa. Bisa diganti dengan input global di halaman.' },
      { kolom: 'Username', keterangan: 'Username login siswa.' },
      { kolom: 'Password', keterangan: 'Password login. Hanya dipakai untuk pratinjau cetak di browser dan TIDAK disimpan ke database.' },
    ];

    const ws = XLSX.utils.json_to_sheet(templateRows);
    ws['!cols'] = [{ wch: 12 }, { wch: 28 }, { wch: 18 }, { wch: 14 }, { wch: 18 }, { wch: 22 }, { wch: 22 }];
    const wsGuide = XLSX.utils.json_to_sheet(guideRows);
    wsGuide['!cols'] = [{ wch: 18 }, { wch: 95 }];

    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Kartu Ujian Peserta');
    XLSX.utils.book_append_sheet(wb, wsGuide, 'Panduan');
    XLSX.writeFile(wb, 'template-kartu-ujian-peserta.xlsx');
    toast.success('Template kartu ujian peserta berhasil diunduh.');
  };

  const handleExcelChange = async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      const buffer = await file.arrayBuffer();
      const workbook = XLSX.read(buffer, { type: 'array' });
      const sheetName = workbook.SheetNames[0];
      if (!sheetName) throw new Error('File Excel tidak memiliki sheet.');
      const worksheet = workbook.Sheets[sheetName];
      const raw = XLSX.utils.sheet_to_json(worksheet, { defval: '' });

      const parsed = raw
        .map((row) => {
          const noPeserta = pick(row, ['No. Peserta', 'No Peserta', 'No', 'no', 'NO']);
          const name = pick(row, ['Nama Lengkap', 'nama_lengkap', 'Nama', 'nama', 'Name', 'name']);
          const className = pick(row, ['Kelas', 'kelas', 'Class', 'class', 'class_name']);
          const room = pick(row, ['Ruang', 'ruang', 'Room', 'room']);
          const wave = pick(row, ['Gelombang', 'gelombang', 'Sesi', 'sesi', 'Wave', 'wave']);
          const username = pick(row, ['Username', 'username', 'USERNAME', 'NIS', 'nis']);
          const password = pick(row, ['Password', 'password', 'PASSWORD']);
          const photoUrl = pick(row, ['URL Foto', 'url_foto', 'Foto', 'foto', 'Photo', 'photo']);

          const hasAnyData = Object.values(row).some((value) => String(value ?? '').trim() !== '');
          if (!hasAnyData) return null;

          return {
            no: displayCardValue(noPeserta),
            name: displayCardValue(name),
            className: displayCardValue(className),
            room: displayCardValue(room),
            wave: displayCardValue(wave),
            username: displayCardValue(username),
            password: displayCardValue(password),
            photoUrl,
          };
        })
        .filter(Boolean);

      if (parsed.length === 0) {
        toast.error('Tidak ada baris peserta yang terbaca. Pastikan kolom sesuai template.');
        return;
      }

      const requiredColumns = [
        { key: 'no', label: 'No. Peserta' },
        { key: 'name', label: 'Nama Lengkap' },
        { key: 'className', label: 'Kelas' },
        { key: 'room', label: 'Ruang' },
        { key: 'username', label: 'Username' },
        { key: 'password', label: 'Password' },
      ];
      const warningColumns = requiredColumns
        .map((column) => ({
          label: column.label,
          count: parsed.filter((student) => student[column.key] === '-').length,
        }))
        .filter((column) => column.count > 0);

      setDataWarnings({
        total: warningColumns.reduce((sum, column) => sum + column.count, 0),
        columns: warningColumns,
      });
      setRows(parsed);
      setFileName(file.name);
      toast.success(`${parsed.length} peserta berhasil dibaca dari ${file.name}.`);
    } catch (error) {
      console.error(error);
      toast.error(error.message || 'Gagal membaca file Excel.');
    } finally {
      event.target.value = '';
    }
  };

  const handleSignatureChange = (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      toast.error('Tanda tangan harus berupa file gambar.');
      return;
    }
    if (file.size > 1.5 * 1024 * 1024) {
      toast.error('Ukuran gambar tanda tangan maksimal 1,5 MB.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      updateConfig('signatureDataUrl', String(reader.result || ''));
      toast.success('Gambar tanda tangan siap dipakai.');
    };
    reader.readAsDataURL(file);
    event.target.value = '';
  };

  const handlePrint = () => {
    if (rows.length === 0) {
      toast.error('Unggah Excel peserta terlebih dahulu sebelum mencetak.');
      return;
    }
    window.print();
  };

  if (!authorized) {
    return (
      <div className="min-h-[40vh] grid place-items-center text-sm text-slate-500 dark:text-slate-400">
        Memeriksa hak akses...
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <style dangerouslySetInnerHTML={{ __html: `
        @page { size: ${paper.pageSize}; margin: 8mm; }
        .kartu-sheet {
          width: ${paper.width};
          height: ${paper.height};
          display: grid;
          grid-template-columns: repeat(${paper.columns}, minmax(0, 1fr));
          grid-template-rows: repeat(${paper.rows}, minmax(0, 1fr));
          background: #fff;
          color: #0f172a;
        }
        .kartu-item {
          border: 1px dashed #94a3b8;
          padding: 0;
          display: flex;
          flex-direction: column;
          gap: 0;
          break-inside: avoid;
          overflow: hidden;
          background: #fff;
        }
        .kartu-head {
          display: flex;
          align-items: center;
          gap: 2mm;
          padding: 1.5mm 2.5mm;
          background: #f8fafc;
          border-bottom: 1px solid #cbd5e1;
          box-shadow: inset 0 2px 0 #6366f1;
        }
        .kartu-body {
          flex: 1 1 auto;
          min-height: 0;
          display: flex;
          gap: 2mm;
          padding: 1.8mm 2.5mm 2mm;
        }
        @media print {
          .kartu-sheet {
            width: 100% !important;
            height: ${paper.height} !important;
            box-shadow: none !important;
            border-radius: 0 !important;
          }
          .kartu-item {
            border-color: #94a3b8 !important;
            break-inside: avoid;
            page-break-inside: avoid;
          }
          .kartu-head {
            background: #f8fafc !important;
            box-shadow: inset 0 2px 0 #6366f1 !important;
          }
        }
      ` }} />

      <div className="relative overflow-hidden rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm print-hidden">
        <div aria-hidden className="absolute inset-0 bg-gradient-to-br from-indigo-50 via-white to-violet-50 dark:from-indigo-950/25 dark:via-slate-900 dark:to-violet-950/20" />
        <div aria-hidden className="absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-indigo-500 via-violet-500 to-sky-500" />
        <div className="relative flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-5 py-5">
          <div className="flex items-start gap-3 min-w-0">
            <span className="grid place-items-center w-11 h-11 rounded-xl bg-indigo-100 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-300 shrink-0">
              <IdCard size={22} />
            </span>
            <div className="min-w-0">
              <p className="text-[11px] font-bold uppercase tracking-widest text-indigo-600 dark:text-indigo-400">Administrasi Ujian</p>
              <h1 className="text-xl font-extrabold text-slate-900 dark:text-white">Kartu Ujian Peserta</h1>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Kartu ujian peserta multi-ukuran (A4, F4, Letter, Legal). Data Excel diproses langsung di browser dan password tidak disimpan ke database.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              onClick={handleDownloadTemplate}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold rounded-xl border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 text-emerald-700 hover:bg-emerald-100 dark:bg-emerald-950/30 dark:text-emerald-300 transition-colors"
            >
              <Download size={15} /> Download Template Excel
            </button>
            <button
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold rounded-xl border border-indigo-200 dark:border-indigo-900/60 bg-indigo-50 text-indigo-700 hover:bg-indigo-100 dark:bg-indigo-950/30 dark:text-indigo-300 transition-colors"
            >
              <Upload size={15} /> Unggah Excel
            </button>
            <button
              onClick={handlePrint}
              disabled={rows.length === 0}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold rounded-xl bg-violet-600 text-white hover:bg-violet-700 disabled:opacity-50 disabled:cursor-not-allowed shadow-sm shadow-violet-300/50 dark:shadow-violet-950/40 transition-colors"
            >
              <Printer size={15} /> Cetak / Simpan PDF
            </button>
          </div>
        </div>
        <input ref={fileInputRef} type="file" accept=".xlsx,.xls,.csv" onChange={handleExcelChange} className="hidden" />
      </div>

      <div className="print-hidden rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 shadow-sm ring-1 ring-slate-100 dark:ring-slate-800">
        <div className="flex items-center gap-2 mb-4">
          <span className="grid place-items-center w-8 h-8 rounded-lg bg-sky-100 dark:bg-sky-950/60 text-sky-600 dark:text-sky-300">
            <Building2 size={17} />
          </span>
          <div>
            <h2 className="text-sm font-extrabold text-slate-800 dark:text-slate-100">Identitas & Pengaturan Cetak</h2>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">Logo mengikuti pengaturan website. Nama instansi otomatis terisi dan tetap bisa diubah.</p>
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <label className="space-y-1">
            <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Nama Instansi / Sekolah</span>
            <input value={config.institution} onChange={(e) => updateConfig('institution', e.target.value)} placeholder={sanitizeInstitutionName(branding.site_name) || 'Nama sekolah / instansi'} className={inputCls} />
          </label>
          <label className="space-y-1">
            <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Ukuran Kertas Cetak</span>
            <select value={paperSize} onChange={(e) => setPaperSize(e.target.value)} className={inputCls}>
              {Object.entries(PAPER_SIZES).map(([key, item]) => (
                <option key={key} value={key}>{item.label}</option>
              ))}
            </select>
          </label>
        </div>

        <div className="mt-4 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/60 dark:bg-slate-800/30 p-3 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-[11px] font-extrabold uppercase tracking-wider text-slate-600 dark:text-slate-300">Opsi Konten Kartu</p>
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 text-[11px]">
              <Settings2 size={13} /> {paper.columns} × {paper.rows} kartu / lembar ({cardsPerSheet} kartu)
            </span>
          </div>

          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/60 p-2.5 space-y-1.5">
              <label className="flex items-center gap-2 text-xs font-bold text-slate-600 dark:text-slate-300">
                <input type="checkbox" checked={showAcademicYear} onChange={(e) => setShowAcademicYear(e.target.checked)} className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500" />
                Tampilkan Tahun Pelajaran (TP)
              </label>
              <input value={config.academicYear} onChange={(e) => updateConfig('academicYear', e.target.value)} disabled={!showAcademicYear} placeholder="2026/2027" className={`${inputCls} disabled:opacity-50`} />
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/60 p-2.5 space-y-1.5">
              <label className="flex items-center gap-2 text-xs font-bold text-slate-600 dark:text-slate-300">
                <input type="checkbox" checked={showWave} onChange={(e) => setShowWave(e.target.checked)} className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500" />
                Tampilkan Gelombang / Sesi
              </label>
              <input value={config.defaultWave} onChange={(e) => updateConfig('defaultWave', e.target.value)} disabled={!showWave} placeholder="Fallback jika Excel kosong" className={`${inputCls} disabled:opacity-50`} />
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/60 p-2.5 flex flex-col justify-center gap-2">
              <label className="flex items-center gap-2 text-xs font-bold text-slate-600 dark:text-slate-300">
                <input type="checkbox" checked={showClass} onChange={(e) => setShowClass(e.target.checked)} className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500" />
                Tampilkan Kelas
              </label>
              <label className="flex items-center gap-2 text-xs font-bold text-slate-600 dark:text-slate-300">
                <input type="checkbox" checked={showRoom} onChange={(e) => setShowRoom(e.target.checked)} className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500" />
                Tampilkan Ruang
              </label>
            </div>

            <label className="flex items-center gap-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/60 p-2.5 text-xs font-bold text-slate-600 dark:text-slate-300">
              <input type="checkbox" checked={showPhoto} onChange={(e) => setShowPhoto(e.target.checked)} className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500" />
              Tampilkan Kotak Foto Siswa (3×4)
            </label>

            <label className="flex items-center gap-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/60 p-2.5 text-xs font-bold text-slate-600 dark:text-slate-300">
              <input type="checkbox" checked={showSignature} onChange={(e) => setShowSignature(e.target.checked)} className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500" />
              Tampilkan Tanda Tangan Kepala Sekolah
            </label>

            <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/60 p-2.5 space-y-1.5 sm:col-span-2 lg:col-span-3">
              <label className="flex items-center gap-2 text-xs font-bold text-slate-600 dark:text-slate-300">
                <input type="checkbox" checked={showNote} onChange={(e) => setShowNote(e.target.checked)} className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500" />
                Catatan / Tata Tertib Singkat Bawah Kartu
              </label>
              <input value={config.noteText} onChange={(e) => updateConfig('noteText', e.target.value)} disabled={!showNote} placeholder="Harap membawa kartu ini saat ujian berlangsung." className={`${inputCls} disabled:opacity-50`} />
            </div>
          </div>
        </div>

        {showSignature && (
          <div className="mt-4 grid gap-3 rounded-xl border border-violet-200 dark:border-violet-900/60 bg-violet-50/60 dark:bg-violet-950/20 p-3 sm:grid-cols-3">
            <label className="space-y-1">
              <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Nama Kepala Sekolah</span>
              <input value={config.headName} onChange={(e) => updateConfig('headName', e.target.value)} placeholder="Nama dan gelar" className={inputCls} />
            </label>
            <label className="space-y-1">
              <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">NIP (opsional)</span>
              <input value={config.headNip} onChange={(e) => updateConfig('headNip', e.target.value)} placeholder="NIP" className={inputCls} />
            </label>
            <div className="space-y-1">
              <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Gambar Tanda Tangan / Stempel</span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => signatureInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-bold rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors"
                >
                  <ImagePlus size={15} /> Pilih Gambar
                </button>
                {config.signatureDataUrl ? (
                  <>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={config.signatureDataUrl} alt="Tanda tangan" className="h-10 max-w-24 object-contain rounded-lg border border-slate-200 dark:border-slate-700 bg-white" />
                    <button
                      type="button"
                      onClick={() => updateConfig('signatureDataUrl', '')}
                      className="p-2 rounded-lg text-rose-600 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/40"
                      title="Hapus tanda tangan"
                    >
                      <Trash2 size={15} />
                    </button>
                  </>
                ) : (
                  <span className="text-[11px] text-slate-400">Belum ada gambar</span>
                )}
              </div>
              <input ref={signatureInputRef} type="file" accept="image/png,image/jpeg" onChange={handleSignatureChange} className="hidden" />
            </div>
          </div>
        )}

        <div className="mt-4 flex flex-wrap items-center gap-2 text-[11px]">
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 text-slate-600 dark:text-slate-300">
            <FileSpreadsheet size={13} /> {fileName || 'Belum ada file Excel diunggah'}
          </span>
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300">
            <Users size={13} /> {rows.length} peserta
          </span>
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border border-violet-200 dark:border-violet-900/60 bg-violet-50 dark:bg-violet-950/30 text-violet-700 dark:text-violet-300">
            {sheets.length} lembar {paperSize}
          </span>
          {rows.length > 0 && (
            <button onClick={() => { setRows([]); setFileName(''); setDataWarnings({ total: 0, columns: [] }); }} className="ml-auto inline-flex items-center gap-1 text-rose-600 dark:text-rose-300 hover:underline">
              <Trash2 size={13} /> Bersihkan data
            </button>
          )}
        </div>
      </div>

      {rows.length > 0 && dataWarnings.total > 0 && (
        <div className="print-hidden flex items-start gap-3 rounded-2xl border border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/30 px-4 py-3.5">
          <span className="mt-0.5 grid place-items-center w-8 h-8 rounded-lg bg-amber-100 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 shrink-0">
            <TriangleAlert size={17} />
          </span>
          <div className="min-w-0">
            <p className="text-sm font-extrabold text-amber-800 dark:text-amber-200">
              Perhatian: Ditemukan {dataWarnings.total} data bernilai &apos;-&apos; (kosong).
            </p>
            <p className="text-xs text-amber-700/90 dark:text-amber-300/90 mt-0.5">
              Hal ini terjadi karena kolom pada Excel belum diisi atau nama header kolom tidak sesuai template. Silakan periksa kembali file Excel Anda jika diperlukan. Kartu tetap dapat dicetak.
            </p>
            <p className="text-[11px] font-semibold text-amber-700 dark:text-amber-300 mt-1.5">
              Kolom kosong: {dataWarnings.columns.map((column) => `${column.label} (${column.count})`).join(', ')}
            </p>
          </div>
        </div>
      )}

      {rows.length === 0 ? (
        <div className="print-hidden rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-900/40 p-10 text-center">
          <span className="mx-auto grid place-items-center w-14 h-14 rounded-2xl bg-white dark:bg-slate-800 text-slate-400 border border-slate-200 dark:border-slate-700">
            <FileSpreadsheet size={26} />
          </span>
          <p className="mt-3 text-sm font-bold text-slate-700 dark:text-slate-200">Belum ada data peserta</p>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">Unduh template, isi data siswa, lalu unggah kembali file Excel-nya.</p>
        </div>
      ) : (
        <div id="print-area" className="space-y-6">
          {sheets.map((sheet, sheetIndex) => (
            <div key={`sheet-${sheetIndex}`} className="print-page rounded-2xl border border-slate-200 dark:border-slate-700 bg-white p-3 shadow-sm overflow-x-auto">
              <div className="kartu-sheet mx-auto">
                {sheet.map((student, rowIndex) => {
                  const hasRightPane = showPhoto || showSignature;
                  return (
                    <div key={`${student.username}-${sheetIndex}-${rowIndex}`} className="kartu-item">
                      <div className="kartu-head">
                        {branding.site_logo ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={branding.site_logo} alt="Logo instansi" className="h-7 w-7 object-contain shrink-0" />
                        ) : (
                          <span className="grid place-items-center h-7 w-7 rounded-full border border-slate-300 text-[6px] font-bold text-slate-400 shrink-0">LOGO</span>
                        )}
                        <div className="min-w-0 flex-1">
                          <p className="text-[8px] font-extrabold uppercase tracking-wide leading-tight line-clamp-1 text-slate-900">
                            {sanitizeInstitutionName(config.institution || branding.site_name) || 'NAMA INSTANSI / SEKOLAH'}
                          </p>
                          <p className="text-[6px] font-bold uppercase tracking-[0.18em] leading-tight text-indigo-700">
                            KARTU UJIAN PESERTA{showAcademicYear && config.academicYear.trim() ? ` • TP ${config.academicYear.trim()}` : ''}
                          </p>
                        </div>
                        <span className="shrink-0 rounded-full border border-indigo-200 bg-indigo-100 px-1.5 py-0.5 text-[6px] font-extrabold tracking-wide text-indigo-700 tabular-nums">
                          No. Peserta: {displayCardValue(student.no)}
                        </span>
                      </div>

                      <div className="kartu-body">
                        <div className="min-w-0 flex-1 flex flex-col justify-between gap-1">
                          <div className="min-w-0">
                            <p className="text-[6px] font-bold uppercase tracking-wider text-slate-500">Nama Lengkap</p>
                            <p className="text-[10px] font-extrabold leading-tight line-clamp-1 text-slate-900">{student.name}</p>
                            <div className="mt-0.5 flex flex-wrap items-center gap-1 text-[6px] font-bold text-slate-600">
                              {showClass && <span className="rounded border border-slate-200 bg-slate-50 px-1 py-0.5 truncate max-w-[24mm]">Kelas {displayCardValue(student.className)}</span>}
                              {showRoom && <span className="rounded border border-slate-200 bg-slate-50 px-1 py-0.5 truncate max-w-[20mm]">Ruang {displayCardValue(student.room)}</span>}
                              {showWave && (
                                <span className="rounded border border-slate-200 bg-slate-50 px-1 py-0.5 truncate max-w-[28mm]">
                                  Gelombang {displayCardValue(student.wave === '-' ? config.defaultWave : student.wave)}
                                </span>
                              )}
                            </div>
                          </div>

                          <div className="grid grid-cols-2 gap-1.5">
                            <div className="min-w-0 rounded border border-slate-200 bg-slate-50 px-1.5 py-1">
                              <p className="text-[5px] font-bold uppercase tracking-wider text-slate-500">Username</p>
                              <p className="truncate font-mono text-[7.5px] font-extrabold text-slate-900">{student.username || '-'}</p>
                            </div>
                            <div className="min-w-0 rounded border border-slate-200 bg-slate-50 px-1.5 py-1">
                              <p className="text-[5px] font-bold uppercase tracking-wider text-slate-500">Password</p>
                              <p className="truncate font-mono text-[7.5px] font-extrabold text-slate-900">{student.password || '-'}</p>
                            </div>
                          </div>
                          {showNote && config.noteText.trim() && (
                            <p className="border-t border-slate-100 pt-0.5 text-[5.5px] text-slate-500 truncate">
                              {config.noteText.trim()}
                            </p>
                          )}
                        </div>

                        {hasRightPane && (
                          <div
                            className={`shrink-0 flex flex-col items-center ${showPhoto && showSignature ? 'justify-between' : showSignature ? 'justify-end' : 'justify-center'}`}
                            style={{ width: showPhoto || showSignature ? (showPhoto && showSignature ? '24mm' : showPhoto ? '14mm' : '24mm') : 0 }}
                          >
                            {showPhoto && (
                              <div className="w-[13mm] h-[17mm] rounded border border-slate-300 overflow-hidden bg-slate-50 grid place-items-center">
                                {student.photoUrl ? (
                                  // eslint-disable-next-line @next/next/no-img-element
                                  <img src={student.photoUrl} alt={`Foto ${student.name}`} className="h-full w-full object-cover" />
                                ) : (
                                  <span className="text-[6px] text-slate-400 text-center leading-tight px-0.5">FOTO<br />3 × 4</span>
                                )}
                              </div>
                            )}

                            {showSignature && (
                              <div className="text-center leading-tight w-full">
                                <p className="text-[5.5px] text-slate-500">Kepala Sekolah</p>
                                {config.signatureDataUrl ? (
                                  // eslint-disable-next-line @next/next/no-img-element
                                  <img src={config.signatureDataUrl} alt="TTD" className="mx-auto h-4 max-w-20 object-contain" />
                                ) : (
                                  <div className="h-4" />
                                )}
                                <p className="text-[6px] font-bold text-slate-800 truncate">{config.headName || '................'}</p>
                                {config.headNip && <p className="text-[5px] text-slate-500 truncate">NIP. {config.headNip}</p>}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
                {Array.from({ length: Math.max(0, cardsPerSheet - sheet.length) }).map((_, emptyIndex) => (
                  <div key={`empty-${emptyIndex}`} className="kartu-item opacity-0" aria-hidden />
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
