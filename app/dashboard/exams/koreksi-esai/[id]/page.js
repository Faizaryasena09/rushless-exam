'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import { toast } from 'sonner';
import {
    ArrowLeft,
    CheckCircle2,
    CircleDashed,
    FileCheck2,
    FileText,
    PenLine,
    Save,
    Search,
    Users,
} from 'lucide-react';

const inputClass = 'w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm text-slate-800 dark:text-slate-100 outline-none transition-colors focus:border-indigo-400 focus:ring-2 focus:ring-indigo-500/10';

const answerKeyOf = (answer) => `${answer.attemptId}:${answer.questionId}`;

const scoreToInput = (value) => (value === null || value === undefined ? '' : String(value));

const buildDrafts = (answers) => {
    const drafts = {};
    answers.forEach(answer => {
        drafts[answerKeyOf(answer)] = {
            score: scoreToInput(answer.manualScore),
            note: answer.gradingNote || '',
        };
    });
    return drafts;
};

const isDirty = (answer, draft) => {
    const originalScore = scoreToInput(answer.manualScore);
    const originalNote = answer.gradingNote || '';
    return (draft?.score ?? '') !== originalScore || (draft?.note ?? '') !== originalNote;
};

const hasVisibleContent = (html) => {
    if (!html) return false;
    if (/<img[\s>]/i.test(html)) return true;
    return html
        .replace(/<[^>]*>/g, ' ')
        .replace(/&nbsp;/gi, ' ')
        .replace(/\s+/g, ' ')
        .trim().length > 0;
};

const formatNumber = (value) => {
    const num = Number(value);
    if (!Number.isFinite(num)) return '0';
    return Number.isInteger(num) ? String(num) : num.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
};

const parseScoreInput = (scoreInput, maxPoints) => {
    const raw = String(scoreInput ?? '').trim();
    if (raw === '') return { score: null };
    const numeric = Number(raw);
    if (!Number.isFinite(numeric) || numeric < 0 || numeric > maxPoints) {
        return { error: `Nilai harus antara 0 dan ${formatNumber(maxPoints)}` };
    }
    return { score: Math.round(numeric * 100) / 100 };
};

function StatCard({ label, value, hint, tone = 'slate', icon }) {
    const tones = {
        amber: 'border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/30 text-amber-700 dark:text-amber-300',
        indigo: 'border-indigo-200 dark:border-indigo-900/60 bg-indigo-50 dark:bg-indigo-950/30 text-indigo-700 dark:text-indigo-300',
        emerald: 'border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300',
        slate: 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300',
    };
    return (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 ring-1 ring-slate-200/70 dark:ring-slate-800/70">
            <div className="flex items-center justify-between gap-3">
                <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">{label}</p>
                <span className={`grid h-9 w-9 place-items-center rounded-xl border ${tones[tone]}`}>
                    {icon}
                </span>
            </div>
            <p className="mt-2 text-2xl font-black tabular-nums text-slate-900 dark:text-white">{value}</p>
            {hint && <p className="mt-1 text-xs font-medium text-slate-500 dark:text-slate-400">{hint}</p>}
        </div>
    );
}

