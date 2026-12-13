'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import * as XLSX from 'xlsx';
import { toast } from 'sonner';
import { useLanguage } from '@/app/context/LanguageContext';
import { sanitizeInstitutionName } from '@/app/lib/utils';
import {
  ScrollText,
  Printer,
  Save,
  UserCheck,
  Download,
  FileText,
  Pencil,
  Eye,
  X,
  ChevronDown,
  RotateCcw,
  Plus,
  Settings2,
  Type,
  BookOpen,
  CalendarDays,
  Clock,
  DoorOpen,
  Users,
  Layers,
  PenLine,
  CheckCircle2,
  Info,
} from 'lucide-react';

const inputCls =
  'w-full px-3 py-2 text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-violet-400 dark:focus:border-violet-600 transition-colors';

const PAPER_SIZES = {
  A4: { label: 'A4 (210 × 297 mm)', pageSize: 'A4 portrait', width: '194mm', height: '281mm' },
  F4: { label: 'F4 / Folio (215 × 330 mm)', pageSize: '215mm 330mm', width: '199mm', height: '314mm' },
  Letter: { label: 'Letter (216 × 279 mm)', pageSize: '216mm 279mm', width: '200mm', height: '263mm' },
  Legal: { label: 'Legal (216 × 356 mm)', pageSize: '216mm 356mm', width: '200mm', height: '340mm' },
};

const emptyForm = {
  examDate: '',
  examTime: '',
  subjectName: '',
  sessionName: '',
  letterNumber: '',
  className: '',
  roomName: '',
  proctorName: '',
  expectedCount: 0,
  presentCount: 0,
  absentCount: 0,
  absentDetailsText: '',
  incidentNotes: '',
  status: 'DRAFT',
};

const ACCESS_META = {
  ADMIN: {
    label: '✓ Admin',
    className: 'border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/30 text-rose-700 dark:text-rose-300',
  },
  PENGAMPU_KELAS: {
    label: '✓ Bisa Mengisi (Pengampu Kelas)',
    className: 'border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300',
  },
  OPERATOR_DITUNJUK: {
    label: '✓ Bisa Mengisi (Operator Ditunjuk)',
    className: 'border-indigo-200 dark:border-indigo-900/60 bg-indigo-50 dark:bg-indigo-950/30 text-indigo-700 dark:text-indigo-300',
  },
  TIDAK_ADA_AKSES: {
    label: '🔒 Tidak Ada Akses Pengisian',
    className: 'border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/30 text-amber-700 dark:text-amber-300',
  },
};

function ToggleField({ label, icon, checked, onChange }) {
  return (
    <label className="flex items-center gap-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/60 p-2.5 text-xs font-bold text-slate-600 dark:text-slate-300">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="h-4 w-4 rounded border-slate-300 text-violet-600 focus:ring-violet-500"
      />
      <span className="inline-flex items-center gap-1.5">{icon}{label}</span>
    </label>
  );
}

