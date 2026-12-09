'use client';

import { useState, useEffect, useCallback, Fragment } from 'react';
import Link from 'next/link';
import { toast } from 'sonner';
import { useLanguage } from '@/app/context/LanguageContext';
import { formatTimestamp } from '@/app/lib/timezone';
import {
    Archive, Search, RefreshCw, Trash2, ChevronDown, ChevronUp,
    Loader2, AlertTriangle, CheckCircle2, XCircle, Clock, FileText, Users,
    RotateCcw, History, Download, BookOpen, Layers
} from 'lucide-react';

// Palet warna bersama: dipakai kartu statistik, kartu grup ujian, badge sumber jawaban,
// dan badge perubahan hasil recovery.
const TONE = {
    slate: { icon: 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300', bar: 'from-slate-400 to-slate-300', value: 'text-slate-900 dark:text-white', chip: 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700' },
    emerald: { icon: 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-600 dark:text-emerald-400', bar: 'from-emerald-500 to-teal-500', value: 'text-emerald-600 dark:text-emerald-400', chip: 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-900/60' },
    indigo: { icon: 'bg-indigo-100 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-400', bar: 'from-indigo-500 to-violet-500', value: 'text-indigo-600 dark:text-indigo-400', chip: 'bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 border-indigo-200 dark:border-indigo-900/60' },
    amber: { icon: 'bg-amber-100 dark:bg-amber-950/60 text-amber-600 dark:text-amber-400', bar: 'from-amber-500 to-orange-500', value: 'text-amber-600 dark:text-amber-400', chip: 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-900/60' },
    rose: { icon: 'bg-rose-100 dark:bg-rose-950/60 text-rose-600 dark:text-rose-400', bar: 'from-rose-500 to-pink-500', value: 'text-rose-600 dark:text-rose-400', chip: 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-900/60' },
};

const SOURCE_BADGE = {
    submit: TONE.emerald.chip,
    auto_submit: TONE.indigo.chip,
    reset_exam: TONE.amber.chip,
    delete_attempt: TONE.rose.chip,
    safeguard: TONE.slate.chip,
};

const CHANGE_BADGE = {
    missing: TONE.rose.chip,
    changed: TONE.amber.chip,
    same: TONE.emerald.chip,
    removed: TONE.slate.chip,
};

function formatDateTime(value, timeZone) {
    if (!value) return '-';
    return formatTimestamp(value, { locale: 'id-ID', timeZone });
}

function questionPreview(html, max = 90) {
    if (!html) return '';
    const text = String(html).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
    return text.length > max ? text.slice(0, max) + '…' : text;
}

function answerPreview(value, max = 140) {
    if (value === null || value === undefined || value === '') return '—';
    let text = String(value);
    if (text.trim().startsWith('{')) {
        try {
            const parsed = JSON.parse(text);
            text = Object.values(parsed).join(' • ');
        } catch { /* biarkan mentah */ }
    }
    text = text.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
    return text.length > max ? text.slice(0, max) + '…' : text;
}

function getExamTone(eg) {
    if (eg.exam_exists && !eg.exam_is_archived) return 'emerald';
    if (eg.exam_exists && eg.exam_is_archived) return 'amber';
    if (eg.has_deleted_snapshot) return 'amber';
    return 'rose';
}

export default function ArchiveAnswersPage() {
    const { t, timezone: appTimezone } = useLanguage();

    const [examGroups, setExamGroups] = useState([]);
    const [stats, setStats] = useState({ total: 0, attempts: 0, deletedExams: 0, oldest: null, newest: null });
    const [sources, setSources] = useState([]);
    const [retentionDays, setRetentionDays] = useState(30);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');

    const [page, setPage] = useState(1);
    const [limit, setLimit] = useState(25);
    const [totalPages, setTotalPages] = useState(1);
    const [total, setTotal] = useState(0);

    const [searchInput, setSearchInput] = useState('');
    const [search, setSearch] = useState('');
    const [sourceFilter, setSourceFilter] = useState('');
    const [from, setFrom] = useState('');
    const [to, setTo] = useState('');

    // Expand per ujian -> daftar attempt
    const [expandedExams, setExpandedExams] = useState({});       // examId -> boolean
    const [examAttempts, setExamAttempts] = useState({});         // examId -> attempt[]
    const [examAttemptsLoading, setExamAttemptsLoading] = useState({}); // examId -> boolean

    // Expand per attempt -> rincian jawaban per soal
    const [expanded, setExpanded] = useState(null);               // attemptId
    const [details, setDetails] = useState({});                   // attemptId -> jawaban[]
    const [detailLoading, setDetailLoading] = useState(false);

    // Modal purge
    const [purgeOpen, setPurgeOpen] = useState(false);
    const [purgePreview, setPurgePreview] = useState(null);
    const [purgeLoading, setPurgeLoading] = useState(false);

    // Modal pemulihan single attempt
    const [restoreTarget, setRestoreTarget] = useState(null);
    const [restorePreview, setRestorePreview] = useState(null);
    const [restoreMode, setRestoreMode] = useState('rescore');
    const [targetAttemptId, setTargetAttemptId] = useState(null); // null = buat attempt baru, atau id attempt lain yang ditimpa
    const [restoreHistory, setRestoreHistory] = useState([]);
    const [restoreLoading, setRestoreLoading] = useState(false);
    const [restoreBusy, setRestoreBusy] = useState(false);

    // Modal pemulihan ujian terhapus
    const [examRestoreTarget, setExamRestoreTarget] = useState(null);
    const [examRestoreOpts, setExamRestoreOpts] = useState({
        restoreAnswers: true,
        includeArchiveAttempts: true,
        regradeAfterRestore: false,
        restoreAsArchived: false,
    });
    const [examRestoreBusy, setExamRestoreBusy] = useState(false);

    // Modal batch restore jawaban (ujian masih ada)
    const [batchRestoreTarget, setBatchRestoreTarget] = useState(null);
    const [batchRestoreMode, setBatchRestoreMode] = useState('rescore');
    const [batchConflictStrategy, setBatchConflictStrategy] = useState('skip_if_other_attempt');
    const [batchRestoreBusy, setBatchRestoreBusy] = useState(false);

    const fetchList = useCallback(async (silent = false) => {
        if (!silent) setLoading(true);
        try {
            const params = new URLSearchParams();
            params.set('page', page);
            params.set('limit', limit);
            if (search) params.set('search', search);
            if (sourceFilter) params.set('source', sourceFilter);
            if (from) params.set('from', from);
            if (to) params.set('to', to);

            const res = await fetch(`/api/archive-answers?${params.toString()}`);
            if (!res.ok) {
                if (res.status === 401) {
                    window.location.href = '/?redirect=' + encodeURIComponent('/dashboard/archive-answers');
                    return;
                }
                throw new Error('Gagal memuat arsip');
            }
            const data = await res.json();
            setExamGroups(data.examGroups || []);
            setTotal(data.total || 0);
            setTotalPages(data.totalPages || 1);
            setStats(data.stats || {});
            setSources(data.sources || []);
            if (data.retentionDays) setRetentionDays(data.retentionDays);
            setError('');
        } catch (err) {
            setError(err.message);
        } finally {
            setLoading(false);
        }
    }, [page, limit, search, sourceFilter, from, to]);

    useEffect(() => { fetchList(); }, [fetchList]);
    useEffect(() => { setPage(1); }, [search, sourceFilter, from, to, limit]);

    // Reset cache attempt per ujian saat filter berubah
    useEffect(() => {
        setExamAttempts({});
    }, [search, sourceFilter, from, to]);

    const loadExamAttempts = useCallback(async (examId, force = false) => {
        if (!force && examAttempts[examId]) return;
        setExamAttemptsLoading(prev => ({ ...prev, [examId]: true }));
        try {
            const params = new URLSearchParams();
            params.set('exam_id', examId);
            params.set('list_attempts', '1');
            if (search) params.set('search', search);
            if (sourceFilter) params.set('source', sourceFilter);
            if (from) params.set('from', from);
            if (to) params.set('to', to);

            const res = await fetch(`/api/archive-answers?${params.toString()}`);
            const data = await res.json();
            if (!res.ok) throw new Error(data.message || 'Gagal memuat daftar siswa');
            setExamAttempts(prev => ({ ...prev, [examId]: data.attempts || [] }));
        } catch (err) {
            toast.error(err.message);
        } finally {
            setExamAttemptsLoading(prev => ({ ...prev, [examId]: false }));
        }
    }, [examAttempts, search, sourceFilter, from, to]);

    const toggleExamExpand = (examId) => {
        const next = !expandedExams[examId];
        setExpandedExams(prev => ({ ...prev, [examId]: next }));
        if (next) loadExamAttempts(examId);
    };

    const loadDetail = useCallback(async (attemptId, withPreview = false) => {
        if (!withPreview && details[attemptId]) return;
        setDetailLoading(true);
        try {
            const res = await fetch(`/api/archive-answers?attempt_id=${attemptId}${withPreview ? '&preview=1' : ''}`);
            const data = await res.json();
            setDetails(prev => ({ ...prev, [attemptId]: data.answers || [] }));
            if (withPreview) {
                setRestorePreview(data.preview || null);
                setRestoreHistory(data.history || []);
            }
        } catch (err) {
            toast.error(err.message);
        } finally {
            setDetailLoading(false);
        }
    }, [details]);

    const openRestore = async (group) => {
        if (group.exam_exists === false) {
            toast.info(t('aa_restore_blocked'));
            return;
        }
        setRestoreTarget(group);
        setRestorePreview(null);
        setRestoreMode('rescore');
        setTargetAttemptId(null);
        setRestoreHistory([]);
        setRestoreLoading(true);
        try {
            const res = await fetch(`/api/archive-answers?attempt_id=${group.attempt_id}&preview=1`);
            const data = await res.json();
            setRestorePreview(data.preview || null);
            setRestoreHistory(data.history || []);
        } catch (err) {
            toast.error(err.message);
        } finally {
            setRestoreLoading(false);
        }
    };

    const openExamRestore = (eg) => {
        setExamRestoreTarget(eg);
        setExamRestoreOpts({
            restoreAnswers: true,
            includeArchiveAttempts: eg.attempt_count > 0,
            regradeAfterRestore: false,
            restoreAsArchived: false,
        });
    };

    const doRestoreExam = async () => {
        if (!examRestoreTarget) return;
        setExamRestoreBusy(true);
        try {
            const res = await fetch('/api/archive-answers', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    action: 'restore_exam',
                    examId: examRestoreTarget.exam_id,
                    archiveId: examRestoreTarget.snapshot?.archive_id || null,
                    ...examRestoreOpts
                })
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data.message || 'Gagal memulihkan ujian');
            toast.success(data.message);
            const restoredEid = examRestoreTarget.exam_id;
            setExamRestoreTarget(null);
            setExamAttempts(prev => { const n = { ...prev }; delete n[restoredEid]; return n; });
            if (expandedExams[restoredEid]) loadExamAttempts(restoredEid, true);
            fetchList(true);
        } catch (err) {
            toast.error(err.message);
        } finally {
            setExamRestoreBusy(false);
        }
    };

    const openBatchRestore = (eg) => {
        setBatchRestoreTarget(eg);
        setBatchRestoreMode('rescore');
        setBatchConflictStrategy('skip_if_other_attempt');
    };

    const doBatchRestore = async () => {
        if (!batchRestoreTarget) return;
        setBatchRestoreBusy(true);
        try {
            const res = await fetch('/api/archive-answers', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    action: 'restore_exam_answers',
                    examId: batchRestoreTarget.exam_id,
                    mode: batchRestoreMode,
                    conflictStrategy: batchConflictStrategy
                })
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data.message || 'Gagal memulihkan jawaban ujian');
            toast.success(data.message);
            if (data.errors?.length > 0) {
                toast.warning(`${data.errors.length} percobaan gagal/dilewati (contoh: ${data.errors[0].student} - ${data.errors[0].reason})`);
            }
            const eid = batchRestoreTarget.exam_id;
            setBatchRestoreTarget(null);
            setExamAttempts(prev => { const n = { ...prev }; delete n[eid]; return n; });
            if (expandedExams[eid]) loadExamAttempts(eid, true);
            fetchList(true);
        } catch (err) {
            toast.error(err.message);
        } finally {
            setBatchRestoreBusy(false);
        }
    };

    const exportCsv = (examId = null) => {
        const params = new URLSearchParams();
        params.set('export', 'csv');
        if (examId) params.set('exam_id', examId);
        else if (expanded) params.set('attempt_id', expanded);
        else if (search) params.set('search', search);
        window.location.href = `/api/archive-answers?${params.toString()}`;
        toast.success(t('aa_export_started'));
    };

    const doRestore = async () => {
        if (!restoreTarget) return;
        setRestoreBusy(true);
        try {
            const res = await fetch('/api/archive-answers', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    action: 'restore',
                    attemptId: restoreTarget.attempt_id,
                    mode: restoreMode,
                    targetAttemptId
                })
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data.message || 'Gagal memulihkan');
            toast.success(data.message);
            const eid = restoreTarget.exam_id;
            const aid = restoreTarget.attempt_id;
            setRestoreTarget(null);
            setDetails(prev => { const n = { ...prev }; delete n[aid]; return n; });
            if (expanded === aid) loadDetail(aid, true);
            loadExamAttempts(eid, true);
            fetchList(true);
        } catch (err) {
            toast.error(err.message);
        } finally {
            setRestoreBusy(false);
        }
    };

    const doUndo = async (attemptId) => {
        setRestoreBusy(true);
        try {
            const res = await fetch('/api/archive-answers', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ action: 'undo', attemptId })
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data.message || 'Gagal membatalkan pemulihan');
            toast.success(data.message);
            const eid = restoreTarget?.exam_id;
            setRestoreTarget(null);
            setDetails(prev => { const n = { ...prev }; delete n[attemptId]; return n; });
            if (eid) loadExamAttempts(eid, true);
            fetchList(true);
        } catch (err) {
            toast.error(err.message);
        } finally {
            setRestoreBusy(false);
        }
    };

    const doRecalculate = async (attemptId, examId, exists = true) => {
        if (!exists) {
            toast.info(t('aa_recalculate_blocked'));
            return;
        }
        setRestoreBusy(true);
        try {
            const res = await fetch('/api/archive-answers', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ action: 'recalculate', attemptId })
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data.message || 'Gagal menghitung ulang');
            toast.success(data.message);
            if (examId) loadExamAttempts(examId, true);
            fetchList(true);
        } catch (err) {
            toast.error(err.message);
        } finally {
            setRestoreBusy(false);
        }
    };

    const toggleExpand = (attemptId) => {
        if (expanded === attemptId) {
            setExpanded(null);
            return;
        }
        setExpanded(attemptId);
        loadDetail(attemptId);
    };

    const handleSearch = (e) => {
        e.preventDefault();
        setSearch(searchInput);
    };

    const clearFilters = () => {
        setSearchInput('');
        setSearch('');
        setSourceFilter('');
        setFrom('');
        setTo('');
        setPage(1);
    };

    const openPurge = async () => {
        setPurgeOpen(true);
        setPurgePreview(null);
        try {
            const res = await fetch('/api/archive-answers', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ action: 'purge', dryRun: true })
            });
            const data = await res.json();
            setPurgePreview(data);
        } catch (err) {
            setPurgePreview({ error: err.message });
        }
    };

    const confirmPurge = async () => {
        setPurgeLoading(true);
        try {
            const res = await fetch('/api/archive-answers', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ action: 'purge' })
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data.message || 'Gagal membersihkan');
            toast.success(data.message);
            setPurgeOpen(false);
            setDetails({});
            setExamAttempts({});
            setExpandedExams({});
            setExpanded(null);
            fetchList(true);
        } catch (err) {
            toast.error(err.message);
        } finally {
            setPurgeLoading(false);
        }
    };

    const sourceLabel = (value) => {
        const found = sources.find(s => s.value === value);
        return found?.label || value;
    };

    const hasFilters = !!(search || sourceFilter || from || to);

    return (
        <div className="space-y-5">
            <style dangerouslySetInnerHTML={{ __html: `
                @keyframes fadeInUp { from { opacity: 0; transform: translateY(15px); } to { opacity: 1; transform: translateY(0); } }
                @keyframes fadeInDown { from { opacity: 0; transform: translateY(-15px); } to { opacity: 1; transform: translateY(0); } }
                .animate-fade-in-down { animation: fadeInDown 0.6s cubic-bezier(0.16, 1, 0.3, 1) forwards; }
                .animate-fade-in-up { animation: fadeInUp 0.6s cubic-bezier(0.16, 1, 0.3, 1) forwards; opacity: 0; }
            ` }} />

            {/* Header */}
            <div className="animate-fade-in-down relative overflow-hidden rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm">
                <div aria-hidden className="absolute inset-0 bg-gradient-to-br from-amber-50 via-white to-slate-100 dark:from-amber-950/25 dark:via-slate-900 dark:to-slate-800" />
                <div aria-hidden className="absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-amber-500 via-slate-500 to-slate-700" />

                <div className="relative flex flex-col lg:flex-row justify-between items-start lg:items-center gap-3 px-5 py-5">
                    <div className="flex items-center gap-3 min-w-0">
                        <Link
                            href="/dashboard/web-settings"
                            aria-label="Kembali ke pengaturan"
                            className="shrink-0 grid place-items-center w-9 h-9 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-400 hover:text-indigo-600 dark:hover:text-indigo-400 hover:border-indigo-300 dark:hover:border-indigo-800 transition-all"
                        >
                            <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
                            </svg>
                        </Link>
                        <span className="shrink-0 grid place-items-center w-11 h-11 rounded-2xl bg-gradient-to-br from-slate-600 to-slate-800 text-white shadow-lg shadow-slate-500/25">
                            <Archive className="w-5 h-5" />
                        </span>
                        <div className="min-w-0">
                            <h1 className="text-xl sm:text-2xl font-bold text-slate-800 dark:text-white">{t('aa_title')}</h1>
                            <p className="text-sm text-slate-500 dark:text-slate-400">{t('aa_subtitle')}</p>
                        </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                        <button
                            onClick={() => exportCsv()}
                            className="inline-flex items-center gap-2 px-3 py-2 text-xs font-bold rounded-xl border border-indigo-200 dark:border-indigo-900/60 bg-indigo-50 dark:bg-indigo-950/30 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-100 dark:hover:bg-indigo-900/40 transition-all active:scale-95"
                        >
                            <Download size={14} />
                            {t('aa_export_csv')}
                        </button>
                        <button
                            onClick={() => fetchList()}
                            disabled={loading}
                            className="inline-flex items-center gap-2 px-3 py-2 text-xs font-bold rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-800/5 dark:hover:bg-slate-800 transition-all active:scale-95 disabled:opacity-50"
                        >
                            <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
                            {t('aa_refresh')}
                        </button>
                        <button
                            onClick={openPurge}
                            className="inline-flex items-center gap-2 px-3 py-2 text-xs font-bold rounded-xl bg-rose-600 hover:bg-rose-700 text-white shadow-sm shadow-rose-300/50 dark:shadow-rose-950/50 transition-all active:scale-95"
                        >
                            <Trash2 size={14} />
                            {t('aa_purge_now')}
                        </button>
                    </div>
                </div>
            </div>

            {/* Statistik + retensi */}
            <div className="animate-fade-in-up grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3" style={{ animationDelay: '100ms', animationFillMode: 'forwards' }}>
                {[
                    { tone: 'slate', icon: FileText, value: Number(stats.total || 0).toLocaleString(), label: t('aa_total_archived'), mono: true },
                    { tone: 'indigo', icon: Users, value: Number(stats.attempts || 0).toLocaleString(), label: t('aa_stat_attempts'), mono: true },
                    { tone: 'rose', icon: Layers, value: Number(stats.deletedExams || 0).toLocaleString(), label: t('aa_stat_deleted_exams'), mono: true },
                    { tone: 'amber', icon: Clock, value: formatDateTime(stats.oldest, appTimezone), label: t('aa_oldest'), mono: false },
                ].map(s => {
                    const c = TONE[s.tone] || TONE.slate;
                    const Icon = s.icon;
                    return (
                        <div key={s.label} className="group relative overflow-hidden rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 ring-1 ring-slate-200/70 dark:ring-slate-800/70 p-4 flex items-center gap-3 transition-all duration-200 hover:-translate-y-0.5 hover:shadow-lg hover:shadow-slate-200/60 dark:hover:shadow-slate-950/50">
                            <div aria-hidden className={`absolute inset-x-0 top-0 h-0.5 bg-gradient-to-r ${c.bar}`} />
                            <div className={`shrink-0 grid place-items-center w-10 h-10 rounded-xl transition-transform duration-200 group-hover:scale-105 ${c.icon}`}>
                                <Icon size={20} />
                            </div>
                            <div className="min-w-0">
                                <p className={`font-bold leading-tight tabular-nums ${s.mono ? 'text-xl' : 'text-sm'} ${c.value}`}>{s.value}</p>
                                <p className="text-[11px] text-slate-500 dark:text-slate-400">{s.label}</p>
                            </div>
                        </div>
                    );
                })}
            </div>

            <div className="animate-fade-in-up relative overflow-hidden flex items-start gap-2.5 px-4 py-3 rounded-2xl bg-amber-50 dark:bg-amber-950/25 border border-amber-200 dark:border-amber-900/60" style={{ animationDelay: '120ms', animationFillMode: 'forwards' }}>
                <span aria-hidden className="absolute inset-x-0 top-0 h-0.5 bg-gradient-to-r from-amber-500 to-orange-500" />
                <span className="shrink-0 grid place-items-center w-7 h-7 rounded-lg bg-amber-100 dark:bg-amber-950/60 text-amber-600 dark:text-amber-400 mt-0.5">
                    <AlertTriangle size={14} />
                </span>
                <p className="text-xs text-amber-800 dark:text-amber-300 leading-relaxed">
                    {t('aa_retention_notice')} <span className="font-bold tabular-nums">({retentionDays} hari)</span>
                </p>
            </div>

            {/* Filter */}
            <div className="animate-fade-in-up relative overflow-hidden rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 ring-1 ring-slate-200/70 dark:ring-slate-800/70 p-4 space-y-3" style={{ animationDelay: '150ms', animationFillMode: 'forwards' }}>
                <div aria-hidden className="absolute inset-x-0 top-0 h-0.5 bg-gradient-to-r from-amber-500 to-slate-500 opacity-70" />
                <form onSubmit={handleSearch} className="flex flex-col lg:flex-row gap-3">
                    <div className="relative flex-1">
                        <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                        <input
                            type="text"
                            value={searchInput}
                            onChange={(e) => setSearchInput(e.target.value)}
                            placeholder={t('aa_search_placeholder')}
                            className="w-full pl-9 pr-3 py-2 text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/50 text-slate-700 dark:text-slate-200 placeholder-slate-400 focus:outline-none focus:border-indigo-400 dark:focus:border-indigo-600 focus:ring-4 focus:ring-indigo-500/20 transition-colors"
                        />
                    </div>
                    <button type="submit" className="px-4 py-2 text-sm font-bold rounded-xl bg-indigo-600 text-white shadow-sm shadow-indigo-300/50 dark:shadow-indigo-950/40 hover:bg-indigo-700 transition-all active:scale-95">
                        {t('aa_search')}
                    </button>
                    <button type="button" onClick={clearFilters} className="px-4 py-2 text-sm font-bold rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-800/5 dark:hover:bg-slate-800 transition-all active:scale-95">
                        {t('aa_clear_filters')}
                    </button>
                </form>

                <div className="flex flex-wrap items-center gap-2">
                    <select
                        value={sourceFilter}
                        onChange={(e) => setSourceFilter(e.target.value)}
                        className="px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-600 bg-white dark:bg-slate-900/40 text-slate-700 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500/40"
                    >
                        <option value="">{t('aa_all_sources')}</option>
                        {sources.map(s => <option key={s.value} value={s.value}>{s.label}</option>)}
                    </select>
                    <div className="flex items-center gap-2">
                        <label className="text-xs text-slate-500 dark:text-slate-400">{t('aa_from')}</label>
                        <input type="date" value={from} onChange={(e) => setFrom(e.target.value)}
                            className="px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-600 bg-white dark:bg-slate-900/40 text-slate-700 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500/40" />
                    </div>
                    <div className="flex items-center gap-2">
                        <label className="text-xs text-slate-500 dark:text-slate-400">{t('aa_to')}</label>
                        <input type="date" value={to} onChange={(e) => setTo(e.target.value)}
                            className="px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-600 bg-white dark:bg-slate-900/40 text-slate-700 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500/40" />
                    </div>
                    <select
                        value={limit}
                        onChange={(e) => setLimit(parseInt(e.target.value))}
                        className="px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-600 bg-white dark:bg-slate-900/40 text-slate-700 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500/40"
                    >
                        {[10, 25, 50, 100].map(v => <option key={v} value={v}>{v}</option>)}
                    </select>
                </div>
            </div>

            {/* Error */}
            {error && (
                <div className="flex items-center gap-2 px-4 py-3 rounded-2xl bg-rose-50 dark:bg-rose-900/10 border border-rose-200 dark:border-rose-800/50 text-sm text-rose-700 dark:text-rose-300">
                    <XCircle size={16} />
                    {error}
                </div>
            )}

            {/* Daftar Grup per Ujian */}
            <div className="animate-fade-in-up space-y-3" style={{ animationDelay: '200ms', animationFillMode: 'forwards' }}>
                {loading ? (
                    <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-10 flex flex-col items-center justify-center gap-3 text-slate-400">
                        <Loader2 className="animate-spin w-6 h-6" />
                        <p className="text-sm">{t('layout_loading')}</p>
                    </div>
                ) : examGroups.length === 0 ? (
                    <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-12 flex flex-col items-center justify-center gap-3 text-slate-400">
                        <Archive className="w-8 h-8 opacity-50" />
                        <p className="text-sm">{hasFilters ? t('aa_no_match') : t('aa_empty')}</p>
                    </div>
                ) : (
                    examGroups.map(eg => {
                        const toneKey = getExamTone(eg);
                        const c = TONE[toneKey] || TONE.slate;
                        const isExamExpanded = !!expandedExams[eg.exam_id];
                        const attempts = examAttempts[eg.exam_id] || [];
                        const isAttLoading = !!examAttemptsLoading[eg.exam_id];

                        const statusLabel = eg.exam_exists
                            ? (eg.exam_is_archived ? t('aa_exam_status_archived') : t('aa_exam_status_active'))
                            : (eg.has_deleted_snapshot ? t('aa_exam_status_deleted_snap') : t('aa_exam_status_deleted_nosnap'));

                        return (
                            <div
                                key={eg.exam_id}
                                className="group relative overflow-hidden rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 ring-1 ring-slate-200/70 dark:ring-slate-800/70 transition-all duration-200 hover:-translate-y-0.5 hover:shadow-lg hover:shadow-slate-200/60 dark:hover:shadow-slate-950/50"
                            >
                                <div aria-hidden className={`absolute inset-x-0 top-0 h-1 bg-gradient-to-r ${c.bar} opacity-80 group-hover:opacity-100 transition-opacity`} />

                                {/* Header Grup Ujian */}
                                <div className="p-4 flex flex-col xl:flex-row xl:items-center justify-between gap-4">
                                    <div className="flex items-start gap-3 min-w-0">
                                        <div className={`shrink-0 grid place-items-center w-11 h-11 rounded-xl ${c.icon}`}>
                                            <BookOpen size={20} />
                                        </div>
                                        <div className="min-w-0 space-y-1">
                                            <div className="flex flex-wrap items-center gap-2">
                                                <h2 className="text-base font-bold text-slate-800 dark:text-white truncate max-w-xl">
                                                    {eg.exam_name}
                                                </h2>
                                                <span className={`inline-flex items-center text-[11px] font-bold px-2.5 py-0.5 rounded-full border ${c.chip}`}>
                                                    {statusLabel}
                                                </span>
                                                {eg.subject_name && (
                                                    <span className="inline-flex items-center text-[11px] font-semibold px-2 py-0.5 rounded-full border border-indigo-200 dark:border-indigo-900/60 bg-indigo-50 dark:bg-indigo-950/30 text-indigo-700 dark:text-indigo-300">
                                                        {eg.subject_name}
                                                    </span>
                                                )}
                                            </div>
                                            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                                                <span>ID #{eg.exam_id}</span>
                                                <span>• <strong className="text-slate-700 dark:text-slate-200">{eg.attempt_count}</strong> percobaan arsip</span>
                                                <span>• <strong className="text-slate-700 dark:text-slate-200">{eg.total_answers}</strong> jawaban</span>
                                                {eg.snapshot && (
                                                    <>
                                                        <span>• Snapshot: <strong className="text-slate-700 dark:text-slate-200">{eg.snapshot.question_count}</strong> soal, <strong className="text-slate-700 dark:text-slate-200">{eg.snapshot.attempt_count}</strong> attempt</span>
                                                        {eg.snapshot.deleted_by && <span>(dihapus oleh @{eg.snapshot.deleted_by})</span>}
                                                    </>
                                                )}
                                                <span>• {formatDateTime(eg.latest_archived_at, appTimezone)}</span>
                                            </div>
                                            {eg.sources?.length > 0 && (
                                                <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                                                    {eg.sources.map(src => (
                                                        <span key={src.value} className={`inline-flex items-center text-[10px] font-bold px-2 py-0.5 rounded-full border ${SOURCE_BADGE[src.value] || SOURCE_BADGE.safeguard}`}>
                                                            {src.label}
                                                        </span>
                                                    ))}
                                                </div>
                                            )}
                                        </div>
                                    </div>

                                    {/* Tombol Aksi Level Ujian */}
                                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                                        {eg.total_answers > 0 && (
                                            <button
                                                onClick={() => exportCsv(eg.exam_id)}
                                                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-bold rounded-xl border border-indigo-200 dark:border-indigo-900/60 bg-indigo-50 dark:bg-indigo-950/30 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-100 dark:hover:bg-indigo-900/40 transition-all"
                                            >
                                                <Download size={14} />
                                                CSV
                                            </button>
                                        )}

                                        {!eg.exam_exists && eg.has_deleted_snapshot && (
                                            <button
                                                onClick={() => openExamRestore(eg)}
                                                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm shadow-emerald-300/40 dark:shadow-none transition-all active:scale-95"
                                            >
                                                <RotateCcw size={14} />
                                                {t('aa_restore_exam_btn')}
                                            </button>
                                        )}

                                        {eg.exam_exists && eg.attempt_count > 0 && (
                                            <button
                                                onClick={() => openBatchRestore(eg)}
                                                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm shadow-emerald-300/40 dark:shadow-none transition-all active:scale-95"
                                            >
                                                <RotateCcw size={14} />
                                                {t('aa_restore_all_answers_btn')}
                                            </button>
                                        )}

                                        {eg.attempt_count > 0 && (
                                            <button
                                                onClick={() => toggleExamExpand(eg.exam_id)}
                                                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold rounded-xl bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-900/60 hover:bg-indigo-100 dark:hover:bg-indigo-900/50 transition-all"
                                            >
                                                {isExamExpanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                                                {isExamExpanded ? t('aa_hide_attempts_btn') : t('aa_view_attempts_btn')}
                                                <span className="tabular-nums">({eg.attempt_count})</span>
                                            </button>
                                        )}
                                    </div>
                                </div>

                                {/* Daftar Attempt Siswa di Dalam Ujian */}
                                {isExamExpanded && (
                                    <div className="border-t border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/30">
                                        {isAttLoading ? (
                                            <div className="p-6 flex items-center justify-center gap-2 text-sm text-slate-400">
                                                <Loader2 size={16} className="animate-spin" />
                                                {t('layout_loading')}
                                            </div>
                                        ) : attempts.length === 0 ? (
                                            <div className="p-6 text-center text-sm text-slate-400">{t('aa_no_match')}</div>
                                        ) : (
                                            <div className="overflow-x-auto">
                                                <table className="w-full text-sm">
                                                    <thead className="bg-gradient-to-r from-amber-50 to-slate-100/70 dark:from-amber-950/25 dark:to-slate-800/40 text-[11px] uppercase tracking-wider font-bold text-amber-800 dark:text-amber-300">
                                                        <tr>
                                                            <th className="px-4 py-2.5 text-left font-bold">{t('aa_col_student')}</th>
                                                            <th className="px-4 py-2.5 text-left font-bold">Status Attempt</th>
                                                            <th className="px-4 py-2.5 text-left font-bold">{t('aa_col_answers')}</th>
                                                            <th className="px-4 py-2.5 text-left font-bold">{t('aa_col_source')}</th>
                                                            <th className="px-4 py-2.5 text-left font-bold">{t('aa_col_archived_at')}</th>
                                                            <th className="px-4 py-2.5 text-right font-semibold">{t('aa_col_action')}</th>
                                                        </tr>
                                                    </thead>
                                                    <tbody className="divide-y divide-slate-200/70 dark:divide-slate-800">
                                                        {attempts.map(g => (
                                                            <Fragment key={g.attempt_id}>
                                                                <tr className="hover:bg-amber-50/40 dark:hover:bg-amber-950/15 transition-colors align-top">
                                                                    <td className="px-4 py-3">
                                                                        <div className="font-semibold text-slate-800 dark:text-white flex items-center gap-2">
                                                                            <span>{g.student_name || g.username || '-'}</span>
                                                                            {!g.user_exists && (
                                                                                <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded border ${TONE.rose.chip}`}>
                                                                                    Akun dihapus
                                                                                </span>
                                                                            )}
                                                                        </div>
                                                                        <div className="text-xs text-slate-500 dark:text-slate-400">
                                                                            @{g.username || '-'}
                                                                            {g.class_name ? ` • ${g.class_name}` : ''}
                                                                            {' • '}
                                                                            <span className="tabular-nums">#{g.attempt_id}</span>
                                                                        </div>
                                                                    </td>
                                                                    <td className="px-4 py-3">
                                                                        {g.attempt_exists ? (
                                                                            <span className={`inline-flex items-center text-[11px] font-bold px-2 py-0.5 rounded-full border tabular-nums ${TONE.emerald.chip}`}>
                                                                                {g.attempt_status} • Skor {g.attempt_score ?? '-'}
                                                                            </span>
                                                                        ) : (
                                                                            <div className="space-y-1">
                                                                                <span className={`inline-flex items-center text-[11px] font-bold px-2 py-0.5 rounded-full border ${TONE.amber.chip}`}>
                                                                                    {t('aa_attempt_missing')}
                                                                                </span>
                                                                                {g.other_attempt_count > 0 && (
                                                                                    <div className="text-[10px] text-amber-700 dark:text-amber-300 font-semibold">
                                                                                        Siswa punya {g.other_attempt_count} attempt lain di ujian ini
                                                                                    </div>
                                                                                )}
                                                                            </div>
                                                                        )}
                                                                    </td>
                                                                    <td className="px-4 py-3 tabular-nums">
                                                                        <span className="inline-flex items-center gap-1 text-xs font-bold text-slate-700 dark:text-slate-300">
                                                                            <FileText size={13} className="text-slate-400" />
                                                                            {g.answer_count}
                                                                        </span>
                                                                    </td>
                                                                    <td className="px-4 py-3">
                                                                        <span className={`inline-flex items-center text-[11px] font-bold px-2 py-0.5 rounded-full border ${SOURCE_BADGE[g.answer_source] || SOURCE_BADGE.safeguard}`}>
                                                                            {sourceLabel(g.answer_source)}
                                                                        </span>
                                                                    </td>
                                                                    <td className="px-4 py-3 text-xs text-slate-600 dark:text-slate-300 tabular-nums">
                                                                        {formatDateTime(g.archived_at, appTimezone)}
                                                                    </td>
                                                                    <td className="px-4 py-3 text-right">
                                                                        <div className="flex items-center justify-end gap-1.5">
                                                                            {g.attempt_exists ? (
                                                                                <button
                                                                                    onClick={() => doRecalculate(g.attempt_id, g.exam_id, g.attempt_exists)}
                                                                                    disabled={restoreBusy || !g.attempt_exists}
                                                                                    title={t('aa_recalculate')}
                                                                                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[11px] font-bold rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700 hover:bg-slate-200 dark:hover:bg-slate-700 transition-all disabled:opacity-50"
                                                                                >
                                                                                    <RefreshCw size={13} className={restoreBusy ? 'animate-spin' : ''} />
                                                                                    <span className="hidden md:inline">{t('aa_recalculate')}</span>
                                                                                </button>
                                                                            ) : null}
                                                                            <button
                                                                                onClick={() => toggleExpand(g.attempt_id)}
                                                                                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[11px] font-bold rounded-lg bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-900/60 hover:bg-indigo-100 dark:hover:bg-indigo-900/50 transition-all"
                                                                            >
                                                                                {expanded === g.attempt_id ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                                                                                <span className="hidden lg:inline">{expanded === g.attempt_id ? t('aa_hide_answers') : t('aa_view_answers')}</span>
                                                                            </button>
                                                                        </div>
                                                                    </td>
                                                                </tr>

                                                                {expanded === g.attempt_id && (
                                                                    <tr>
                                                                        <td colSpan={6} className="px-4 pb-4 bg-amber-50/30 dark:bg-amber-950/10">
                                                                            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-3 pt-3 border-t border-slate-200 dark:border-slate-700">
                                                                                <div className="flex items-center gap-2 flex-wrap">
                                                                                    {g.attempt_exists ? (
                                                                                        <span className="inline-flex items-center gap-1.5 text-[11px] font-bold px-2 py-1 rounded-lg bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-900/60 tabular-nums">
                                                                                            {t('aa_restore_status')}: {g.attempt_status} • {t('aa_restore_current_score')}: {g.attempt_score ?? '-'}
                                                                                        </span>
                                                                                    ) : (
                                                                                        <span className="inline-flex items-center gap-1.5 text-[11px] font-bold px-2 py-1 rounded-lg bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-900/60">
                                                                                            <AlertTriangle size={12} />
                                                                                            {t('aa_attempt_missing')}
                                                                                        </span>
                                                                                    )}
                                                                                </div>
                                                                                <button
                                                                                    onClick={() => openRestore(g)}
                                                                                    disabled={g.exam_exists === false}
                                                                                    title={g.exam_exists === false ? t('aa_restore_blocked') : t('aa_restore')}
                                                                                    className={`inline-flex items-center justify-center gap-1.5 px-4 py-2 text-[11px] font-bold rounded-lg transition-all ${
                                                                                        g.exam_exists === false
                                                                                            ? 'bg-slate-100 dark:bg-slate-800 text-slate-400 border border-slate-200 dark:border-slate-700 cursor-not-allowed'
                                                                                            : 'bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm shadow-emerald-200 dark:shadow-none'
                                                                                    }`}
                                                                                >
                                                                                    <RotateCcw size={13} />
                                                                                    {t('aa_restore')}
                                                                                </button>
                                                                            </div>
                                                                            {detailLoading && !details[g.attempt_id] ? (
                                                                                <div className="py-6 flex items-center justify-center gap-2 text-sm text-slate-400">
                                                                                    <Loader2 size={16} className="animate-spin" />
                                                                                    {t('aa_loading_detail')}
                                                                                </div>
                                                                            ) : (details[g.attempt_id] || []).length === 0 ? (
                                                                                <p className="py-6 text-center text-sm text-slate-400">{t('aa_no_detail')}</p>
                                                                            ) : (
                                                                                <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-700">
                                                                                    <table className="w-full text-xs">
                                                                                        <thead className="bg-slate-50/80 dark:bg-slate-800/60 text-[10px] uppercase tracking-wider font-bold text-slate-600 dark:text-slate-300">
                                                                                            <tr>
                                                                                                <th className="px-3 py-2 text-left font-semibold w-10">#</th>
                                                                                                <th className="px-3 py-2 text-left font-semibold">{t('aa_col_question')}</th>
                                                                                                <th className="px-3 py-2 text-left font-semibold">{t('aa_col_answer')}</th>
                                                                                                <th className="px-3 py-2 text-left font-semibold">{t('aa_col_final')}</th>
                                                                                                <th className="px-3 py-2 text-left font-semibold">{t('aa_col_score')}</th>
                                                                                                <th className="px-3 py-2 text-left font-semibold">{t('aa_col_correct')}</th>
                                                                                            </tr>
                                                                                        </thead>
                                                                                        <tbody className="bg-white dark:bg-slate-900 divide-y divide-slate-100 dark:divide-slate-800">
                                                                                            {(details[g.attempt_id] || []).map(row => (
                                                                                                <tr key={row.id} className="align-top">
                                                                                                    <td className="px-3 py-2 font-mono text-slate-400 tabular-nums">{row.question_id}</td>
                                                                                                    <td className="px-3 py-2 text-slate-600 dark:text-slate-300 max-w-[220px]">
                                                                                                        {row.question_text
                                                                                                            ? questionPreview(row.question_text)
                                                                                                            : <span className="text-slate-400 italic">{t('aa_question_missing')}</span>}
                                                                                                    </td>
                                                                                                    <td className="px-3 py-2 text-slate-800 dark:text-slate-100 font-medium max-w-[260px] break-words">
                                                                                                        {answerPreview(row.selected_option)}
                                                                                                    </td>
                                                                                                    <td className="px-3 py-2 text-slate-500 dark:text-slate-400 max-w-[200px]">
                                                                                                        {row.final_answer !== null && row.final_answer !== undefined
                                                                                                            ? answerPreview(row.final_answer)
                                                                                                            : '—'}
                                                                                                    </td>
                                                                                                    <td className="px-3 py-2 text-slate-600 dark:text-slate-300 tabular-nums">
                                                                                                        {row.score_earned !== null && row.score_earned !== undefined ? row.score_earned : '—'}
                                                                                                    </td>
                                                                                                    <td className="px-3 py-2">
                                                                                                        {row.is_correct === null || row.is_correct === undefined ? (
                                                                                                            <span className="inline-flex items-center gap-1 text-slate-400">
                                                                                                                <span className="w-1.5 h-1.5 rounded-full bg-slate-300" />
                                                                                                                {t('aa_correct_unknown')}
                                                                                                            </span>
                                                                                                        ) : row.is_correct ? (
                                                                                                            <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400 font-bold">
                                                                                                                <CheckCircle2 size={13} />
                                                                                                                {t('aa_correct_yes')}
                                                                                                            </span>
                                                                                                        ) : (
                                                                                                            <span className="inline-flex items-center gap-1 text-rose-600 dark:text-rose-400 font-bold">
                                                                                                                <XCircle size={13} />
                                                                                                                {t('aa_correct_no')}
                                                                                                            </span>
                                                                                                        )}
                                                                                                    </td>
                                                                                                </tr>
                                                                                            ))}
                                                                                        </tbody>
                                                                                    </table>
                                                                                </div>
                                                                            )}
                                                                        </td>
                                                                    </tr>
                                                                )}
                                                            </Fragment>
                                                        ))}
                                                    </tbody>
                                                </table>
                                            </div>
                                        )}
                                    </div>
                                )}
                            </div>
                        );
                    })
                )}
            </div>

            {/* Pagination */}
            {examGroups.length > 0 && (
                <div className="flex flex-col sm:flex-row items-center justify-between gap-3">
                    <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                        {total} {t('aa_total_exams').toLowerCase()} •{' '}
                        {t('aa_page_info').replace('{page}', page).replace('{total}', totalPages)}
                    </p>
                    <div className="flex items-center gap-2">
                        <button
                            onClick={() => setPage(p => Math.max(1, p - 1))}
                            disabled={page <= 1}
                            className="px-3 py-2 text-xs font-semibold rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-all disabled:opacity-40 disabled:cursor-not-allowed"
                        >
                            {t('aa_page_prev')}
                        </button>
                        <span className="px-3 py-2 text-xs font-bold text-slate-700 dark:text-slate-300 tabular-nums">{page} / {totalPages}</span>
                        <button
                            onClick={() => setPage(p => Math.min(totalPages, p + 1))}
                            disabled={page >= totalPages}
                            className="px-3 py-2 text-xs font-semibold rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-all disabled:opacity-40 disabled:cursor-not-allowed"
                        >
                            {t('aa_page_next')}
                        </button>
                    </div>
                </div>
            )}

            {/* Modal Pemulihan Ujian Terhapus */}
            {examRestoreTarget && (
                <div className="fixed inset-0 z-[105] flex items-center justify-center p-4">
                    <div className="absolute inset-0 bg-slate-900/60 backdrop-blur-sm" onClick={() => !examRestoreBusy && setExamRestoreTarget(null)} />
                    <div className="relative bg-white dark:bg-slate-900 w-full max-w-lg rounded-3xl shadow-2xl border border-slate-200 dark:border-slate-800 ring-1 ring-slate-200/70 dark:ring-slate-800/70 overflow-hidden flex max-h-[88vh] flex-col">
                        <div aria-hidden className="h-1 w-full shrink-0 bg-gradient-to-r from-emerald-500 to-teal-500" />
                        <div className="p-6 border-b border-slate-100 dark:border-slate-800 flex items-start gap-4">
                            <div className="shrink-0 grid place-items-center w-11 h-11 rounded-xl bg-emerald-100 dark:bg-emerald-950/60 text-emerald-600 dark:text-emerald-400">
                                <RotateCcw size={22} />
                            </div>
                            <div className="flex-1 min-w-0">
                                <h3 className="text-lg font-bold text-emerald-700 dark:text-emerald-300">{t('aa_restore_exam_btn')}</h3>
                                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 truncate">
                                    {examRestoreTarget.exam_name} (#{examRestoreTarget.exam_id})
                                </p>
                            </div>
                            <button onClick={() => !examRestoreBusy && setExamRestoreTarget(null)} className="shrink-0 p-2 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-400 transition-colors">
                                <XCircle size={18} />
                            </button>
                        </div>

                        <div className="p-6 space-y-4 overflow-y-auto">
                            <div className="grid grid-cols-2 gap-2 tabular-nums">
                                <div className="rounded-xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-700 p-3">
                                    <p className="text-[10px] uppercase tracking-wider text-slate-400">Soal di Snapshot</p>
                                    <p className="text-base font-bold text-slate-800 dark:text-white mt-0.5">{examRestoreTarget.snapshot?.question_count ?? 0}</p>
                                </div>
                                <div className="rounded-xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-700 p-3">
                                    <p className="text-[10px] uppercase tracking-wider text-slate-400">Attempt di Snapshot</p>
                                    <p className="text-base font-bold text-slate-800 dark:text-white mt-0.5">{examRestoreTarget.snapshot?.attempt_count ?? 0}</p>
                                </div>
                            </div>

                            <div className="space-y-2.5 text-sm">
                                {[
                                    {
                                        key: 'restoreAnswers',
                                        label: 'Pulihkan attempt & nilai siswa dari snapshot',
                                        desc: 'Mengembalikan status attempt, skor akhir, dan jawaban yang tersimpan sebelum ujian dihapus.'
                                    },
                                    {
                                        key: 'includeArchiveAttempts',
                                        label: 'Sertakan attempt yang sempat di-reset dari arsip jawaban',
                                        desc: 'Jika ada siswa yang sempat di-reset sebelum ujian dihapus, buat ulang attempt-nya dari arsip.'
                                    },
                                    {
                                        key: 'regradeAfterRestore',
                                        label: 'Hitung ulang skor setelah dipulihkan',
                                        desc: 'Biarkan tidak dicentang untuk mempertahankan skor persis (termasuk koreksi manual esai).'
                                    },
                                    {
                                        key: 'restoreAsArchived',
                                        label: 'Pulihkan dalam status Diarsipkan',
                                        desc: 'Jika tidak dicentang, ujian langsung aktif di daftar ujian agar nilai bisa langsung diunduh.'
                                    }
                                ].map(opt => (
                                    <label key={opt.key} className="flex items-start gap-3 p-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/60 dark:bg-slate-800/30 cursor-pointer">
                                        <input
                                            type="checkbox"
                                            checked={!!examRestoreOpts[opt.key]}
                                            onChange={(e) => setExamRestoreOpts(prev => ({ ...prev, [opt.key]: e.target.checked }))}
                                            className="mt-1 accent-emerald-600"
                                        />
                                        <span>
                                            <span className="block font-bold text-slate-800 dark:text-white text-xs">{opt.label}</span>
                                            <span className="block text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">{opt.desc}</span>
                                        </span>
                                    </label>
                                ))}
                            </div>
                        </div>

                        <div className="p-4 bg-slate-50/50 dark:bg-slate-900/20 border-t border-slate-100 dark:border-slate-800 flex gap-3">
                            <button
                                onClick={() => setExamRestoreTarget(null)}
                                disabled={examRestoreBusy}
                                className="flex-1 px-4 py-3 rounded-2xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 text-sm font-bold hover:bg-slate-100 dark:hover:bg-slate-800 transition-all disabled:opacity-50"
                            >
                                {t('users_btn_cancel')}
                            </button>
                            <button
                                onClick={doRestoreExam}
                                disabled={examRestoreBusy}
                                className="flex-1 px-4 py-3 rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-bold transition-all shadow-sm flex items-center justify-center gap-2 disabled:opacity-50"
                            >
                                {examRestoreBusy ? <Loader2 size={16} className="animate-spin" /> : <RotateCcw size={16} />}
                                {examRestoreBusy ? t('aa_restoring') : t('aa_restore_confirm')}
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* Modal Batch Restore Jawaban (saat ujian masih ada) */}
            {batchRestoreTarget && (
                <div className="fixed inset-0 z-[105] flex items-center justify-center p-4">
                    <div className="absolute inset-0 bg-slate-900/60 backdrop-blur-sm" onClick={() => !batchRestoreBusy && setBatchRestoreTarget(null)} />
                    <div className="relative bg-white dark:bg-slate-900 w-full max-w-lg rounded-3xl shadow-2xl border border-slate-200 dark:border-slate-800 ring-1 ring-slate-200/70 dark:ring-slate-800/70 overflow-hidden flex max-h-[88vh] flex-col">
                        <div aria-hidden className="h-1 w-full shrink-0 bg-gradient-to-r from-emerald-500 to-teal-500" />
                        <div className="p-6 border-b border-slate-100 dark:border-slate-800 flex items-start gap-4">
                            <div className="shrink-0 grid place-items-center w-11 h-11 rounded-xl bg-emerald-100 dark:bg-emerald-950/60 text-emerald-600 dark:text-emerald-400">
                                <RotateCcw size={22} />
                            </div>
                            <div className="flex-1 min-w-0">
                                <h3 className="text-lg font-bold text-emerald-700 dark:text-emerald-300">Pulihkan Semua Jawaban Ujian</h3>
                                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 truncate">
                                    {batchRestoreTarget.exam_name} ({batchRestoreTarget.attempt_count} percobaan di arsip)
                                </p>
                            </div>
                            <button onClick={() => !batchRestoreBusy && setBatchRestoreTarget(null)} className="shrink-0 p-2 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-400 transition-colors">
                                <XCircle size={18} />
                            </button>
                        </div>

                        <div className="p-6 space-y-5 overflow-y-auto">
                            <div>
                                <p className="text-xs font-bold text-slate-700 dark:text-slate-300 mb-2 uppercase tracking-wider">{t('aa_restore_mode')}</p>
                                <div className="space-y-2">
                                    {[
                                        { value: 'rescore', title: t('aa_restore_mode_rescore'), desc: t('aa_restore_mode_rescore_desc') },
                                        { value: 'reopen', title: t('aa_restore_mode_reopen'), desc: t('aa_restore_mode_reopen_desc') },
                                    ].map(m => (
                                        <label key={m.value} className={`flex items-start gap-3 p-3 rounded-xl border cursor-pointer transition-all ${batchRestoreMode === m.value ? 'border-emerald-400 dark:border-emerald-600 bg-emerald-50 dark:bg-emerald-950/30' : 'border-slate-200 dark:border-slate-700'}`}>
                                            <input type="radio" name="batchMode" value={m.value} checked={batchRestoreMode === m.value} onChange={() => setBatchRestoreMode(m.value)} className="mt-0.5 accent-emerald-600" />
                                            <span>
                                                <span className="block text-sm font-bold text-slate-800 dark:text-white">{m.title}</span>
                                                <span className="block text-xs text-slate-500 dark:text-slate-400 mt-0.5">{m.desc}</span>
                                            </span>
                                        </label>
                                    ))}
                                </div>
                            </div>

                            <div>
                                <p className="text-xs font-bold text-slate-700 dark:text-slate-300 mb-2 uppercase tracking-wider">Jika Attempt Lama Dihapus Tapi Siswa Punya Attempt Lain</p>
                                <div className="space-y-2">
                                    {[
                                        { value: 'skip_if_other_attempt', title: 'Lewati siswa tersebut (Aman)', desc: 'Mencegah duplikasi jika siswa sudah mengerjakan ulang ujian ini.' },
                                        { value: 'overwrite_latest', title: 'Timpa attempt terbaru siswa', desc: 'Jawaban attempt terbaru dicadangkan dulu (bisa di-undo) lalu ditimpa dengan arsip.' },
                                        { value: 'create_new', title: 'Buat attempt baru dari arsip', desc: 'Menambahkan attempt baru walaupun siswa sudah memiliki attempt lain.' },
                                    ].map(cs => (
                                        <label key={cs.value} className={`flex items-start gap-3 p-3 rounded-xl border cursor-pointer transition-all ${batchConflictStrategy === cs.value ? 'border-indigo-400 dark:border-indigo-600 bg-indigo-50 dark:bg-indigo-950/30' : 'border-slate-200 dark:border-slate-700'}`}>
                                            <input type="radio" name="batchConflict" value={cs.value} checked={batchConflictStrategy === cs.value} onChange={() => setBatchConflictStrategy(cs.value)} className="mt-0.5 accent-indigo-600" />
                                            <span>
                                                <span className="block text-sm font-bold text-slate-800 dark:text-white">{cs.title}</span>
                                                <span className="block text-xs text-slate-500 dark:text-slate-400 mt-0.5">{cs.desc}</span>
                                            </span>
                                        </label>
                                    ))}
                                </div>
                            </div>
                        </div>

                        <div className="p-4 bg-slate-50/50 dark:bg-slate-900/20 border-t border-slate-100 dark:border-slate-800 flex gap-3">
                            <button onClick={() => setBatchRestoreTarget(null)} disabled={batchRestoreBusy} className="flex-1 px-4 py-3 rounded-2xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 text-sm font-bold hover:bg-slate-100 dark:hover:bg-slate-800 transition-all disabled:opacity-50">
                                {t('users_btn_cancel')}
                            </button>
                            <button onClick={doBatchRestore} disabled={batchRestoreBusy} className="flex-1 px-4 py-3 rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-bold transition-all shadow-sm flex items-center justify-center gap-2 disabled:opacity-50">
                                {batchRestoreBusy ? <Loader2 size={16} className="animate-spin" /> : <RotateCcw size={16} />}
                                {batchRestoreBusy ? t('aa_restoring') : t('aa_restore_confirm')}
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* Modal pemulihan jawaban (single attempt) */}
            {restoreTarget && (
                <div className="fixed inset-0 z-[105] flex items-center justify-center p-4">
                    <div className="absolute inset-0 bg-slate-900/60 backdrop-blur-sm" onClick={() => !restoreBusy && setRestoreTarget(null)} />
                    <div className="relative bg-white dark:bg-slate-900 w-full max-w-2xl rounded-3xl shadow-2xl border border-slate-200 dark:border-slate-800 ring-1 ring-slate-200/70 dark:ring-slate-800/70 overflow-hidden flex max-h-[88vh] flex-col">
                        <div aria-hidden className="h-1 w-full shrink-0 bg-gradient-to-r from-emerald-500 to-teal-500" />
                        <div className="p-6 border-b border-slate-100 dark:border-slate-800 flex items-start gap-4">
                            <div className="shrink-0 grid place-items-center w-11 h-11 rounded-xl bg-emerald-100 dark:bg-emerald-950/60 text-emerald-600 dark:text-emerald-400">
                                <RotateCcw size={22} />
                            </div>
                            <div className="flex-1 min-w-0">
                                <h3 className="text-lg font-bold text-emerald-700 dark:text-emerald-300">{t('aa_restore_title')}</h3>
                                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 truncate">
                                    {restoreTarget.student_name || restoreTarget.username} — {restoreTarget.exam_name} ({t('aa_attempt_id')} #{restoreTarget.attempt_id})
                                </p>
                            </div>
                            <button onClick={() => !restoreBusy && setRestoreTarget(null)} className="shrink-0 p-2 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-400 transition-colors">
                                <XCircle size={18} />
                            </button>
                        </div>

                        <div className="p-6 space-y-5 overflow-y-auto">
                            <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                                {t('aa_restore_desc')}
                            </p>

                            {restorePreview && !restorePreview.userExists && (
                                <div className="flex items-start gap-2.5 px-4 py-3 rounded-2xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900/60">
                                    <XCircle size={16} className="text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
                                    <p className="text-xs text-rose-700 dark:text-rose-300 leading-relaxed">
                                        Akun siswa sudah dihapus dari database, sehingga percobaan tidak dapat dibuat ulang. Arsip jawaban tetap bisa diunduh sebagai CSV.
                                    </p>
                                </div>
                            )}

                            {restorePreview && restorePreview.userExists && !restorePreview.attemptExists && (
                                <div className="space-y-3">
                                    <div className="flex items-start gap-2.5 px-4 py-3 rounded-2xl bg-amber-50 dark:bg-amber-950/25 border border-amber-200 dark:border-amber-900/60">
                                        <AlertTriangle size={16} className="text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                                        <p className="text-xs text-amber-800 dark:text-amber-300 leading-relaxed">
                                            {t('aa_recreate_warning')}
                                        </p>
                                    </div>

                                    {restorePreview.otherAttempts?.length > 0 && (
                                        <div className="p-3.5 rounded-2xl bg-indigo-50 dark:bg-indigo-950/30 border border-indigo-200 dark:border-indigo-900/60 space-y-2">
                                            <p className="text-xs font-bold text-indigo-800 dark:text-indigo-300">
                                                Siswa sudah memiliki {restorePreview.otherAttempts.length} percobaan lain di ujian ini:
                                            </p>
                                            <div className="space-y-1.5">
                                                <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-200 cursor-pointer">
                                                    <input
                                                        type="radio"
                                                        name="targetAttempt"
                                                        checked={targetAttemptId === null}
                                                        onChange={() => setTargetAttemptId(null)}
                                                        className="accent-indigo-600"
                                                    />
                                                    <span>Buat percobaan baru (tidak mengubah percobaan yang sudah ada)</span>
                                                </label>
                                                {restorePreview.otherAttempts.map(oa => (
                                                    <label key={oa.id} className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-200 cursor-pointer tabular-nums">
                                                        <input
                                                            type="radio"
                                                            name="targetAttempt"
                                                            checked={targetAttemptId === oa.id}
                                                            onChange={() => setTargetAttemptId(oa.id)}
                                                            className="accent-indigo-600"
                                                        />
                                                        <span>Timpa Attempt #{oa.id} ({oa.status}, skor {oa.score ?? '-'})</span>
                                                    </label>
                                                ))}
                                            </div>
                                        </div>
                                    )}
                                </div>
                            )}

                            {restorePreview && restorePreview.missingQuestionsCount > 0 && (
                                <div className="flex items-start gap-2.5 px-4 py-3 rounded-2xl bg-amber-50 dark:bg-amber-950/25 border border-amber-200 dark:border-amber-900/60">
                                    <AlertTriangle size={16} className="text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                                    <p className="text-xs text-amber-800 dark:text-amber-300 leading-relaxed">
                                        {restorePreview.missingQuestionsCount} soal di arsip sudah dihapus dari ujian saat ini dan akan dilewati saat pemulihan.
                                    </p>
                                </div>
                            )}

                            {restoreLoading ? (
                                <div className="py-8 flex items-center justify-center gap-2 text-sm text-slate-400">
                                    <Loader2 size={16} className="animate-spin" />
                                    {t('aa_loading_detail')}
                                </div>
                            ) : !restorePreview ? (
                                <p className="text-sm text-rose-600 dark:text-rose-400">{t('aa_restore_none')}</p>
                            ) : (
                                <>
                                    {/* Ringkasan */}
                                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 tabular-nums">
                                        <div className="rounded-xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-700 p-3">
                                            <p className="text-[10px] uppercase tracking-wider text-slate-400">{t('aa_restore_status')}</p>
                                            <p className="text-sm font-bold text-slate-800 dark:text-white mt-0.5">{restorePreview.status || 'dihapus'}</p>
                                        </div>
                                        <div className="rounded-xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-700 p-3">
                                            <p className="text-[10px] uppercase tracking-wider text-slate-400">{t('aa_restore_current_score')}</p>
                                            <p className="text-sm font-bold text-slate-800 dark:text-white mt-0.5">{restorePreview.score ?? '-'}</p>
                                        </div>
                                        <div className="rounded-xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-700 p-3">
                                            <p className="text-[10px] uppercase tracking-wider text-slate-400">{t('aa_col_answers')}</p>
                                            <p className="text-sm font-bold text-slate-800 dark:text-white mt-0.5">{restorePreview.archivedCount}</p>
                                        </div>
                                        <div className="rounded-xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-700 p-3">
                                            <p className="text-[10px] uppercase tracking-wider text-slate-400">{t('aa_restore_changed')}</p>
                                            <p className="text-sm font-bold text-amber-600 dark:text-amber-400 mt-0.5">{restorePreview.summary.changed + restorePreview.summary.missing}</p>
                                        </div>
                                    </div>

                                    <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                                        {t('aa_restore_summary')
                                            .replace('{missing}', restorePreview.summary.missing)
                                            .replace('{changed}', restorePreview.summary.changed)
                                            .replace('{removed}', restorePreview.summary.removed)
                                            .replace('{same}', restorePreview.summary.same)}
                                    </p>

                                    {/* Mode pemulihan */}
                                    <div>
                                        <p className="text-xs font-bold text-slate-700 dark:text-slate-300 mb-2 uppercase tracking-wider">{t('aa_restore_mode')}</p>
                                        <div className="space-y-2">
                                            {[
                                                { value: 'rescore', title: t('aa_restore_mode_rescore'), desc: t('aa_restore_mode_rescore_desc') },
                                                { value: 'reopen', title: t('aa_restore_mode_reopen'), desc: t('aa_restore_mode_reopen_desc') },
                                            ].map(mode => (
                                                <label
                                                    key={mode.value}
                                                    className={`flex items-start gap-3 p-3 rounded-xl border cursor-pointer transition-all ${restoreMode === mode.value
                                                        ? 'border-emerald-400 dark:border-emerald-600 bg-emerald-50 dark:bg-emerald-950/30'
                                                        : 'border-slate-200 dark:border-slate-700 hover:bg-slate-100/60 dark:hover:bg-slate-800/40'}`}
                                                >
                                                    <input
                                                        type="radio"
                                                        name="restoreMode"
                                                        value={mode.value}
                                                        checked={restoreMode === mode.value}
                                                        onChange={() => setRestoreMode(mode.value)}
                                                        className="mt-0.5 accent-emerald-600"
                                                    />
                                                    <span>
                                                        <span className="block text-sm font-bold text-slate-800 dark:text-white">{mode.title}</span>
                                                        <span className="block text-xs text-slate-500 dark:text-slate-400 mt-0.5">{mode.desc}</span>
                                                    </span>
                                                </label>
                                            ))}
                                        </div>
                                    </div>

                                    {/* Pratinjau perubahan */}
                                    <div>
                                        <p className="text-xs font-bold text-slate-700 dark:text-slate-300 mb-2 uppercase tracking-wider">{t('aa_restore_preview')}</p>
                                        <div className="max-h-56 overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-700">
                                            <table className="w-full text-xs">
                                                <thead className="bg-slate-50/90 dark:bg-slate-800/80 text-[10px] uppercase tracking-wider font-bold text-slate-600 dark:text-slate-300 sticky top-0">
                                                    <tr>
                                                        <th className="px-3 py-2 text-left font-semibold w-10">#</th>
                                                        <th className="px-3 py-2 text-left font-semibold">{t('aa_restore_before')}</th>
                                                        <th className="px-3 py-2 text-left font-semibold">{t('aa_restore_after')}</th>
                                                        <th className="px-3 py-2 text-left font-semibold w-24">Status</th>
                                                    </tr>
                                                </thead>
                                                <tbody className="divide-y divide-slate-100 dark:divide-slate-800 bg-white dark:bg-slate-900">
                                                    {restorePreview.diff.map(d => (
                                                        <tr key={d.question_id}>
                                                            <td className="px-3 py-2 font-mono text-slate-400 tabular-nums">{d.question_id}</td>
                                                            <td className="px-3 py-2 text-slate-500 dark:text-slate-400 max-w-[180px] truncate">
                                                                {d.current ? answerPreview(d.current, 60) : '—'}
                                                            </td>
                                                            <td className="px-3 py-2 text-slate-800 dark:text-slate-100 font-medium max-w-[180px] truncate">
                                                                {d.archived ? answerPreview(d.archived, 60) : '—'}
                                                            </td>
                                                            <td className="px-3 py-2">
                                                                <span className={`inline-flex items-center text-[10px] font-bold px-2 py-0.5 rounded-lg border ${CHANGE_BADGE[d.change] || CHANGE_BADGE.same}`}>
                                                                    {t(`aa_restore_${d.change}`)}
                                                                </span>
                                                            </td>
                                                        </tr>
                                                    ))}
                                                </tbody>
                                            </table>
                                        </div>
                                    </div>

                                    {/* Riwayat pemulihan */}
                                    <div>
                                        <p className="text-xs font-bold text-slate-700 dark:text-slate-300 mb-2 uppercase tracking-wider flex items-center gap-1.5">
                                            <History size={13} />
                                            {t('aa_restore_history')}
                                        </p>
                                        {restoreHistory.length === 0 ? (
                                            <p className="text-xs text-slate-400">{t('aa_restore_none')}</p>
                                        ) : (
                                            <div className="space-y-1.5">
                                                {restoreHistory.map(h => (
                                                    <div key={h.id} className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-700 text-xs tabular-nums">
                                                        <span className="text-slate-600 dark:text-slate-300">
                                                            #{h.id} • {h.restored_by || '-'} • {h.restore_mode} • {formatDateTime(h.created_at, appTimezone)}
                                                        </span>
                                                        {h.is_undone ? (
                                                            <span className="text-slate-400">{t('aa_restore_undone')}</span>
                                                        ) : (
                                                            <button
                                                                onClick={() => doUndo(restoreTarget.attempt_id)}
                                                                disabled={restoreBusy}
                                                                className="px-2 py-1 rounded-lg bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-900/60 font-bold hover:bg-rose-100 dark:hover:bg-rose-900/40 disabled:opacity-50"
                                                            >
                                                                {t('aa_undo_restore')}
                                                            </button>
                                                        )}
                                                    </div>
                                                ))}
                                            </div>
                                        )}
                                    </div>
                                </>
                            )}
                        </div>

                        <div className="p-4 bg-slate-50/50 dark:bg-slate-900/20 border-t border-slate-100 dark:border-slate-800 flex gap-3">
                            <button
                                onClick={() => setRestoreTarget(null)}
                                disabled={restoreBusy}
                                className="flex-1 px-4 py-3 rounded-2xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 text-sm font-bold hover:bg-slate-100 dark:hover:bg-slate-800 transition-all active:scale-[0.98] disabled:opacity-50"
                            >
                                {t('users_btn_cancel')}
                            </button>
                            <button
                                onClick={doRestore}
                                disabled={restoreBusy || restoreLoading || !restorePreview || restorePreview.archivedCount === 0 || !restorePreview.userExists}
                                className="flex-1 px-4 py-3 rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-bold transition-all active:scale-[0.98] shadow-sm shadow-emerald-300/50 dark:shadow-emerald-950/50 flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
                            >
                                {restoreBusy ? <Loader2 size={16} className="animate-spin" /> : <RotateCcw size={16} />}
                                {restoreBusy ? t('aa_restoring') : t('aa_restore_confirm')}
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* Modal purge */}
            {purgeOpen && (
                <div className="fixed inset-0 z-[100] flex items-center justify-center p-4">
                    <div className="absolute inset-0 bg-slate-900/60 backdrop-blur-sm" onClick={() => !purgeLoading && setPurgeOpen(false)} />
                    <div className="relative bg-white dark:bg-slate-900 w-full max-w-md rounded-3xl shadow-2xl border border-slate-200 dark:border-slate-800 ring-1 ring-slate-200/70 dark:ring-slate-800/70 overflow-hidden">
                        <div aria-hidden className="h-1 w-full bg-gradient-to-r from-rose-500 to-pink-500" />
                        <div className="p-8 text-center">
                            <div className="mx-auto grid place-items-center h-16 w-16 rounded-2xl bg-rose-100 dark:bg-rose-950/60 text-rose-600 dark:text-rose-400 mb-6">
                                <Trash2 size={30} />
                            </div>
                            <h3 className="text-xl font-bold text-rose-700 dark:text-rose-300 mb-2">{t('aa_purge_title')}</h3>
                            <p className="text-sm text-slate-500 dark:text-slate-400 leading-relaxed px-2">
                                {t('aa_purge_desc')}
                            </p>

                            <div className="mt-5 rounded-2xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-700 p-4">
                                {purgePreview === null ? (
                                    <p className="text-sm text-slate-400 flex items-center justify-center gap-2">
                                        <Loader2 size={14} className="animate-spin" />
                                        {t('aa_purge_checking')}
                                    </p>
                                ) : purgePreview.error ? (
                                    <p className="text-sm text-rose-600 dark:text-rose-400">{purgePreview.error}</p>
                                ) : (
                                    <p className="text-sm text-slate-700 dark:text-slate-300 tabular-nums">
                                        <span className="text-xl font-black text-rose-600 dark:text-rose-400">{purgePreview.wouldDelete}</span>
                                        {' data akan dihapus '}
                                        <span className="text-xs text-slate-400">({purgePreview.retentionDays} hari)</span>
                                    </p>
                                )}
                            </div>

                            <div className="flex gap-3 mt-6">
                                <button
                                    onClick={() => setPurgeOpen(false)}
                                    disabled={purgeLoading}
                                    className="flex-1 px-4 py-3 rounded-2xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 text-sm font-bold hover:bg-slate-100 dark:hover:bg-slate-800 transition-all active:scale-[0.98] disabled:opacity-50"
                                >
                                    {t('users_btn_cancel')}
                                </button>
                                <button
                                    onClick={confirmPurge}
                                    disabled={purgeLoading || !purgePreview || purgePreview.error || purgePreview.wouldDelete === 0}
                                    className="flex-1 px-4 py-3 rounded-2xl bg-rose-600 hover:bg-rose-700 text-white text-sm font-bold transition-all active:scale-[0.98] shadow-sm shadow-rose-300/50 dark:shadow-rose-950/50 flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
                                >
                                    {purgeLoading ? <Loader2 size={16} className="animate-spin" /> : <Trash2 size={16} />}
                                    {purgeLoading ? t('aa_purging') : t('aa_purge_confirm')}
                                </button>
                            </div>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}
