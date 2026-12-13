'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { sanitizeInstitutionName } from '@/app/lib/utils';
import { useLanguage } from '@/app/context/LanguageContext';
import {
  CalendarClock,
  CalendarDays,
  CheckSquare,
  ChevronDown,
  ChevronUp,
  FileSpreadsheet,
  FileText,
  Layers,
  ListChecks,
  NotebookPen,
  PenLine,
  Plus,
  Printer,
  RotateCcw,
  Settings2,
  Trash2,
  Wand2,
} from 'lucide-react';

const inputCls =
  'w-full px-3 py-2 text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-violet-400 dark:focus:border-violet-600 transition-colors';

const PAPER_SIZES = {
  A4: { label: 'A4 (210 × 297 mm)', w: 210, h: 297 },
  F4: { label: 'F4 / Folio (215 × 330 mm)', w: 215, h: 330 },
  Letter: { label: 'Letter (216 × 279 mm)', w: 216, h: 279 },
  Legal: { label: 'Legal (216 × 356 mm)', w: 216, h: 356 },
};

const TABLE_FONTS = {
  small: { label: 'Kecil', px: 9 },
  medium: { label: 'Sedang', px: 10.5 },
  large: { label: 'Besar', px: 12 },
};

const COLUMN_DEFS = [
  { key: 'no', label: 'No', width: '11mm' },
  { key: 'date', label: 'Hari / Tanggal', width: '38mm' },
  { key: 'time', label: 'Waktu / Pukul', width: '30mm' },
  { key: 'session', label: 'Sesi / Gelombang', width: '26mm' },
  { key: 'subject', label: 'Mata Pelajaran', width: '' },
  { key: 'classes', label: 'Kelas Peserta', width: '34mm' },
  { key: 'duration', label: 'Durasi', width: '18mm' },
  { key: 'note', label: 'Keterangan / Ruang', width: '30mm' },
];

const DEFAULT_COLUMNS = {
  no: true,
  date: true,
  time: true,
  session: false,
  subject: true,
  classes: true,
  duration: false,
  note: true,
};

const DEFAULT_NOTES =
  '1. Peserta wajib hadir 15 menit sebelum ujian dimulai.\n2. Peserta membawa kartu ujian dan alat tulis yang diperlukan.\n3. Peserta tidak diperkenankan membawa alat komunikasi ke dalam ruang ujian.\n4. Keterlambatan peserta tidak menambah waktu ujian.';