export default function BeritaAcaraPage() {
  const router = useRouter();
  const { fmt } = useLanguage();
  const formRef = useRef(null);
  const [authorized, setAuthorized] = useState(false);
  const [role, setRole] = useState('');
  const [exams, setExams] = useState([]);
  const [branding, setBranding] = useState({ site_name: 'Rushless Exam', site_logo: '/favicon.ico' });
  const [institution, setInstitution] = useState('');
  const [examId, setExamId] = useState('');
  const [operatorsData, setOperatorsData] = useState({ operators: [], operatorIds: [], teachers: [] });
  const [selectedOperatorIds, setSelectedOperatorIds] = useState([]);
  const [savingOperators, setSavingOperators] = useState(false);
  const [minutes, setMinutes] = useState([]);
  const [form, setForm] = useState(emptyForm);
  const [editingId, setEditingId] = useState(null);
  const [editingVersion, setEditingVersion] = useState(null);
  const [saving, setSaving] = useState(false);
  const [loadingMinutes, setLoadingMinutes] = useState(false);
  const [openGroups, setOpenGroups] = useState({});
  const [accessFilter, setAccessFilter] = useState('mine');
  const [printItems, setPrintItems] = useState([]);
  const [pendingPrint, setPendingPrint] = useState(false);

  // Pengaturan dokumen cetak (opsional, tidak mengubah data absensi)
  const [paperSize, setPaperSize] = useState('A4');
  const [documentTitle, setDocumentTitle] = useState('BERITA ACARA PELAKSANAAN UJIAN');
  const [showAcademicYear, setShowAcademicYear] = useState(false);
  const [academicYear, setAcademicYear] = useState('2026/2027');
  const [showLetterNumber, setShowLetterNumber] = useState(true);
  const [showExamName, setShowExamName] = useState(true);
  const [showDate, setShowDate] = useState(true);
  const [showTime, setShowTime] = useState(true);
  const [showClass, setShowClass] = useState(true);
  const [showRoom, setShowRoom] = useState(true);
  const [showProctor, setShowProctor] = useState(true);
  const [showSubject, setShowSubject] = useState(false);
  const [showSession, setShowSession] = useState(false);
  const [showSignBlock, setShowSignBlock] = useState(false);
  const [cityDate, setCityDate] = useState('');
  const [signerName, setSignerName] = useState('');
  const [signerNip, setSignerNip] = useState('');
  const [proctorSignName, setProctorSignName] = useState('');

  const paper = PAPER_SIZES[paperSize] || PAPER_SIZES.A4;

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
        setRole(payload.user.roleName);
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
        setInstitution((prev) => prev || sanitizeInstitutionName(data?.site_name));
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!authorized) return;
    fetch('/api/administrasi/exams')
      .then((res) => {
        if (!res.ok) throw new Error('Gagal memuat daftar ujian');
        return res.json();
      })
      .then((payload) => {
        const list = payload.exams || [];
        setExams(list);
        const firstManageable = list.find((exam) => exam.canManage) || null;
        if (firstManageable) {
          setExamId((prev) => prev || String(firstManageable.id));
        }
      })
      .catch((error) => toast.error(error.message));
  }, [authorized]);

  const loadMinutes = useCallback(async () => {
    setLoadingMinutes(true);
    try {
      const res = await fetch('/api/administrasi/berita-acara');
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.message || 'Gagal memuat berita acara');
      setMinutes(payload.minutes || []);
    } catch (error) {
      toast.error(error.message);
    } finally {
      setLoadingMinutes(false);
    }
  }, []);

  useEffect(() => {
    if (!authorized) return;
    loadMinutes();
  }, [authorized, loadMinutes]);

  useEffect(() => {
    if (!authorized || !examId) return;
    let active = true;

    fetch(`/api/administrasi/berita-acara/operators?examId=${examId}`)
      .then(async (res) => {
        const payload = await res.json();
        if (!res.ok) throw new Error(payload.message || 'Gagal memuat operator');
        return payload;
      })
      .then((payload) => {
        if (!active) return;
        setOperatorsData(payload);
        setSelectedOperatorIds(payload.operatorIds || []);
      })
      .catch(() => {});

    return () => {
      active = false;
    };
  }, [authorized, examId]);

  const groups = useMemo(() => {
    const map = new Map();
    for (const exam of exams) {
      map.set(String(exam.id), {
        examId: exam.id,
        examName: exam.exam_name || 'Tanpa Nama Ujian',
        canManage: Boolean(exam.canManage),
        accessReason: exam.accessReason || (role === 'admin' ? 'ADMIN' : 'TIDAK_ADA_AKSES'),
        operators: Array.isArray(exam.operators) ? exam.operators : [],
        records: [],
      });
    }
    for (const record of minutes) {
      const key = String(record.exam_id);
      if (!map.has(key)) {
        map.set(key, {
          examId: record.exam_id,
          examName: record.exam_name || 'Tanpa Nama Ujian',
          canManage: true,
          accessReason: role === 'admin' ? 'ADMIN' : 'OPERATOR_DITUNJUK',
          operators: [],
          records: [],
        });
      }
      map.get(key).records.push(record);
    }
    return Array.from(map.values()).sort((a, b) => a.examName.localeCompare(b.examName, 'id'));
  }, [minutes, exams, role]);

  const manageableExamCount = useMemo(
    () => groups.filter((group) => group.canManage).length,
    [groups],
  );

  const visibleGroups = useMemo(
    () => (role === 'teacher' && accessFilter === 'mine'
      ? groups.filter((group) => group.canManage)
      : groups),
    [groups, role, accessFilter],
  );

  useEffect(() => {
    if (!pendingPrint || printItems.length === 0) return;
    const timer = setTimeout(() => {
      window.print();
      setPendingPrint(false);
    }, 150);
    return () => clearTimeout(timer);
  }, [pendingPrint, printItems]);

  const resetForm = () => {
    setEditingId(null);
    setEditingVersion(null);
    setForm(emptyForm);
    setPrintItems([]);
  };

  const handleExamChange = (value) => {
    setExamId(value);
    if (!editingId) {
      setForm(emptyForm);
      setPrintItems([]);
    }
  };

  const scrollToForm = () => {
    formRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const handleAddForExam = (groupId) => {
    setExamId(String(groupId));
    resetForm();
    setForm(emptyForm);
    setTimeout(scrollToForm, 50);
  };

  const handleEdit = (record) => {
    setExamId(String(record.exam_id));
    setEditingId(record.id);
    setEditingVersion(Number(record.version) || 1);
    setForm({
      examDate: record.exam_date || '',
      examTime: record.exam_time || '',
      subjectName: record.subject_name || '',
      sessionName: record.session_name || '',
      letterNumber: record.letter_number || `BA/${record.exam_id}/${String(record.id).padStart(4, '0')}`,
      className: record.class_name || '',
      roomName: record.room_name || '',
      proctorName: record.proctor_name || '',
      expectedCount: Number(record.expectedCount) || 0,
      presentCount: Number(record.presentCount) || 0,
      absentCount: Number(record.absentCount) || 0,
      absentDetailsText: (record.absentDetails || []).join('\n'),
      incidentNotes: record.incident_notes || '',
      status: record.status || 'DRAFT',
    });
    setPrintItems([]);
    setTimeout(scrollToForm, 50);
  };

  const handleSubmit = async (event) => {
    event.preventDefault();
    if (!examId) {
      toast.error('Pilih ujian terlebih dahulu.');
      return;
    }
    setSaving(true);
    try {
      const res = await fetch('/api/administrasi/berita-acara', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: editingId,
          expectedVersion: editingId ? editingVersion : undefined,
          examId,
          examDate: form.examDate,
          examTime: form.examTime,
          subjectName: form.subjectName,
          sessionName: form.sessionName,
          letterNumber: form.letterNumber,
          className: form.className,
          roomName: form.roomName,
          proctorName: form.proctorName,
          expectedCount: form.expectedCount,
          presentCount: form.presentCount,
          absentCount: form.absentCount,
          absentDetails: form.absentDetailsText.split(/\r?\n/).map((line) => line.trim()).filter(Boolean),
          incidentNotes: form.incidentNotes,
          status: form.status,
        }),
      });
      const payload = await res.json();
      if (res.status === 409) {
        toast.error(payload.message || 'Data telah diubah pengguna lain. Muat ulang lalu coba lagi.');
        await loadMinutes();
        return;
      }
      if (!res.ok) throw new Error(payload.message || 'Gagal menyimpan berita acara');
      toast.success(payload.message || 'Berita acara berhasil disimpan.');
      resetForm();
      loadMinutes();
    } catch (error) {
      toast.error(error.message);
    } finally {
      setSaving(false);
    }
  };

  const handleSaveOperators = async () => {
    if (!examId) return;
    setSavingOperators(true);
    try {
      const res = await fetch('/api/administrasi/berita-acara/operators', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ examId, userIds: selectedOperatorIds }),
      });
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.message || 'Gagal menyimpan operator');
      toast.success('Penunjukan operator berita acara berhasil disimpan.');
      setOperatorsData((prev) => ({ ...prev, operatorIds: payload.operatorIds || [] }));
    } catch (error) {
      toast.error(error.message);
    } finally {
      setSavingOperators(false);
    }
  };

  const toggleOperator = (userId) => {
    setSelectedOperatorIds((prev) => (
      prev.includes(userId) ? prev.filter((id) => id !== userId) : [...prev, userId]
    ));
  };

  const toggleGroup = (key) => {
    setOpenGroups((prev) => ({ ...prev, [key]: !(prev[key] ?? false) }));
  };

  const getLetterNumber = (record) => {
    const custom = String(record.letter_number || '').trim();
    if (custom) return custom;
    return `BA/${record.exam_id}/${String(record.id).padStart(4, '0')}`;
  };

  const handlePrintRecord = (record) => {
    setPrintItems([record]);
    setPendingPrint(true);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handlePrintGroup = (group) => {
    if (group.records.length === 0) return;
    setPrintItems(group.records);
    setPendingPrint(true);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleExport = () => {
    if (minutes.length === 0) {
      toast.error('Belum ada berita acara untuk diekspor.');
      return;
    }
    const rows = minutes.map((record) => ({
      'Nomor Surat': record.letter_number || getLetterNumber(record),
      Ujian: record.exam_name,
      'Mata Pelajaran': record.subject_name || '-',
      'Sesi / Gelombang': record.session_name || '-',
      'Hari / Tanggal': record.exam_date || '-',
      'Waktu / Jadwal': record.exam_time || '-',
      Kelas: record.class_name || '-',
      Ruang: record.room_name || '-',
      Pengawas: record.proctor_name || '-',
      'Jumlah Peserta': record.expectedCount,
      Hadir: record.presentCount,
      'Tidak Hadir': record.absentCount,
      'Daftar Tidak Hadir': (record.absentDetails || []).join('; '),
      'Catatan Kejadian': record.incident_notes || '-',
      Status: record.status,
      'Diisi Oleh': record.submitted_by_name || '-',
      'Terakhir Diperbarui': record.updated_at ? fmt.dateTime(record.updated_at) : '-',
    }));
    const ws = XLSX.utils.json_to_sheet(rows);
    ws['!cols'] = [
      { wch: 24 }, { wch: 32 }, { wch: 24 }, { wch: 18 }, { wch: 22 }, { wch: 20 },
      { wch: 18 }, { wch: 14 }, { wch: 24 }, { wch: 14 }, { wch: 8 }, { wch: 12 },
      { wch: 46 }, { wch: 46 }, { wch: 10 }, { wch: 24 }, { wch: 22 },
    ];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Rekap Berita Acara');
    XLSX.writeFile(wb, 'rekap-berita-acara-ujian.xlsx');
    toast.success('Rekap berita acara berhasil diekspor.');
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
        .berita-paper {
          width: ${paper.width};
          min-height: ${paper.height};
          margin: 0 auto;
          background: #fff;
          color: #0f172a;
          padding: 12mm 14mm;
          font-family: 'Times New Roman', Times, serif;
          font-size: 12px;
          line-height: 1.55;
        }
        .berita-title { text-align: center; }
        .berita-title h2 { font-size: 17px; font-weight: 800; text-transform: uppercase; margin: 0; letter-spacing: 0.4px; }
        .berita-title p { margin: 0; font-size: 12px; }
        .berita-rule { border: 0; border-top: 3px double #0f172a; margin: 10px 0 14px; }
        .berita-table { width: 100%; border-collapse: collapse; margin: 8px 0; }
        .berita-table th, .berita-table td { border: 1px solid #334155; padding: 4px 6px; font-size: 11px; }
        .berita-table th { background: #e2e8f0; text-align: center; }
        .berita-field { display: grid; grid-template-columns: 150px 12px 1fr; gap: 2px 4px; margin: 2px 0; }
        @media print {
          .berita-paper {
            width: 100%;
            min-height: 0;
            padding: 0 !important;
            box-shadow: none !important;
            border: 0 !important;
          }
        }
      ` }} />

      <div className="relative overflow-hidden rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm print-hidden">
        <div aria-hidden className="absolute inset-0 bg-gradient-to-br from-violet-50 via-white to-fuchsia-50 dark:from-violet-950/25 dark:via-slate-900 dark:to-fuchsia-950/15" />
        <div aria-hidden className="absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-violet-500 via-fuchsia-500 to-rose-400" />
        <div className="relative flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-5 py-5">
          <div className="flex items-start gap-3 min-w-0">
            <span className="grid place-items-center w-11 h-11 rounded-xl bg-violet-100 dark:bg-violet-950/60 text-violet-600 dark:text-violet-300 shrink-0">
              <ScrollText size={22} />
            </span>
            <div className="min-w-0">
              <p className="text-[11px] font-bold uppercase tracking-widest text-violet-600 dark:text-violet-400">Administrasi Ujian</p>
              <h1 className="text-xl font-extrabold text-slate-900 dark:text-white">Berita Acara Ujian</h1>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Pengisian manual, akordion per ujian, aman multi-pengguna, dan kop dokumen yang dapat disesuaikan.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              onClick={handleExport}
              disabled={minutes.length === 0}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold rounded-xl border border-sky-200 dark:border-sky-900/60 bg-sky-50 text-sky-700 hover:bg-sky-100 dark:bg-sky-950/30 dark:text-sky-300 disabled:opacity-50 transition-colors"
            >
              <Download size={15} /> Ekspor Rekap
            </button>
            {printItems.length > 0 ? (
              <button
                onClick={() => window.print()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold rounded-xl bg-violet-600 text-white hover:bg-violet-700 shadow-sm shadow-violet-300/50 dark:shadow-violet-950/40 transition-colors"
              >
                <Printer size={15} /> Cetak {printItems.length > 1 ? `${printItems.length} Berita Acara` : 'Berita Acara'}
              </button>
            ) : (
              <button
                onClick={loadMinutes}
                disabled={loadingMinutes}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-50 transition-colors"
              >
                <RotateCcw size={15} className={loadingMinutes ? 'animate-spin' : ''} /> Muat Ulang
              </button>
            )}
          </div>
        </div>
      </div>

      {role === 'teacher' && (
        <div className="print-hidden flex items-start gap-3 rounded-2xl border border-indigo-200 dark:border-indigo-900/60 bg-indigo-50/70 dark:bg-indigo-950/25 px-4 py-3.5 ring-1 ring-indigo-500/10">
          <span className="mt-0.5 grid place-items-center w-8 h-8 rounded-lg bg-indigo-100 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-300 shrink-0">
            <Info size={17} />
          </span>
          <div className="min-w-0 text-xs text-indigo-800/90 dark:text-indigo-200/90 leading-relaxed">
            <p className="font-extrabold text-indigo-800 dark:text-indigo-200">Panduan akses Berita Acara untuk Guru</p>
            <p className="mt-0.5">
              Halaman ini menampilkan ujian yang <strong>kelasnya Anda ampu</strong> atau ujian yang <strong>ditugaskan Admin sebagai Operator Berita Acara</strong>.
              Jika Anda bertugas mengawasi ujian mapel lain tetapi ujiannya belum muncul, minta <strong>Admin</strong> menambahkan nama Anda pada menu <strong>Penunjukan Operator Berita Acara</strong>.
            </p>
          </div>
        </div>
      )}

      <div className={`${printItems.length > 0 ? 'print-hidden' : ''} space-y-5`}>
        {/* Pengaturan dokumen */}
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 shadow-sm ring-1 ring-slate-100 dark:ring-slate-800 space-y-4">
          <div className="flex items-center gap-2">
            <span className="grid place-items-center w-8 h-8 rounded-lg bg-violet-100 dark:bg-violet-950/60 text-violet-600 dark:text-violet-300">
              <Settings2 size={16} />
            </span>
            <div>
              <h2 className="text-sm font-extrabold text-slate-800 dark:text-slate-100">Pengaturan Kop & Dokumen Cetak</h2>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">Logo otomatis dari pengaturan website. Nama instansi dan judul dapat diubah manual.</p>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <label className="space-y-1">
              <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Ukuran Kertas</span>
              <select value={paperSize} onChange={(e) => setPaperSize(e.target.value)} className={inputCls}>
                {Object.entries(PAPER_SIZES).map(([key, item]) => (
                  <option key={key} value={key}>{item.label}</option>
                ))}
              </select>
            </label>
            <label className="space-y-1 sm:col-span-2">
              <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Nama Instansi / Sekolah</span>
              <input value={institution} onChange={(e) => setInstitution(e.target.value)} placeholder={sanitizeInstitutionName(branding.site_name) || 'Nama sekolah / instansi'} className={inputCls} />
            </label>
            <label className="space-y-1 sm:col-span-2">
              <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Judul Dokumen</span>
              <input value={documentTitle} onChange={(e) => setDocumentTitle(e.target.value)} placeholder="BERITA ACARA PELAKSANAAN UJIAN" className={inputCls} />
            </label>
            <div className="space-y-1">
              <ToggleField label="Tahun Pelajaran (TP)" icon={<BookOpen size={13} />} checked={showAcademicYear} onChange={setShowAcademicYear} />
              <input value={academicYear} onChange={(e) => setAcademicYear(e.target.value)} disabled={!showAcademicYear} placeholder="2026/2027" className={`${inputCls} disabled:opacity-50`} />
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/60 dark:bg-slate-800/30 p-3 space-y-2">
            <p className="text-[11px] font-extrabold uppercase tracking-wider text-slate-600 dark:text-slate-300">Baris Rincian yang Ditampilkan</p>
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
              <ToggleField label="Nama Ujian" icon={<FileText size={13} />} checked={showExamName} onChange={setShowExamName} />
              <ToggleField label="Nomor Surat" icon={<Type size={13} />} checked={showLetterNumber} onChange={setShowLetterNumber} />
              <ToggleField label="Hari / Tanggal" icon={<CalendarDays size={13} />} checked={showDate} onChange={setShowDate} />
              <ToggleField label="Waktu / Jadwal" icon={<Clock size={13} />} checked={showTime} onChange={setShowTime} />
              <ToggleField label="Kelas" icon={<Users size={13} />} checked={showClass} onChange={setShowClass} />
              <ToggleField label="Ruang" icon={<DoorOpen size={13} />} checked={showRoom} onChange={setShowRoom} />
              <ToggleField label="Pengawas Ruang" icon={<UserCheck size={13} />} checked={showProctor} onChange={setShowProctor} />
              <ToggleField label="Mata Pelajaran" icon={<BookOpen size={13} />} checked={showSubject} onChange={setShowSubject} />
              <ToggleField label="Sesi / Gelombang" icon={<Layers size={13} />} checked={showSession} onChange={setShowSession} />
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/50 p-3 space-y-3">
            <label className="flex items-center gap-2 text-xs font-bold text-slate-600 dark:text-slate-300">
              <input type="checkbox" checked={showSignBlock} onChange={(e) => setShowSignBlock(e.target.checked)} className="h-4 w-4 rounded border-slate-300 text-violet-600 focus:ring-violet-500" />
              Tampilkan Blok Tanda Tangan Pengawas / Proktor
            </label>
            {showSignBlock && (
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <label className="space-y-1">
                  <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Kota & Tanggal Cetak</span>
                  <input value={cityDate} onChange={(e) => setCityDate(e.target.value)} placeholder="Contoh, 14 Desember 2026" className={inputCls} />
                </label>
                <label className="space-y-1">
                  <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Nama Pengawas Ruang</span>
                  <input value={signerName} onChange={(e) => setSignerName(e.target.value)} placeholder="Nama pengawas ruang" className={inputCls} />
                </label>
                <label className="space-y-1">
                  <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">NIP Pengawas (opsional)</span>
                  <input value={signerNip} onChange={(e) => setSignerNip(e.target.value)} placeholder="NIP" className={inputCls} />
                </label>
                <label className="space-y-1">
                  <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Nama Proktor (opsional)</span>
                  <input value={proctorSignName} onChange={(e) => setProctorSignName(e.target.value)} placeholder="Nama proktor" className={inputCls} />
                </label>
              </div>
            )}
          </div>
        </div>

        {role === 'admin' && examId && (
          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 shadow-sm ring-1 ring-slate-100 dark:ring-slate-800">
            <div className="flex items-start gap-2 mb-3">
              <span className="grid place-items-center w-8 h-8 rounded-lg bg-violet-100 dark:bg-violet-950/60 text-violet-600 dark:text-violet-300">
                <UserCheck size={17} />
              </span>
              <div>
                <h2 className="text-sm font-extrabold text-slate-800 dark:text-slate-100">Penunjukan Operator Berita Acara</h2>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Guru yang dipilih dapat mengisi berita acara ujian ini bersama Admin dan guru pengampu kelas.
                </p>
              </div>
            </div>
            {(operatorsData.teachers || []).length === 0 ? (
              <p className="text-xs text-slate-500 dark:text-slate-400">Belum ada user GURU yang dapat ditunjuk.</p>
            ) : (
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3 max-h-52 overflow-y-auto pr-1">
                {(operatorsData.teachers || []).map((teacher) => {
                  const checked = selectedOperatorIds.includes(Number(teacher.id));
                  return (
                    <label
                      key={teacher.id}
                      className={`flex items-center gap-2.5 rounded-xl border px-3 py-2 cursor-pointer transition-colors ${
                        checked
                          ? 'border-violet-300 dark:border-violet-800 bg-violet-50 dark:bg-violet-950/30'
                          : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/50 hover:bg-slate-50 dark:hover:bg-slate-800'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleOperator(Number(teacher.id))}
                        className="h-4 w-4 rounded border-slate-300 text-violet-600 focus:ring-violet-500"
                      />
                      <span className="min-w-0">
                        <span className="block text-xs font-bold text-slate-800 dark:text-slate-100 truncate">{teacher.name || teacher.username}</span>
                        <span className="block text-[10px] text-slate-500 dark:text-slate-400 truncate">@{teacher.username}</span>
                      </span>
                    </label>
                  );
                })}
              </div>
            )}
            <div className="mt-3 flex justify-end">
              <button
                onClick={handleSaveOperators}
                disabled={savingOperators}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold rounded-xl bg-violet-600 text-white hover:bg-violet-700 disabled:opacity-50 shadow-sm shadow-violet-300/50 dark:shadow-violet-950/40 transition-colors"
              >
                <Save size={15} /> {savingOperators ? 'Menyimpan...' : 'Simpan Operator'}
              </button>
            </div>
          </div>
        )}

        <div ref={formRef} className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 shadow-sm ring-1 ring-slate-100 dark:ring-slate-800">
          <div className="flex items-center justify-between gap-3 mb-4">
            <div>
              <h2 className="text-sm font-extrabold text-slate-800 dark:text-slate-100">
                {editingId ? `Edit Berita Acara #${editingId}` : 'Form Berita Acara'}
              </h2>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Semua kolom diisi manual. Tidak ada angka, daftar hadir, atau jadwal yang diambil otomatis dari sistem.
              </p>
            </div>
            {editingId && (
              <button onClick={resetForm} className="inline-flex items-center gap-1 text-[11px] font-bold text-slate-500 hover:text-rose-600">
                <X size={13} /> Batal edit
              </button>
            )}
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              <label className="space-y-1">
                <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Pilih Ujian</span>
                <select value={examId} onChange={(e) => handleExamChange(e.target.value)} className={inputCls} disabled={Boolean(editingId)}>
                  <option value="">— Pilih ujian —</option>
                  {exams.filter((exam) => exam.canManage).map((exam) => (
                    <option key={exam.id} value={exam.id}>{exam.exam_name}</option>
                  ))}
                </select>
              </label>
              <label className="space-y-1">
                <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Nomor Surat</span>
                <input value={form.letterNumber} onChange={(e) => setForm((prev) => ({ ...prev, letterNumber: e.target.value }))} placeholder={`BA/${examId || '...'}/....`} className={inputCls} />
              </label>
              <label className="space-y-1">
                <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Hari / Tanggal</span>
                <input value={form.examDate} onChange={(e) => setForm((prev) => ({ ...prev, examDate: e.target.value }))} placeholder="Senin, 14 Desember 2026" className={inputCls} />
              </label>
              <label className="space-y-1">
                <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Waktu / Jadwal</span>
                <input value={form.examTime} onChange={(e) => setForm((prev) => ({ ...prev, examTime: e.target.value }))} placeholder="07.30 – 09.30" className={inputCls} />
              </label>
              <label className="space-y-1">
                <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Mata Pelajaran</span>
                <input value={form.subjectName} onChange={(e) => setForm((prev) => ({ ...prev, subjectName: e.target.value }))} placeholder="Matematika" className={inputCls} />
              </label>
              <label className="space-y-1">
                <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Sesi / Gelombang</span>
                <input value={form.sessionName} onChange={(e) => setForm((prev) => ({ ...prev, sessionName: e.target.value }))} placeholder="Gelombang 1" className={inputCls} />
              </label>
              <label className="space-y-1">
                <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Kelas</span>
                <input value={form.className} onChange={(e) => setForm((prev) => ({ ...prev, className: e.target.value }))} placeholder="XII IPA 1" className={inputCls} />
              </label>
              <label className="space-y-1">
                <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Ruang</span>
                <input value={form.roomName} onChange={(e) => setForm((prev) => ({ ...prev, roomName: e.target.value }))} placeholder="R-01" className={inputCls} />
              </label>
              <label className="space-y-1">
                <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Nama Pengawas</span>
                <input value={form.proctorName} onChange={(e) => setForm((prev) => ({ ...prev, proctorName: e.target.value }))} placeholder="Nama pengawas ruang" className={inputCls} />
              </label>
              <label className="space-y-1">
                <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Jumlah Peserta Terdaftar</span>
                <input type="number" min="0" value={form.expectedCount} onChange={(e) => setForm((prev) => ({ ...prev, expectedCount: e.target.value }))} className={inputCls} />
              </label>
              <label className="space-y-1">
                <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Jumlah Peserta Hadir</span>
                <input type="number" min="0" value={form.presentCount} onChange={(e) => setForm((prev) => ({ ...prev, presentCount: e.target.value }))} className={inputCls} />
              </label>
              <label className="space-y-1">
                <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Jumlah Peserta Tidak Hadir</span>
                <input type="number" min="0" value={form.absentCount} onChange={(e) => setForm((prev) => ({ ...prev, absentCount: e.target.value }))} className={inputCls} />
              </label>
              <label className="space-y-1">
                <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Status</span>
                <select value={form.status} onChange={(e) => setForm((prev) => ({ ...prev, status: e.target.value }))} className={inputCls}>
                  <option value="DRAFT">DRAFT</option>
                  <option value="FINAL">FINAL</option>
                </select>
              </label>
            </div>

            <div className="grid gap-3 lg:grid-cols-2">
              <label className="space-y-1">
                <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Daftar Peserta Tidak Hadir</span>
                <textarea
                  value={form.absentDetailsText}
                  onChange={(e) => setForm((prev) => ({ ...prev, absentDetailsText: e.target.value }))}
                  rows={5}
                  placeholder="Isi manual, satu siswa per baris"
                  className={inputCls}
                />
              </label>
              <label className="space-y-1">
                <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Catatan Kejadian Selama Ujian</span>
                <textarea
                  value={form.incidentNotes}
                  onChange={(e) => setForm((prev) => ({ ...prev, incidentNotes: e.target.value }))}
                  rows={5}
                  placeholder="Isi manual catatan kejadian selama ujian"
                  className={inputCls}
                />
              </label>
            </div>

            <div className="flex justify-end">
              <button
                type="submit"
                disabled={saving || !examId}
                className="inline-flex items-center gap-1.5 px-4 py-2.5 text-xs font-bold rounded-xl bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50 shadow-sm shadow-emerald-300/50 dark:shadow-emerald-950/40 transition-colors"
              >
                <Save size={15} /> {saving ? 'Menyimpan...' : editingId ? 'Perbarui Berita Acara' : 'Simpan Berita Acara'}
              </button>
            </div>
          </form>
        </div>

        <div className="space-y-3">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-sm font-extrabold text-slate-800 dark:text-slate-100">Daftar Berita Acara per Ujian</h2>
            <span className="text-[11px] text-slate-500 dark:text-slate-400">{loadingMinutes ? 'Memuat...' : `${minutes.length} data`}</span>
          </div>

          {role === 'teacher' && (
            <div className="rounded-2xl border border-indigo-200/80 dark:border-indigo-900/50 bg-indigo-50/50 dark:bg-indigo-950/20 p-4 shadow-sm ring-1 ring-indigo-500/10">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-start gap-2.5 min-w-0">
                  <span className="mt-0.5 grid place-items-center w-8 h-8 rounded-lg bg-indigo-100 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-300 shrink-0">
                    <CheckCircle2 size={17} />
                  </span>
                  <div className="min-w-0">
                    <p className="text-sm font-extrabold text-indigo-800 dark:text-indigo-200">
                      Hak Akses Anda: Dapat mengisi Berita Acara pada {manageableExamCount} dari {groups.length} ujian.
                    </p>
                    <p className="text-[11px] text-indigo-700/80 dark:text-indigo-300/80 mt-0.5">
                      Gunakan tab di samping untuk melihat tugas yang bisa diisi atau mengecek status akses seluruh ujian sekolah.
                    </p>
                  </div>
                </div>
                <div className="flex rounded-xl border border-indigo-200 dark:border-indigo-900/60 bg-white/70 dark:bg-slate-900/40 p-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => setAccessFilter('mine')}
                    className={`px-3 py-1.5 rounded-lg text-[11px] font-bold transition-colors ${accessFilter === 'mine' ? 'bg-indigo-600 text-white shadow-sm' : 'text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-950/40'}`}
                  >
                    Ujian Saya (Bisa Diisi)
                  </button>
                  <button
                    type="button"
                    onClick={() => setAccessFilter('all')}
                    className={`px-3 py-1.5 rounded-lg text-[11px] font-bold transition-colors ${accessFilter === 'all' ? 'bg-indigo-600 text-white shadow-sm' : 'text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-950/40'}`}
                  >
                    Semua Ujian Sekolah
                  </button>
                </div>
              </div>
            </div>
          )}

          {visibleGroups.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-900/40 p-8 text-center">
              <span className="mx-auto grid place-items-center w-12 h-12 rounded-2xl bg-white dark:bg-slate-800 text-slate-400 border border-slate-200 dark:border-slate-700">
                <FileText size={22} />
              </span>
              <p className="mt-3 text-sm font-extrabold text-slate-700 dark:text-slate-200">
                {role === 'teacher' ? 'Belum Ada Ujian yang Ditugaskan' : 'Belum Ada Ujian yang Dapat Ditampilkan'}
              </p>
              <p className="mx-auto mt-1 max-w-md text-xs leading-relaxed text-slate-500 dark:text-slate-400">
                {role === 'teacher'
                  ? 'Anda belum tercatat sebagai pengampu kelas pada ujian mana pun maupun sebagai Operator Berita Acara. Jika Anda bertugas sebagai pengawas ruang, silakan hubungi Admin sekolah untuk menambahkan nama Anda pada menu Penunjukan Operator Berita Acara.'
                  : 'Belum ada ujian yang dapat ditampilkan pada daftar saat ini.'}
              </p>
            </div>
          ) : visibleGroups.map((group) => {
            const key = String(group.examId);
            const isOpen = openGroups[key] ?? false;
            const accessMeta = ACCESS_META[group.accessReason] || ACCESS_META.TIDAK_ADA_AKSES;
            const operatorNames = Array.isArray(group.operators) ? group.operators : [];
            return (
              <div key={key} className="overflow-hidden rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm ring-1 ring-slate-100 dark:ring-slate-800">
                <div className="flex flex-wrap items-center gap-2 px-3 sm:px-4 py-2.5 bg-slate-50/70 dark:bg-slate-800/40">
                  <button
                    type="button"
                    onClick={() => toggleGroup(key)}
                    aria-expanded={isOpen}
                    className="min-w-0 flex-1 flex items-center gap-3 rounded-xl px-1 py-1 text-left hover:bg-white dark:hover:bg-slate-800 transition-colors"
                  >
                    <span className="grid place-items-center w-8 h-8 rounded-lg bg-violet-100 dark:bg-violet-950/60 text-violet-600 dark:text-violet-300 shrink-0">
                      <FileText size={16} />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-center gap-1.5">
                        <span className="text-sm font-extrabold text-slate-800 dark:text-slate-100 truncate">{group.examName}</span>
                        <span className={`inline-flex shrink-0 rounded-full border px-2 py-0.5 text-[9px] font-bold uppercase tracking-wide ${accessMeta.className}`}>
                          {accessMeta.label}
                        </span>
                      </span>
                      <span className="block text-[10px] text-slate-500 dark:text-slate-400">{group.records.length} berita acara ruangan/kelas</span>
                      <span className="block text-[10px] text-slate-500 dark:text-slate-400 truncate">
                        Operator: {operatorNames.length > 0 ? operatorNames.join(', ') : 'Belum ada operator tambahan'}
                      </span>
                    </span>
                    <ChevronDown size={16} className={`shrink-0 text-slate-400 transition-transform ${isOpen ? 'rotate-180' : ''}`} />
                  </button>
                  {group.canManage && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => handleAddForExam(group.examId)}
                        className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/30 px-2.5 py-1.5 text-[11px] font-bold text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/40 transition-colors"
                      >
                        <Plus size={13} /> Tambah Berita Acara
                      </button>
                      <button
                        type="button"
                        onClick={() => handlePrintGroup(group)}
                        disabled={group.records.length === 0}
                        className="inline-flex items-center gap-1 rounded-lg border border-violet-200 dark:border-violet-900/60 bg-violet-50 dark:bg-violet-950/30 px-2.5 py-1.5 text-[11px] font-bold text-violet-700 dark:text-violet-300 hover:bg-violet-100 dark:hover:bg-violet-900/40 disabled:opacity-50 transition-colors"
                      >
                        <Printer size={13} /> Cetak Semua dalam Ujian Ini
                      </button>
                    </div>
                  )}
                </div>

                {isOpen && (
                  <div className="border-t border-slate-100 dark:border-slate-800 overflow-x-auto">
                    {!group.canManage ? (
                      <div className="m-4 flex items-start gap-2.5 rounded-xl border border-amber-200 dark:border-amber-900/60 bg-amber-50/80 dark:bg-amber-950/25 px-3.5 py-3">
                        <span className="mt-0.5 grid place-items-center w-7 h-7 rounded-lg bg-amber-100 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 shrink-0">
                          <Info size={15} />
                        </span>
                        <p className="text-[11px] leading-relaxed text-amber-800 dark:text-amber-200">
                          Anda tidak terdaftar sebagai pengampu kelas maupun Operator Berita Acara untuk ujian ini. Jika Anda bertugas sebagai pengawas ruang, silakan minta Admin menunjuk Anda sebagai Operator.
                        </p>
                      </div>
                    ) : group.records.length === 0 ? (
                      <p className="px-4 py-5 text-xs text-slate-500 dark:text-slate-400">Belum ada berita acara untuk ujian ini.</p>
                    ) : (
                      <table className="w-full text-xs">
                        <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-500 dark:text-slate-400">
                          <tr>
                            <th className="text-left font-bold px-4 py-2.5">Kelas / Ruang</th>
                            <th className="text-left font-bold px-3 py-2.5">Hari / Waktu</th>
                            <th className="text-left font-bold px-3 py-2.5">Pengawas</th>
                            <th className="text-center font-bold px-3 py-2.5">Hadir</th>
                            <th className="text-center font-bold px-3 py-2.5">Status</th>
                            <th className="text-left font-bold px-3 py-2.5">Diisi Oleh</th>
                            <th className="text-right font-bold px-4 py-2.5">Aksi</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                          {group.records.map((record) => (
                            <tr key={record.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40 transition-colors">
                              <td className="px-4 py-3">
                                <p className="font-bold text-slate-800 dark:text-slate-100">{record.class_name || '-'}</p>
                                <p className="text-[10px] text-slate-500 dark:text-slate-400">{record.room_name || 'Tanpa ruang'}</p>
                              </td>
                              <td className="px-3 py-3">
                                <p className="text-slate-600 dark:text-slate-300">{record.exam_date || '-'}</p>
                                <p className="text-[10px] text-slate-500 dark:text-slate-400">{record.exam_time || '-'}</p>
                              </td>
                              <td className="px-3 py-3 text-slate-600 dark:text-slate-300">{record.proctor_name || '-'}</td>
                              <td className="px-3 py-3 text-center tabular-nums">
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300 font-bold">
                                  {record.presentCount}/{record.expectedCount}
                                </span>
                              </td>
                              <td className="px-3 py-3 text-center">
                                <span className={`inline-flex px-2 py-0.5 rounded-full border text-[10px] font-bold ${
                                  record.status === 'FINAL'
                                    ? 'border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300'
                                    : 'border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/30 text-amber-700 dark:text-amber-300'
                                }`}>
                                  {record.status}
                                </span>
                              </td>
                              <td className="px-3 py-3">
                                <p className="text-slate-600 dark:text-slate-300">{record.submitted_by_name || '-'}</p>
                                <p className="text-[10px] text-slate-400">{record.updated_at ? fmt.dateTime(record.updated_at) : ''}</p>
                              </td>
                              <td className="px-4 py-3">
                                <div className="flex items-center justify-end gap-1">
                                  <button
                                    onClick={() => handlePrintRecord(record)}
                                    className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg text-[11px] font-bold text-violet-700 dark:text-violet-300 hover:bg-violet-50 dark:hover:bg-violet-950/40 transition-colors"
                                  >
                                    <Printer size={13} /> Cetak
                                  </button>
                                  {group.canManage && (
                                    <button
                                      onClick={() => handleEdit(record)}
                                      className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg text-[11px] font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                                    >
                                      <Pencil size={13} /> Edit
                                    </button>
                                  )}
                                  <button
                                    onClick={() => {
                                      setPrintItems([record]);
                                      window.scrollTo({ top: 0, behavior: 'smooth' });
                                    }}
                                    className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg text-[11px] font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                                  >
                                    <Eye size={13} /> Lihat
                                  </button>
                                </div>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {printItems.length > 0 && (
        <div className="space-y-3">
          <div className="print-hidden flex flex-wrap items-center justify-between gap-2">
            <button onClick={() => setPrintItems([])} className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-500 hover:text-slate-800 dark:hover:text-slate-200">
              <X size={14} /> Tutup pratinjau
            </button>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Pratinjau {printItems.length} berita acara. Gunakan tombol Cetak / Simpan PDF.
            </p>
          </div>

          <div id="print-area" className="space-y-6">
            {printItems.map((record) => (
              <div key={record.id} className="print-page rounded-2xl border border-slate-200 dark:border-slate-700 bg-white p-3 shadow-sm overflow-x-auto">
                <div className="berita-paper">
                  <div className="flex items-center gap-4 border-b-2 border-slate-900 pb-2.5">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={branding?.site_logo || '/favicon.ico'} alt="Logo" className="h-16 w-16 object-contain shrink-0" />
                    <div className="text-center flex-1">
                      <p className="text-[12px] font-bold uppercase tracking-wide">{sanitizeInstitutionName(institution || branding?.site_name) || 'RUSHLESS EXAM'}</p>
                      {showAcademicYear && (
                        <p className="text-[10px] font-semibold uppercase text-slate-600">Tahun Pelajaran {academicYear || '..../....'}</p>
                      )}
                    </div>
                    <div className="w-16 shrink-0" />
                  </div>

                  <div className="berita-title mt-4">
                    <h2>{documentTitle || 'BERITA ACARA PELAKSANAAN UJIAN'}</h2>
                    {showLetterNumber && <p>Nomor: {getLetterNumber(record)}</p>}
                  </div>
                  <hr className="berita-rule" />

                  <p>
                    Pada hari ini, <strong>{record.exam_date || '....................'}</strong>, telah dilaksanakan ujian dengan rincian sebagai berikut:
                  </p>

                  <div className="mt-3">
                    {showExamName && <div className="berita-field"><span>Nama Ujian</span><span>:</span><strong>{record.exam_name || '-'}</strong></div>}
                    {showDate && <div className="berita-field"><span>Hari / Tanggal</span><span>:</span><strong>{record.exam_date || '-'}</strong></div>}
                    {showTime && <div className="berita-field"><span>Waktu / Jadwal</span><span>:</span><strong>{record.exam_time || '-'}</strong></div>}
                    {showSubject && <div className="berita-field"><span>Mata Pelajaran</span><span>:</span><strong>{record.subject_name || '-'}</strong></div>}
                    {showSession && <div className="berita-field"><span>Sesi / Gelombang</span><span>:</span><strong>{record.session_name || '-'}</strong></div>}
                    {showClass && <div className="berita-field"><span>Kelas</span><span>:</span><strong>{record.class_name || '-'}</strong></div>}
                    {showRoom && <div className="berita-field"><span>Ruang</span><span>:</span><strong>{record.room_name || '-'}</strong></div>}
                    {showProctor && <div className="berita-field"><span>Pengawas Ruang</span><span>:</span><strong>{record.proctor_name || '-'}</strong></div>}
                  </div>

                  <p className="mt-3">Jumlah peserta dan kehadiran:</p>
                  <table className="berita-table">
                    <thead>
                      <tr>
                        <th className="w-10">No</th>
                        <th>Keterangan</th>
                        <th className="w-24">Jumlah</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr><td className="text-center">1</td><td>Peserta terdaftar</td><td className="text-center font-bold">{record.expectedCount} orang</td></tr>
                      <tr><td className="text-center">2</td><td>Peserta hadir</td><td className="text-center font-bold">{record.presentCount} orang</td></tr>
                      <tr><td className="text-center">3</td><td>Peserta tidak hadir</td><td className="text-center font-bold">{record.absentCount} orang</td></tr>
                    </tbody>
                  </table>

                  <p className="mt-3"><strong>Daftar peserta tidak hadir:</strong></p>
                  {(record.absentDetails || []).length > 0 ? (
                    <ol className="list-decimal ml-6 text-[11px]">
                      {(record.absentDetails || []).map((item, index) => (
                        <li key={`${item}-${index}`}>{item}</li>
                      ))}
                    </ol>
                  ) : (
                    <p className="text-[11px] italic text-slate-600">Tidak ada peserta yang tidak hadir / belum diisi.</p>
                  )}

                  <p className="mt-3"><strong>Catatan kejadian selama ujian:</strong></p>
                  <p className="text-[11px] whitespace-pre-wrap border border-slate-300 bg-slate-50 p-2 min-h-16">{record.incident_notes || 'Belum ada catatan kejadian.'}</p>

                  <p className="mt-4">Demikian berita acara ini dibuat dengan sebenarnya untuk dipergunakan sebagaimana mestinya.</p>

                  {showSignBlock && (
                    <div className="mt-6 flex justify-end gap-12 text-[11px]">
                      {proctorSignName && (
                        <div className="text-center w-52">
                          <p className="text-slate-600">{cityDate || '........................'}</p>
                          <p className="font-semibold">Proktor</p>
                          <div className="h-16" />
                          <p className="font-bold border-t border-slate-500 pt-1">{proctorSignName}</p>
                        </div>
                      )}
                      <div className="text-center w-52">
                        <p className="text-slate-600">{cityDate || '........................'}</p>
                        <p className="font-semibold">Pengawas Ruang</p>
                        <div className="h-16" />
                        <p className="font-bold border-t border-slate-500 pt-1">{signerName || '........................'}</p>
                        {signerNip && <p className="text-[9px] text-slate-600">NIP. {signerNip}</p>}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
