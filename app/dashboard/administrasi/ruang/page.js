'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import * as XLSX from 'xlsx';
import { toast } from 'sonner';
import { sanitizeInstitutionName } from '@/app/lib/utils';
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
  LayoutGrid,
  Printer,
  ArrowUp,
  Shuffle,
  RotateCcw,
  Presentation,
} from 'lucide-react';

const inputCls =
  'w-full px-3 py-2 text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-indigo-400 dark:focus:border-indigo-600 transition-colors';

const LAYOUT_PAPER_SIZES = {
  A4: { label: 'A4 (210 × 297 mm)', w: 210, h: 297 },
  F4: { label: 'F4 / Folio (215 × 330 mm)', w: 215, h: 330 },
  Letter: { label: 'Letter (216 × 279 mm)', w: 216, h: 279 },
  Legal: { label: 'Legal (216 × 356 mm)', w: 216, h: 356 },
};

const NUMBERING_PATTERNS = {
  zigzag: 'Zig-Zag / Ular (bolak-balik)',
  ltr: 'Kiri ke Kanan per Baris',
  'column-major': 'Depan ke Belakang per Lajur',
};

const SORT_MODE_LABELS = {
  participant: 'Urut Nomor Peserta',
  'alternating-class': 'Selang-Seling Kelas (Anti-Nyontek)',
  'column-class': 'Pisah Kelas per Lajur (A-B-A-B)',
  shuffle: 'Acak Posisi (Shuffle)',
};

const DESK_POSITIONS = {
  'front-left': 'Depan Kiri',
  'front-center': 'Depan Tengah',
  'front-right': 'Depan Kanan',
};

const DEFAULT_LAYOUT = {
  version: 1,
  cols: 5,
  rows: 6,
  numberingPattern: 'zigzag',
  sortMode: 'alternating-class',
  teacherDeskPos: 'front-right',
  customTitle: 'DENAH TEMPAT DUDUK PESERTA UJIAN',
  subtitle: '',
  proctorName: '',
  paperSize: 'A4',
  orientation: 'landscape',
  showPhoto: false,
  showRecap: true,
  signPlaceDate: '',
  signerTitle: 'Kepala Sekolah',
  signerName: '',
  signerNip: '',
  seats: [],
  updatedAt: null,
};

function clampCols(value) {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed)) return 5;
  return Math.min(8, Math.max(2, parsed));
}

function clampRows(value, minRows = 1) {
  const parsed = Number.parseInt(value, 10);
  const safe = Number.isFinite(parsed) ? parsed : 6;
  return Math.min(100, Math.max(Math.max(1, minRows), safe));
}

function minRowsFor(count, cols) {
  return Math.max(1, Math.ceil(Math.max(0, count) / clampCols(cols)));
}

function seatPositionList(cols, pattern, totalSeats) {
  const safeCols = clampCols(cols);
  const rows = Math.max(1, Math.ceil(Math.max(1, totalSeats) / safeCols));
  const positions = [];
  let seatNumber = 1;

  if (pattern === 'column-major') {
    for (let col = 1; col <= safeCols; col += 1) {
      for (let row = 1; row <= rows; row += 1) {
        positions.push({ seatNumber: seatNumber++, row, col });
      }
    }
  } else {
    for (let row = 1; row <= rows; row += 1) {
      const reversed = pattern === 'zigzag' && row % 2 === 0;
      for (let index = 1; index <= safeCols; index += 1) {
        const col = reversed ? safeCols - index + 1 : index;
        positions.push({ seatNumber: seatNumber++, row, col });
      }
    }
  }

  return positions.slice(0, Math.max(1, totalSeats));
}

function rebuildSeats(layout, totalSeats) {
  const previousSeats = Array.isArray(layout.seats) ? layout.seats : [];
  const previous = new Map(previousSeats.map((seat) => [seat.seatNumber, seat.userId]));
  const positions = seatPositionList(layout.cols, layout.numberingPattern, totalSeats);
  const seats = positions.map((position) => ({
    ...position,
    userId: previous.get(position.seatNumber) ?? null,
  }));

  // Jika grid diperkecil, peserta yang kursinya hilang dipindahkan ke kursi
  // kosong yang tersisa agar tidak ada siswa yang terlempar dari denah.
  const displaced = previousSeats
    .filter((seat) => seat.userId && seat.seatNumber > totalSeats)
    .map((seat) => seat.userId);
  if (displaced.length > 0) {
    const assigned = new Set(seats.map((seat) => seat.userId).filter(Boolean));
    const emptySeats = seats.filter((seat) => !seat.userId);
    let cursor = 0;
    for (const userId of displaced) {
      if (assigned.has(userId)) continue;
      if (cursor >= emptySeats.length) break;
      emptySeats[cursor].userId = userId;
      assigned.add(userId);
      cursor += 1;
    }
  }

  return { ...layout, seats };
}

function memberLabel(member) {
  return member?.name || member?.username || 'Siswa';
}

function memberClass(member) {
  return member?.class_name || '-';
}

// PENTING: id pada response /members adalah id baris rhs_exam_room_members,
// bukan id siswa. Kursi harus menyimpan rhs_users.id (user_id).
function memberUserId(member) {
  const value = Number(member?.user_id ?? member?.id);
  return Number.isInteger(value) && value > 0 ? value : null;
}

function participantSortValue(member) {
  const number = String(member?.participant_number || '').trim();
  return number || 'ZZZ';
}