const TONE = {
  violet: {
    icon: 'bg-violet-100 dark:bg-violet-950/60 text-violet-600 dark:text-violet-300',
  },
  sky: { icon: 'bg-sky-100 dark:bg-sky-950/60 text-sky-600 dark:text-sky-300' },
  emerald: { icon: 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-600 dark:text-emerald-300' },
  amber: { icon: 'bg-amber-100 dark:bg-amber-950/60 text-amber-600 dark:text-amber-300' },
  indigo: { icon: 'bg-indigo-100 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-300' },
};

let rowSequence = 0;
function makeRowId(prefix) {
  rowSequence += 1;
  return `${prefix}-${Date.now()}-${rowSequence}`;
}

function pad2(value) {
  return String(value).padStart(2, '0');
}

function dateKeyFromValue(value) {
  if (value === null || value === undefined) return '';
  const text = String(value);
  if (!/^\d{4}-\d{2}-\d{2}/.test(text)) return '';
  const key = text.slice(0, 10);
  // MySQL zero-date / nilai placeholder seperti 0001-01-01 dianggap kosong.
  const year = Number(key.slice(0, 4));
  return year >= 1900 ? key : '';
}

function timeKeyFromValue(value) {
  if (value === null || value === undefined) return '';
  const match = String(value).match(/(\d{2}):(\d{2})/);
  return match ? `${match[1]}:${match[2]}` : '';
}

function parseYmd(value) {
  const parts = String(value || '').split('-').map(Number);
  if (parts.length !== 3 || parts.some((part) => !Number.isFinite(part))) return null;
  return new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
}

function ymd(date) {
  return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`;
}

function addDays(date, amount) {
  const next = new Date(date.getTime());
  next.setUTCDate(next.getUTCDate() + amount);
  return next;
}

function addMinutes(time, amount) {
  const [hour, minute] = String(time || '00:00').split(':').map(Number);
  const total = (hour * 60) + minute + (Number(amount) || 0);
  return `${pad2(Math.floor(total / 60) % 24)}:${pad2(total % 60)}`;
}

function durationBetween(start, end) {
  if (!start || !end) return '';
  const [sh, sm] = start.split(':').map(Number);
  const [eh, em] = end.split(':').map(Number);
  const diff = (eh * 60 + em) - (sh * 60 + sm);
  return diff > 0 ? diff : '';
}

function formatDateLong(dateStr, locale) {
  const date = parseYmd(dateStr);
  if (!date) return '........................';
  return new Intl.DateTimeFormat(locale || 'id-ID', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(date);
}

function formatTimeRange(start, end) {
  const left = start ? start.replace(':', '.') : '--.--';
  const right = end ? end.replace(':', '.') : '--.--';
  return `${left} – ${right}`;
}

function classLevel(className) {
  const level = String(className || '').trim().split(/[\s-]+/)[0];
  return level ? level.toUpperCase() : '';
}

function buildExamRow(exam) {
  const date = dateKeyFromValue(exam.start_time);
  return {
    id: makeRowId('exam'),
    kind: 'exam',
    examId: exam.id,
    date,
    start: date ? timeKeyFromValue(exam.start_time) : '',
    end: date ? timeKeyFromValue(exam.end_time) : '',
    session: '',
    subject: exam.subject_name || exam.exam_name || '',
    classes: exam.class_names || '',
    room: '',
    duration: Number(exam.duration_minutes) || '',
  };
}

function buildNoteRow(text = 'Istirahat', afterRow = null) {
  return {
    id: makeRowId('note'),
    kind: 'note',
    examId: null,
    date: afterRow?.date || '',
    start: afterRow?.end || '',
    end: '',
    session: '',
    subject: text,
    classes: '',
    room: '',
    duration: '',
  };
}

function Section({ icon, title, desc, tone = 'violet', children }) {
  const t = TONE[tone] || TONE.violet;
  return (
    <div className="border-t border-slate-100 dark:border-slate-800 pt-4 first:border-t-0 first:pt-0">
      <div className="flex items-center gap-2 mb-3">
        <span className={`grid place-items-center w-8 h-8 rounded-lg ${t.icon}`}>{icon}</span>
        <div>
          <h2 className="text-sm font-extrabold text-slate-800 dark:text-slate-100">{title}</h2>
          {desc && <p className="text-[11px] text-slate-500 dark:text-slate-400">{desc}</p>}
        </div>
      </div>
      {children}
    </div>
  );
}

function Toggle({ label, checked, onChange }) {
  return (
    <label className="flex items-center gap-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/60 p-2.5 text-xs font-bold text-slate-600 dark:text-slate-300">
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
        className="h-4 w-4 rounded border-slate-300 text-violet-600 focus:ring-violet-500"
      />
      {label}
    </label>
  );
}

function Field({ label, hint, children }) {
  return (
    <label className="space-y-1">
      <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">{label}</span>
      {children}
      {hint && <span className="block text-[10px] text-slate-400 dark:text-slate-500">{hint}</span>}
    </label>
  );
}

export default function JadwalUjianPage() {
  const router = useRouter();
  const { fmt, dateLocale } = useLanguage();

  const [authorized, setAuthorized] = useState(false);
  const [loading, setLoading] = useState(true);
  const [exams, setExams] = useState([]);
  const [classes, setClasses] = useState([]);
  const [selectedIds, setSelectedIds] = useState([]);
  const [filter, setFilter] = useState('all');
  const [rows, setRows] = useState([]);

  const [branding, setBranding] = useState({ site_name: '', site_logo: '/favicon.ico' });
  const [institution, setInstitution] = useState('');
  const [addressLine, setAddressLine] = useState('');
  const [documentTitle, setDocumentTitle] = useState('JADWAL PENILAIAN SUMATIF AKHIR SEMESTER (PSAS)');
  const [documentSubtitle, setDocumentSubtitle] = useState('TAHUN PELAJARAN 2026/2027');
  const [groupLabel, setGroupLabel] = useState('');

  const [columns, setColumns] = useState(DEFAULT_COLUMNS);
  const [paperSize, setPaperSize] = useState('A4');
  const [orientation, setOrientation] = useState('portrait');
  const [fontSize, setFontSize] = useState('medium');

  const [showIssuedDate, setShowIssuedDate] = useState(true);
  const [signPlaceDate, setSignPlaceDate] = useState('');
  const [showSignBlock, setShowSignBlock] = useState(true);
  const [signerTitle, setSignerTitle] = useState('Kepala Sekolah');
  const [signerName, setSignerName] = useState('');
  const [signerNip, setSignerNip] = useState('');
  const [showLeftSigner, setShowLeftSigner] = useState(false);
  const [leftSignerTitle, setLeftSignerTitle] = useState('Ketua Panitia Ujian');
  const [leftSignerName, setLeftSignerName] = useState('');
  const [leftSignerNip, setLeftSignerNip] = useState('');
  const [showNotes, setShowNotes] = useState(true);
  const [notesText, setNotesText] = useState(DEFAULT_NOTES);

  const [gen, setGen] = useState({
    startDate: '',
    perDay: '2',
    startTime: '07:30',
    gap: '15',
    fallbackDuration: '90',
    skipSunday: true,
    holidays: '',
  });

  const initializedRows = useRef(false);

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
      .then((payload) => {
        if (!active || !payload?.user) return;
        if (payload.user.roleName !== 'admin' && payload.user.roleName !== 'teacher') {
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
      .then((payload) => {
        setBranding((prev) => ({ ...prev, ...payload }));
        setInstitution((prev) => prev || sanitizeInstitutionName(payload?.site_name));
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    const now = new Date();
    const todayKey = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
    // Nilai tanggal hari ini diisi setelah mount agar tidak hydration mismatch.
    setGen((prev) => ({ ...prev, startDate: prev.startDate || todayKey }));
    const pretty = new Intl.DateTimeFormat('id-ID', {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    }).format(now);
    setSignPlaceDate((prev) => prev || pretty);
  }, []);

  useEffect(() => {
    if (!authorized) return;
    let active = true;
    setLoading(true);
    fetch('/api/administrasi/jadwal')
      .then(async (res) => {
        const payload = await res.json();
        if (!res.ok) throw new Error(payload.message || 'Gagal memuat data jadwal');
        return payload;
      })
      .then((payload) => {
        if (!active) return;
        const list = payload.exams || [];
        setExams(list);
        setClasses(payload.classes || []);
        setSelectedIds(list.map((exam) => String(exam.id)));
        setRows(list.map((exam) => buildExamRow(exam)));
        initializedRows.current = true;
      })
      .catch((error) => toast.error(error.message))
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [authorized]);

  const filteredExams = useMemo(() => {
    if (filter === 'all') return exams;
    if (filter.startsWith('level:')) {
      const level = filter.slice('level:'.length);
      return exams.filter((exam) => (exam.classes || []).some((item) => classLevel(item.class_name) === level));
    }
    if (filter.startsWith('class:')) {
      const classId = filter.slice('class:'.length);
      return exams.filter((exam) => (exam.classes || []).some((item) => String(item.id) === classId));
    }
    return exams;
  }, [exams, filter]);

  const levelOptions = useMemo(() => {
    const levels = new Set();
    exams.forEach((exam) => {
      (exam.classes || []).forEach((item) => {
        const level = classLevel(item.class_name);
        if (level) levels.add(level);
      });
    });
    return [...levels].sort((a, b) => a.localeCompare(b, 'id'));
  }, [exams]);

  // Sinkronkan baris ketika pilihan ujian berubah: baris lama yang tetap
  // terpilih dipertahankan (termasuk override manual), ujian baru ditambahkan
  // di akhir, dan baris catatan tidak pernah dihapus otomatis.
  useEffect(() => {
    if (!initializedRows.current) return;
    const selectedSet = new Set(selectedIds.map((id) => String(id)));
    setRows((prev) => {
      const next = prev.filter((row) => row.kind !== 'exam' || selectedSet.has(String(row.examId)));
      const existing = new Set(next.filter((row) => row.kind === 'exam').map((row) => String(row.examId)));
      exams.forEach((exam) => {
        if (selectedSet.has(String(exam.id)) && !existing.has(String(exam.id))) {
          next.push(buildExamRow(exam));
        }
      });
      return next;
    });
  }, [selectedIds, exams]);

  const selectedSet = useMemo(() => new Set(selectedIds.map((id) => String(id))), [selectedIds]);

  const visibleColumns = useMemo(
    () => COLUMN_DEFS.filter((column) => columns[column.key]),
    [columns],
  );
  const columnCount = Math.max(1, visibleColumns.length);

  const paper = PAPER_SIZES[paperSize] || PAPER_SIZES.A4;
  const tableFont = (TABLE_FONTS[fontSize] || TABLE_FONTS.medium).px;
  const pageWidth = orientation === 'landscape' ? paper.h : paper.w;
  const pageHeight = orientation === 'landscape' ? paper.w : paper.h;

  const updateRow = useCallback((id, patch) => {
    setRows((prev) => prev.map((row) => (row.id === id ? { ...row, ...patch } : row)));
  }, []);

  const moveRow = useCallback((index, direction) => {
    setRows((prev) => {
      const target = index + direction;
      if (target < 0 || target >= prev.length) return prev;
      const next = [...prev];
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
  }, []);

  const removeRow = useCallback((id) => {
    setRows((prev) => prev.filter((row) => row.id !== id));
  }, []);

  const addNoteRow = useCallback((afterIndex) => {
    setRows((prev) => {
      const anchor = prev[afterIndex] || null;
      const next = [...prev];
      next.splice(afterIndex + 1, 0, buildNoteRow('Istirahat', anchor));
      return next;
    });
    toast.success('Baris catatan ditambahkan. Silakan ubah teksnya pada editor baris.');
  }, []);

  const toggleExam = useCallback((examId) => {
    const key = String(examId);
    setSelectedIds((prev) => (prev.includes(key) ? prev.filter((id) => id !== key) : [...prev, key]));
  }, []);

  const selectAllVisible = useCallback(() => {
    setSelectedIds((prev) => {
      const merged = new Set(prev.map((id) => String(id)));
      filteredExams.forEach((exam) => merged.add(String(exam.id)));
      return [...merged];
    });
  }, [filteredExams]);

  const clearAll = useCallback(() => {
    setSelectedIds([]);
  }, []);

  const generateSchedule = useCallback(() => {
    const examRows = rows.filter((row) => row.kind === 'exam');
    if (examRows.length === 0) {
      toast.error('Pilih minimal satu ujian sebelum membuat tanggal otomatis.');
      return;
    }
    let cursor = parseYmd(gen.startDate);
    if (!cursor) {
      toast.error('Isi tanggal mulai ujian terlebih dahulu.');
      return;
    }
    const perDay = Math.min(10, Math.max(1, Number.parseInt(gen.perDay, 10) || 1));
    const startTime = timeKeyFromValue(gen.startTime) || '07:30';
    const gap = Math.max(0, Number.parseInt(gen.gap, 10) || 0);
    const fallbackDuration = Math.max(5, Number.parseInt(gen.fallbackDuration, 10) || 90);
    const holidays = new Set(
      String(gen.holidays || '')
        .split(/[\s,;]+/)
        .map((item) => item.trim())
        .filter((item) => /^\d{4}-\d{2}-\d{2}$/.test(item)),
    );

    const isSkipped = (date) => {
      if (gen.skipSunday && date.getUTCDay() === 0) return true;
      return holidays.has(ymd(date));
    };

    const patches = {};
    let slot = 0;
    let cursorTime = startTime;

    examRows.forEach((row) => {
      while (isSkipped(cursor)) {
        cursor = addDays(cursor, 1);
        slot = 0;
      }
      if (slot === 0) cursorTime = startTime;
      const duration = Number(row.duration) > 0 ? Number(row.duration) : fallbackDuration;
      const start = cursorTime;
      const end = addMinutes(start, duration);
      patches[row.id] = { date: ymd(cursor), start, end };
      cursorTime = addMinutes(end, gap);
      slot += 1;
      if (slot >= perDay) {
        cursor = addDays(cursor, 1);
        slot = 0;
      }
    });

    setRows((prev) => prev.map((row) => (
      patches[row.id] ? { ...row, ...patches[row.id] } : row
    )));
    toast.success(`${examRows.length} baris ujian dijadwalkan otomatis (${perDay} mapel/hari).`);
  }, [rows, gen]);

  const resetToDb = useCallback(() => {
    const fresh = exams
      .filter((exam) => selectedSet.has(String(exam.id)))
      .map((exam) => buildExamRow(exam));
    setRows(fresh);
    toast.success('Jadwal dikembalikan ke data database. Override dan catatan dihapus.');
  }, [exams, selectedSet]);

  const durationLabel = useCallback((row) => {
    const fromRange = durationBetween(row.start, row.end);
    const minutes = fromRange || row.duration;
    return minutes ? `${minutes} mnt` : '-';
  }, []);

  const exportRows = useCallback(() => {
    const header = ['No', 'Hari / Tanggal', 'Waktu / Pukul', 'Sesi / Gelombang', 'Mata Pelajaran', 'Kelas Peserta', 'Durasi', 'Keterangan / Ruang'];
    let counter = 0;
    const body = rows.map((row) => {
      if (row.kind === 'note') {
        return ['', formatDateLong(row.date, dateLocale), formatTimeRange(row.start, row.end), '', row.subject, '', '', row.room];
      }
      counter += 1;
      return [
        counter,
        formatDateLong(row.date, dateLocale),
        formatTimeRange(row.start, row.end),
        row.session,
        row.subject,
        row.classes,
        durationLabel(row),
        row.room,
      ];
    });
    return [header, ...body];
  }, [rows, dateLocale, durationLabel]);

  const handleExportCsv = useCallback(() => {
    if (rows.length === 0) {
      toast.error('Belum ada baris jadwal untuk diekspor.');
      return;
    }
    const data = exportRows();
    const csv = data
      .map((line) => line.map((cell) => `"${String(cell ?? '').replace(/"/g, '""')}"`).join(','))
      .join('\r\n');
    const blob = new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'jadwal-ujian.csv';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    toast.success('Jadwal diekspor ke CSV.');
  }, [rows.length, exportRows]);

  const handleExportExcel = useCallback(async () => {
    if (rows.length === 0) {
      toast.error('Belum ada baris jadwal untuk diekspor.');
      return;
    }
    try {
      const XLSX = await import('xlsx');
      const data = exportRows();
      const worksheet = XLSX.utils.aoa_to_sheet(data);
      worksheet['!cols'] = [{ wch: 6 }, { wch: 30 }, { wch: 18 }, { wch: 20 }, { wch: 34 }, { wch: 30 }, { wch: 12 }, { wch: 24 }];
      const workbook = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(workbook, worksheet, 'Jadwal Ujian');
      XLSX.writeFile(workbook, 'jadwal-ujian.xlsx');
      toast.success('Jadwal diekspor ke Excel.');
    } catch (error) {
      console.error(error);
      toast.error('Gagal mengekspor Excel.');
    }
  }, [rows.length, exportRows]);

  const handlePrint = useCallback(() => {
    if (rows.length === 0) {
      toast.error('Belum ada baris jadwal untuk dicetak.');
      return;
    }
    window.print();
  }, [rows.length]);

  if (!authorized) {
    return (
      <div className="min-h-[40vh] grid place-items-center text-sm text-slate-500 dark:text-slate-400">
        Memeriksa hak akses...
      </div>
    );
  }

  const selectedCount = selectedIds.length;

  return (
    <div className="space-y-5">
      <style dangerouslySetInnerHTML={{ __html: `
        @page { size: ${paper.w}mm ${paper.h}mm ${orientation}; margin: 8mm; }
        .jadwal-paper {
          --jf: ${tableFont}px;
          width: ${pageWidth - 16}mm;
          min-height: ${pageHeight - 16}mm;
          margin: 0 auto;
          background: #fff;
          color: #0f172a;
          padding: 6mm 6mm 8mm;
          font-family: Arial, Helvetica, sans-serif;
        }
        .jadwal-inst { font-size: calc(var(--jf) * 1.2); }
        .jadwal-title { font-size: calc(var(--jf) * 1.55); }
        .jadwal-subtitle { font-size: calc(var(--jf) * 1.02); }
        .jadwal-table { width: 100%; border-collapse: collapse; }
        .jadwal-table th,
        .jadwal-table td {
          border: 1px solid #334155;
          padding: 3.5px 5px;
          font-size: var(--jf);
          vertical-align: middle;
        }
        .jadwal-table th { background: #e2e8f0; font-weight: 700; text-align: center; }
        .jadwal-table thead { display: table-header-group; }
        .jadwal-table tr { break-inside: avoid; page-break-inside: avoid; }
        .jadwal-note td { background: #fef3c7; font-style: italic; }
        @media print {
          .jadwal-paper {
            width: 100%;
            min-height: 0;
            box-shadow: none !important;
            border: 0 !important;
            padding: 0 !important;
          }
        }
      ` }} />

      <div className="relative overflow-hidden rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm print-hidden">
        <div aria-hidden className="absolute inset-0 bg-gradient-to-br from-violet-50 via-white to-indigo-50 dark:from-violet-950/25 dark:via-slate-900 dark:to-indigo-950/20" />
        <div aria-hidden className="absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-violet-500 via-indigo-500 to-sky-500" />
        <div className="relative flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-5 py-5">
          <div className="flex items-start gap-3 min-w-0">
            <span className="grid place-items-center w-11 h-11 rounded-xl bg-violet-100 dark:bg-violet-950/60 text-violet-600 dark:text-violet-300 shrink-0">
              <CalendarClock size={22} />
            </span>
            <div className="min-w-0">
              <p className="text-[11px] font-bold uppercase tracking-widest text-violet-600 dark:text-violet-400">Administrasi Ujian</p>
              <h1 className="text-xl font-extrabold text-slate-900 dark:text-white">Jadwal Ujian Otomatis</h1>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Ambil ujian dari database, atur tanggal dan sesi, lalu cetak atau ekspor jadwal resmi sekolah.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              onClick={resetToDb}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors"
            >
              <RotateCcw size={15} /> Reset ke Data DB
            </button>
            <button
              onClick={handleExportCsv}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold rounded-xl border border-sky-200 dark:border-sky-900/60 bg-sky-50 text-sky-700 hover:bg-sky-100 dark:bg-sky-950/30 dark:text-sky-300 transition-colors"
            >
              <FileText size={15} /> CSV
            </button>
            <button
              onClick={handleExportExcel}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold rounded-xl border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 text-emerald-700 hover:bg-emerald-100 dark:bg-emerald-950/30 dark:text-emerald-300 transition-colors"
            >
              <FileSpreadsheet size={15} /> Excel
            </button>
            <button
              onClick={handlePrint}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold rounded-xl bg-violet-600 text-white hover:bg-violet-700 shadow-sm shadow-violet-300/50 dark:shadow-violet-950/40 transition-colors"
            >
              <Printer size={15} /> Cetak Jadwal
            </button>
          </div>
        </div>
      </div>

      <div className="print-hidden rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 shadow-sm ring-1 ring-slate-100 dark:ring-slate-800 space-y-5">
        <Section
          icon={<CheckSquare size={16} />}
          title="Sumber Data Ujian"
          desc="Daftar diambil otomatis dari database ujian. Centang ujian yang ingin dimasukkan ke dokumen."
          tone="indigo"
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Filter Kelas / Jenjang">
              <select value={filter} onChange={(event) => setFilter(event.target.value)} className={inputCls}>
                <option value="all">Semua Kelas</option>
                {levelOptions.length > 0 && (
                  <optgroup label="Jenjang">
                    {levelOptions.map((level) => (
                      <option key={`level-${level}`} value={`level:${level}`}>{level}</option>
                    ))}
                  </optgroup>
                )}
                <optgroup label="Kelas Spesifik">
                  {classes.map((item) => (
                    <option key={`class-${item.id}`} value={`class:${item.id}`}>{item.class_name}</option>
                  ))}
                </optgroup>
              </select>
            </Field>
            <div className="flex items-end gap-2">
              <button
                onClick={selectAllVisible}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-bold rounded-xl border border-indigo-200 dark:border-indigo-900/60 bg-indigo-50 text-indigo-700 hover:bg-indigo-100 dark:bg-indigo-950/30 dark:text-indigo-300 transition-colors"
              >
                <ListChecks size={15} /> Pilih Semua
              </button>
              <button
                onClick={clearAll}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-bold rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors"
              >
                Kosongkan
              </button>
              <span className="ml-auto text-[11px] font-bold text-slate-500 dark:text-slate-400 tabular-nums">
                {selectedCount} ujian dipilih
              </span>
            </div>
          </div>

          <div className="mt-3 max-h-64 overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-700 divide-y divide-slate-100 dark:divide-slate-800">
            {loading ? (
              <p className="p-4 text-xs text-slate-500 dark:text-slate-400">Memuat ujian...</p>
            ) : filteredExams.length === 0 ? (
              <p className="p-4 text-xs text-slate-500 dark:text-slate-400">
                Belum ada ujian pada filter ini.
              </p>
            ) : filteredExams.map((exam) => {
              const checked = selectedSet.has(String(exam.id));
              const startKey = dateKeyFromValue(exam.start_time);
              const schedule = startKey
                ? `${fmt.date(exam.start_time)} • ${fmt.time(exam.start_time)}${exam.end_time ? ` – ${fmt.time(exam.end_time)}` : ''}`
                : 'Belum ada jadwal di database';
              return (
                <label
                  key={exam.id}
                  className={`flex items-start gap-3 p-3 cursor-pointer transition-colors ${checked ? 'bg-violet-50/70 dark:bg-violet-950/20' : 'hover:bg-slate-50 dark:hover:bg-slate-800/50'}`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleExam(exam.id)}
                    className="mt-0.5 h-4 w-4 rounded border-slate-300 text-violet-600 focus:ring-violet-500"
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block text-xs font-extrabold text-slate-800 dark:text-slate-100 truncate">{exam.exam_name}</span>
                    <span className="block text-[11px] text-slate-500 dark:text-slate-400 truncate">
                      {exam.subject_name || 'Tanpa mata pelajaran'}
                      {exam.class_names ? ` • ${exam.class_names}` : ''}
                    </span>
                    <span className="block text-[10px] text-slate-400 dark:text-slate-500 tabular-nums">{schedule}</span>
                  </span>
                  <span className="shrink-0 text-[10px] font-bold px-2 py-0.5 rounded-full border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-500 dark:text-slate-400 tabular-nums">
                    {exam.duration_minutes || 0} mnt
                  </span>
                </label>
              );
            })}
          </div>
        </Section>

        <Section
          icon={<Wand2 size={16} />}
          title="Generator Tanggal Otomatis"
          desc="Bagi seluruh ujian terpilih ke beberapa hari dalam satu klik."
          tone="violet"
        >
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Field label="Tanggal Mulai Ujian">
              <input
                type="date"
                value={gen.startDate}
                onChange={(event) => setGen((prev) => ({ ...prev, startDate: event.target.value }))}
                className={inputCls}
              />
            </Field>
            <Field label="Mapel per Hari" hint="Misal 2 = dua ujian setiap hari.">
              <input
                type="number"
                min="1"
                max="10"
                value={gen.perDay}
                onChange={(event) => setGen((prev) => ({ ...prev, perDay: event.target.value }))}
                className={inputCls}
              />
            </Field>
            <Field label="Jam Mulai Harian">
              <input
                type="time"
                value={gen.startTime}
                onChange={(event) => setGen((prev) => ({ ...prev, startTime: event.target.value }))}
                className={inputCls}
              />
            </Field>
            <Field label="Jeda Antar Ujian (menit)">
              <input
                type="number"
                min="0"
                value={gen.gap}
                onChange={(event) => setGen((prev) => ({ ...prev, gap: event.target.value }))}
                className={inputCls}
              />
            </Field>
            <Field label="Durasi Bawaan (menit)" hint="Dipakai bila durasi ujian di DB kosong.">
              <input
                type="number"
                min="5"
                value={gen.fallbackDuration}
                onChange={(event) => setGen((prev) => ({ ...prev, fallbackDuration: event.target.value }))}
                className={inputCls}
              />
            </Field>
            <Field label="Hari Libur (opsional)" hint="Format YYYY-MM-DD, pisahkan koma.">
              <input
                type="text"
                value={gen.holidays}
                onChange={(event) => setGen((prev) => ({ ...prev, holidays: event.target.value }))}
                placeholder="2026-12-25, 2027-01-01"
                className={inputCls}
              />
            </Field>
            <div className="flex items-end">
              <Toggle
                label="Lewati Hari Minggu"
                checked={gen.skipSunday}
                onChange={(value) => setGen((prev) => ({ ...prev, skipSunday: value }))}
              />
            </div>
            <div className="flex items-end">
              <button
                onClick={generateSchedule}
                className="w-full inline-flex items-center justify-center gap-1.5 px-3.5 py-2.5 text-xs font-bold rounded-xl bg-violet-600 text-white hover:bg-violet-700 shadow-sm shadow-violet-300/50 dark:shadow-violet-950/40 transition-colors"
              >
                <Wand2 size={15} /> Buat Tanggal Otomatis
              </button>
            </div>
          </div>
        </Section>

        <Section
          icon={<PenLine size={16} />}
          title="Kop Surat, Judul & Tanggal Penetapan"
          desc="Logo mengikuti branding website. Seluruh teks kop dapat diubah."
          tone="sky"
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Nama Instansi / Sekolah">
              <input
                value={institution}
                onChange={(event) => setInstitution(event.target.value)}
                placeholder={sanitizeInstitutionName(branding.site_name) || 'Nama sekolah / instansi'}
                className={inputCls}
              />
            </Field>
            <Field label="Alamat / Keterangan Kop" hint="Baris kecil di bawah nama instansi.">
              <input
                value={addressLine}
                onChange={(event) => setAddressLine(event.target.value)}
                placeholder="Jl. Pendidikan No. 1 • Telp. (000) 000000"
                className={inputCls}
              />
            </Field>
            <Field label="Judul Jadwal">
              <input
                value={documentTitle}
                onChange={(event) => setDocumentTitle(event.target.value)}
                placeholder="JADWAL PENILAIAN SUMATIF AKHIR SEMESTER (PSAS)"
                className={inputCls}
              />
            </Field>
            <Field label="Subjudul Jadwal">
              <input
                value={documentSubtitle}
                onChange={(event) => setDocumentSubtitle(event.target.value)}
                placeholder="TAHUN PELAJARAN 2026/2027"
                className={inputCls}
              />
            </Field>
            <Field label="Keterangan Gelombang / Kelompok Kelas" hint="Contoh: Gelombang 1 — Kelas X dan XI.">
              <input
                value={groupLabel}
                onChange={(event) => setGroupLabel(event.target.value)}
                placeholder="Gelombang 1 • Kelas X dan XI"
                className={inputCls}
              />
            </Field>
            <div className="space-y-1">
              <Toggle
                label="Tampilkan Tanggal Penetapan di Kepala Dokumen"
                checked={showIssuedDate}
                onChange={setShowIssuedDate}
              />
              <input
                value={signPlaceDate}
                onChange={(event) => setSignPlaceDate(event.target.value)}
                placeholder="Yogyakarta, 13 Desember 2026"
                className={inputCls}
              />
            </div>
          </div>
        </Section>

        <Section
          icon={<Settings2 size={16} />}
          title="Kolom Tabel, Kertas & Ukuran Huruf"
          desc="Atur kolom yang tampil agar jadwal muat rapi dalam satu halaman."
          tone="emerald"
        >
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
            {COLUMN_DEFS.map((column) => (
              <Toggle
                key={column.key}
                label={column.label}
                checked={Boolean(columns[column.key])}
                onChange={(value) => setColumns((prev) => ({ ...prev, [column.key]: value }))}
              />
            ))}
          </div>
          <div className="mt-3 grid gap-3 sm:grid-cols-3">
            <Field label="Ukuran Kertas">
              <select value={paperSize} onChange={(event) => setPaperSize(event.target.value)} className={inputCls}>
                {Object.entries(PAPER_SIZES).map(([key, item]) => (
                  <option key={key} value={key}>{item.label}</option>
                ))}
              </select>
            </Field>
            <Field label="Orientasi">
              <select value={orientation} onChange={(event) => setOrientation(event.target.value)} className={inputCls}>
                <option value="portrait">Portrait (Tegak)</option>
                <option value="landscape">Landscape (Mendatar)</option>
              </select>
            </Field>
            <Field label="Ukuran Huruf Tabel">
              <select value={fontSize} onChange={(event) => setFontSize(event.target.value)} className={inputCls}>
                {Object.entries(TABLE_FONTS).map(([key, item]) => (
                  <option key={key} value={key}>{item.label}</option>
                ))}
              </select>
            </Field>
          </div>
        </Section>

        <Section
          icon={<NotebookPen size={16} />}
          title="Pengesahan & Catatan Peserta"
          desc="Blok tanda tangan rata kanan, catatan tata tertib di kiri bawah."
          tone="amber"
        >
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <div className="lg:col-span-3 grid gap-2 sm:grid-cols-2">
              <Toggle label="Tampilkan Blok Tanda Tangan (Kanan)" checked={showSignBlock} onChange={setShowSignBlock} />
              <Toggle label="Tampilkan Tanda Tangan Pendamping (Kiri)" checked={showLeftSigner} onChange={setShowLeftSigner} />
            </div>
            {showSignBlock && (
              <>
                <Field label="Jabatan Penanda Tangan">
                  <input value={signerTitle} onChange={(event) => setSignerTitle(event.target.value)} placeholder="Kepala Sekolah" className={inputCls} />
                </Field>
                <Field label="Nama Lengkap">
                  <input value={signerName} onChange={(event) => setSignerName(event.target.value)} placeholder="Nama dan gelar" className={inputCls} />
                </Field>
                <Field label="NIP / NUPTK">
                  <input value={signerNip} onChange={(event) => setSignerNip(event.target.value)} placeholder="NIP / NUPTK" className={inputCls} />
                </Field>
              </>
            )}
            {showLeftSigner && (
              <>
                <Field label="Jabatan Pendamping">
                  <input value={leftSignerTitle} onChange={(event) => setLeftSignerTitle(event.target.value)} placeholder="Ketua Panitia Ujian" className={inputCls} />
                </Field>
                <Field label="Nama Pendamping">
                  <input value={leftSignerName} onChange={(event) => setLeftSignerName(event.target.value)} placeholder="Nama dan gelar" className={inputCls} />
                </Field>
                <Field label="NIP / NUPTK Pendamping">
                  <input value={leftSignerNip} onChange={(event) => setLeftSignerNip(event.target.value)} placeholder="NIP / NUPTK" className={inputCls} />
                </Field>
              </>
            )}
            <div className="lg:col-span-3 space-y-2">
              <Toggle label="Tampilkan Catatan / Tata Tertib Singkat" checked={showNotes} onChange={setShowNotes} />
              <textarea
                value={notesText}
                onChange={(event) => setNotesText(event.target.value)}
                disabled={!showNotes}
                rows={5}
                className={`${inputCls} disabled:opacity-50 resize-y`}
                placeholder="Tata tertib singkat peserta..."
              />
            </div>
          </div>
        </Section>
      </div>

      {/* Editor baris: override manual tanpa menyentuh data ujian di database */}
      <div className="print-hidden rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm ring-1 ring-slate-100 dark:ring-slate-800">
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 sm:px-5 py-3.5 border-b border-slate-100 dark:border-slate-800">
          <div className="flex items-center gap-2">
            <span className="grid place-items-center w-8 h-8 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-300">
              <Layers size={16} />
            </span>
            <div>
              <h2 className="text-sm font-extrabold text-slate-800 dark:text-slate-100">Editor Baris Jadwal</h2>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">Ubah tanggal, jam, sesi, nama mapel tampilan, ruang, atau urutan baris.</p>
            </div>
          </div>
          <button
            onClick={() => addNoteRow(rows.length - 1)}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-bold rounded-xl border border-amber-200 dark:border-amber-900/60 bg-amber-50 text-amber-700 hover:bg-amber-100 dark:bg-amber-950/30 dark:text-amber-300 transition-colors"
          >
            <Plus size={15} /> Tambah Baris Istirahat / Catatan
          </button>
        </div>

        {rows.length === 0 ? (
          <p className="p-5 text-xs text-slate-500 dark:text-slate-400">Belum ada baris. Pilih ujian terlebih dahulu.</p>
        ) : (
          <div className="max-h-[26rem] overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
            {rows.map((row, index) => (
              <div key={row.id} className={`p-3 sm:px-4 ${row.kind === 'note' ? 'bg-amber-50/60 dark:bg-amber-950/20' : ''}`}>
                <div className="flex items-center justify-between gap-2 mb-2">
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-extrabold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                    {row.kind === 'note' ? (
                      <><NotebookPen size={13} /> Catatan</>
                    ) : (
                      <><CalendarDays size={13} /> Baris {rows.slice(0, index + 1).filter((item) => item.kind === 'exam').length}</>
                    )}
                  </span>
                  <div className="flex items-center gap-1">
                    <button
                      onClick={() => moveRow(index, -1)}
                      disabled={index === 0}
                      title="Naikkan baris"
                      className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-40 transition-colors"
                    >
                      <ChevronUp size={14} />
                    </button>
                    <button
                      onClick={() => moveRow(index, 1)}
                      disabled={index === rows.length - 1}
                      title="Turunkan baris"
                      className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-40 transition-colors"
                    >
                      <ChevronDown size={14} />
                    </button>
                    {row.kind === 'exam' ? (
                      <button
                        onClick={() => addNoteRow(index)}
                        title="Sisipkan catatan setelah baris ini"
                        className="p-1.5 rounded-lg border border-amber-200 dark:border-amber-900/60 text-amber-600 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-950/40 transition-colors"
                      >
                        <Plus size={14} />
                      </button>
                    ) : null}
                    <button
                      onClick={() => removeRow(row.id)}
                      title="Hapus baris"
                      className="p-1.5 rounded-lg border border-rose-200 dark:border-rose-900/60 text-rose-600 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition-colors"
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>

                <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-12">
                  <label className="space-y-1 lg:col-span-2">
                    <span className="text-[10px] font-bold text-slate-500 dark:text-slate-400">Tanggal</span>
                    <input
                      type="date"
                      value={row.date}
                      onChange={(event) => updateRow(row.id, { date: event.target.value })}
                      className={`${inputCls} py-1.5 text-xs`}
                    />
                  </label>
                  <label className="space-y-1 lg:col-span-1">
                    <span className="text-[10px] font-bold text-slate-500 dark:text-slate-400">Mulai</span>
                    <input
                      type="time"
                      value={row.start}
                      onChange={(event) => updateRow(row.id, { start: event.target.value })}
                      className={`${inputCls} py-1.5 text-xs`}
                    />
                  </label>
                  <label className="space-y-1 lg:col-span-1">
                    <span className="text-[10px] font-bold text-slate-500 dark:text-slate-400">Selesai</span>
                    <input
                      type="time"
                      value={row.end}
                      onChange={(event) => updateRow(row.id, { end: event.target.value })}
                      className={`${inputCls} py-1.5 text-xs`}
                    />
                  </label>
                  <label className="space-y-1 lg:col-span-2">
                    <span className="text-[10px] font-bold text-slate-500 dark:text-slate-400">Sesi / Gelombang</span>
                    <input
                      type="text"
                      value={row.session}
                      onChange={(event) => updateRow(row.id, { session: event.target.value })}
                      placeholder="Gelombang 1"
                      className={`${inputCls} py-1.5 text-xs`}
                    />
                  </label>
                  <label className="space-y-1 lg:col-span-3">
                    <span className="text-[10px] font-bold text-slate-500 dark:text-slate-400">
                      {row.kind === 'note' ? 'Teks Catatan' : 'Mata Pelajaran (tampilan cetak)'}
                    </span>
                    <input
                      type="text"
                      value={row.subject}
                      onChange={(event) => updateRow(row.id, { subject: event.target.value })}
                      placeholder={row.kind === 'note' ? 'Istirahat' : 'Matematika'}
                      className={`${inputCls} py-1.5 text-xs`}
                    />
                  </label>
                  {row.kind === 'exam' ? (
                    <>
                      <label className="space-y-1 lg:col-span-2">
                        <span className="text-[10px] font-bold text-slate-500 dark:text-slate-400">Kelas Peserta</span>
                        <input
                          type="text"
                          value={row.classes}
                          onChange={(event) => updateRow(row.id, { classes: event.target.value })}
                          placeholder="X, XI"
                          className={`${inputCls} py-1.5 text-xs`}
                        />
                      </label>
                      <label className="space-y-1 lg:col-span-1">
                        <span className="text-[10px] font-bold text-slate-500 dark:text-slate-400">Ruang</span>
                        <input
                          type="text"
                          value={row.room}
                          onChange={(event) => updateRow(row.id, { room: event.target.value })}
                          placeholder="R-01"
                          className={`${inputCls} py-1.5 text-xs`}
                        />
                      </label>
                    </>
                  ) : (
                    <label className="space-y-1 lg:col-span-3">
                      <span className="text-[10px] font-bold text-slate-500 dark:text-slate-400">Keterangan</span>
                      <input
                        type="text"
                        value={row.room}
                        onChange={(event) => updateRow(row.id, { room: event.target.value })}
                        placeholder="Opsional"
                        className={`${inputCls} py-1.5 text-xs`}
                      />
                    </label>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* LIVE PRINT PREVIEW */}
      <div
        id="print-area"
        className="print-page rounded-2xl border border-slate-200 dark:border-slate-700 bg-white p-3 shadow-sm overflow-x-auto"
      >
        <div className="jadwal-paper">
          {/* KOP */}
          <div className="flex items-center gap-4 border-b-[3px] border-double border-slate-900 pb-2.5">
            {branding.site_logo ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={branding.site_logo} alt="Logo instansi" className="h-16 w-16 object-contain shrink-0" />
            ) : (
              <div className="grid place-items-center h-16 w-16 rounded-full border border-slate-300 text-[8px] text-slate-400 shrink-0">LOGO</div>
            )}
            <div className="text-center flex-1 min-w-0">
              <p className="jadwal-inst font-bold uppercase tracking-wide">
                {sanitizeInstitutionName(institution || branding.site_name) || 'NAMA INSTANSI / SEKOLAH'}
              </p>
              {addressLine && <p className="jadwal-subtitle text-slate-600">{addressLine}</p>}
              <p className="jadwal-title font-extrabold uppercase leading-tight mt-1">
                {documentTitle || 'JADWAL UJIAN'}
              </p>
              {documentSubtitle && (
                <p className="jadwal-subtitle font-semibold uppercase tracking-wide text-slate-700">{documentSubtitle}</p>
              )}
              {groupLabel && (
                <p className="jadwal-subtitle font-semibold text-slate-600">{groupLabel}</p>
              )}
            </div>
            <div className="w-16 shrink-0" />
          </div>

          {showIssuedDate && signPlaceDate && (
            <div className="mt-2 flex justify-end">
              <p className="jadwal-subtitle text-slate-700 tabular-nums">{signPlaceDate}</p>
            </div>
          )}

          {/* TABEL JADWAL */}
          <table className="jadwal-table mt-3">
            <colgroup>
              {visibleColumns.map((column) => (
                column.width ? <col key={column.key} style={{ width: column.width }} /> : <col key={column.key} />
              ))}
            </colgroup>
            <thead>
              <tr>
                {visibleColumns.map((column) => (
                  <th key={column.key}>{column.label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={columnCount} className="text-center py-4 text-slate-500">
                    Belum ada jadwal. Pilih ujian pada panel di atas.
                  </td>
                </tr>
              ) : rows.map((row, index) => {
                if (row.kind === 'note') {
                  return (
                    <tr key={row.id} className="jadwal-note">
                      <td colSpan={columnCount} className="text-center">
                        {formatTimeRange(row.start, row.end)} — {row.subject || 'Istirahat'}
                        {row.room ? ` (${row.room})` : ''}
                      </td>
                    </tr>
                  );
                }
                const examNumber = rows.slice(0, index + 1).filter((item) => item.kind === 'exam').length;
                return (
                  <tr key={row.id}>
                    {columns.no && <td className="text-center tabular-nums">{examNumber}</td>}
                    {columns.date && <td>{formatDateLong(row.date, dateLocale)}</td>}
                    {columns.time && <td className="text-right tabular-nums whitespace-nowrap">{formatTimeRange(row.start, row.end)}</td>}
                    {columns.session && <td className="text-center">{row.session || '-'}</td>}
                    {columns.subject && <td className="font-semibold">{row.subject || '-'}</td>}
                    {columns.classes && <td className="text-center">{row.classes || '-'}</td>}
                    {columns.duration && <td className="text-right tabular-nums whitespace-nowrap">{durationLabel(row)}</td>}
                    {columns.note && <td>{row.room || '-'}</td>}
                  </tr>
                );
              })}
            </tbody>
          </table>

          {/* FOOTER: CATATAN KIRI + TANDA TANGAN KANAN */}
          <div className="mt-5 flex items-start justify-between gap-6">
            <div className="flex-1 min-w-0 space-y-5">
              {showNotes && notesText.trim() && (
                <div>
                  <p className="jadwal-subtitle font-extrabold uppercase tracking-wide text-slate-800">Catatan / Tata Tertib Peserta</p>
                  <p className="mt-1 whitespace-pre-line text-slate-700" style={{ fontSize: 'calc(var(--jf) * 0.92)' }}>
                    {notesText.trim()}
                  </p>
                </div>
              )}
              {showLeftSigner && (
                <div className="w-[62mm] text-center">
                  <p className="text-slate-600" style={{ fontSize: 'calc(var(--jf) * 0.92)' }}>{signPlaceDate || '........................'}</p>
                  <p className="font-semibold" style={{ fontSize: 'calc(var(--jf) * 0.92)' }}>{leftSignerTitle || 'Ketua Panitia Ujian'}</p>
                  <div className="h-16" />
                  <p className="font-bold border-t border-slate-500 pt-1" style={{ fontSize: 'calc(var(--jf) * 0.92)' }}>
                    {leftSignerName || '........................'}
                  </p>
                  {leftSignerNip && (
                    <p className="text-slate-600" style={{ fontSize: 'calc(var(--jf) * 0.85)' }}>NIP. {leftSignerNip}</p>
                  )}
                </div>
              )}
            </div>
            {showSignBlock && (
              <div className="w-[68mm] shrink-0 text-center">
                <p className="text-right text-slate-700 tabular-nums" style={{ fontSize: 'calc(var(--jf) * 0.92)' }}>
                  {signPlaceDate || '........................'}
                </p>
                <p className="font-semibold" style={{ fontSize: 'calc(var(--jf) * 0.92)' }}>{signerTitle || 'Kepala Sekolah'}</p>
                <div className="h-16" />
                <p className="font-bold border-t border-slate-500 pt-1" style={{ fontSize: 'calc(var(--jf) * 0.92)' }}>
                  {signerName || '........................'}
                </p>
                {signerNip && (
                  <p className="text-slate-600" style={{ fontSize: 'calc(var(--jf) * 0.85)' }}>NIP. {signerNip}</p>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      <p className="print-hidden text-[11px] text-slate-500 dark:text-slate-400">
        Tips: klik <strong>Cetak Jadwal</strong> lalu pilih &quot;Save as PDF&quot; pada dialog cetak untuk menyimpan dokumen. Semua perubahan di panel ini tidak mengubah data ujian di database.
      </p>
    </div>
  );
}
