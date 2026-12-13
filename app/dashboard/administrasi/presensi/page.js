'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { sanitizeInstitutionName } from '@/app/lib/utils';
import {
  ClipboardList,
  Printer,
  RefreshCw,
  Users,
  CalendarDays,
  Clock,
  BookOpen,
  DoorOpen,
  Layers,
  UserCheck,
  PenLine,
  ListChecks,
  Search,
  Settings2,
  Type,
} from 'lucide-react';

const inputCls =
  'w-full px-3 py-2 text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-emerald-400 dark:focus:border-emerald-600 transition-colors';

const PAPER_SIZES = {
  A4: { label: 'A4 (210 × 297 mm)', pageSize: 'A4 portrait', width: '194mm', height: '281mm' },
  F4: { label: 'F4 / Folio (215 × 330 mm)', pageSize: '215mm 330mm', width: '199mm', height: '314mm' },
  Letter: { label: 'Letter (216 × 279 mm)', pageSize: '216mm 279mm', width: '200mm', height: '263mm' },
  Legal: { label: 'Legal (216 × 356 mm)', pageSize: '216mm 356mm', width: '200mm', height: '340mm' },
};

function ToggleField({ label, icon, checked, onChange }) {
  return (
    <span className="flex items-center justify-between gap-2 text-[11px] font-bold text-slate-600 dark:text-slate-300">
      <span className="inline-flex items-center gap-1">{icon}{label}</span>
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
        title={`Aktifkan/nonaktifkan ${label}`}
      />
    </span>
  );
}