function AnswerCard({ answer, draft, saving, onChange, onSave, onQuick }) {
    const dirty = isDirty(answer, draft);
    const graded = answer.manualScore !== null && answer.manualScore !== undefined;
    const scoreValue = draft?.score ?? '';
    const numericScore = scoreValue === '' ? null : Number(scoreValue);
    const invalid = numericScore !== null && (!Number.isFinite(numericScore) || numericScore < 0 || numericScore > answer.points);

    return (
        <article className={`rounded-2xl border bg-white dark:bg-slate-900 overflow-hidden ring-1 ${graded
            ? 'border-emerald-200 dark:border-emerald-900/60 ring-emerald-200/60 dark:ring-emerald-900/30'
            : 'border-amber-200 dark:border-amber-900/60 ring-amber-200/60 dark:ring-amber-900/30'}`}>
            <div className="flex items-start gap-3 p-4 border-b border-slate-100 dark:border-slate-800">
                <span className={`grid h-10 w-10 shrink-0 place-items-center rounded-xl text-sm font-black ${graded
                    ? 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300'
                    : 'bg-amber-100 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300'}`}>
                    {(answer.studentName || '?').slice(0, 1).toUpperCase()}
                </span>
                <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-extrabold text-slate-900 dark:text-white">{answer.studentName}</p>
                    <p className="mt-0.5 text-[11px] font-medium text-slate-500 dark:text-slate-400">
                        {answer.username} · {answer.className}
                    </p>
                </div>
                <span className={`shrink-0 inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[10px] font-extrabold ${graded
                    ? 'border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300'
                    : 'border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300'}`}>
                    {graded ? <CheckCircle2 size={11} /> : <CircleDashed size={11} />}
                    {graded ? 'Sudah Dinilai' : 'Belum Dinilai'}
                </span>
            </div>

            <div className="p-4 space-y-3">
                <div>
                    <p className="mb-1.5 text-[10px] font-black uppercase tracking-widest text-slate-400">Jawaban Siswa</p>
                    <div className="max-h-72 overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/40 p-3">
                        {hasVisibleContent(answer.answerHtml) ? (
                            <div
                                className="prose prose-sm dark:prose-invert max-w-none text-xs sm:text-sm text-slate-700 dark:text-slate-200 leading-relaxed custom-content-wrapper break-words"
                                dangerouslySetInnerHTML={{ __html: answer.answerHtml }}
                            />
                        ) : (
                            <p className="text-xs italic font-medium text-slate-400">Tidak ada jawaban.</p>
                        )}
                    </div>
                </div>

                <div className="grid gap-2 sm:grid-cols-[9rem_1fr]">
                    <label className="block">
                        <span className="mb-1 block text-[10px] font-black uppercase tracking-widest text-slate-400">Nilai</span>
                        <div className={`flex items-center gap-2 rounded-xl border px-3 py-2 ${invalid
                            ? 'border-rose-300 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/20'
                            : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900'}`}>
                            <input
                                type="number"
                                min="0"
                                max={answer.points}
                                step="0.5"
                                value={scoreValue}
                                onChange={(event) => onChange({ score: event.target.value })}
                                className="w-full bg-transparent text-sm font-extrabold tabular-nums text-slate-900 dark:text-white outline-none"
                                placeholder="0"
                            />
                            <span className="shrink-0 text-[11px] font-bold text-slate-400">/ {formatNumber(answer.points)}</span>
                        </div>
                    </label>
                    <div>
                        <span className="mb-1 block text-[10px] font-black uppercase tracking-widest text-slate-400">Catatan Guru <span className="normal-case font-medium tracking-normal">(opsional)</span></span>
                        <input
                            type="text"
                            value={draft?.note || ''}
                            onChange={(event) => onChange({ note: event.target.value })}
                            placeholder="Catatan singkat untuk jawaban ini..."
                            className={inputClass}
                        />
                    </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                    <button
                        type="button"
                        onClick={() => onQuick(answer, 0)}
                        disabled={saving}
                        className="rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 text-[11px] font-extrabold text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
                    >
                        Nilai 0
                    </button>
                    <button
                        type="button"
                        onClick={() => onQuick(answer, answer.points)}
                        disabled={saving}
                        className="rounded-lg border border-indigo-200 dark:border-indigo-900/60 bg-indigo-50 dark:bg-indigo-950/30 px-2.5 py-1.5 text-[11px] font-extrabold text-indigo-700 dark:text-indigo-300 hover:bg-indigo-100 dark:hover:bg-indigo-950/50 disabled:opacity-50"
                    >
                        Nilai Penuh
                    </button>
                    {graded && (
                        <button
                            type="button"
                            onClick={() => onQuick(answer, null)}
                            disabled={saving}
                            className="rounded-lg border border-rose-200 dark:border-rose-900/60 px-2.5 py-1.5 text-[11px] font-extrabold text-rose-600 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/30 disabled:opacity-50"
                        >
                            Batalkan Nilai
                        </button>
                    )}
                    <button
                        type="button"
                        onClick={() => onSave(answer)}
                        disabled={saving || !dirty || invalid}
                        className="ml-auto inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-2 text-[11px] font-extrabold text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-40"
                    >
                        <Save size={12} />
                        {saving ? 'Menyimpan...' : 'Simpan Nilai'}
                    </button>
                </div>
                {answer.gradedAt && graded && (
                    <p className="text-[10px] font-semibold text-slate-400">
                        Sudah dikoreksi oleh guru.
                    </p>
                )}
            </div>
        </article>
    );
}

