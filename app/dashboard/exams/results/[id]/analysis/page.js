'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import * as XLSX from 'xlsx';
import {
    ArrowLeft, BarChart3, Download, Search, Users, Trophy,
    TrendingDown, Target, AlertTriangle, CheckCircle2,
    Layers, GitCompareArrows, FileText, Table2, ListChecks,
} from 'lucide-react';

const TYPE_LABEL = {
    multiple_choice: 'Pilihan Ganda',
    multiple_choice_complex: 'PG Kompleks',
    true_false: 'Benar / Salah',
    true_false_matrix: 'Tabel Pernyataan',
    matching: 'Menjodohkan',
    essay: 'Esai',
};

const TYPE_ICON = {
    multiple_choice: ListChecks,
    multiple_choice_complex: Layers,
    true_false: CheckCircle2,
    true_false_matrix: Table2,
    matching: GitCompareArrows,
    essay: FileText,
};

const DIFFICULTY_TONE = {
    hard: 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-900/60',
    medium: 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-900/60',
    easy: 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-900/60',
};

const DISCRIMINATION_TONE = {
    veryGood: 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-900/60',
    good: 'bg-sky-50 dark:bg-sky-950/40 text-sky-700 dark:text-sky-300 border-sky-200 dark:border-sky-900/60',
    fair: 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-900/60',
    poor: 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-900/60',
    small: 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700',
};

const TAG_TONE = {
    'Baik': 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-900/60',
    'Perlu Revisi': 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-900/60',
    'Kunci Ambigu': 'bg-orange-50 dark:bg-orange-950/40 text-orange-700 dark:text-orange-300 border-orange-200 dark:border-orange-900/60',
    'Pengecoh Lemah': 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-900/60',
    'Sampel Kecil': 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700',
};

function formatNumber(value, digits = 2) {
    const num = Number(value);
    if (!Number.isFinite(num)) return '—';
    return Number.isInteger(num) ? String(num) : num.toFixed(digits);
}