export default function PresensiPage() {
  const router = useRouter();
  const [authorized, setAuthorized] = useState(false);
  const [branding, setBranding] = useState({ site_name: '', site_logo: '/favicon.ico' });
  const [institution, setInstitution] = useState('');
  const [paperSize, setPaperSize] = useState('A4');
  const [documentTitle, setDocumentTitle] = useState('DAFTAR HADIR PESERTA UJIAN');
  const [showAcademicYear, setShowAcademicYear] = useState(false);
  const [academicYear, setAcademicYear] = useState('2026/2027');

  const [exams, setExams] = useState([]);
  const [examId, setExamId] = useState('');
  const [classId, setClassId] = useState('');
  const [roomId, setRoomId] = useState('');
  const [search, setSearch] = useState('');
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);

  const [showDate, setShowDate] = useState(true);
  const [dateText, setDateText] = useState('');
  const [showTime, setShowTime] = useState(true);
  const [timeText, setTimeText] = useState('');
  const [showSubject, setShowSubject] = useState(false);
  const [subjectText, setSubjectText] = useState('');
  const [showClass, setShowClass] = useState(true);
  const [classText, setClassText] = useState('Semua Kelas');
  const [showRoom, setShowRoom] = useState(true);
  const [roomName, setRoomName] = useState('');
  const [showSession, setShowSession] = useState(false);
  const [sessionText, setSessionText] = useState('');
  const [showProctor, setShowProctor] = useState(true);
  const [proctorName, setProctorName] = useState('');

  const [showUsernameColumn, setShowUsernameColumn] = useState(false);
  const [showClassColumn, setShowClassColumn] = useState(true);
  const [showSignatureColumn, setShowSignatureColumn] = useState(true);
  const [signatureStyle, setSignatureStyle] = useState('zigzag');
  const [showRemarksColumn, setShowRemarksColumn] = useState(false);

  const [showRecap, setShowRecap] = useState(false);
  const [showSignBlock, setShowSignBlock] = useState(false);
  const [cityDate, setCityDate] = useState('');
  const [signerName, setSignerName] = useState('');
  const [signerNip, setSignerNip] = useState('');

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
    if (!authorized) return;
    fetch('/api/administrasi/exams')
      .then((res) => {
        if (!res.ok) throw new Error('Gagal memuat daftar ujian');
        return res.json();
      })
      .then((payload) => {
        const list = payload.exams || [];
        setExams(list);
        if (list.length > 0) setExamId(String(list[0].id));
      })
      .catch((error) => toast.error(error.message));
  }, [authorized]);

  const selectedExam = useMemo(
    () => exams.find((exam) => String(exam.id) === String(examId)) || null,
    [exams, examId],
  );

  useEffect(() => {
    if (!showSubject) return;
    setSubjectText(selectedExam?.exam_name || '');
  }, [showSubject, selectedExam]);

  const loadPresensi = useCallback(async () => {
    if (!examId) {
      setData(null);
      return;
    }
    setLoading(true);
    try {
      const params = new URLSearchParams({ examId: String(examId) });
      if (classId) params.set('classId', classId);
      if (roomId) params.set('roomId', roomId);
      const res = await fetch(`/api/administrasi/presensi?${params.toString()}`);
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.message || 'Gagal memuat presensi');
      setData(payload);
    } catch (error) {
      toast.error(error.message);
      setData(null);
    } finally {
      setLoading(false);
    }
  }, [examId, classId, roomId]);

  useEffect(() => {
    if (!authorized || !examId) return;
    loadPresensi();
  }, [authorized, examId, classId, roomId, loadPresensi]);

  const participants = useMemo(() => data?.participants || [], [data]);
  const filteredParticipants = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return participants;
    return participants.filter((participant) => (
      [participant.name, participant.username, participant.class_name]
        .some((value) => String(value || '').toLowerCase().includes(query))
    ));
  }, [participants, search]);

  const summary = data?.summary || { expected: 0, present: 0, absent: 0 };

  const handleExamChange = (value) => {
    setExamId(value);
    setClassId('');
    setRoomId('');
    setClassText('Semua Kelas');
    setSearch('');
  };

  const handleRoomChange = (value) => {
    setRoomId(value);
    setSearch('');
    if (!value) return;
    const room = (data?.rooms || []).find((item) => String(item.id) === String(value));
    if (room) {
      setRoomName(room.name || '');
      if (room.wave_name) setSessionText(room.wave_name);
    }
  };

  const handleClassChange = (value) => {
    setClassId(value);
    const className = value
      ? (data?.classes || []).find((item) => String(item.id) === String(value))?.class_name || ''
      : 'Semua Kelas';
    setClassText(className);
    if (!value) setShowClassColumn(true);
  };

  const tableColumnCount = 2
    + (showUsernameColumn ? 1 : 0)
    + (showClassColumn ? 1 : 0)
    + (showSignatureColumn ? 1 : 0)
    + (showRemarksColumn ? 1 : 0);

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
        .presensi-paper {
          width: ${paper.width};
          min-height: ${paper.height};
          margin: 0 auto;
          background: #fff;
          color: #0f172a;
          padding: 10mm 11mm;
          font-family: Arial, Helvetica, sans-serif;
        }
        .presensi-table { width: 100%; border-collapse: collapse; }
        .presensi-table th,
        .presensi-table td {
          border: 1px solid #334155;
          padding: 4px 6px;
          font-size: 10px;
          vertical-align: middle;
        }
        .presensi-table th { background: #e2e8f0; font-weight: 700; text-align: center; }
        .presensi-table thead { display: table-header-group; }
        .presensi-table tr { break-inside: avoid; page-break-inside: avoid; }
        .sign-cell { min-width: 40mm; height: 9mm; }
        .sign-line { flex: 1; border-bottom: 1px dotted #94a3b8; height: 7px; }
        @media print {
          .presensi-paper {
            width: 100%;
            min-height: 0;
            box-shadow: none !important;
            border: 0 !important;
            padding: 0 !important;
          }
        }
      ` }} />

      <div className="relative overflow-hidden rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm print-hidden">
        <div aria-hidden className="absolute inset-0 bg-gradient-to-br from-emerald-50 via-white to-teal-50 dark:from-emerald-950/25 dark:via-slate-900 dark:to-teal-950/20" />
        <div aria-hidden className="absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-emerald-500 via-teal-500 to-sky-500" />
        <div className="relative flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-5 py-5">
          <div className="flex items-start gap-3 min-w-0">
            <span className="grid place-items-center w-11 h-11 rounded-xl bg-emerald-100 dark:bg-emerald-950/60 text-emerald-600 dark:text-emerald-300 shrink-0">
              <ClipboardList size={22} />
            </span>
            <div className="min-w-0">
              <p className="text-[11px] font-bold uppercase tracking-widest text-emerald-600 dark:text-emerald-400">Administrasi Ujian</p>
              <h1 className="text-xl font-extrabold text-slate-900 dark:text-white">Lembar Presensi Ujian</h1>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Daftar hadir fleksibel standar administrasi ujian sekolah dengan kop, kolom, dan footer opsional.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              onClick={loadPresensi}
              disabled={!examId || loading}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-50 transition-colors"
            >
              <RefreshCw size={15} className={loading ? 'animate-spin' : ''} /> Muat Ulang
            </button>
            <button
              onClick={() => window.print()}
              disabled={!data || filteredParticipants.length === 0}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold rounded-xl bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50 disabled:cursor-not-allowed shadow-sm shadow-emerald-300/50 dark:shadow-emerald-950/40 transition-colors"
            >
              <Printer size={15} /> Cetak / Simpan PDF
            </button>
          </div>
        </div>
      </div>

      <div className="print-hidden rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 shadow-sm ring-1 ring-slate-100 dark:ring-slate-800 space-y-5">
        {/* Sumber data */}
        <div>
          <div className="flex items-center gap-2 mb-3">
            <span className="grid place-items-center w-8 h-8 rounded-lg bg-sky-100 dark:bg-sky-950/60 text-sky-600 dark:text-sky-300">
              <Users size={16} />
            </span>
            <div>
              <h2 className="text-sm font-extrabold text-slate-800 dark:text-slate-100">Sumber Data Peserta</h2>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">Pilih ujian dan kelas. Status sistem tidak dicetak ke lembar presensi.</p>
            </div>
          </div>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <label className="space-y-1 lg:col-span-2">
              <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Pilih Ujian</span>
              <select value={examId} onChange={(e) => handleExamChange(e.target.value)} className={inputCls}>
                <option value="">— Pilih ujian —</option>
                {exams.map((exam) => (
                  <option key={exam.id} value={exam.id}>{exam.exam_name}</option>
                ))}
              </select>
            </label>
            <label className="space-y-1">
              <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Filter Kelas</span>
              <select value={classId} onChange={(e) => handleClassChange(e.target.value)} className={inputCls}>
                <option value="">Semua Kelas</option>
                {(data?.classes || []).map((item) => (
                  <option key={item.id} value={item.id}>{item.class_name}</option>
                ))}
              </select>
            </label>
            <label className="space-y-1">
              <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Filter Ruang Ujian</span>
              <select value={roomId} onChange={(e) => handleRoomChange(e.target.value)} className={inputCls}>
                <option value="">Semua Ruang</option>
                {(data?.rooms || []).map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}{item.wave_name ? ` • ${item.wave_name}` : ''}
                  </option>
                ))}
              </select>
            </label>
            <label className="space-y-1 sm:col-span-2 lg:col-span-3">
              <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Cari Peserta</span>
              <div className="relative">
                <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Cari nama, username, atau kelas..."
                  className={`${inputCls} pl-9`}
                />
              </div>
            </label>
          </div>

          <div className="mt-3 flex flex-wrap gap-2 text-[11px]">
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 text-slate-600 dark:text-slate-300">
              <Users size={13} /> {filteredParticipants.length} dari {summary.expected} peserta
            </span>
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300">
              Kolom: {tableColumnCount}
            </span>
          </div>
        </div>

        {/* Dokumen */}
        <div className="border-t border-slate-100 dark:border-slate-800 pt-4">
          <div className="flex items-center gap-2 mb-3">
            <span className="grid place-items-center w-8 h-8 rounded-lg bg-emerald-100 dark:bg-emerald-950/60 text-emerald-600 dark:text-emerald-300">
              <Type size={16} />
            </span>
            <div>
              <h2 className="text-sm font-extrabold text-slate-800 dark:text-slate-100">Identitas & Ukuran Dokumen</h2>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">Logo otomatis dari pengaturan website dan nama instansi tetap bisa diubah.</p>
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
              <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Judul Daftar Hadir</span>
              <input value={documentTitle} onChange={(e) => setDocumentTitle(e.target.value)} placeholder="DAFTAR HADIR PESERTA UJIAN" className={inputCls} />
            </label>
            <div className="space-y-1">
              <ToggleField label="Tahun Pelajaran (TP)" icon={<BookOpen size={13} />} checked={showAcademicYear} onChange={setShowAcademicYear} />
              <input value={academicYear} onChange={(e) => setAcademicYear(e.target.value)} disabled={!showAcademicYear} placeholder="2026/2027" className={`${inputCls} disabled:opacity-50`} />
            </div>
          </div>
        </div>

        {/* Metadata kop */}
        <div className="border-t border-slate-100 dark:border-slate-800 pt-4">
          <div className="flex items-center gap-2 mb-3">
            <span className="grid place-items-center w-8 h-8 rounded-lg bg-teal-100 dark:bg-teal-950/60 text-teal-600 dark:text-teal-300">
              <Settings2 size={16} />
            </span>
            <div>
              <h2 className="text-sm font-extrabold text-slate-800 dark:text-slate-100">Metadata Kop</h2>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">Aktifkan hanya baris yang ingin ditampilkan pada lembar cetak.</p>
            </div>
          </div>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <div className="space-y-1">
              <ToggleField label="Hari / Tanggal" icon={<CalendarDays size={13} />} checked={showDate} onChange={setShowDate} />
              <input value={dateText} onChange={(e) => setDateText(e.target.value)} disabled={!showDate} placeholder="Senin, 14 Desember 2026" className={`${inputCls} disabled:opacity-50`} />
            </div>
            <div className="space-y-1">
              <ToggleField label="Waktu / Pukul" icon={<Clock size={13} />} checked={showTime} onChange={setShowTime} />
              <input value={timeText} onChange={(e) => setTimeText(e.target.value)} disabled={!showTime} placeholder="07.30 – 09.30" className={`${inputCls} disabled:opacity-50`} />
            </div>
            <div className="space-y-1">
              <ToggleField label="Mata Pelajaran / Ujian" icon={<BookOpen size={13} />} checked={showSubject} onChange={setShowSubject} />
              <input value={subjectText} onChange={(e) => setSubjectText(e.target.value)} disabled={!showSubject} placeholder="Nama mata pelajaran / ujian" className={`${inputCls} disabled:opacity-50`} />
            </div>
            <div className="space-y-1">
              <ToggleField label="Kelas" icon={<Users size={13} />} checked={showClass} onChange={setShowClass} />
              <input value={classText} onChange={(e) => setClassText(e.target.value)} disabled={!showClass} placeholder="Semua Kelas / XII IPA 1" className={`${inputCls} disabled:opacity-50`} />
            </div>
            <div className="space-y-1">
              <ToggleField label="Ruang Ujian" icon={<DoorOpen size={13} />} checked={showRoom} onChange={setShowRoom} />
              <input value={roomName} onChange={(e) => setRoomName(e.target.value)} disabled={!showRoom} placeholder="R-01" className={`${inputCls} disabled:opacity-50`} />
            </div>
            <div className="space-y-1">
              <ToggleField label="Sesi / Gelombang" icon={<Layers size={13} />} checked={showSession} onChange={setShowSession} />
              <input value={sessionText} onChange={(e) => setSessionText(e.target.value)} disabled={!showSession} placeholder="Gelombang 1 / Sesi 2" className={`${inputCls} disabled:opacity-50`} />
            </div>
            <div className="space-y-1 sm:col-span-2 lg:col-span-3">
              <ToggleField label="Nama Pengawas di Kop" icon={<UserCheck size={13} />} checked={showProctor} onChange={setShowProctor} />
              <input value={proctorName} onChange={(e) => setProctorName(e.target.value)} disabled={!showProctor} placeholder="Nama pengawas ruang" className={`${inputCls} disabled:opacity-50`} />
            </div>
          </div>
        </div>

        {/* Kolom tabel */}
        <div className="border-t border-slate-100 dark:border-slate-800 pt-4">
          <div className="flex items-center gap-2 mb-3">
            <span className="grid place-items-center w-8 h-8 rounded-lg bg-violet-100 dark:bg-violet-950/60 text-violet-600 dark:text-violet-300">
              <ListChecks size={16} />
            </span>
            <div>
              <h2 className="text-sm font-extrabold text-slate-800 dark:text-slate-100">Kolom Tabel Peserta</h2>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">Kolom No dan Nama Lengkap selalu tampil. Kolom lain dapat diaktifkan sesuai kebutuhan.</p>
            </div>
          </div>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
            <label className="flex items-center gap-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/60 p-2.5 text-xs font-bold text-slate-600 dark:text-slate-300">
              <input type="checkbox" checked={showUsernameColumn} onChange={(e) => setShowUsernameColumn(e.target.checked)} className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500" />
              Username / No. Peserta
            </label>
            <label className="flex items-center gap-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/60 p-2.5 text-xs font-bold text-slate-600 dark:text-slate-300">
              <input type="checkbox" checked={showClassColumn} onChange={(e) => setShowClassColumn(e.target.checked)} className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500" />
              Kolom Kelas
            </label>
            <label className="flex items-center gap-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/60 p-2.5 text-xs font-bold text-slate-600 dark:text-slate-300">
              <input type="checkbox" checked={showSignatureColumn} onChange={(e) => setShowSignatureColumn(e.target.checked)} className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500" />
              Kolom Tanda Tangan
            </label>
            <label className="flex items-center gap-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/60 p-2.5 text-xs font-bold text-slate-600 dark:text-slate-300">
              <input type="checkbox" checked={showRemarksColumn} onChange={(e) => setShowRemarksColumn(e.target.checked)} className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500" />
              Kolom Keterangan (H / S / I / A)
            </label>
            {showSignatureColumn && (
              <label className="space-y-1 sm:col-span-2">
                <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Gaya Kolom Tanda Tangan</span>
                <select value={signatureStyle} onChange={(e) => setSignatureStyle(e.target.value)} className={inputCls}>
                  <option value="zigzag">Zig-zag Bernomor (1. ... / 2. ...)</option>
                  <option value="plain">Kolom Polos</option>
                </select>
              </label>
            )}
          </div>
        </div>

        {/* Footer opsional */}
        <div className="border-t border-slate-100 dark:border-slate-800 pt-4">
          <div className="flex items-center gap-2 mb-3">
            <span className="grid place-items-center w-8 h-8 rounded-lg bg-amber-100 dark:bg-amber-950/60 text-amber-600 dark:text-amber-300">
              <PenLine size={16} />
            </span>
            <div>
              <h2 className="text-sm font-extrabold text-slate-800 dark:text-slate-100">Footer Dokumen Opsional</h2>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">Keduanya nonaktif secara default agar dokumen bebas tanda tangan wajib.</p>
            </div>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="flex items-center gap-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/60 p-3 text-xs font-bold text-slate-600 dark:text-slate-300">
              <input type="checkbox" checked={showRecap} onChange={(e) => setShowRecap(e.target.checked)} className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500" />
              Tampilkan Kotak Rekap Kehadiran di Bawah Tabel
            </label>
            <label className="flex items-center gap-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/60 p-3 text-xs font-bold text-slate-600 dark:text-slate-300">
              <input type="checkbox" checked={showSignBlock} onChange={(e) => setShowSignBlock(e.target.checked)} className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500" />
              Tampilkan Blok Tanda Tangan Pengawas Ruang
            </label>
            {showSignBlock && (
              <>
                <label className="space-y-1">
                  <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Kota & Tanggal Cetak</span>
                  <input value={cityDate} onChange={(e) => setCityDate(e.target.value)} placeholder="Contoh, 14 Desember 2026" className={inputCls} />
                </label>
                <label className="space-y-1">
                  <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Nama Pengawas (TTD)</span>
                  <input value={signerName} onChange={(e) => setSignerName(e.target.value)} placeholder="Nama pengawas ruang" className={inputCls} />
                </label>
                <label className="space-y-1">
                  <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">NIP Pengawas (opsional)</span>
                  <input value={signerNip} onChange={(e) => setSignerNip(e.target.value)} placeholder="NIP" className={inputCls} />
                </label>
              </>
            )}
          </div>
        </div>
      </div>

      {!data ? (
        <div className="print-hidden rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-900/40 p-10 text-center">
          <span className="mx-auto grid place-items-center w-14 h-14 rounded-2xl bg-white dark:bg-slate-800 text-slate-400 border border-slate-200 dark:border-slate-700">
            <ClipboardList size={26} />
          </span>
          <p className="mt-3 text-sm font-bold text-slate-700 dark:text-slate-200">Pilih ujian untuk menampilkan presensi</p>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">Daftar peserta diambil dari kelas yang terdaftar pada ujian.</p>
        </div>
      ) : (
        <div id="print-area" className="print-page rounded-2xl border border-slate-200 dark:border-slate-700 bg-white p-3 shadow-sm overflow-x-auto">
          <div className="presensi-paper">
            <div className="flex items-center gap-4 border-b-[3px] border-double border-slate-900 pb-2.5">
              {branding.site_logo ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={branding.site_logo} alt="Logo instansi" className="h-16 w-16 object-contain shrink-0" />
              ) : (
                <div className="grid place-items-center h-16 w-16 rounded-full border border-slate-300 text-[8px] text-slate-400 shrink-0">LOGO</div>
              )}
              <div className="text-center flex-1">
                <p className="text-[12px] font-bold uppercase tracking-wide">{sanitizeInstitutionName(institution || branding.site_name) || 'NAMA INSTANSI / SEKOLAH'}</p>
                <p className="text-[16px] font-extrabold uppercase leading-tight">{documentTitle || 'DAFTAR HADIR PESERTA UJIAN'}</p>
                {showAcademicYear && (
                  <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-600">Tahun Pelajaran {academicYear || '..../....'}</p>
                )}
              </div>
              <div className="w-16 shrink-0" />
            </div>

            <div className="mt-3 grid grid-cols-2 gap-x-6 gap-y-1 text-[10px]">
              {showDate && (
                <div className="flex"><span className="w-28 shrink-0 text-slate-500">Hari / Tanggal</span><span className="font-bold">: {dateText || '........................'}</span></div>
              )}
              {showTime && (
                <div className="flex"><span className="w-28 shrink-0 text-slate-500">Waktu / Pukul</span><span className="font-bold">: {timeText || '........................'}</span></div>
              )}
              {showSubject && (
                <div className="flex"><span className="w-28 shrink-0 text-slate-500">Mata Pelajaran</span><span className="font-bold">: {subjectText || '........................'}</span></div>
              )}
              {showClass && (
                <div className="flex"><span className="w-28 shrink-0 text-slate-500">Kelas</span><span className="font-bold">: {classText || '........................'}</span></div>
              )}
              {showRoom && (
                <div className="flex"><span className="w-28 shrink-0 text-slate-500">Ruang</span><span className="font-bold">: {roomName || '........................'}</span></div>
              )}
              {showSession && (
                <div className="flex"><span className="w-28 shrink-0 text-slate-500">Sesi / Gelombang</span><span className="font-bold">: {sessionText || '........................'}</span></div>
              )}
              {showProctor && (
                <div className="flex"><span className="w-28 shrink-0 text-slate-500">Pengawas</span><span className="font-bold">: {proctorName || '........................'}</span></div>
              )}
            </div>

            <table className="presensi-table mt-3">
              <thead>
                <tr>
                  <th className="w-10">No</th>
                  <th>Nama Lengkap</th>
                  {showUsernameColumn && <th className="w-32">Username / No. Peserta</th>}
                  {showClassColumn && <th className="w-24">Kelas</th>}
                  {showSignatureColumn && <th className="w-40">Tanda Tangan</th>}
                  {showRemarksColumn && (
                    <th className="w-24">
                      Keterangan
                      <span className="block text-[8px] font-normal">(H / S / I / A)</span>
                    </th>
                  )}
                </tr>
              </thead>
              <tbody>
                {filteredParticipants.length === 0 ? (
                  <tr>
                    <td colSpan={tableColumnCount} className="text-center py-4 text-slate-500">Tidak ada peserta pada filter ini.</td>
                  </tr>
                ) : filteredParticipants.map((participant, index) => (
                  <tr key={participant.id}>
                    <td className="text-center">{index + 1}</td>
                    <td className="font-semibold">{participant.name || '-'}</td>
                    {showUsernameColumn && <td className="text-center font-mono">{participant.username || '-'}</td>}
                    {showClassColumn && <td className="text-center">{participant.class_name || '-'}</td>}
                    {showSignatureColumn && (
                      <td className="sign-cell">
                        {signatureStyle === 'zigzag' ? (
                          <div className={`flex items-center gap-1 ${index % 2 === 0 ? 'justify-start' : 'justify-end'}`}>
                            <span className="text-[9px] tabular-nums text-slate-500">{index + 1}.</span>
                            <span className="sign-line" />
                          </div>
                        ) : null}
                      </td>
                    )}
                    {showRemarksColumn && <td className="h-9" />}
                  </tr>
                ))}
              </tbody>
            </table>

            {showRecap && (
              <div className="mt-4 grid grid-cols-3 gap-2 text-[10px]">
                {['Peserta Terdaftar', 'Peserta Hadir', 'Peserta Tidak Hadir'].map((label) => (
                  <div key={label} className="rounded border border-slate-400 px-2 py-2">
                    <p className="text-slate-600">{label}</p>
                    <p className="mt-1 font-bold text-slate-800">: ................ orang</p>
                  </div>
                ))}
              </div>
            )}

            {showSignBlock && (
              <div className="mt-6 flex justify-end">
                <div className="w-60 text-center text-[10px]">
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
      )}
    </div>
  );
}