export default function EssayGradingPage() {
    const params = useParams();
    const router = useRouter();
    const examId = params?.id;

    const [data, setData] = useState(null);
    const [drafts, setDrafts] = useState({});
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [statusFilter, setStatusFilter] = useState('ungraded');
    const [questionFilter, setQuestionFilter] = useState('all');
    const [search, setSearch] = useState('');
    const [savingKey, setSavingKey] = useState('');
    const [savingAll, setSavingAll] = useState(false);

    const loadData = useCallback(async () => {
        if (!examId) return;
        setLoading(true);
        setError('');
        try {
            const res = await fetch(`/api/exams/essay-grading?exam_id=${examId}`, { cache: 'no-store' });
            const payload = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(payload.message || 'Gagal memuat data koreksi esai');
            setData(payload);
            setDrafts(buildDrafts(payload.answers || []));
        } catch (err) {
            setError(err.message || 'Gagal memuat data koreksi esai');
        } finally {
            setLoading(false);
        }
    }, [examId]);

    useEffect(() => {
        loadData();
    }, [loadData]);

    const answers = useMemo(() => data?.answers || [], [data?.answers]);
    const questions = useMemo(() => data?.questions || [], [data?.questions]);

    const stats = useMemo(() => {
        const total = answers.length;
        const graded = answers.filter(answer => answer.manualScore !== null && answer.manualScore !== undefined).length;
        return {
            total,
            graded,
            ungraded: Math.max(0, total - graded),
            questionCount: questions.length,
        };
    }, [answers, questions.length]);

    useEffect(() => {
        if (!data) return;
        if (statusFilter === 'ungraded' && stats.total > 0 && stats.ungraded === 0) {
            setStatusFilter('all');
        }
    }, [data, statusFilter, stats.total, stats.ungraded]);

    const questionStats = useMemo(() => {
        const map = new Map();
        questions.forEach(question => {
            const questionAnswers = answers.filter(answer => answer.questionId === question.id);
            const graded = questionAnswers.filter(answer => answer.manualScore !== null && answer.manualScore !== undefined).length;
            map.set(String(question.id), {
                total: questionAnswers.length,
                graded,
                ungraded: Math.max(0, questionAnswers.length - graded),
            });
        });
        return map;
    }, [answers, questions]);

    const filteredAnswers = useMemo(() => {
        const term = search.trim().toLowerCase();
        return answers.filter(answer => {
            const graded = answer.manualScore !== null && answer.manualScore !== undefined;
            if (statusFilter === 'ungraded' && graded) return false;
            if (statusFilter === 'graded' && !graded) return false;
            if (questionFilter !== 'all' && String(answer.questionId) !== questionFilter) return false;
            if (term) {
                const haystack = `${answer.studentName || ''} ${answer.username || ''} ${answer.className || ''}`.toLowerCase();
                if (!haystack.includes(term)) return false;
            }
            return true;
        });
    }, [answers, statusFilter, questionFilter, search]);

    const groupedAnswers = useMemo(() => {
        const map = new Map();
        questions.forEach(question => {
            map.set(String(question.id), { ...question, answers: [] });
        });
        filteredAnswers.forEach(answer => {
            const group = map.get(String(answer.questionId));
            if (group) group.answers.push(answer);
        });
        return [...map.values()].filter(group => group.answers.length > 0);
    }, [filteredAnswers, questions]);

    const dirtyAnswers = useMemo(
        () => answers.filter(answer => isDirty(answer, drafts[answerKeyOf(answer)])),
        [answers, drafts]
    );

    const updateDraft = useCallback((answer, patch) => {
        const key = answerKeyOf(answer);
        setDrafts(prev => ({
            ...prev,
            [key]: {
                score: prev[key]?.score ?? scoreToInput(answer.manualScore),
                note: prev[key]?.note ?? (answer.gradingNote || ''),
                ...patch,
            },
        }));
    }, []);

    const applySavedUpdates = useCallback((updates) => {
        const updateMap = new Map(updates.map(update => [`${update.attemptId}:${update.questionId}`, update]));
        setData(prev => {
            if (!prev) return prev;
            return {
                ...prev,
                answers: prev.answers.map(answer => {
                    const update = updateMap.get(answerKeyOf(answer));
                    if (!update) return answer;
                    const clearing = update.score === null || update.score === undefined || update.score === '';
                    return {
                        ...answer,
                        manualScore: clearing ? null : Number(update.score),
                        graded: !clearing,
                        gradingNote: clearing ? '' : (update.note || ''),
                        gradedAt: clearing ? null : new Date().toISOString(),
                    };
                }),
            };
        });
    }, []);

    const saveBatch = useCallback(async (items, { silent = false } = {}) => {
        if (!items.length) return;
        const updates = items.map(({ answer, score, note }) => ({
            attemptId: answer.attemptId,
            questionId: answer.questionId,
            score,
            note: note || '',
        }));

        const res = await fetch('/api/exams/essay-grading', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ examId, updates }),
        });
        const payload = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(payload.message || 'Gagal menyimpan nilai esai');

        applySavedUpdates(updates);
        if (!silent) toast.success(payload.message || 'Nilai esai disimpan');
        return payload;
    }, [applySavedUpdates, examId]);

    const handleSaveOne = useCallback(async (answer) => {
        const draft = drafts[answerKeyOf(answer)] || { score: '', note: '' };
        const parsed = parseScoreInput(draft.score, answer.points);
        if (parsed.error) {
            toast.error(parsed.error);
            return;
        }
        if (parsed.score === null && (answer.manualScore === null || answer.manualScore === undefined)) {
            toast.error('Isi nilai terlebih dahulu sebelum menyimpan.');
            return;
        }
        const key = answerKeyOf(answer);
        setSavingKey(key);
        try {
            await saveBatch([{ answer, score: parsed.score, note: draft.note }]);
            setDrafts(prev => ({
                ...prev,
                [key]: {
                    score: scoreToInput(parsed.score),
                    note: parsed.score === null ? '' : (draft.note || ''),
                },
            }));
        } catch (err) {
            toast.error(err.message || 'Gagal menyimpan nilai esai');
        } finally {
            setSavingKey('');
        }
    }, [drafts, saveBatch]);

    const handleQuickScore = useCallback(async (answer, score) => {
        const key = answerKeyOf(answer);
        const note = drafts[key]?.note || '';
        setSavingKey(key);
        try {
            await saveBatch([{ answer, score, note }], { silent: true });
            setDrafts(prev => ({
                ...prev,
                [key]: { score: scoreToInput(score), note: score === null ? '' : note },
            }));
            toast.success(score === null ? 'Nilai manual dibatalkan' : 'Nilai esai disimpan');
        } catch (err) {
            toast.error(err.message || 'Gagal menyimpan nilai esai');
        } finally {
            setSavingKey('');
        }
    }, [drafts, saveBatch]);

    const handleSaveAll = useCallback(async () => {
        if (!dirtyAnswers.length) return;
        const prepared = [];
        for (const answer of dirtyAnswers) {
            const draft = drafts[answerKeyOf(answer)] || { score: '', note: '' };
            const parsed = parseScoreInput(draft.score, answer.points);
            if (parsed.error) {
                toast.error(`${answer.studentName}: ${parsed.error}`);
                return;
            }
            if (parsed.score === null && (answer.manualScore === null || answer.manualScore === undefined)) {
                toast.error(`${answer.studentName}: isi nilai terlebih dahulu.`);
                return;
            }
            prepared.push({ answer, score: parsed.score, note: draft.note });
        }

        setSavingAll(true);
        try {
            await saveBatch(prepared);
            setDrafts(prev => {
                const next = { ...prev };
                prepared.forEach(({ answer, score, note }) => {
                    next[answerKeyOf(answer)] = {
                        score: scoreToInput(score),
                        note: score === null ? '' : (note || ''),
                    };
                });
                return next;
            });
        } catch (err) {
            toast.error(err.message || 'Gagal menyimpan nilai esai');
        } finally {
            setSavingAll(false);
        }
    }, [dirtyAnswers, drafts, saveBatch]);

    if (loading) {
        return (
            <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex items-center justify-center p-6">
                <div className="flex items-center gap-3 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-4 py-3 shadow-sm">
                    <span className="h-4 w-4 rounded-full border-2 border-slate-300 border-t-indigo-600 animate-spin" />
                    <span className="text-sm font-semibold text-slate-600 dark:text-slate-300">Memuat data koreksi esai...</span>
                </div>
            </div>
        );
    }

    if (error) {
        return (
            <div className="min-h-screen bg-slate-50 dark:bg-slate-950 p-4 sm:p-6">
                <div className="mx-auto max-w-xl rounded-2xl border border-rose-200 dark:border-rose-900/60 bg-white dark:bg-slate-900 p-6 text-center">
                    <p className="text-sm font-extrabold text-rose-600 dark:text-rose-300">{error}</p>
                    <div className="mt-4 flex items-center justify-center gap-2">
                        <button type="button" onClick={loadData} className="rounded-xl bg-indigo-600 px-4 py-2 text-xs font-extrabold text-white hover:bg-indigo-700">
                            Coba Lagi
                        </button>
                        <button type="button" onClick={() => router.back()} className="rounded-xl border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-extrabold text-slate-600 dark:text-slate-300">
                            Kembali
                        </button>
                    </div>
                </div>
            </div>
        );
    }

    const exam = data?.exam;
    const examName = exam?.exam_name || 'Ujian';
    const examTotalAnswers = stats.total;

    return (
        <div className="min-h-screen bg-slate-50 dark:bg-slate-950 pb-16">
            <div className="mx-auto max-w-7xl px-4 sm:px-6 py-5 space-y-5">
                <div className="flex items-center justify-between gap-3">
                    <Link
                        href={`/dashboard/exams/manage/${examId}`}
                        className="inline-flex items-center gap-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-extrabold text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
                    >
                        <ArrowLeft size={14} /> Kembali ke Pengaturan Ujian
                    </Link>
                    <Link
                        href={`/dashboard/exams/results/${examId}`}
                        className="inline-flex items-center gap-2 rounded-xl border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/30 px-3 py-2 text-xs font-extrabold text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-950/50"
                    >
                        <FileCheck2 size={14} /> Lihat Hasil Ujian
                    </Link>
                </div>

                <div className="relative overflow-hidden rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 ring-1 ring-slate-200/70 dark:ring-slate-800/70 p-5">
                    <div aria-hidden="true" className="absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-amber-500 via-orange-500 to-indigo-500" />
                    <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
                        <div className="flex items-start gap-3">
                            <span className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-amber-100 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300">
                                <PenLine size={20} />
                            </span>
                            <div>
                                <p className="text-[10px] font-black uppercase tracking-widest text-amber-600 dark:text-amber-400">Koreksi Manual</p>
                                <h1 className="mt-0.5 text-xl font-black text-slate-900 dark:text-white">Koreksi Esai</h1>
                                <p className="mt-1 max-w-2xl text-xs font-medium text-slate-500 dark:text-slate-400">
                                    {examName} · Nilai jawaban esai siswa secara manual. Perubahan langsung tersinkron ke Hasil Ujian.
                                </p>
                            </div>
                        </div>
                        <span className={`inline-flex shrink-0 items-center gap-1.5 rounded-xl border px-3 py-1.5 text-[11px] font-extrabold ${stats.ungraded > 0
                            ? 'border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300'
                            : 'border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300'}`}>
                            {stats.ungraded > 0 ? <CircleDashed size={12} /> : <CheckCircle2 size={12} />}
                            {stats.questionCount === 0
                                ? 'Tidak ada soal esai'
                                : stats.total === 0
                                    ? 'Belum ada jawaban'
                                    : stats.ungraded > 0
                                        ? `${stats.ungraded} belum dinilai`
                                        : 'Semua selesai'}
                        </span>
                    </div>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <StatCard
                        label="Total Jawaban Esai"
                        value={examTotalAnswers}
                        hint={`${stats.questionCount} butir soal esai`}
                        tone="slate"
                        icon={<FileText size={16} />}
                    />
                    <StatCard
                        label="Belum Dinilai"
                        value={stats.ungraded}
                        hint="Menunggu koreksi guru"
                        tone="amber"
                        icon={<CircleDashed size={16} />}
                    />
                    <StatCard
                        label="Sudah Dinilai"
                        value={stats.graded}
                        hint="Nilai manual tersimpan"
                        tone="emerald"
                        icon={<CheckCircle2 size={16} />}
                    />
                </div>

                {stats.questionCount === 0 ? (
                    <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 text-center">
                        <span className="mx-auto grid h-12 w-12 place-items-center rounded-2xl bg-slate-100 dark:bg-slate-800 text-slate-400">
                            <FileText size={22} />
                        </span>
                        <p className="mt-3 text-sm font-extrabold text-slate-800 dark:text-slate-100">Ujian ini tidak memiliki soal esai</p>
                        <p className="mt-1 text-xs font-medium text-slate-500 dark:text-slate-400">Tambahkan soal bertipe esai di Kelola Soal jika ingin menggunakan koreksi manual.</p>
                        <Link href={`/dashboard/exams/questions/${examId}`} className="mt-4 inline-flex rounded-xl bg-indigo-600 px-4 py-2 text-xs font-extrabold text-white hover:bg-indigo-700">
                            Buka Kelola Soal
                        </Link>
                    </div>
                ) : (
                    <>
                        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 ring-1 ring-slate-200/70 dark:ring-slate-800/70 space-y-3">
                            <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
                                <div className="relative flex-1">
                                    <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                                    <input
                                        type="search"
                                        value={search}
                                        onChange={(event) => setSearch(event.target.value)}
                                        placeholder="Cari nama siswa, NIS, atau kelas..."
                                        className={`${inputClass} pl-9`}
                                    />
                                </div>
                                <select
                                    value={questionFilter}
                                    onChange={(event) => setQuestionFilter(event.target.value)}
                                    className={`${inputClass} lg:w-56`}
                                >
                                    <option value="all">Semua butir esai</option>
                                    {questions.map(question => (
                                        <option key={question.id} value={String(question.id)}>
                                            Soal No. {question.number} · maks {formatNumber(question.points)}
                                        </option>
                                    ))}
                                </select>
                                <button
                                    type="button"
                                    onClick={handleSaveAll}
                                    disabled={savingAll || dirtyAnswers.length === 0}
                                    className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2.5 text-xs font-extrabold text-white hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-40"
                                >
                                    <Save size={14} />
                                    {savingAll ? 'Menyimpan...' : `Simpan Semua${dirtyAnswers.length ? ` (${dirtyAnswers.length})` : ''}`}
                                </button>
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5">
                                {[
                                    { id: 'all', label: 'Semua', count: stats.total },
                                    { id: 'ungraded', label: 'Belum Dinilai', count: stats.ungraded },
                                    { id: 'graded', label: 'Sudah Dinilai', count: stats.graded },
                                ].map(filter => (
                                    <button
                                        key={filter.id}
                                        type="button"
                                        onClick={() => setStatusFilter(filter.id)}
                                        className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-[11px] font-extrabold transition-colors ${statusFilter === filter.id
                                            ? 'border-indigo-300 dark:border-indigo-800 bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300'
                                            : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-500 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-slate-800'}`}
                                    >
                                        {filter.label}
                                        <span className="rounded-md bg-white/70 dark:bg-slate-900/70 px-1.5 py-0.5 text-[10px] tabular-nums">{filter.count}</span>
                                    </button>
                                ))}
                                <span className="ml-auto inline-flex items-center gap-1 text-[10px] font-bold text-slate-400">
                                    <Users size={12} /> {filteredAnswers.length} jawaban ditampilkan
                                </span>
                            </div>
                        </div>

                        {groupedAnswers.length === 0 ? (
                            <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 text-center">
                                <p className="text-sm font-extrabold text-slate-700 dark:text-slate-200">
                                    {stats.total === 0 ? 'Belum ada jawaban esai dari siswa' : 'Tidak ada jawaban yang cocok'}
                                </p>
                                <p className="mt-1 text-xs font-medium text-slate-500 dark:text-slate-400">
                                    {stats.total === 0
                                        ? 'Jawaban akan muncul di sini setelah siswa menyelesaikan ujian.'
                                        : 'Coba ubah filter status, butir soal, atau kata pencarian.'}
                                </p>
                            </div>
                        ) : groupedAnswers.map(group => {
                            const groupStat = questionStats.get(String(group.id)) || { total: 0, graded: 0, ungraded: 0 };
                            return (
                                <section
                                    key={group.id}
                                    id={`question-${group.id}`}
                                    className="scroll-mt-20 overflow-hidden rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 ring-1 ring-slate-200/70 dark:ring-slate-800/70"
                                >
                                    <div className="p-4 border-b border-slate-200 dark:border-slate-800 bg-amber-50/60 dark:bg-amber-950/20">
                                        <div className="flex flex-wrap items-center gap-2">
                                            <span className="grid h-8 w-8 place-items-center rounded-xl bg-amber-100 dark:bg-amber-950/60 text-xs font-black text-amber-700 dark:text-amber-300 tabular-nums">
                                                {group.number}
                                            </span>
                                            <span className="text-sm font-extrabold text-slate-900 dark:text-white">Soal Esai No. {group.number}</span>
                                            <span className="rounded-lg border border-amber-200 dark:border-amber-900/60 bg-white/70 dark:bg-slate-900/60 px-2 py-0.5 text-[10px] font-extrabold text-amber-700 dark:text-amber-300">
                                                Maks {formatNumber(group.points)} poin
                                            </span>
                                            <span className={`ml-auto inline-flex items-center gap-1 rounded-lg border px-2 py-0.5 text-[10px] font-extrabold ${groupStat.ungraded > 0
                                                ? 'border-amber-200 dark:border-amber-900/60 bg-white/70 dark:bg-slate-900/60 text-amber-700 dark:text-amber-300'
                                                : 'border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300'}`}>
                                                {groupStat.ungraded > 0
                                                    ? `${groupStat.ungraded} belum dinilai`
                                                    : `${groupStat.graded} sudah dinilai`}
                                            </span>
                                        </div>

                                        <div className="mt-3 grid gap-3 lg:grid-cols-[1.4fr_1fr]">
                                            <div>
                                                <p className="mb-1 text-[10px] font-black uppercase tracking-widest text-slate-400">Teks Soal</p>
                                                <div className="prose prose-sm dark:prose-invert max-w-none text-xs sm:text-sm font-medium text-slate-700 dark:text-slate-200 leading-relaxed custom-content-wrapper">
                                                    {hasVisibleContent(group.questionText) ? (
                                                        <div dangerouslySetInnerHTML={{ __html: group.questionText }} />
                                                    ) : (
                                                        <p className="italic text-slate-400">Teks soal tidak tersedia.</p>
                                                    )}
                                                </div>
                                            </div>
                                            <div>
                                                <p className="mb-1 text-[10px] font-black uppercase tracking-widest text-slate-400">Kunci / Rubrik Jawaban</p>
                                                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white/80 dark:bg-slate-900/70 p-3">
                                                    {hasVisibleContent(group.answerKey) ? (
                                                        <div
                                                            className="prose prose-sm dark:prose-invert max-w-none text-xs text-slate-700 dark:text-slate-200 leading-relaxed custom-content-wrapper"
                                                            dangerouslySetInnerHTML={{ __html: group.answerKey }}
                                                        />
                                                    ) : (
                                                        <p className="text-xs italic font-medium text-slate-400">Belum ada kunci/rubrik untuk soal ini.</p>
                                                    )}
                                                </div>
                                            </div>
                                        </div>
                                    </div>

                                    <div className="grid gap-3 p-4 xl:grid-cols-2">
                                        {group.answers.map(answer => {
                                            const key = answerKeyOf(answer);
                                            return (
                                                <AnswerCard
                                                    key={key}
                                                    answer={answer}
                                                    draft={drafts[key] || { score: scoreToInput(answer.manualScore), note: answer.gradingNote || '' }}
                                                    saving={savingKey === key || savingAll}
                                                    onChange={(patch) => updateDraft(answer, patch)}
                                                    onSave={handleSaveOne}
                                                    onQuick={handleQuickScore}
                                                />
                                            );
                                        })}
                                    </div>
                                </section>
                            );
                        })}
                    </>
                )}
            </div>
        </div>
    );
}