function stripHtml(value) {
    return String(value ?? '')
        .replace(/<br\s*\/?>/gi, ' ')
        .replace(/<[^>]+>/g, ' ')
        .replace(/&nbsp;/gi, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function KpiCard({ label, value, subtext, icon: Icon, tone = 'purple' }) {
    const tones = {
        purple: 'from-purple-500 to-indigo-500',
        emerald: 'from-emerald-500 to-teal-500',
        amber: 'from-amber-500 to-orange-500',
        rose: 'from-rose-500 to-red-500',
        sky: 'from-sky-500 to-blue-500',
    };
    return (
        <div className="relative overflow-hidden rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 ring-1 ring-slate-900/5 dark:ring-slate-100/5 shadow-sm hover:-translate-y-0.5 hover:shadow-lg hover:shadow-slate-200/60 dark:hover:shadow-slate-950/50 transition-all duration-200">
            <div className={`absolute top-0 left-0 right-0 h-1 bg-gradient-to-r ${tones[tone] || tones.purple}`} />
            <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                    <div className="text-[10px] font-extrabold uppercase tracking-wider text-slate-400">{label}</div>
                    <div className="text-2xl font-extrabold mt-1 tabular-nums text-slate-900 dark:text-white">{value}</div>
                    {subtext && <div className="text-[11px] text-slate-400 mt-0.5">{subtext}</div>}
                </div>
                <div className="grid place-items-center w-10 h-10 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-300 shrink-0">
                    <Icon size={18} />
                </div>
            </div>
        </div>
    );
}

function DistributionChart({ distribution = [] }) {
    const maxCount = Math.max(1, ...distribution.map(item => Number(item.count) || 0));
    return (
        <div className="flex items-end gap-3 h-44 px-1">
            {distribution.map(item => {
                const height = Math.max(6, Math.round(((Number(item.count) || 0) / maxCount) * 100));
                return (
                    <div key={item.key} className="flex-1 min-w-0 flex flex-col items-center gap-1.5">
                        <span className="text-[10px] font-bold text-slate-500 dark:text-slate-400 tabular-nums">{item.count}</span>
                        <div className="w-full h-28 flex items-end rounded-t-lg bg-slate-100/70 dark:bg-slate-800/60 overflow-hidden">
                            <div
                                className="w-full rounded-t-lg bg-gradient-to-t from-purple-600 to-indigo-400 transition-all duration-500"
                                style={{ height: `${height}%` }}
                                title={`${item.label}: ${item.count} peserta (${item.percentage}%)`}
                            />
                        </div>
                        <span className="text-[10px] font-semibold text-slate-500 dark:text-slate-400 tabular-nums">{item.label}</span>
                    </div>
                );
            })}
        </div>
    );
}

function BarRow({ label, text, value, max = 100, tone = 'slate', meta }) {
    const width = Math.max(0, Math.min(100, (Number(value) / (max || 1)) * 100));
    const tones = {
        emerald: 'bg-emerald-500',
        rose: 'bg-rose-500',
        amber: 'bg-amber-500',
        sky: 'bg-sky-500',
        slate: 'bg-slate-400',
    };
    return (
        <div className="space-y-1">
            <div className="flex items-center justify-between gap-3 text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                <span className="inline-flex items-center gap-1.5 min-w-0">
                    <span className="shrink-0 w-5 h-5 rounded-md bg-slate-100 dark:bg-slate-800 grid place-items-center text-[9px] font-extrabold text-slate-500 dark:text-slate-300">
                        {label}
                    </span>
                    <span className="truncate">{text}</span>
                </span>
                <span className="shrink-0 tabular-nums text-slate-500 dark:text-slate-400">{meta}</span>
            </div>
            <div className="h-2 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                <div className={`h-full rounded-full ${tones[tone] || tones.slate}`} style={{ width: `${width}%` }} />
            </div>
        </div>
    );
}

function StatPill({ label, value, tone = 'slate' }) {
    const tones = {
        emerald: 'text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-900/60',
        amber: 'text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-900/60',
        rose: 'text-rose-700 dark:text-rose-300 bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-900/60',
        slate: 'text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 border-slate-200 dark:border-slate-700',
    };
    return (
        <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-[11px] font-bold tabular-nums ${tones[tone] || tones.slate}`}>
            <span className="font-medium opacity-70">{label}</span>
            {value}
        </span>
    );
}

function QuestionCard({ question }) {
    const TypeIcon = TYPE_ICON[question.type] || ListChecks;
    const detail = question.detail || {};
    const distractor = question.distractor || {};

    return (
        <article className="relative overflow-hidden rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm hover:shadow-md transition-shadow">
            <div className="absolute top-0 left-0 right-0 h-0.5 bg-gradient-to-r from-purple-500 via-indigo-500 to-sky-500" />
            <div className="p-4 sm:p-5 space-y-4">
                <div className="flex items-start gap-3">
                    <div className="shrink-0 w-9 h-9 rounded-xl bg-purple-100 dark:bg-purple-950/60 text-purple-700 dark:text-purple-300 grid place-items-center text-sm font-extrabold tabular-nums">
                        {question.number}
                    </div>
                    <div className="flex-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5 mb-1.5">
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700 text-[10px] font-extrabold uppercase tracking-wider">
                                <TypeIcon size={11} />
                                {TYPE_LABEL[question.type] || question.type}
                            </span>
                            <span className={`px-2 py-0.5 rounded-md border text-[10px] font-extrabold ${DIFFICULTY_TONE[question.difficulty] || DIFFICULTY_TONE.medium}`}>
                                {question.difficultyLabel} · P {formatNumber(question.p, 2)}
                            </span>
                            <span className={`px-2 py-0.5 rounded-md border text-[10px] font-extrabold ${DISCRIMINATION_TONE[question.discrimination] || DISCRIMINATION_TONE.small}`}>
                                Daya Beda {question.discriminationValue === null ? '—' : formatNumber(question.discriminationValue, 2)} · {question.discriminationLabel}
                            </span>
                            <span className="px-2 py-0.5 rounded-md bg-sky-50 dark:bg-sky-950/40 text-sky-700 dark:text-sky-300 border border-sky-200 dark:border-sky-900/60 text-[10px] font-bold tabular-nums">
                                Rata-rata {question.points > 0 ? formatNumber(question.p * question.points, 2) : 0} / {formatNumber(question.points, 2)} poin
                            </span>
                        </div>
                        <div
                            className="prose prose-sm dark:prose-invert max-w-none text-xs sm:text-sm text-slate-800 dark:text-slate-100 custom-content-wrapper break-words"
                            dangerouslySetInnerHTML={{ __html: question.questionText }}
                        />
                    </div>
                </div>

                {detail.kind === 'choice' && distractor.options?.length > 0 && (
                    <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-800/30 p-3.5 space-y-2.5">
                        <div className="flex items-center justify-between text-[10px] font-extrabold uppercase tracking-wider text-slate-400">
                            <span>Distribusi Pilihan</span>
                            <span>Atas / Bawah</span>
                        </div>
                        {distractor.options.map(option => (
                            <BarRow
                                key={option.key}
                                label={option.key}
                                text={stripHtml(option.text) || '(kosong)'}
                                value={option.percentage}
                                max={100}
                                tone={option.isKey ? 'emerald' : option.ambiguous ? 'rose' : option.weak ? 'amber' : 'slate'}
                                meta={`${option.count} · ${formatNumber(option.percentage, 1)}% (${formatNumber(option.upperPercentage, 0)}/${formatNumber(option.lowerPercentage, 0)})`}
                            />
                        ))}
                    </div>
                )}

                {detail.kind === 'complex' && (
                    <div className="space-y-3">
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                            <StatPill label="Penuh" value={`${formatNumber(detail.complex.fullPercentage, 1)}%`} tone="emerald" />
                            <StatPill label="Parsial" value={`${formatNumber(detail.complex.partialPercentage, 1)}%`} tone="amber" />
                            <StatPill label="Nol" value={`${formatNumber(detail.complex.zeroPercentage, 1)}%`} tone="rose" />
                            <StatPill label="Kosong" value={`${formatNumber(detail.complex.unansweredPercentage, 1)}%`} tone="slate" />
                        </div>
                        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-800/30 p-3.5 space-y-2.5">
                            <div className="text-[10px] font-extrabold uppercase tracking-wider text-slate-400">Frekuensi Opsi Dipilih</div>
                            {detail.complex.optionFrequency.map(option => (
                                <BarRow
                                    key={option.key}
                                    label={option.key}
                                    text={stripHtml(option.text) || '(kosong)'}
                                    value={option.percentage}
                                    tone={option.isKey ? 'emerald' : 'slate'}
                                    meta={`${option.count} · ${formatNumber(option.percentage, 1)}%`}
                                />
                            ))}
                        </div>
                    </div>
                )}

                {detail.kind === 'matrix' && (
                    <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-800/30 p-3.5 space-y-3">
                        <div className="text-[10px] font-extrabold uppercase tracking-wider text-slate-400">Ketepatan Per Baris Pernyataan</div>
                        {detail.matrixRows.map(row => (
                            <div key={row.id} className="space-y-1.5">
                                <div className="flex items-start justify-between gap-3 text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                                    <span className="min-w-0">
                                        <span className="font-extrabold text-slate-500 dark:text-slate-400">{String.fromCharCode(65 + row.index)}. </span>
                                        <span dangerouslySetInnerHTML={{ __html: row.text }} />
                                    </span>
                                    <span className="shrink-0 tabular-nums text-slate-500 dark:text-slate-400">
                                        Kunci: <strong className="text-emerald-600 dark:text-emerald-400">{row.correctLabel}</strong> · {formatNumber(row.accuracy, 1)}%
                                    </span>
                                </div>
                                <div className="flex flex-wrap gap-1.5">
                                    {row.distribution.map(cell => (
                                        <span key={cell.key} className={`px-1.5 py-0.5 rounded-md border text-[10px] font-bold tabular-nums ${cell.isKey ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-900/60' : cell.weak ? 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-900/60' : 'bg-white dark:bg-slate-900 text-slate-500 dark:text-slate-400 border-slate-200 dark:border-slate-700'}`}>
                                            {cell.label}: {cell.count} ({formatNumber(cell.percentage, 0)}%)
                                        </span>
                                    ))}
                                </div>
                            </div>
                        ))}
                    </div>
                )}

                {detail.kind === 'matching' && (
                    <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-800/30 p-3.5 space-y-3">
                        <div className="text-[10px] font-extrabold uppercase tracking-wider text-slate-400">Ketepatan Per Pasangan</div>
                        {detail.pairStats.map((pair, index) => (
                            <div key={pair.id} className="space-y-1.5">
                                <div className="flex items-start justify-between gap-3 text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                                    <span className="min-w-0">
                                        <span className="font-extrabold text-slate-500 dark:text-slate-400">{index + 1}. </span>
                                        <span dangerouslySetInnerHTML={{ __html: pair.p }} />
                                    </span>
                                    <span className="shrink-0 tabular-nums text-emerald-600 dark:text-emerald-400">{formatNumber(pair.accuracy, 1)}% benar</span>
                                </div>
                                <div className="flex flex-wrap gap-1.5">
                                    {pair.distribution.slice(0, 4).map((choice, idx) => (
                                        <span key={`${pair.id}-${idx}`} className={`px-1.5 py-0.5 rounded-md border text-[10px] font-bold ${choice.isKey ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-900/60' : 'bg-white dark:bg-slate-900 text-slate-500 dark:text-slate-400 border-slate-200 dark:border-slate-700'}`}>
                                            {stripHtml(choice.value) || '(kosong)'}: {choice.count}
                                        </span>
                                    ))}
                                </div>
                            </div>
                        ))}
                    </div>
                )}

                {detail.kind === 'essay' && (
                    <div className="space-y-3">
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                            <StatPill label="Penuh" value={`${formatNumber(detail.essay.fullPercentage, 1)}%`} tone="emerald" />
                            <StatPill label="Parsial" value={`${formatNumber(detail.essay.partialPercentage, 1)}%`} tone="amber" />
                            <StatPill label="Nol" value={`${formatNumber(detail.essay.zeroPercentage, 1)}%`} tone="rose" />
                            <StatPill label="Belum Dinilai" value={`${formatNumber(detail.essay.ungradedPercentage, 1)}%`} tone="slate" />
                        </div>
                        {detail.essay.keywordStats.length > 0 && (
                            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-800/30 p-3.5 space-y-2.5">
                                <div className="text-[10px] font-extrabold uppercase tracking-wider text-slate-400">Kata Kunci Paling Sering Muncul / Terlewat</div>
                                {detail.essay.keywordStats.map(keyword => (
                                    <BarRow
                                        key={keyword.keyword}
                                        label="KW"
                                        text={keyword.keyword}
                                        value={keyword.matchRate}
                                        tone={keyword.matchRate >= 60 ? 'emerald' : keyword.matchRate >= 30 ? 'amber' : 'rose'}
                                        meta={`${keyword.matched} muncul · ${keyword.missed} terlewat`}
                                    />
                                ))}
                            </div>
                        )}
                    </div>
                )}

                <div className="rounded-xl border border-purple-200/70 dark:border-purple-900/60 bg-purple-50/50 dark:bg-purple-950/20 p-3.5">
                    <div className="flex flex-wrap items-center gap-1.5 mb-1.5">
                        <span className="text-[10px] font-extrabold uppercase tracking-wider text-purple-600 dark:text-purple-400">Rekomendasi Evaluasi</span>
                        {question.recommendationTags.map(tag => (
                            <span key={tag} className={`px-2 py-0.5 rounded-md border text-[10px] font-bold ${TAG_TONE[tag] || TAG_TONE['Sampel Kecil']}`}>{tag}</span>
                        ))}
                    </div>
                    <p className="text-[11px] leading-relaxed text-slate-600 dark:text-slate-300">{question.recommendation}</p>
                </div>
            </div>
        </article>
    );
}