function sortMembersForPlacement(members, mode) {
  const list = [...members];
  if (mode === 'shuffle') {
    for (let index = list.length - 1; index > 0; index -= 1) {
      const swapWith = Math.floor(Math.random() * (index + 1));
      [list[index], list[swapWith]] = [list[swapWith], list[index]];
    }
    return list;
  }
  return list.sort((a, b) => {
    const numberCompare = participantSortValue(a).localeCompare(participantSortValue(b), 'id', { numeric: true });
    if (numberCompare !== 0) return numberCompare;
    return memberLabel(a).localeCompare(memberLabel(b), 'id');
  });
}

/**
 * Penempatan kursi:
 * - participant: urut nomor peserta.
 * - alternating-class: greedy anti-nyontek (hindari kelas sama di kiri/kanan/depan/belakang).
 * - column-class: satu kelas per lajur, bergantian A-B-A-B dari kiri ke kanan.
 * - shuffle: acak.
 */
function applyPlacement(layout, members, mode) {
  const ordered = sortMembersForPlacement(members, mode);
  const seats = (layout.seats || []).map((seat) => ({ ...seat, userId: null }));

  if (mode === 'column-class') {
    const byColumn = new Map();
    seats.forEach((seat) => {
      if (!byColumn.has(seat.col)) byColumn.set(seat.col, []);
      byColumn.get(seat.col).push(seat);
    });
    const columns = [...byColumn.keys()].sort((a, b) => a - b);
    const classes = [...new Set(members.map((member) => memberClass(member)))]
      .sort((a, b) => a.localeCompare(b, 'id'));

    if (classes.length > 0) {
      const pools = new Map(classes.map((className) => [
        className,
        sortMembersForPlacement(members.filter((member) => memberClass(member) === className), 'participant'),
      ]));
      const usedIds = new Set();

      columns.forEach((col, index) => {
        const className = classes[index % classes.length];
        const pool = pools.get(className) || [];
        const columnSeats = byColumn.get(col).sort((a, b) => a.row - b.row);
        for (const seat of columnSeats) {
          const member = pool.shift();
          if (!member) break;
          seat.userId = memberUserId(member);
          usedIds.add(String(seat.userId));
        }
      });

      // Siswa yang tidak kebagian lajur kelasnya ditempatkan di kursi kosong
      // terdepan agar tidak ada peserta yang hilang dari denah.
      const leftovers = ordered.filter((member) => !usedIds.has(String(memberUserId(member))));
      if (leftovers.length > 0) {
        const emptySeats = seats
          .filter((seat) => !seat.userId)
          .sort((a, b) => (a.row - b.row) || (a.col - b.col));
        leftovers.forEach((member, index) => {
          if (emptySeats[index]) emptySeats[index].userId = memberUserId(member);
        });
      }
    }

    return { ...layout, sortMode: mode, seats };
  }

  if (mode !== 'alternating-class') {
    seats.forEach((seat, index) => {
      seat.userId = ordered[index] ? memberUserId(ordered[index]) : null;
    });
    return { ...layout, sortMode: mode, seats };
  }

  const byId = new Map(members.map((member) => [String(memberUserId(member)), member]));
  const byPosition = new Map(seats.map((seat) => [`${seat.row}:${seat.col}`, seat]));
  const pool = [...ordered];

  for (const seat of seats) {
    const neighbourClasses = new Set();
    const neighbours = [
      byPosition.get(`${seat.row}:${seat.col - 1}`),
      byPosition.get(`${seat.row}:${seat.col + 1}`),
      byPosition.get(`${seat.row - 1}:${seat.col}`),
      byPosition.get(`${seat.row + 1}:${seat.col}`),
    ];
    neighbours.forEach((neighbour) => {
      if (neighbour?.userId) {
        const member = byId.get(String(neighbour.userId));
        if (member) neighbourClasses.add(memberClass(member));
      }
    });

    let pickedIndex = pool.findIndex((member) => !neighbourClasses.has(memberClass(member)));
    if (pickedIndex < 0) pickedIndex = 0;
    const picked = pool.splice(pickedIndex, 1)[0];
    seat.userId = picked ? memberUserId(picked) : null;
  }

  return { ...layout, sortMode: mode, seats };
}

/**
 * Gabungkan denah tersimpan dengan daftar peserta terkini:
 * - peserta yang sudah keluar → kursinya dikosongkan,
 * - peserta baru → ditempatkan di kursi kosong paling depan (nomor kursi terkecil),
 * - denah baru (belum pernah disimpan) → langsung ditata anti-nyontek.
 */
