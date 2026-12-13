'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import * as XLSX from 'xlsx';
import { toast } from 'sonner';
import {
  DoorOpen,
  Plus,
  Wand2,
  Users,
  Download,
  Pencil,
  Trash2,
  X,
  Search,
  ArrowRight,
  Eraser,
  Save,
  Loader2,
  FileSpreadsheet,
  Hash,
  CheckSquare,
} from 'lucide-react';

const inputCls =
  'w-full px-3 py-2 text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-indigo-400 dark:focus:border-indigo-600 transition-colors';

const emptyRoomForm = {
  id: null,
  name: '',
  waveName: '',
  capacity: 30,
  location: '',
  notes: '',
};

const exportColumns = [
  { key: 'noPeserta', label: 'No. Peserta', default: true },
  { key: 'name', label: 'Nama Lengkap', default: true },
  { key: 'className', label: 'Kelas', default: true },
  { key: 'roomName', label: 'Ruang', default: true },
  { key: 'waveName', label: 'Gelombang', default: true },
  { key: 'username', label: 'Username', default: true },
  { key: 'password', label: 'Password', default: true },
];

function defaultColumnSelection() {
  return exportColumns.reduce((acc, column) => {
    acc[column.key] = column.default;
    return acc;
  }, {});
}

export default function KelolaRuangPage() {
  const router = useRouter();
  const [authorized, setAuthorized] = useState(false);
  const [rooms, setRooms] = useState([]);
  const [classes, setClasses] = useState([]);
  const [loading, setLoading] = useState(true);

  const [roomModalOpen, setRoomModalOpen] = useState(false);
  const [roomForm, setRoomForm] = useState(emptyRoomForm);
  const [savingRoom, setSavingRoom] = useState(false);

  const [generateOpen, setGenerateOpen] = useState(false);
  const [generateForm, setGenerateForm] = useState({
    prefix: 'Ruang',
    start: 1,
    end: 5,
    waveName: 'Gelombang 1',
    capacity: 30,
    location: '',
  });
  const [generating, setGenerating] = useState(false);

  const [participantRoom, setParticipantRoom] = useState(null);
  const [members, setMembers] = useState([]);
  const [students, setStudents] = useState([]);
  const [studentFilters, setStudentFilters] = useState({ status: 'unassigned', classId: '', search: '' });
  const [selectedIds, setSelectedIds] = useState([]);
  const [memberNumbers, setMemberNumbers] = useState({});
  const [numberFormat, setNumberFormat] = useState('{year}-{room}-{seq:3}');
  const [modalLoading, setModalLoading] = useState(false);
  const [addingMembers, setAddingMembers] = useState(false);

  const [exportOpen, setExportOpen] = useState(false);
  const [exportConfig, setExportConfig] = useState({
    scope: 'all',
    roomId: '',
    classId: '',
    passwordValue: '',
    orderBy: 'participant',
    columns: defaultColumnSelection(),
  });
  const [exporting, setExporting] = useState(false);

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

  const loadRooms = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/administrasi/ruang');
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.message || 'Gagal memuat daftar ruang');
      setRooms(payload.rooms || []);
      setClasses(payload.classes || []);
    } catch (error) {
      toast.error(error.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (authorized) loadRooms();
  }, [authorized, loadRooms]);

  const loadMembers = useCallback(async (roomId) => {
    const res = await fetch(`/api/administrasi/ruang/${roomId}/members`);
    const payload = await res.json();
    if (!res.ok) throw new Error(payload.message || 'Gagal memuat peserta ruang');
    setMembers(payload.members || []);
  }, []);

  const loadStudents = useCallback(async () => {
    if (!participantRoom) return;
    try {
      const params = new URLSearchParams({ status: studentFilters.status });
      if (studentFilters.classId) params.set('classId', studentFilters.classId);
      if (studentFilters.search.trim()) params.set('search', studentFilters.search.trim());
      const res = await fetch(`/api/administrasi/ruang/students?${params.toString()}`);
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.message || 'Gagal memuat siswa');
      setStudents(payload.students || []);
    } catch (error) {
      toast.error(error.message);
    }
  }, [participantRoom, studentFilters]);

  useEffect(() => {
    if (!participantRoom) return;
    const timer = setTimeout(loadStudents, 250);
    return () => clearTimeout(timer);
  }, [participantRoom, loadStudents]);

  useEffect(() => {
    const map = {};
    for (const member of members) {
      map[member.id] = member.participant_number || '';
    }
    setMemberNumbers(map);
  }, [members]);

  const openParticipantModal = async (room) => {
    setParticipantRoom(room);
    setStudentFilters({ status: 'unassigned', classId: '', search: '' });
    setSelectedIds([]);
    setModalLoading(true);
    try {
      await loadMembers(room.id);
    } catch (error) {
      toast.error(error.message);
    } finally {
      setModalLoading(false);
    }
  };

  const refreshParticipantData = async () => {
    if (!participantRoom) return;
    await Promise.all([loadMembers(participantRoom.id), loadStudents(), loadRooms()]);
  };

  const openCreateRoom = () => {
    setRoomForm(emptyRoomForm);
    setRoomModalOpen(true);
  };

  const openEditRoom = (room) => {
    setRoomForm({
      id: room.id,
      name: room.name || '',
      waveName: room.wave_name || '',
      capacity: Number(room.capacity) || 30,
      location: room.location || '',
      notes: room.notes || '',
    });
    setRoomModalOpen(true);
  };

  const handleSaveRoom = async (event) => {
    event.preventDefault();
    if (!roomForm.name.trim()) {
      toast.error('Nama ruang wajib diisi.');
      return;
    }
    setSavingRoom(true);
    try {
      const method = roomForm.id ? 'PUT' : 'POST';
      const res = await fetch('/api/administrasi/ruang', {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(roomForm),
      });
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.message || 'Gagal menyimpan ruang');
      toast.success(payload.message || 'Ruang berhasil disimpan.');
      setRoomModalOpen(false);
      loadRooms();
    } catch (error) {
      toast.error(error.message);
    } finally {
      setSavingRoom(false);
    }
  };

  const handleDeleteRoom = async (room) => {
    if (!window.confirm(`Hapus ${room.name}? Seluruh alokasi peserta di ruang ini juga akan dihapus.`)) return;
    try {
      const res = await fetch(`/api/administrasi/ruang?id=${room.id}`, { method: 'DELETE' });
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.message || 'Gagal menghapus ruang');
      toast.success(payload.message || 'Ruang berhasil dihapus.');
      if (participantRoom?.id === room.id) setParticipantRoom(null);
      loadRooms();
    } catch (error) {
      toast.error(error.message);
    }
  };

  const handleGenerateRooms = async (event) => {
    event.preventDefault();
    setGenerating(true);
    try {
      const res = await fetch('/api/administrasi/ruang', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'generate', ...generateForm }),
      });
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.message || 'Gagal generate ruang');
      toast.success(payload.message || 'Ruang berhasil dibuat.');
      setGenerateOpen(false);
      loadRooms();
    } catch (error) {
      toast.error(error.message);
    } finally {
      setGenerating(false);
    }
  };

  const remainingSeats = participantRoom
    ? Math.max(0, (Number(participantRoom.capacity) || 0) - members.length)
    : 0;

  const selectableStudents = useMemo(
    () => students.filter((student) => !student.room_id),
    [students],
  );

  const handleSelectAll = () => {
    setSelectedIds(selectableStudents.map((student) => Number(student.id)));
  };

  const handleAutoSelect = () => {
    setSelectedIds(selectableStudents.slice(0, remainingSeats).map((student) => Number(student.id)));
  };

  const toggleStudent = (id) => {
    setSelectedIds((prev) => (
      prev.includes(id) ? prev.filter((value) => value !== id) : [...prev, id]
    ));
  };

  const handleAddMembers = async () => {
    if (!participantRoom || selectedIds.length === 0) return;
    setAddingMembers(true);
    try {
      const res = await fetch(`/api/administrasi/ruang/${participantRoom.id}/members`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userIds: selectedIds }),
      });
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.message || 'Gagal menambahkan peserta');
      toast.success(payload.message || 'Peserta berhasil ditambahkan.');
      if (Array.isArray(payload.skipped) && payload.skipped.length > 0) {
        toast.warning(`${payload.skipped.length} siswa dilewati: ${payload.skipped.slice(0, 3).map((item) => item.reason).join(', ')}`);
      }
      setSelectedIds([]);
      await refreshParticipantData();
    } catch (error) {
      toast.error(error.message);
    } finally {
      setAddingMembers(false);
    }
  };

  const handleRemoveMember = async (member) => {
    if (!participantRoom) return;
    try {
      const res = await fetch(`/api/administrasi/ruang/${participantRoom.id}/members?memberId=${member.id}`, { method: 'DELETE' });
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.message || 'Gagal mengeluarkan siswa');
      toast.success(payload.message || 'Siswa dikeluarkan dari ruang.');
      await refreshParticipantData();
    } catch (error) {
      toast.error(error.message);
    }
  };

  const handleEmptyRoom = async () => {
    if (!participantRoom || !window.confirm('Kosongkan seluruh peserta dari ruang ini?')) return;
    try {
      const res = await fetch(`/api/administrasi/ruang/${participantRoom.id}/members?all=1`, { method: 'DELETE' });
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.message || 'Gagal mengosongkan ruang');
      toast.success(payload.message || 'Ruang berhasil dikosongkan.');
      await refreshParticipantData();
    } catch (error) {
      toast.error(error.message);
    }
  };

  const handleSaveNumbers = async () => {
    if (!participantRoom || members.length === 0) return;
    try {
      const updates = members.map((member) => ({
        id: member.id,
        participantNumber: memberNumbers[member.id] || '',
      }));
      const res = await fetch(`/api/administrasi/ruang/${participantRoom.id}/members`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ updates }),
      });
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.message || 'Gagal menyimpan nomor peserta');
      toast.success(payload.message || 'Nomor peserta disimpan.');
      await refreshParticipantData();
    } catch (error) {
      toast.error(error.message);
    }
  };

  const handleAutoNumber = async () => {
    if (!participantRoom) return;
    try {
      const res = await fetch(`/api/administrasi/ruang/${participantRoom.id}/members/auto-number`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ format: numberFormat }),
      });
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.message || 'Gagal membuat nomor peserta');
      toast.success(payload.message || 'Nomor peserta dibuat.');
      await refreshParticipantData();
    } catch (error) {
      toast.error(error.message);
    }
  };

  const openExport = (room = null) => {
    setExportConfig({
      scope: room ? 'room' : 'all',
      roomId: room ? String(room.id) : '',
      classId: '',
      passwordValue: '',
      orderBy: 'participant',
      columns: defaultColumnSelection(),
    });
    setExportOpen(true);
  };

  const handleExport = async () => {
    const selectedColumns = exportColumns.filter((column) => exportConfig.columns[column.key]);
    if (selectedColumns.length === 0) {
      toast.error('Pilih minimal satu kolom ekspor.');
      return;
    }
    setExporting(true);
    try {
      const params = new URLSearchParams({ scope: exportConfig.scope });
      if (exportConfig.scope === 'room') params.set('roomId', exportConfig.roomId);
      if (exportConfig.scope === 'class') params.set('classId', exportConfig.classId);
      const res = await fetch(`/api/administrasi/ruang/export-data?${params.toString()}`);
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.message || 'Gagal memuat data ekspor');

      const rows = [...(payload.rows || [])];
      if (exportConfig.orderBy === 'participant') {
        rows.sort((a, b) => String(a.noPeserta).localeCompare(String(b.noPeserta), 'id', { numeric: true }));
      } else if (exportConfig.orderBy === 'room') {
        rows.sort((a, b) => `${a.roomName} ${a.className} ${a.name}`.localeCompare(`${b.roomName} ${b.className} ${b.name}`, 'id'));
      } else {
        rows.sort((a, b) => `${a.className} ${a.name}`.localeCompare(`${b.className} ${b.name}`, 'id'));
      }

      const output = rows.map((row) => {
        const item = {};
        for (const column of selectedColumns) {
          item[column.label] = column.key === 'password'
            ? exportConfig.passwordValue
            : row[column.key];
        }
        return item;
      });

      const ws = XLSX.utils.json_to_sheet(output);
      ws['!cols'] = selectedColumns.map((column) => ({ wch: column.key === 'name' ? 30 : column.key === 'password' ? 22 : 18 }));
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, 'Kartu Ujian Peserta');
      const scopeLabel = exportConfig.scope === 'room'
        ? rooms.find((room) => String(room.id) === String(exportConfig.roomId))?.name || 'ruang'
        : exportConfig.scope === 'class'
          ? classes.find((item) => String(item.id) === String(exportConfig.classId))?.class_name || 'kelas'
          : 'semua';
      XLSX.writeFile(wb, `data-kartu-ujian-${String(scopeLabel).replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.xlsx`);
      toast.success(`${rows.length} data berhasil diekspor.`);
      setExportOpen(false);
    } catch (error) {
      toast.error(error.message);
    } finally {
      setExporting(false);
    }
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
      <div className="relative overflow-hidden rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm">
        <div aria-hidden className="absolute inset-0 bg-gradient-to-br from-sky-50 via-white to-indigo-50 dark:from-sky-950/25 dark:via-slate-900 dark:to-indigo-950/20" />
        <div aria-hidden className="absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-sky-500 via-indigo-500 to-violet-500" />
        <div className="relative flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-5 py-5">
          <div className="flex items-start gap-3 min-w-0">
            <span className="grid place-items-center w-11 h-11 rounded-xl bg-sky-100 dark:bg-sky-950/60 text-sky-600 dark:text-sky-300 shrink-0">
              <DoorOpen size={22} />
            </span>
            <div className="min-w-0">
              <p className="text-[11px] font-bold uppercase tracking-widest text-sky-600 dark:text-sky-400">Administrasi Ujian</p>
              <h1 className="text-xl font-extrabold text-slate-900 dark:text-white">Kelola Ruang</h1>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Atur ruang, gelombang, kapasitas, nomor peserta, dan ekspor data kartu ujian.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              onClick={() => setGenerateOpen(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold rounded-xl border border-violet-200 dark:border-violet-900/60 bg-violet-50 text-violet-700 hover:bg-violet-100 dark:bg-violet-950/30 dark:text-violet-300 transition-colors"
            >
              <Wand2 size={15} /> Generate Ruang Cepat
            </button>
            <button
              onClick={openCreateRoom}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold rounded-xl bg-sky-600 text-white hover:bg-sky-700 shadow-sm shadow-sky-300/50 dark:shadow-sky-950/40 transition-colors"
            >
              <Plus size={15} /> Tambah Ruang
            </button>
            <button
              onClick={() => openExport()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold rounded-xl border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 text-emerald-700 hover:bg-emerald-100 dark:bg-emerald-950/30 dark:text-emerald-300 transition-colors"
            >
              <Download size={15} /> Download Excel Kartu
            </button>
          </div>
        </div>
      </div>

      {loading ? (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-10 text-center text-sm text-slate-500">
          <Loader2 className="mx-auto mb-2 animate-spin" size={20} /> Memuat ruang...
        </div>
      ) : rooms.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-900/40 p-10 text-center">
          <span className="mx-auto grid place-items-center w-14 h-14 rounded-2xl bg-white dark:bg-slate-800 text-slate-400 border border-slate-200 dark:border-slate-700">
            <DoorOpen size={26} />
          </span>
          <p className="mt-3 text-sm font-bold text-slate-700 dark:text-slate-200">Belum ada ruang ujian</p>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">Tambahkan ruang satu per satu atau gunakan Generate Ruang Cepat.</p>
        </div>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {rooms.map((room) => {
            const percent = room.capacity > 0 ? Math.min(100, Math.round((room.memberCount / room.capacity) * 100)) : 0;
            const full = room.memberCount >= room.capacity;
            return (
              <div key={room.id} className="group relative overflow-hidden rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm ring-1 ring-slate-100 dark:ring-slate-800 hover:-translate-y-0.5 hover:shadow-lg hover:shadow-slate-200/60 dark:hover:shadow-slate-950/50 transition-all duration-200">
                <div aria-hidden className="absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-sky-500 via-indigo-500 to-violet-500 opacity-0 group-hover:opacity-100 transition-opacity" />
                <div className="p-4 space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-base font-extrabold text-slate-900 dark:text-white truncate">{room.name}</p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                        {room.wave_name || 'Tanpa gelombang'}{room.location ? ` • ${room.location}` : ''}
                      </p>
                    </div>
                    <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold border ${full ? 'border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/30 text-rose-700 dark:text-rose-300' : 'border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300'}`}>
                      {full ? 'Penuh' : 'Tersedia'}
                    </span>
                  </div>

                  <div>
                    <div className="flex items-center justify-between text-[11px] font-bold text-slate-600 dark:text-slate-300">
                      <span>{room.memberCount} / {room.capacity} siswa</span>
                      <span>{percent}%</span>
                    </div>
                    <div className="mt-1 h-1.5 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                      <div className={`h-full rounded-full ${full ? 'bg-rose-500' : 'bg-gradient-to-r from-sky-500 to-indigo-500'}`} style={{ width: `${percent}%` }} />
                    </div>
                  </div>

                  {room.notes && <p className="text-[11px] text-slate-500 dark:text-slate-400 line-clamp-2">{room.notes}</p>}

                  <div className="flex flex-wrap gap-1.5 pt-1">
                    <button
                      onClick={() => openParticipantModal(room)}
                      className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 dark:border-indigo-900/60 bg-indigo-50 dark:bg-indigo-950/30 px-2.5 py-1.5 text-[11px] font-bold text-indigo-700 dark:text-indigo-300 hover:bg-indigo-100 dark:hover:bg-indigo-900/40 transition-colors"
                    >
                      <Users size={13} /> Kelola Peserta
                    </button>
                    <button
                      onClick={() => openExport(room)}
                      className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/30 px-2.5 py-1.5 text-[11px] font-bold text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/40 transition-colors"
                    >
                      <Download size={13} /> Excel Kartu
                    </button>
                    <button
                      onClick={() => openEditRoom(room)}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2.5 py-1.5 text-[11px] font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors"
                    >
                      <Pencil size={13} /> Edit
                    </button>
                    <button
                      onClick={() => handleDeleteRoom(room)}
                      className="inline-flex items-center gap-1 rounded-lg border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/30 px-2.5 py-1.5 text-[11px] font-bold text-rose-700 dark:text-rose-300 hover:bg-rose-100 dark:hover:bg-rose-900/40 transition-colors"
                    >
                      <Trash2 size={13} /> Hapus
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Modal tambah/edit ruang */}
      {roomModalOpen && (
        <ModalShell onClose={() => setRoomModalOpen(false)} title={roomForm.id ? 'Edit Ruang' : 'Tambah Ruang'} icon={<DoorOpen size={18} />}>
          <form onSubmit={handleSaveRoom} className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="space-y-1">
                <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Nama Ruang *</span>
                <input value={roomForm.name} onChange={(e) => setRoomForm((prev) => ({ ...prev, name: e.target.value }))} placeholder="Ruang 01" className={inputCls} />
              </label>
              <label className="space-y-1">
                <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Gelombang / Sesi</span>
                <input value={roomForm.waveName} onChange={(e) => setRoomForm((prev) => ({ ...prev, waveName: e.target.value }))} placeholder="Gelombang 1" className={inputCls} />
              </label>
              <label className="space-y-1">
                <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Kapasitas</span>
                <input type="number" min="1" value={roomForm.capacity} onChange={(e) => setRoomForm((prev) => ({ ...prev, capacity: e.target.value }))} className={inputCls} />
              </label>
              <label className="space-y-1">
                <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Lokasi / Gedung</span>
                <input value={roomForm.location} onChange={(e) => setRoomForm((prev) => ({ ...prev, location: e.target.value }))} placeholder="Gedung A / Lantai 2" className={inputCls} />
              </label>
              <label className="space-y-1 sm:col-span-2">
                <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Catatan</span>
                <textarea value={roomForm.notes} onChange={(e) => setRoomForm((prev) => ({ ...prev, notes: e.target.value }))} rows={2} className={inputCls} />
              </label>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setRoomModalOpen(false)} className="px-3.5 py-2 text-xs font-bold rounded-xl border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800">Batal</button>
              <button type="submit" disabled={savingRoom} className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold rounded-xl bg-sky-600 text-white hover:bg-sky-700 disabled:opacity-50">
                <Save size={14} /> {savingRoom ? 'Menyimpan...' : 'Simpan Ruang'}
              </button>
            </div>
          </form>
        </ModalShell>
      )}

      {/* Modal generate */}
      {generateOpen && (
        <ModalShell onClose={() => setGenerateOpen(false)} title="Generate Ruang Cepat" icon={<Wand2 size={18} />}>
          <form onSubmit={handleGenerateRooms} className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="space-y-1">
                <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Prefix Nama</span>
                <input value={generateForm.prefix} onChange={(e) => setGenerateForm((prev) => ({ ...prev, prefix: e.target.value }))} className={inputCls} />
              </label>
              <label className="space-y-1">
                <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Gelombang / Sesi</span>
                <input value={generateForm.waveName} onChange={(e) => setGenerateForm((prev) => ({ ...prev, waveName: e.target.value }))} className={inputCls} />
              </label>
              <label className="space-y-1">
                <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Dari Nomor</span>
                <input type="number" min="1" value={generateForm.start} onChange={(e) => setGenerateForm((prev) => ({ ...prev, start: e.target.value }))} className={inputCls} />
              </label>
              <label className="space-y-1">
                <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Sampai Nomor</span>
                <input type="number" min="1" value={generateForm.end} onChange={(e) => setGenerateForm((prev) => ({ ...prev, end: e.target.value }))} className={inputCls} />
              </label>
              <label className="space-y-1">
                <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Kapasitas</span>
                <input type="number" min="1" value={generateForm.capacity} onChange={(e) => setGenerateForm((prev) => ({ ...prev, capacity: e.target.value }))} className={inputCls} />
              </label>
              <label className="space-y-1">
                <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Lokasi</span>
                <input value={generateForm.location} onChange={(e) => setGenerateForm((prev) => ({ ...prev, location: e.target.value }))} placeholder="Gedung A" className={inputCls} />
              </label>
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">Contoh hasil: {generateForm.prefix} {String(generateForm.start || 1).padStart(2, '0')} s.d. {generateForm.prefix} {String(generateForm.end || 1).padStart(2, '0')}.</p>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setGenerateOpen(false)} className="px-3.5 py-2 text-xs font-bold rounded-xl border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800">Batal</button>
              <button type="submit" disabled={generating} className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold rounded-xl bg-violet-600 text-white hover:bg-violet-700 disabled:opacity-50">
                <Wand2 size={14} /> {generating ? 'Membuat...' : 'Generate'}
              </button>
            </div>
          </form>
        </ModalShell>
      )}

      {/* Modal dual-pane peserta */}
      {participantRoom && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center p-3 sm:p-5 bg-slate-900/60 backdrop-blur-sm">
          <div className="w-full max-w-6xl max-h-[90vh] flex flex-col rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden">
            <div className="flex items-center justify-between gap-3 px-4 sm:px-5 py-3 border-b border-slate-100 dark:border-slate-800 shrink-0">
              <div className="min-w-0 flex items-center gap-2">
                <span className="grid place-items-center w-8 h-8 rounded-lg bg-indigo-100 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-300"><Users size={16} /></span>
                <div className="min-w-0">
                  <h2 className="text-sm font-extrabold text-slate-800 dark:text-slate-100 truncate">Kelola Peserta — {participantRoom.name}</h2>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">{members.length} / {participantRoom.capacity} siswa • {remainingSeats} kursi tersisa</p>
                </div>
              </div>
              <button onClick={() => setParticipantRoom(null)} className="p-2 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40"><X size={18} /></button>
            </div>

            <div className="grid lg:grid-cols-2 gap-0 min-h-0 flex-1">
              {/* Kiri */}
              <div className="flex flex-col min-h-0 border-b lg:border-b-0 lg:border-r border-slate-100 dark:border-slate-800">
                <div className="p-3 sm:p-4 space-y-2 shrink-0">
                  <div className="grid grid-cols-2 gap-2">
                    <select value={studentFilters.status} onChange={(e) => { setStudentFilters((prev) => ({ ...prev, status: e.target.value })); setSelectedIds([]); }} className={inputCls}>
                      <option value="unassigned">Belum Punya Ruang</option>
                      <option value="all">Semua Siswa</option>
                    </select>
                    <select value={studentFilters.classId} onChange={(e) => { setStudentFilters((prev) => ({ ...prev, classId: e.target.value })); setSelectedIds([]); }} className={inputCls}>
                      <option value="">Semua Kelas</option>
                      {classes.map((item) => <option key={item.id} value={item.id}>{item.class_name}</option>)}
                    </select>
                  </div>
                  <div className="relative">
                    <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                    <input value={studentFilters.search} onChange={(e) => setStudentFilters((prev) => ({ ...prev, search: e.target.value }))} placeholder="Cari nama / username..." className={`${inputCls} pl-8`} />
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    <button onClick={handleSelectAll} className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-2 py-1.5 text-[10px] font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800">
                      <CheckSquare size={12} /> Pilih Semua Hasil Filter
                    </button>
                    <button onClick={handleAutoSelect} className="inline-flex items-center gap-1 rounded-lg border border-violet-200 dark:border-violet-900/60 bg-violet-50 dark:bg-violet-950/30 px-2 py-1.5 text-[10px] font-bold text-violet-700 dark:text-violet-300 hover:bg-violet-100">
                      <Wand2 size={12} /> Pilih Otomatis ({remainingSeats} kursi)
                    </button>
                  </div>
                  <p className="text-[10px] text-slate-500 dark:text-slate-400">Satu siswa hanya dapat berada di satu ruang aktif.</p>
                </div>

                <div className="flex-1 min-h-0 overflow-y-auto px-3 sm:px-4 pb-3 space-y-1.5 max-h-[52vh]">
                  {students.length === 0 ? (
                    <p className="text-center text-xs text-slate-500 py-8">Tidak ada siswa pada filter ini.</p>
                  ) : students.map((student) => {
                    const assigned = Boolean(student.room_id);
                    const selected = selectedIds.includes(Number(student.id));
                    return (
                      <label key={student.id} className={`flex items-center gap-2 rounded-xl border px-2.5 py-2 transition-colors ${assigned ? 'border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/20 opacity-70' : selected ? 'border-indigo-300 dark:border-indigo-800 bg-indigo-50 dark:bg-indigo-950/30' : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/50 hover:bg-slate-50 dark:hover:bg-slate-800'}`}>
                        <input type="checkbox" checked={selected} disabled={assigned} onChange={() => toggleStudent(Number(student.id))} className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500" />
                        <span className="min-w-0 flex-1">
                          <span className="block text-xs font-bold text-slate-800 dark:text-slate-100 truncate">{student.name || student.username}</span>
                          <span className="block text-[10px] text-slate-500 dark:text-slate-400 truncate">@{student.username} • {student.class_name || '-'}</span>
                        </span>
                        {assigned && <span className="shrink-0 text-[9px] font-bold text-slate-400">{student.room_name}</span>}
                      </label>
                    );
                  })}
                </div>

                <div className="p-3 sm:p-4 border-t border-slate-100 dark:border-slate-800 shrink-0">
                  <button
                    onClick={handleAddMembers}
                    disabled={selectedIds.length === 0 || addingMembers}
                    className="w-full inline-flex items-center justify-center gap-1.5 rounded-xl bg-indigo-600 px-3 py-2.5 text-xs font-bold text-white hover:bg-indigo-700 disabled:opacity-50 transition-colors"
                  >
                    <ArrowRight size={14} /> {addingMembers ? 'Memasukkan...' : `Masukkan ke Ruang (${selectedIds.length})`}
                  </button>
                </div>
              </div>

              {/* Kanan */}
              <div className="flex flex-col min-h-0">
                <div className="p-3 sm:p-4 space-y-2 shrink-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Auto No. Peserta</span>
                    <input value={numberFormat} onChange={(e) => setNumberFormat(e.target.value)} className={`${inputCls} flex-1 min-w-[150px] px-2 py-1.5 text-xs`} placeholder="{year}-{room}-{seq:3}" />
                    <button onClick={handleAutoNumber} disabled={members.length === 0} className="inline-flex items-center gap-1 rounded-lg border border-violet-200 dark:border-violet-900/60 bg-violet-50 dark:bg-violet-950/30 px-2 py-1.5 text-[10px] font-bold text-violet-700 dark:text-violet-300 hover:bg-violet-100 disabled:opacity-50">
                      <Hash size={12} /> Generate
                    </button>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-[10px] text-slate-500 dark:text-slate-400">Format: {'{year}-{room}-{seq:3}'} → contoh 26-R01-001</p>
                    <div className="flex gap-1.5">
                      <button onClick={handleSaveNumbers} disabled={members.length === 0} className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-2 py-1.5 text-[10px] font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50">
                        <Save size={12} /> Simpan No.
                      </button>
                      <button onClick={handleEmptyRoom} disabled={members.length === 0} className="inline-flex items-center gap-1 rounded-lg border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/30 px-2 py-1.5 text-[10px] font-bold text-rose-700 dark:text-rose-300 hover:bg-rose-100 disabled:opacity-50">
                        <Eraser size={12} /> Kosongkan
                      </button>
                    </div>
                  </div>
                </div>

                <div className="flex-1 min-h-0 overflow-y-auto px-3 sm:px-4 pb-3 space-y-1.5 max-h-[52vh]">
                  {modalLoading ? (
                    <p className="text-center text-xs text-slate-500 py-8"><Loader2 className="inline animate-spin mr-1" size={14} /> Memuat...</p>
                  ) : members.length === 0 ? (
                    <p className="text-center text-xs text-slate-500 py-8">Belum ada peserta di ruang ini.</p>
                  ) : members.map((member) => (
                    <div key={member.id} className="flex items-center gap-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/50 px-2.5 py-2">
                      <div className="min-w-0 flex-1">
                        <p className="text-xs font-bold text-slate-800 dark:text-slate-100 truncate">{member.name || member.username}</p>
                        <p className="text-[10px] text-slate-500 dark:text-slate-400 truncate">@{member.username} • {member.class_name || '-'}</p>
                      </div>
                      <input
                        value={memberNumbers[member.id] || ''}
                        onChange={(e) => setMemberNumbers((prev) => ({ ...prev, [member.id]: e.target.value }))}
                        placeholder="No. Peserta"
                        className="w-28 px-2 py-1 text-[11px] font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
                      />
                      <button onClick={() => handleRemoveMember(member)} className="p-1.5 rounded-lg text-rose-600 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/40" title="Keluarkan">
                        <X size={14} />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Modal export */}
      {exportOpen && (
        <ModalShell onClose={() => setExportOpen(false)} title="Kustomisasi Ekspor Excel Kartu" icon={<FileSpreadsheet size={18} />} maxWidth="max-w-2xl">
          <div className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-3">
              <label className="space-y-1">
                <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Cakupan Data</span>
                <select value={exportConfig.scope} onChange={(e) => setExportConfig((prev) => ({ ...prev, scope: e.target.value }))} className={inputCls}>
                  <option value="all">Semua Ruang / Semua Siswa</option>
                  <option value="room">Per Ruang Tertentu</option>
                  <option value="class">Per Kelas</option>
                </select>
              </label>
              {exportConfig.scope === 'room' && (
                <label className="space-y-1">
                  <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Ruang</span>
                  <select value={exportConfig.roomId} onChange={(e) => setExportConfig((prev) => ({ ...prev, roomId: e.target.value }))} className={inputCls}>
                    <option value="">— Pilih ruang —</option>
                    {rooms.map((room) => <option key={room.id} value={room.id}>{room.name}{room.wave_name ? ` • ${room.wave_name}` : ''}</option>)}
                  </select>
                </label>
              )}
              {exportConfig.scope === 'class' && (
                <label className="space-y-1">
                  <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Kelas</span>
                  <select value={exportConfig.classId} onChange={(e) => setExportConfig((prev) => ({ ...prev, classId: e.target.value }))} className={inputCls}>
                    <option value="">— Pilih kelas —</option>
                    {classes.map((item) => <option key={item.id} value={item.id}>{item.class_name}</option>)}
                  </select>
                </label>
              )}
              <label className="space-y-1">
                <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Urutan Data</span>
                <select value={exportConfig.orderBy} onChange={(e) => setExportConfig((prev) => ({ ...prev, orderBy: e.target.value }))} className={inputCls}>
                  <option value="participant">Berdasarkan No. Peserta</option>
                  <option value="class">Berdasarkan Kelas & Nama</option>
                  <option value="room">Berdasarkan Ruang</option>
                </select>
              </label>
            </div>

            <div>
              <p className="text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-2">Kolom yang Disertakan</p>
              <div className="grid grid-cols-2 gap-2">
                {exportColumns.map((column) => (
                  <label key={column.key} className="flex items-center gap-2 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-2 text-[11px] font-bold text-slate-600 dark:text-slate-300">
                    <input
                      type="checkbox"
                      checked={Boolean(exportConfig.columns[column.key])}
                      onChange={(e) => setExportConfig((prev) => ({ ...prev, columns: { ...prev.columns, [column.key]: e.target.checked } }))}
                      className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                    />
                    {column.label}
                  </label>
                ))}
              </div>
            </div>

            {exportConfig.columns.password && (
              <label className="space-y-1 block">
                <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Nilai Placeholder Password (opsional)</span>
                <input value={exportConfig.passwordValue} onChange={(e) => setExportConfig((prev) => ({ ...prev, passwordValue: e.target.value }))} placeholder="Kosongkan untuk kolom password kosong" className={inputCls} />
              </label>
            )}

            <div className="flex justify-end gap-2 pt-1">
              <button type="button" onClick={() => setExportOpen(false)} className="px-3.5 py-2 text-xs font-bold rounded-xl border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800">Batal</button>
              <button onClick={handleExport} disabled={exporting} className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold rounded-xl bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50">
                {exporting ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />} {exporting ? 'Mengekspor...' : 'Download .xlsx'}
              </button>
            </div>
          </div>
        </ModalShell>
      )}
    </div>
  );
}

function ModalShell({ children, onClose, title, icon, maxWidth = 'max-w-xl' }) {
  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm">
      <div className={`w-full ${maxWidth} max-h-[90vh] flex flex-col rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden`}>
        <div className="flex items-center justify-between gap-3 px-4 sm:px-5 py-3 border-b border-slate-100 dark:border-slate-800 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <span className="grid place-items-center w-8 h-8 rounded-lg bg-sky-100 dark:bg-sky-950/60 text-sky-600 dark:text-sky-300">{icon}</span>
            <h2 className="text-sm font-extrabold text-slate-800 dark:text-slate-100 truncate">{title}</h2>
          </div>
          <button onClick={onClose} className="p-2 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40"><X size={18} /></button>
        </div>
        <div className="p-4 sm:p-5 overflow-y-auto">{children}</div>
      </div>
    </div>
  );
}