function summarizeDistribution(question) {
    const detail = question.detail || {};
    if (detail.kind === 'choice') {
        return (question.distractor?.options || [])
            .map(option => `${option.key}${option.isKey ? '*' : ''}: ${formatNumber(option.percentage, 1)}%`)
            .join(' | ');
    }
    if (detail.kind === 'complex') {
        return `Penuh ${formatNumber(detail.complex.fullPercentage, 1)}% | Parsial ${formatNumber(detail.complex.partialPercentage, 1)}% | Nol ${formatNumber(detail.complex.zeroPercentage, 1)}%`;
    }
    if (detail.kind === 'matrix') {
        return detail.matrixRows
            .map((row, index) => `${String.fromCharCode(65 + index)}: ${formatNumber(row.accuracy, 1)}%`)
            .join(' | ');
    }
    if (detail.kind === 'matching') {
        return detail.pairStats
            .map((pair, index) => `${index + 1}: ${formatNumber(pair.accuracy, 1)}%`)
            .join(' | ');
    }
    if (detail.kind === 'essay') {
        return `Penuh ${formatNumber(detail.essay.fullPercentage, 1)}% | Parsial ${formatNumber(detail.essay.partialPercentage, 1)}% | Belum dinilai ${formatNumber(detail.essay.ungradedPercentage, 1)}%`;
    }
    return '';
}

