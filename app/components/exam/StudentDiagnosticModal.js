'use client';

import { useEffect, useState } from 'react';
import {
    X, Printer, Trophy, Users, BookOpen, AlertTriangle,
    CheckCircle2, XCircle, TrendingUp,
} from 'lucide-react';

function stripHtml(value) {
    return String(value ?? '')
        .replace(/<br\s*\/?>/gi, ' ')
        .replace(/<[^>]+>/g, ' ')
        .replace(/&nbsp;/gi, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function formatNumber(value, digits = 2) {
    const num = Number(value);
    if (!Number.isFinite(num)) return '—';
    return Number.isInteger(num) ? String(num) : num.toFixed(digits);
}

function Kpi({ label, value, subtext, icon: Icon, tone = 'indigo' }) {
    const tones = {
        indigo: 'from-indigo-500 to-purple-500 text-indigo-700 dark:text-indigo-300 bg-indigo-50 dark:bg-indigo-950/40',
        emerald: 'from-emerald-500 to-teal-500 text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/40',
        amber: 'from-amber-500 to-orange-500 text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40',
        rose: 'from-rose-500 to-pink-500 text-rose-700 dark:text-rose-300 bg-rose-50 dark:bg-rose-950/40',
        sky: 'from-sky-500 to-blue-500 text-sky-700 dark:text-sky-300 bg-sky-50 dark:bg-sky-950/40',
    };
    const toneClass = tones[tone] || tones.indigo;
    return (
        <div className="relative overflow-hidden rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 shadow-sm">
            <div className={`absolute top-0 left-0 right-0 h-1 bg-gradient-to-r ${toneClass.split(' ').slice(0, 2).join(' ')}`} />
            <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                    <div className="text-[10px] font-extrabold uppercase tracking-wider text-slate-400">{label}</div>
                    <div className="mt-1 text-xl font-extrabold tabular-nums text-slate-900 dark:text-white">{value}</div>
                    {subtext && <div className="mt-0.5 text-[10px] font-semibold text-slate-400">{subtext}</div>}
                </div>
                <span className={`grid h-9 w-9 shrink-0 place-items-center rounded-xl ${toneClass.split(' ').slice(2).join(' ')}`}>
                    <Icon size={17} />
                </span>
            </div>
        </div>
    );
}

export default function StudentDiagnosticModal({ attemptId, studentName, className, examName, onClose }) {
    const [data, setData] = useState(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState(null);

    useEffect(() => {
        if (!attemptId) return;
        let active = true;
        async function load() {
            try {
                setLoading(true);
                setError(null);
                const res = await fetch(`/api/exams/analysis?attempt_id=${attemptId}`);
                const payload = await res.json().catch(() => ({}));
                if (!res.ok) throw new Error(payload.message || 'Gagal memuat diagnostik siswa');
                if (active) setData(payload);
            } catch (err) {
                if (active) setError(err.message);
            } finally {
                if (active) setLoading(false);
            }
        }
        load();
        return () => { active = false; };
    }, [attemptId]);

    useEffect(() => {
        const onKeyDown = (event) => {
            if (event.key === 'Escape') onClose?.();
        };
        document.addEventListener('keydown', onKeyDown);
        return () => document.removeEventListener('keydown', onKeyDown);
    }, [onClose]);

    const diagnostic = data?.diagnostic;
    const comparison = diagnostic?.classComparison;
    const mastery = diagnostic?.mastery || [];
    const weakQuestions = diagnostic?.weakQuestions || [];
    const recommendations = diagnostic?.recommendations || [];

    return (
        <div className="fixed inset-0 z-[140] flex items-center justify-center bg-slate-950/60 backdrop-blur-sm p-3 sm:p-6" onClick={onClose}>
            <style jsx global>{`
                @media print {
                    body * { visibility: hidden !important; }
                    #student-diagnostic-report, #student-diagnostic-report * { visibility: visible !important; }
                    #student-diagnostic-report {
                        position: absolute !important;
                        inset: 0 !important;
                        width: 100% !important;
                        max-height: none !important;
                        overflow: visible !important;
                        box-shadow: none !important;
                        border: none !important;
                        border-radius: 0 !important;
                    }
                    .diagnostic-no-print { display: none !important; }
                }
            `}</style>

            <div
                id="student-diagnostic-report"
                role="dialog"
                aria-modal="true"
                aria-label={`Kartu evaluasi diagnostik ${studentName || ''}`}
                onClick={(event) => event.stopPropagation()}
                className="relative flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 shadow-2xl"
            >
                <div className="absolute top-0 left-0 right-0 h-1 bg-gradient-to-r from-indigo-500 via-purple-500 to-emerald-500" />

                <div className="flex items-start justify-between gap-3 border-b border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-slate-900/90 px-5 py-4 backdrop-blur">
                    <div className="min-w-0">
                        <div className="text-[10px] font-extrabold uppercase tracking-widest text-indigo-600 dark:text-indigo-400">Kartu Evaluasi Diagnostik</div>
                        <h2 className="mt-1 truncate text-lg font-extrabold text-slate-900 dark:text-white">{studentName || 'Siswa'}</h2>
                        <p className="mt-0.5 truncate text-xs text-slate-500 dark:text-slate-400">{className || 'Tanpa kelas'} · {examName || 'Ujian'}</p>
                    </div>
                    <div className="diagnostic-no-print flex shrink-0 items-center gap-1.5">
                        <button
                            type="button"
                            onClick={() => window.print()}
                            className="inline-flex items-center gap-1.5 rounded-xl border border-indigo-200 dark:border-indigo-900/60 bg-indigo-50 dark:bg-indigo-950/40 px-3 py-2 text-[11px] font-extrabold text-indigo-700 dark:text-indigo-300 hover:bg-indigo-100 dark:hover:bg-indigo-950/60"
                        >
                            <Printer size={14} /> Cetak / PDF
                        </button>
                        <button
                            type="button"
                            onClick={onClose}
                            aria-label="Tutup diagnostik"
                            className="grid h-9 w-9 place-items-center rounded-xl text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-700 dark:hover:text-slate-200"
                        >
                            <X size={18} />
                        </button>
                    </div>
                </div>

                <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
                    {loading ? (
                        <div className="flex flex-col items-center justify-center py-20 gap-3">
                            <div className="h-8 w-8 animate-spin rounded-full border-[3px] border-indigo-200 dark:border-indigo-900 border-t-indigo-600" />
                            <p className="text-xs font-semibold text-slate-500 dark:text-slate-400">Menyusun diagnostik siswa...</p>
                        </div>
                    ) : error ? (
                        <div className="rounded-2xl border border-rose-200 dark:border-rose-900/60 bg-rose-50/60 dark:bg-rose-950/30 p-6 text-center">
                            <AlertTriangle className="mx-auto mb-2 text-rose-500" size={24} />
                            <p className="text-sm font-bold text-rose-700 dark:text-rose-300">{error}</p>
                        </div>
                    ) : (
                        <>
                            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                                <Kpi label="Nilai Siswa" value={formatNumber(comparison?.studentScore)} subtext={`KKM ${formatNumber(comparison?.kkm, 0)}`} icon={Trophy} tone={comparison?.passed ? 'emerald' : 'rose'} />
                                <Kpi label="Rata-rata Kelas" value={formatNumber(comparison?.classAverage)} subtext={`${comparison?.participantCount || 0} peserta selesai`} icon={Users} tone="sky" />
                                <Kpi label="Peringkat" value={comparison?.rank ? `${comparison.rank}/${comparison.participantCount}` : '—'} subtext={`Persentil ${formatNumber(comparison?.percentile, 1)}%`} icon={TrendingUp} tone="indigo" />
                                <Kpi label="Status" value={comparison?.passed ? 'Lulus' : 'Belum Lulus'} subtext={`Tertinggi ${formatNumber(comparison?.classHighest)}`} icon={comparison?.passed ? CheckCircle2 : XCircle} tone={comparison?.passed ? 'emerald' : 'amber'} />
                            </div>

                            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                                <section className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-sm">
                                    <h3 className="mb-1 text-sm font-extrabold text-slate-900 dark:text-white">Penguasaan per Tipe Soal</h3>
                                    <p className="mb-3 text-[11px] text-slate-400">Persentase poin diperoleh dibandingkan poin maksimal tiap tipe.</p>
                                    <div className="space-y-3">
                                        {mastery.map(item => (
                                            <div key={item.type}>
                                                <div className="mb-1 flex items-center justify-between gap-2 text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                                                    <span>{item.label}</span>
                                                    <span className="tabular-nums text-slate-500 dark:text-slate-400">{formatNumber(item.earnedPoints)}/{formatNumber(item.maxPoints)} · {formatNumber(item.percentage, 1)}%</span>
                                                </div>
                                                <div className="h-2 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                                                    <div
                                                        className={`h-full rounded-full ${item.percentage >= 75 ? 'bg-emerald-500' : item.percentage >= 50 ? 'bg-amber-500' : 'bg-rose-500'}`}
                                                        style={{ width: `${Math.max(0, Math.min(100, item.percentage))}%` }}
                                                    />
                                                </div>
                                            </div>
                                        ))}
                                    </div>
                                </section>

                                <section className="rounded-2xl border border-indigo-200/70 dark:border-indigo-900/60 bg-indigo-50/50 dark:bg-indigo-950/20 p-4 shadow-sm">
                                    <h3 className="mb-2 flex items-center gap-1.5 text-sm font-extrabold text-indigo-800 dark:text-indigo-200">
                                        <BookOpen size={16} /> Rekomendasi Belajar Otomatis
                                    </h3>
                                    <ul className="space-y-2">
                                        {recommendations.map((item, index) => (
                                            <li key={index} className="flex gap-2 text-[11px] leading-relaxed text-slate-600 dark:text-slate-300">
                                                <span className="mt-0.5 grid h-4 w-4 shrink-0 place-items-center rounded-full bg-indigo-600 text-[9px] font-extrabold text-white">{index + 1}</span>
                                                <span>{item}</span>
                                            </li>
                                        ))}
                                    </ul>
                                </section>
                            </div>

                            <section className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-sm">
                                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                                    <div>
                                        <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">Butir Soal yang Perlu Dipelajari Ulang</h3>
                                        <p className="text-[11px] text-slate-400">{weakQuestions.length} soal salah/parsial</p>
                                    </div>
                                    <span className="rounded-lg border border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/40 px-2 py-1 text-[10px] font-bold text-amber-700 dark:text-amber-300">
                                        Fokus perbaikan
                                    </span>
                                </div>
                                {weakQuestions.length === 0 ? (
                                    <div className="rounded-xl border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/60 dark:bg-emerald-950/30 p-4 text-center text-xs font-semibold text-emerald-700 dark:text-emerald-300">
                                        Semua butir soal memperoleh poin penuh. Pertahankan!
                                    </div>
                                ) : (
                                    <div className="space-y-2">
                                        {weakQuestions.map(item => (
                                            <div key={item.questionId} className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-800/30 p-3">
                                                <div className="flex items-start justify-between gap-3">
                                                    <div className="min-w-0">
                                                        <div className="flex flex-wrap items-center gap-1.5 mb-1">
                                                            <span className="grid h-6 w-6 place-items-center rounded-lg bg-rose-100 dark:bg-rose-950/50 text-[10px] font-extrabold text-rose-700 dark:text-rose-300">{item.number}</span>
                                                            <span className="rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">{item.typeLabel}</span>
                                                            {!item.answered && <span className="rounded-md bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 text-[9px] font-bold text-slate-500 dark:text-slate-400">Kosong</span>}
                                                        </div>
                                                        <p className="line-clamp-2 text-[11px] font-semibold text-slate-700 dark:text-slate-200">{stripHtml(item.questionText)}</p>
                                                    </div>
                                                    <span className="shrink-0 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 px-2 py-1 text-[10px] font-extrabold tabular-nums text-slate-600 dark:text-slate-300">
                                                        {formatNumber(item.scoreEarned)} / {formatNumber(item.points)}
                                                    </span>
                                                </div>
                                                {(item.studentAnswer || item.correctAnswer) && (
                                                    <div className="mt-2 grid grid-cols-1 sm:grid-cols-2 gap-2 text-[10px]">
                                                        <div className="rounded-lg border border-rose-200/70 dark:border-rose-900/50 bg-white/70 dark:bg-slate-900/50 px-2 py-1.5">
                                                            <span className="font-extrabold uppercase tracking-wider text-rose-500">Jawaban siswa</span>
                                                            <p className="mt-0.5 line-clamp-2 text-slate-600 dark:text-slate-300">{item.studentAnswer ? stripHtml(item.studentAnswer) : 'Tidak dijawab'}</p>
                                                        </div>
                                                        <div className="rounded-lg border border-emerald-200/70 dark:border-emerald-900/50 bg-white/70 dark:bg-slate-900/50 px-2 py-1.5">
                                                            <span className="font-extrabold uppercase tracking-wider text-emerald-500">Kunci</span>
                                                            <p className="mt-0.5 line-clamp-2 text-slate-600 dark:text-slate-300">{item.correctAnswer ? stripHtml(item.correctAnswer) : '—'}</p>
                                                        </div>
                                                    </div>
                                                )}
                                            </div>
                                        ))}
                                    </div>
                                )}
                            </section>
                        </>
                    )}
                </div>
            </div>
        </div>
    );
}