function reconcileLayout(room, members) {
  const saved = room?.seatingLayout && Array.isArray(room.seatingLayout.seats)
    ? room.seatingLayout
    : null;
  const base = { ...DEFAULT_LAYOUT, ...(saved || {}) };
  const savedSeats = Array.isArray(base.seats) ? base.seats : [];
  const cols = clampCols(base.cols);
  const desiredSeats = Math.max(
    Number(room?.capacity) || 0,
    members.length,
    savedSeats.length,
    1,
  );
  const minRows = minRowsFor(desiredSeats, cols);
  const maxRows = Math.max(1, Math.floor(400 / cols));
  const savedRows = Number.parseInt(saved?.rows, 10);
  const rows = Math.min(maxRows, Math.max(minRows, Number.isFinite(savedRows) && savedRows > 0 ? savedRows : minRows));
  const totalSeats = Math.min(400, rows * cols);
  let layout = rebuildSeats({ ...base, cols, rows, seats: savedSeats }, totalSeats);

  const memberIds = new Set(members.map((member) => String(memberUserId(member))));
  const placed = new Set();
  let cleared = 0;

  layout.seats = layout.seats.map((seat) => {
    if (!seat.userId) return seat;
    if (!memberIds.has(String(seat.userId)) || placed.has(String(seat.userId))) {
      cleared += 1;
      return { ...seat, userId: null };
    }
    placed.add(String(seat.userId));
    return seat;
  });

  let added = 0;
  if (!saved) {
    layout = applyPlacement(layout, members, 'alternating-class');
  } else {
    const unplaced = members.filter((member) => !placed.has(String(memberUserId(member))));
    if (unplaced.length > 0) {
      const seats = layout.seats.map((seat) => ({ ...seat }));
      for (const member of unplaced) {
        // "Paling depan" = baris terkecil, lalu kolom terkecil (visual grid),
        // bukan sekadar urutan nomor kursi.
        const target = seats
          .filter((seat) => !seat.userId)
          .sort((a, b) => (a.row - b.row) || (a.col - b.col))[0];
        if (!target) break;
        target.userId = memberUserId(member);
        added += 1;
      }
      layout = { ...layout, seats };
    }
  }

  if (!layout.signPlaceDate) {
    layout = {
      ...layout,
      signPlaceDate: new Intl.DateTimeFormat('id-ID', {
        day: 'numeric',
        month: 'long',
        year: 'numeric',
      }).format(new Date()),
    };
  }

  return { layout, cleared, added, fresh: !saved };
}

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

  // ── Denah tempat duduk ────────────────────────────────────────────────
  const [branding, setBranding] = useState({ site_name: '', site_logo: '/favicon.ico' });
  const [layoutRoom, setLayoutRoom] = useState(null);
  const [layoutMembers, setLayoutMembers] = useState([]);
  const [layout, setLayout] = useState(null);
  const [layoutLoading, setLayoutLoading] = useState(false);
  const [savingLayout, setSavingLayout] = useState(false);
  const [activeSeat, setActiveSeat] = useState(null);
  const [reconcileInfo, setReconcileInfo] = useState('');

  useEffect(() => {
    fetch('/api/web-settings?mode=branding')
      .then((res) => res.json())
      .then((payload) => setBranding((prev) => ({ ...prev, ...payload })))
      .catch(() => {});
  }, []);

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

  // ── Denah: aksi & data turunan ───────────────────────────────────────
  const layoutPaper = LAYOUT_PAPER_SIZES[layout?.paperSize] || LAYOUT_PAPER_SIZES.A4;
  const layoutOrientation = layout?.orientation === 'portrait' ? 'portrait' : 'landscape';
  const layoutPageWidth = layoutOrientation === 'landscape' ? layoutPaper.h : layoutPaper.w;
  const layoutPageHeight = layoutOrientation === 'landscape' ? layoutPaper.w : layoutPaper.h;

  const layoutMemberMap = useMemo(
    () => new Map(layoutMembers.map((member) => [String(memberUserId(member)), member])),
    [layoutMembers],
  );

  const layoutGrid = useMemo(() => {
    if (!layout) return [];
    const byPosition = new Map(layout.seats.map((seat) => [`${seat.row}:${seat.col}`, seat]));
    const rows = Math.max(1, ...layout.seats.map((seat) => seat.row));
    const cols = clampCols(layout.cols);
    return Array.from({ length: rows }, (_, rowIndex) => (
      Array.from({ length: cols }, (_, colIndex) => byPosition.get(`${rowIndex + 1}:${colIndex + 1}`) || null)
    ));
  }, [layout]);

  const layoutClassRecap = useMemo(() => {
    const counts = new Map();
    layoutMembers.forEach((member) => {
      const key = member.class_name || 'Tanpa Kelas';
      counts.set(key, (counts.get(key) || 0) + 1);
    });
    return [...counts.entries()]
      .map(([className, count]) => ({ className, count }))
      .sort((a, b) => a.className.localeCompare(b.className, 'id'));
  }, [layoutMembers]);

  const openLayoutEditor = async (room) => {
    setLayoutRoom(room);
    setLayout(null);
    setActiveSeat(null);
    setReconcileInfo('');
    setLayoutLoading(true);
    try {
      const res = await fetch(`/api/administrasi/ruang/${room.id}/members`);
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.message || 'Gagal memuat peserta ruang');
      const list = payload.members || [];
      setLayoutMembers(list);
      const reconciled = reconcileLayout(room, list);
      setLayout(reconciled.layout);

      const notes = [];
      if (reconciled.fresh) {
        notes.push('Denah baru otomatis disusun dengan pola anti-nyontek. Silakan sesuaikan.');
      } else if (reconciled.added > 0) {
        notes.push(`${reconciled.added} peserta baru otomatis ditempatkan di kursi kosong paling depan.`);
      }
      if (reconciled.cleared > 0) {
        notes.push(`${reconciled.cleared} kursi dikosongkan karena peserta sudah tidak berada di ruang ini.`);
      }
      if (notes.length === 0) notes.push('Denah dimuat dari penyimpanan terakhir.');
      setReconcileInfo(notes.join(' '));
    } catch (error) {
      toast.error(error.message);
      setLayoutRoom(null);
    } finally {
      setLayoutLoading(false);
    }
  };

  const closeLayoutEditor = () => {
    setLayoutRoom(null);
    setLayout(null);
    setLayoutMembers([]);
    setActiveSeat(null);
    setReconcileInfo('');
  };

  const updateLayout = (patch) => {
    setLayout((prev) => {
      if (!prev) return prev;
      let next = { ...prev, ...patch };
      if ('cols' in patch || 'rows' in patch || 'numberingPattern' in patch) {
        const cols = clampCols(next.cols);
        const minRows = Math.max(1, minRowsFor(layoutMembers.length, cols));
        const maxRows = Math.max(1, Math.floor(400 / cols));
        const rows = Math.min(maxRows, clampRows(next.rows, minRows));
        next = rebuildSeats({ ...next, cols, rows }, Math.min(400, rows * cols));
      }
      return next;
    });
    setActiveSeat(null);
  };

  const changeLayoutCols = (delta) => {
    setLayout((prev) => {
      if (!prev) return prev;
      const cols = clampCols(Number(prev.cols) + delta);
      if (cols === prev.cols) return prev;
      // Jaga agar jumlah kursi tetap cukup untuk semua peserta.
      const minRows = Math.max(1, minRowsFor(layoutMembers.length, cols));
      const maxRows = Math.max(1, Math.floor(400 / cols));
      const rows = Math.min(maxRows, Math.max(minRows, Number.parseInt(prev.rows, 10) || minRows));
      return rebuildSeats({ ...prev, cols, rows }, Math.min(400, rows * cols));
    });
    setActiveSeat(null);
  };

  const changeLayoutRows = (delta) => {
    setLayout((prev) => {
      if (!prev) return prev;
      const cols = clampCols(prev.cols);
      const minRows = Math.max(1, minRowsFor(layoutMembers.length, cols));
      const maxRows = Math.max(1, Math.floor(400 / cols));
      const rows = Math.min(maxRows, clampRows(Number(prev.rows) + delta, minRows));
      if (rows === Number(prev.rows)) return prev;
      return rebuildSeats({ ...prev, rows }, Math.min(400, rows * cols));
    });
    setActiveSeat(null);
  };

  const applySortMode = (mode) => {
    setLayout((prev) => (prev ? applyPlacement(prev, layoutMembers, mode) : prev));
    setActiveSeat(null);
    toast.success(`Penempatan diperbarui: ${SORT_MODE_LABELS[mode]}.`);
  };

  const handleSeatClick = (seatNumber) => {
    if (!layout) return;
    if (activeSeat === null) {
      setActiveSeat(seatNumber);
      return;
    }
    if (activeSeat === seatNumber) {
      setActiveSeat(null);
      return;
    }
    setLayout((prev) => {
      if (!prev) return prev;
      const seats = prev.seats.map((seat) => ({ ...seat }));
      const first = seats.find((seat) => seat.seatNumber === activeSeat);
      const second = seats.find((seat) => seat.seatNumber === seatNumber);
      if (!first || !second) return prev;
      const temp = first.userId;
      first.userId = second.userId;
      second.userId = temp;
      return { ...prev, seats };
    });
    setActiveSeat(null);
  };

  const handleSaveLayout = async () => {
    if (!layoutRoom || !layout) return;
    setSavingLayout(true);
    try {
      const res = await fetch(`/api/administrasi/ruang/${layoutRoom.id}/denah`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ layout }),
      });
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.message || 'Gagal menyimpan denah');
      const savedLayout = payload.layout || layout;
      setLayout(savedLayout);
      setLayoutRoom((prev) => (prev ? { ...prev, seatingLayout: savedLayout, hasLayout: true } : prev));
      setRooms((prev) => prev.map((room) => (
        String(room.id) === String(layoutRoom.id)
          ? { ...room, seatingLayout: savedLayout, hasLayout: true }
          : room
      )));
      toast.success(payload.message || 'Denah berhasil disimpan.');
    } catch (error) {
      toast.error(error.message);
    } finally {
      setSavingLayout(false);
    }
  };

  const handlePrintLayout = () => {
    if (!layout) {
      toast.error('Denah belum siap dicetak.');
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
      <div className="relative overflow-hidden rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm print-hidden">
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

      {/* Daftar ruang + status. Disembunyikan total saat cetak agar halaman
          denah tidak terdorong ke halaman kedua. */}
      <div className="print-hidden">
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
                    <div className="flex flex-col items-end gap-1 shrink-0">
                      <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold border ${full ? 'border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/30 text-rose-700 dark:text-rose-300' : 'border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300'}`}>
                        {full ? 'Penuh' : 'Tersedia'}
                      </span>
                      <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold border ${room.hasLayout ? 'border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300' : 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 text-slate-500 dark:text-slate-400'}`}>
                        {room.hasLayout ? 'Denah Tersimpan' : 'Belum Disusun'}
                      </span>
                    </div>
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
                      onClick={() => openLayoutEditor(room)}
                      className="inline-flex items-center gap-1 rounded-lg border border-violet-200 dark:border-violet-900/60 bg-violet-50 dark:bg-violet-950/30 px-2.5 py-1.5 text-[11px] font-bold text-violet-700 dark:text-violet-300 hover:bg-violet-100 dark:hover:bg-violet-900/40 transition-colors"
                    >
                      <LayoutGrid size={13} /> Susun Denah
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
      </div>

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
        <div className="fixed inset-0 z-[60] flex items-center justify-center p-3 sm:p-5 bg-slate-900/60 backdrop-blur-sm print-hidden">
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

      {/* Editor & pratinjau denah tempat duduk */}
      {layoutRoom && (
        <div className="denah-overlay fixed inset-0 z-[70] flex flex-col bg-slate-100 dark:bg-slate-950">
          <style dangerouslySetInnerHTML={{ __html: `
            @page { size: ${layoutPaper.w}mm ${layoutPaper.h}mm ${layoutOrientation}; margin: 8mm; }
            .denah-paper {
              width: ${layoutPageWidth - 16}mm;
              min-height: ${layoutPageHeight - 16}mm;
              margin: 0 auto;
              background: #fff;
              color: #0f172a;
              padding: 5mm 5mm 7mm;
              font-family: Arial, Helvetica, sans-serif;
            }
            .denah-title { font-size: 15px; }
            .denah-inst { font-size: 12px; }
            .denah-subtitle { font-size: 10px; }
            .denah-info { font-size: 9px; }
            .denah-board {
              border: 2px solid #0f172a;
              background: #e2e8f0;
              text-align: center;
              font-weight: 800;
              letter-spacing: 0.12em;
              padding: 3.5px;
              font-size: 9.5px;
            }
            .denah-teacher-row {
              display: grid;
              grid-template-columns: repeat(3, minmax(0, 1fr));
              margin-top: 2mm;
            }
            .denah-teacher {
              border: 2px dashed #0f172a;
              background: #fef3c7;
              padding: 2.5px 8px;
              font-size: 8px;
              font-weight: 800;
              letter-spacing: 0.06em;
              white-space: nowrap;
            }
            .denah-teacher.front-left { grid-column: 1; justify-self: start; }
            .denah-teacher.front-center { grid-column: 2; justify-self: center; }
            .denah-teacher.front-right { grid-column: 3; justify-self: end; }
            .denah-grid { display: grid; gap: 2.5mm; margin-top: 3mm; }
            .denah-seat {
              border: 1.5px solid #334155;
              border-radius: 1.6mm;
              padding: 1.3mm 1.4mm;
              min-height: 15mm;
              display: flex;
              flex-direction: column;
              align-items: stretch;
              gap: 0.4mm;
              background: #fff;
              text-align: left;
              cursor: pointer;
              break-inside: avoid;
            }
            .denah-seat.empty {
              border-style: dashed;
              border-color: #94a3b8;
              background: #f8fafc;
              align-items: center;
              justify-content: center;
            }
            .denah-seat.selected {
              box-shadow: inset 0 0 0 2px #0284c7;
              background: #e0f2fe;
            }
            .denah-seat-head {
              display: flex;
              align-items: center;
              justify-content: space-between;
              gap: 1mm;
            }
            .denah-seat-number {
              display: inline-flex;
              align-items: center;
              justify-content: center;
              min-width: 5.2mm;
              height: 5.2mm;
              padding: 0 1mm;
              border-radius: 1mm;
              background: #4338ca;
              color: #fff;
              font-weight: 800;
              font-size: 8.5px;
              line-height: 1;
            }
            .denah-seat-empty .denah-seat-number { background: #94a3b8; }
            .denah-name { font-size: 8px; font-weight: 800; line-height: 1.15; }
            .denah-class { font-size: 7px; color: #475569; font-weight: 700; }
            .denah-noise { font-size: 6.5px; color: #64748b; }
            .denah-empty-label { font-size: 7.5px; font-weight: 700; color: #94a3b8; text-align: center; }
            .denah-photo {
              width: 9mm;
              height: 11mm;
              border: 1px solid #cbd5e1;
              border-radius: 1mm;
              display: flex;
              align-items: center;
              justify-content: center;
              font-size: 7px;
              font-weight: 800;
              color: #64748b;
              background: #f1f5f9;
              margin-bottom: 0.5mm;
            }
            .denah-recap { font-size: 8.5px; }
            @media print {
              .denah-overlay,
              .denah-scroll {
                position: static !important;
                display: block !important;
                overflow: visible !important;
                height: auto !important;
                padding: 0 !important;
                margin: 0 !important;
                background: #fff !important;
              }
              .denah-paper {
                width: 100% !important;
                min-height: 0 !important;
                padding: 0 !important;
                box-shadow: none !important;
                border: 0 !important;
              }
              .denah-seat { break-inside: avoid; page-break-inside: avoid; }
              .denah-seat.selected { box-shadow: none !important; background: #fff !important; }
              /* Kompres tata letak saat cetak agar denah standar (6 baris)
                 muat dalam satu halaman, tidak tumpah ke halaman kedua. */
              .denah-grid { gap: 1.5mm; margin-top: 2mm; }
              .denah-seat {
                min-height: 10.5mm;
                padding: 0.8mm 1mm;
                border-width: 1px;
                border-radius: 1mm;
              }
              .denah-seat-number {
                min-width: 4.2mm;
                height: 4.2mm;
                font-size: 7.5px;
              }
              .denah-name { font-size: 7px; }
              .denah-class,
              .denah-noise { font-size: 6px; }
              .denah-empty-label { font-size: 6.5px; }
              .denah-photo { width: 7mm; height: 8.5mm; font-size: 6px; }
              .denah-title { font-size: 13px; }
              .denah-inst { font-size: 11px; }
              .denah-board { padding: 2px; font-size: 8.5px; }
              .denah-teacher { padding: 1.5px 6px; font-size: 7px; }
              .denah-recap { font-size: 7.5px; }
            }
          ` }} />

          <div className="print-hidden shrink-0 flex flex-wrap items-center justify-between gap-2 px-3 sm:px-5 py-3 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
            <div className="flex items-center gap-2 min-w-0">
              <button
                onClick={closeLayoutEditor}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-bold rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors"
              >
                <X size={14} /> Kembali ke Daftar Ruang
              </button>
              <div className="min-w-0">
                <p className="text-sm font-extrabold text-slate-800 dark:text-slate-100 truncate">Denah — {layoutRoom.name}</p>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  {layoutMembers.length} peserta • {layout?.seats.length || 0} kursi • {layoutRoom.hasLayout ? 'tersimpan' : 'belum disimpan'}
                </p>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                onClick={handlePrintLayout}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold rounded-xl border border-sky-200 dark:border-sky-900/60 bg-sky-50 text-sky-700 hover:bg-sky-100 dark:bg-sky-950/30 dark:text-sky-300 transition-colors"
              >
                <Printer size={15} /> Cetak Denah
              </button>
              <button
                onClick={handleSaveLayout}
                disabled={savingLayout || !layout}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold rounded-xl bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50 shadow-sm shadow-indigo-300/50 dark:shadow-indigo-950/40 transition-colors"
              >
                {savingLayout ? <Loader2 size={15} className="animate-spin" /> : <Save size={15} />}
                {savingLayout ? 'Menyimpan...' : 'Simpan Denah'}
              </button>
            </div>
          </div>

          <div className="denah-scroll flex-1 overflow-y-auto p-3 sm:p-5">
            <div className="mx-auto max-w-[1500px] grid gap-4 xl:grid-cols-[360px_minmax(0,1fr)]">
              {/* Panel kontrol kiri */}
              <div className="print-hidden space-y-3">
                {reconcileInfo && (
                  <div className="rounded-xl border border-sky-200 dark:border-sky-900/60 bg-sky-50 dark:bg-sky-950/30 px-3 py-2.5 text-[11px] text-sky-800 dark:text-sky-200">
                    {reconcileInfo}
                  </div>
                )}

                {layoutLoading || !layout ? (
                  <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-6 text-center text-xs text-slate-500 dark:text-slate-400">
                    <Loader2 className="mx-auto mb-2 animate-spin" size={16} /> Memuat denah...
                  </div>
                ) : (
                  <>
                    <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-3.5 space-y-3">
                      <div className="flex items-center gap-2">
                        <span className="grid place-items-center w-7 h-7 rounded-lg bg-indigo-100 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-300"><LayoutGrid size={14} /></span>
                        <p className="text-xs font-extrabold text-slate-800 dark:text-slate-100">Tata Letak Grid</p>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Kolom Meja</span>
                        <div className="flex items-center gap-1">
                          <button onClick={() => changeLayoutCols(-1)} disabled={layout.cols <= 2} className="px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40">−</button>
                          <span className="w-8 text-center text-xs font-extrabold tabular-nums text-slate-800 dark:text-slate-100">{layout.cols}</span>
                          <button onClick={() => changeLayoutCols(1)} disabled={layout.cols >= 8} className="px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40">+</button>
                        </div>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Baris Meja</span>
                        <div className="flex items-center gap-1">
                          <button
                            onClick={() => changeLayoutRows(-1)}
                            disabled={Number(layout.rows) <= Math.max(1, minRowsFor(layoutMembers.length, layout.cols))}
                            className="px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40"
                          >−</button>
                          <span className="w-8 text-center text-xs font-extrabold tabular-nums text-slate-800 dark:text-slate-100">{layout.rows}</span>
                          <button
                            onClick={() => changeLayoutRows(1)}
                            disabled={Number(layout.rows) >= Math.floor(400 / clampCols(layout.cols))}
                            className="px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40"
                          >+</button>
                        </div>
                      </div>
                      <p className="text-[10px] text-slate-500 dark:text-slate-400">
                        Total {layout.seats.length} kursi ({layout.cols} kolom × {layout.rows} baris). Minimal {Math.max(1, minRowsFor(layoutMembers.length, layout.cols))} baris agar semua peserta kebagian kursi.
                      </p>
                      <label className="space-y-1 block">
                        <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Posisi Meja Guru / Pengawas</span>
                        <select
                          value={layout.teacherDeskPos}
                          onChange={(event) => updateLayout({ teacherDeskPos: event.target.value })}
                          className={inputCls}
                        >
                          {Object.entries(DESK_POSITIONS).map(([key, label]) => (
                            <option key={key} value={key}>{label}</option>
                          ))}
                        </select>
                      </label>
                      <label className="space-y-1 block">
                        <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Pola Nomor Kursi</span>
                        <select
                          value={layout.numberingPattern}
                          onChange={(event) => updateLayout({ numberingPattern: event.target.value })}
                          className={inputCls}
                        >
                          {Object.entries(NUMBERING_PATTERNS).map(([key, label]) => (
                            <option key={key} value={key}>{label}</option>
                          ))}
                        </select>
                      </label>
                    </div>

                    <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-3.5 space-y-3">
                      <div className="flex items-center gap-2">
                        <span className="grid place-items-center w-7 h-7 rounded-lg bg-violet-100 dark:bg-violet-950/60 text-violet-600 dark:text-violet-300"><Shuffle size={14} /></span>
                        <p className="text-xs font-extrabold text-slate-800 dark:text-slate-100">Penempatan Peserta</p>
                      </div>
                      <label className="space-y-1 block">
                        <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Algoritma</span>
                        <select
                          value={layout.sortMode}
                          onChange={(event) => updateLayout({ sortMode: event.target.value })}
                          className={inputCls}
                        >
                          {Object.entries(SORT_MODE_LABELS).map(([key, label]) => (
                            <option key={key} value={key}>{label}</option>
                          ))}
                        </select>
                      </label>
                      <div className="grid grid-cols-2 gap-2">
                        <button
                          onClick={() => applySortMode(layout.sortMode || 'alternating-class')}
                          className="inline-flex items-center justify-center gap-1.5 px-2.5 py-2 text-[11px] font-bold rounded-lg bg-violet-600 text-white hover:bg-violet-700 transition-colors"
                        >
                          <RotateCcw size={13} /> Terapkan
                        </button>
                        <button
                          onClick={() => applySortMode('shuffle')}
                          className="inline-flex items-center justify-center gap-1.5 px-2.5 py-2 text-[11px] font-bold rounded-lg border border-violet-200 dark:border-violet-900/60 bg-violet-50 dark:bg-violet-950/30 text-violet-700 dark:text-violet-300 hover:bg-violet-100 transition-colors"
                        >
                          <Shuffle size={13} /> Acak Ulang
                        </button>
                      </div>
                      <p className="text-[10px] text-slate-500 dark:text-slate-400">
                        Tukar manual: klik satu meja, lalu klik meja tujuan. Nomor kursi tidak berubah.
                      </p>
                    </div>

                    <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-3.5 space-y-3">
                      <div className="flex items-center gap-2">
                        <span className="grid place-items-center w-7 h-7 rounded-lg bg-sky-100 dark:bg-sky-950/60 text-sky-600 dark:text-sky-300"><Presentation size={14} /></span>
                        <p className="text-xs font-extrabold text-slate-800 dark:text-slate-100">Dokumen & Cetak</p>
                      </div>
                      <label className="space-y-1 block">
                        <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Judul Dokumen</span>
                        <input value={layout.customTitle} onChange={(event) => updateLayout({ customTitle: event.target.value })} className={inputCls} />
                      </label>
                      <label className="space-y-1 block">
                        <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Subjudul / Tahun Pelajaran</span>
                        <input value={layout.subtitle} onChange={(event) => updateLayout({ subtitle: event.target.value })} placeholder="TAHUN PELAJARAN 2026/2027" className={inputCls} />
                      </label>
                      <label className="space-y-1 block">
                        <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Nama Pengawas Ruang</span>
                        <input value={layout.proctorName} onChange={(event) => updateLayout({ proctorName: event.target.value })} placeholder="Opsional" className={inputCls} />
                      </label>
                      <div className="grid grid-cols-2 gap-2">
                        <label className="space-y-1">
                          <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Kertas</span>
                          <select value={layout.paperSize} onChange={(event) => updateLayout({ paperSize: event.target.value })} className={inputCls}>
                            {Object.entries(LAYOUT_PAPER_SIZES).map(([key, item]) => (
                              <option key={key} value={key}>{key}</option>
                            ))}
                          </select>
                        </label>
                        <label className="space-y-1">
                          <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Orientasi</span>
                          <select value={layout.orientation} onChange={(event) => updateLayout({ orientation: event.target.value })} className={inputCls}>
                            <option value="landscape">Landscape</option>
                            <option value="portrait">Portrait</option>
                          </select>
                        </label>
                      </div>
                      <label className="flex items-center gap-2 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-2 text-[11px] font-bold text-slate-600 dark:text-slate-300">
                        <input type="checkbox" checked={Boolean(layout.showPhoto)} onChange={(event) => updateLayout({ showPhoto: event.target.checked })} className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500" />
                        Tampilkan Foto Siswa (placeholder inisial)
                      </label>
                      <label className="flex items-center gap-2 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-2 text-[11px] font-bold text-slate-600 dark:text-slate-300">
                        <input type="checkbox" checked={Boolean(layout.showRecap)} onChange={(event) => updateLayout({ showRecap: event.target.checked })} className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500" />
                        Tampilkan Rekap Peserta per Kelas
                      </label>
                    </div>

                    <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-3.5 space-y-3">
                      <p className="text-xs font-extrabold text-slate-800 dark:text-slate-100">Blok Pengesahan (Rata Kanan)</p>
                      <label className="space-y-1 block">
                        <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Tempat & Tanggal</span>
                        <input value={layout.signPlaceDate} onChange={(event) => updateLayout({ signPlaceDate: event.target.value })} placeholder="Yogyakarta, 13 Desember 2026" className={inputCls} />
                      </label>
                      <label className="space-y-1 block">
                        <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Jabatan</span>
                        <input value={layout.signerTitle} onChange={(event) => updateLayout({ signerTitle: event.target.value })} placeholder="Kepala Sekolah" className={inputCls} />
                      </label>
                      <label className="space-y-1 block">
                        <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Nama Lengkap</span>
                        <input value={layout.signerName} onChange={(event) => updateLayout({ signerName: event.target.value })} className={inputCls} />
                      </label>
                      <label className="space-y-1 block">
                        <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">NIP / NUPTK</span>
                        <input value={layout.signerNip} onChange={(event) => updateLayout({ signerNip: event.target.value })} className={inputCls} />
                      </label>
                    </div>
                  </>
                )}
              </div>

              {/* Pratinjau kertas */}
              <div id="print-area" className="print-page rounded-2xl border border-slate-200 dark:border-slate-700 bg-white p-3 shadow-sm overflow-x-auto">
                {layout && (
                  <div className="denah-paper">
                    <div className="flex items-center gap-3 border-b-[3px] border-double border-slate-900 pb-2">
                      {branding.site_logo ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={branding.site_logo} alt="Logo sekolah" className="h-14 w-14 object-contain shrink-0" />
                      ) : (
                        <div className="grid place-items-center h-14 w-14 rounded-full border border-slate-300 text-[8px] text-slate-400 shrink-0">LOGO</div>
                      )}
                      <div className="text-center flex-1 min-w-0">
                        <p className="denah-inst font-bold uppercase tracking-wide">
                          {sanitizeInstitutionName(branding.site_name) || 'NAMA SEKOLAH / INSTANSI'}
                        </p>
                        <p className="denah-title font-extrabold uppercase leading-tight mt-0.5">
                          {layout.customTitle || 'DENAH TEMPAT DUDUK PESERTA UJIAN'}
                        </p>
                        {layout.subtitle && (
                          <p className="denah-subtitle font-semibold uppercase tracking-wide text-slate-700">{layout.subtitle}</p>
                        )}
                      </div>
                      <div className="w-14 shrink-0" />
                    </div>

                    <div className="mt-2 grid grid-cols-4 gap-2 denah-info">
                      <div className="rounded border border-slate-300 px-2 py-1">
                        <p className="text-slate-500">Nama Ruang</p>
                        <p className="font-bold">{layoutRoom.name}</p>
                      </div>
                      <div className="rounded border border-slate-300 px-2 py-1">
                        <p className="text-slate-500">Sesi / Gelombang</p>
                        <p className="font-bold">{layoutRoom.wave_name || '-'}</p>
                      </div>
                      <div className="rounded border border-slate-300 px-2 py-1">
                        <p className="text-slate-500">Kapasitas</p>
                        <p className="font-bold tabular-nums">{layoutRoom.capacity || '-'} kursi</p>
                      </div>
                      <div className="rounded border border-slate-300 px-2 py-1">
                        <p className="text-slate-500">Jumlah Peserta</p>
                        <p className="font-bold tabular-nums">{layoutMembers.length} siswa</p>
                      </div>
                    </div>
                    {layout.proctorName && (
                      <p className="mt-1 denah-info text-slate-600">Pengawas Ruang: <span className="font-bold">{layout.proctorName}</span></p>
                    )}

                    <div className="mt-3">
                      <div className="denah-board">PAPAN TULIS / BAGIAN DEPAN RUANG</div>
                      <div className="denah-teacher-row">
                        <div className={`denah-teacher ${layout.teacherDeskPos}`}>MEJA GURU / PENGAWAS</div>
                      </div>
                    </div>

                    <div className="denah-grid" style={{ gridTemplateColumns: `repeat(${layout.cols}, minmax(0, 1fr))` }}>
                      {layoutGrid.flatMap((row, rowIndex) => row.map((seat, colIndex) => {
                        if (!seat) {
                          return (
                            <div key={`empty-${rowIndex}-${colIndex}`} className="denah-seat empty">
                              <span className="denah-empty-label">Kursi Kosong</span>
                            </div>
                          );
                        }
                        const member = seat.userId ? layoutMemberMap.get(String(seat.userId)) : null;
                        const selected = activeSeat === seat.seatNumber;
                        return (
                          <button
                            type="button"
                            key={`seat-${seat.seatNumber}`}
                            onClick={() => handleSeatClick(seat.seatNumber)}
                            className={`denah-seat ${member ? '' : 'empty'} ${selected ? 'selected' : ''}`}
                          >
                            <span className="denah-seat-head">
                              <span className={`denah-seat-number ${member ? '' : 'denah-seat-empty'}`}>{seat.seatNumber}</span>
                              <ArrowUp size={9} className="text-slate-400" />
                            </span>
                            {member ? (
                              <>
                                {layout.showPhoto && (
                                  <span className="denah-photo">
                                    {memberLabel(member).split(/\s+/).slice(0, 2).map((part) => part[0]).join('').toUpperCase()}
                                  </span>
                                )}
                                <span className="denah-name">{memberLabel(member)}</span>
                                <span className="denah-class">{memberClass(member)}</span>
                                <span className="denah-noise">No. {member.participant_number || '-'}</span>
                              </>
                            ) : (
                              <span className="denah-empty-label">Kursi Kosong</span>
                            )}
                          </button>
                        );
                      }))}
                    </div>

                    {layout.showRecap && layoutClassRecap.length > 0 && (
                      <div className="mt-3 denah-recap">
                        <p className="font-extrabold uppercase tracking-wide text-slate-700">Rekap Peserta per Kelas</p>
                        <div className="mt-1 flex flex-wrap gap-1.5">
                          {layoutClassRecap.map((item) => (
                            <span key={item.className} className="rounded border border-slate-300 px-2 py-0.5">
                              {item.className}: <span className="font-bold tabular-nums">{item.count}</span>
                            </span>
                          ))}
                        </div>
                      </div>
                    )}

                    <div className="mt-5 flex justify-end">
                      <div className="w-[70mm] text-center">
                        <p className="denah-info text-right text-slate-700 tabular-nums">{layout.signPlaceDate || '........................'}</p>
                        <p className="denah-info font-semibold">{layout.signerTitle || 'Kepala Sekolah'}</p>
                        <div className="h-14" />
                        <p className="denah-info font-bold border-t border-slate-500 pt-1">{layout.signerName || '........................'}</p>
                        {layout.signerNip && <p className="denah-info text-slate-600">NIP. {layout.signerNip}</p>}
                      </div>
                    </div>
                  </div>
                )}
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
    <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm print-hidden">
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