export default function ItemAnalysisPage() {
    const params = useParams();
    const examId = params?.id;
    const [data, setData] = useState(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState(null);
    const [search, setSearch] = useState('');
    const [typeFilter, setTypeFilter] = useState('all');
    const [difficultyFilter, setDifficultyFilter] = useState('all');
    const [statusFilter, setStatusFilter] = useState('all');
    const [sortBy, setSortBy] = useState('number');

    useEffect(() => {
        if (!examId) return;
        let active = true;
        async function load() {
            try {
                setLoading(true);
                setError(null);
                const res = await fetch(`/api/exams/analysis?exam_id=${examId}`);
                const payload = await res.json().catch(() => ({}));
                if (!res.ok) throw new Error(payload.message || 'Gagal memuat analisis butir soal');
                if (active) setData(payload);
            } catch (err) {
                if (active) setError(err.message);
            } finally {
                if (active) setLoading(false);
            }
        }
        load();
        return () => { active = false; };
    }, [examId]);

    const filtered = useMemo(() => {
        if (!data?.questions) return [];
        const keyword = search.trim().toLowerCase();
        const list = data.questions.filter(question => {
            const matchSearch = !keyword || stripHtml(question.questionText).toLowerCase().includes(keyword);
            const matchType = typeFilter === 'all' || question.type === typeFilter;
            const matchDifficulty = difficultyFilter === 'all' || question.difficulty === difficultyFilter;
            const matchStatus = statusFilter === 'all'
                || question.recommendationTags.includes(statusFilter)
                || question.recommendationStatus === statusFilter;
            return matchSearch && matchType && matchDifficulty && matchStatus;
        });

        return list.sort((a, b) => {
            if (sortBy === 'hardest') return a.p - b.p;
            if (sortBy === 'lowestD') {
                const da = a.discriminationValue === null ? Number.POSITIVE_INFINITY : a.discriminationValue;
                const db = b.discriminationValue === null ? Number.POSITIVE_INFINITY : b.discriminationValue;
                return da - db;
            }
            return a.number - b.number;
        });
    }, [data, search, typeFilter, difficultyFilter, statusFilter, sortBy]);

    const handleExport = () => {
        if (!data) return;
        const rows = data.questions.map(question => ({
            No: question.number,
            Tipe: TYPE_LABEL[question.type] || question.type,
            'Teks Soal': stripHtml(question.questionText),
            Kunci: question.type === 'true_false_matrix'
                ? (question.detail?.matrixRows || []).map((row, index) => `${String.fromCharCode(65 + index)}=${row.correctLabel}`).join(', ')
                : question.type === 'matching'
                    ? (question.detail?.pairStats || []).map((pair, index) => `${index + 1}=${stripHtml(pair.correctResponse)}`).join(', ')
                    : question.correctOption,
            Poin: question.points,
            P: question.p,
            Kesukaran: question.difficultyLabel,
            D: question.discriminationValue === null ? '—' : question.discriminationValue,
            'Daya Beda': question.discriminationLabel,
            'Rata-rata Poin': Math.round(question.p * question.points * 100) / 100,
            'Distribusi Opsi': summarizeDistribution(question),
            Rekomendasi: question.recommendationTags.join(', '),
            Catatan: question.recommendation,
        }));
        const worksheet = XLSX.utils.json_to_sheet(rows);
        const workbook = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(workbook, worksheet, 'Analisis Butir Soal');
        XLSX.writeFile(workbook, `Analisis_Soal_${data.exam?.name || examId}.xlsx`.replace(/[\\/:*?"<>|]/g, '_'));
    };

    if (loading) {
        return (
            <div className="flex flex-col items-center justify-center py-24 gap-3">
                <div className="w-9 h-9 border-[3px] border-purple-200 dark:border-purple-900 border-t-purple-600 rounded-full animate-spin" />
                <p className="text-sm font-semibold text-slate-500 dark:text-slate-400">Menyusun analisis butir soal...</p>
            </div>
        );
    }

    if (error) {
        return (
            <div className="relative overflow-hidden rounded-2xl border border-rose-200 dark:border-rose-900/60 bg-rose-50/50 dark:bg-rose-950/30 p-8 text-center my-8">
                <div className="grid place-items-center w-12 h-12 rounded-2xl bg-rose-100 dark:bg-rose-950/60 text-rose-600 dark:text-rose-400 mx-auto mb-3">
                    <AlertTriangle size={24} />
                </div>
                <h3 className="text-base font-extrabold text-rose-900 dark:text-rose-200">Gagal memuat analisis</h3>
                <p className="text-xs text-rose-700 dark:text-rose-300 max-w-sm mx-auto mt-1">{error}</p>
                <Link href={`/dashboard/exams/results/${examId}`} className="mt-4 inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-xl bg-rose-600 text-white hover:bg-rose-700 transition-colors">
                    <ArrowLeft size={14} /> Kembali ke Hasil
                </Link>
            </div>
        );
    }

    const stats = data?.stats || {};
    const quality = stats.quality || {};

    return (
        <div className="space-y-5">
            <div className="relative overflow-hidden rounded-2xl border border-purple-200/80 dark:border-purple-900/40 bg-gradient-to-r from-purple-500/10 via-indigo-500/5 to-transparent p-5 sm:p-6 backdrop-blur-sm shadow-sm ring-1 ring-purple-500/10">
                <div className="absolute top-0 left-0 right-0 h-1 bg-gradient-to-r from-purple-500 via-indigo-500 to-sky-500" />
                <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 relative z-10">
                    <div className="min-w-0">
                        <Link href={`/dashboard/exams/results/${examId}`} className="inline-flex items-center gap-1.5 text-xs font-semibold text-purple-700 dark:text-purple-300 hover:text-purple-900 dark:hover:text-purple-100 transition-colors mb-2 px-2.5 py-1 rounded-lg bg-purple-100/70 dark:bg-purple-950/50 border border-purple-200/60 dark:border-purple-900/50">
                            <ArrowLeft size={14} /> Kembali ke Hasil Ujian
                        </Link>
                        <h1 className="text-xl sm:text-2xl font-extrabold text-slate-900 dark:text-white break-words tracking-tight">Analisis Butir Soal & Psikometri</h1>
                        <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-400 mt-1">{data?.exam?.name || 'Ujian'} · {stats.participantCount || 0} attempt selesai · {stats.questionCount || 0} soal</p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                        <button onClick={handleExport} className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-xl bg-purple-600 dark:bg-purple-500 text-white hover:bg-purple-700 dark:hover:bg-purple-600 transition-all shadow-md shadow-purple-500/20">
                            <Download size={14} /> Ekspor Laporan .xlsx
                        </button>
                    </div>
                </div>
            </div>

            <div className="grid grid-cols-2 lg:grid-cols-6 gap-3">
                <KpiCard label="Peserta Selesai" value={stats.participantCount || 0} subtext={`${stats.studentCount || 0} siswa unik`} icon={Users} tone="purple" />
                <KpiCard label="Rata-rata" value={formatNumber(stats.average)} subtext="Skala 0–100" icon={BarChart3} tone="sky" />
                <KpiCard label="Tertinggi" value={formatNumber(stats.highest)} subtext="Nilai tertinggi" icon={Trophy} tone="emerald" />
                <KpiCard label="Terendah" value={formatNumber(stats.lowest)} subtext="Nilai terendah" icon={TrendingDown} tone="rose" />
                <KpiCard label="Std. Deviasi" value={formatNumber(stats.standardDeviation)} subtext={`Median ${formatNumber(stats.median)}`} icon={Target} tone="amber" />
                <KpiCard label="Perlu Revisi" value={stats.revisionCount || 0} subtext={`${quality.baik || 0} soal baik`} icon={AlertTriangle} tone="rose" />
            </div>

            <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
                <div className="xl:col-span-2 relative overflow-hidden rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-sm ring-1 ring-slate-900/5 dark:ring-slate-100/5">
                    <div className="flex items-center justify-between gap-3 mb-3">
                        <div>
                            <h2 className="text-sm font-extrabold text-slate-900 dark:text-white">Distribusi Nilai Kelas</h2>
                            <p className="text-[11px] text-slate-400">Histogram peserta selesai (skala 0–100)</p>
                        </div>
                        <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400">{stats.sampleSmall ? 'Sampel Kecil' : `27% grup = ${stats.sampleGroupSize}`}</span>
                    </div>
                    <DistributionChart distribution={stats.distribution || []} />
                </div>

                <div className="relative overflow-hidden rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-sm ring-1 ring-slate-900/5 dark:ring-slate-100/5">
                    <h2 className="text-sm font-extrabold text-slate-900 dark:text-white mb-1">Rekap Kualitas Soal</h2>
                    <p className="text-[11px] text-slate-400 mb-3">Berdasarkan P, D, dan efektivitas pengecoh.</p>
                    <div className="space-y-2">
                        <StatPill label="Baik" value={quality.baik || 0} tone="emerald" />
                        <StatPill label="Perlu Revisi" value={quality.perluRevisi || 0} tone="rose" />
                        <StatPill label="Kunci Ambigu" value={quality.kunciAmbigu || 0} tone="amber" />
                        <StatPill label="Pengecoh Lemah" value={quality.pengecohLemah || 0} tone="amber" />
                        <StatPill label="Sampel Kecil" value={quality.sampelKecil || 0} tone="slate" />
                    </div>
                </div>
            </div>

            <div className="relative overflow-hidden rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 shadow-sm ring-1 ring-slate-900/5 dark:ring-slate-100/5 flex flex-col lg:flex-row gap-2.5">
                <div className="relative flex-1 min-w-0">
                    <Search size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
                    <input
                        type="text"
                        value={search}
                        onChange={(e) => setSearch(e.target.value)}
                        placeholder="Cari teks soal..."
                        className="w-full pl-9 pr-3.5 py-2 text-xs sm:text-sm rounded-xl border border-slate-200 dark:border-slate-700/80 bg-slate-50/50 dark:bg-slate-800/50 text-slate-800 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-purple-400 dark:focus:border-purple-500 focus:ring-2 focus:ring-purple-500/10 transition-all"
                    />
                </div>
                <select value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)} className="px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200">
                    <option value="all">Semua Tipe</option>
                    {Object.entries(TYPE_LABEL).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
                <select value={difficultyFilter} onChange={(e) => setDifficultyFilter(e.target.value)} className="px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200">
                    <option value="all">Semua Kesukaran</option>
                    <option value="hard">Sukar</option>
                    <option value="medium">Sedang</option>
                    <option value="easy">Mudah</option>
                </select>
                <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className="px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200">
                    <option value="all">Semua Rekomendasi</option>
                    <option value="Perlu Revisi">Perlu Revisi</option>
                    <option value="Kunci Ambigu">Kunci Ambigu</option>
                    <option value="Pengecoh Lemah">Pengecoh Lemah</option>
                    <option value="Baik">Baik</option>
                    <option value="Sampel Kecil">Sampel Kecil</option>
                </select>
                <select value={sortBy} onChange={(e) => setSortBy(e.target.value)} className="px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200">
                    <option value="number">Nomor Soal</option>
                    <option value="hardest">Paling Sukar</option>
                    <option value="lowestD">Daya Beda Terendah</option>
                </select>
            </div>

            <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 px-1 text-xs text-slate-500 dark:text-slate-400">
                <span className="font-semibold text-slate-700 dark:text-slate-300">Menampilkan {filtered.length} dari {data?.questions?.length || 0} soal</span>
                <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-sm bg-emerald-500" /> kunci / benar</span>
                <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-sm bg-amber-500" /> pengecoh lemah</span>
                <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-sm bg-rose-500" /> indikasi kunci ambigu</span>
            </div>

            <div className="space-y-4">
                {filtered.length === 0 ? (
                    <div className="rounded-2xl border border-dashed border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-900 p-12 text-center">
                        <div className="grid place-items-center w-12 h-12 rounded-2xl bg-purple-50 dark:bg-purple-950/40 text-purple-600 dark:text-purple-400 mx-auto mb-3">
                            <Search size={22} />
                        </div>
                        <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">Tidak ada soal yang cocok</h3>
                        <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">Ubah kata kunci atau filter yang aktif.</p>
                    </div>
                ) : (
                    filtered.map(question => <QuestionCard key={question.id} question={question} />)
                )}
            </div>
        </div>
    );
}
