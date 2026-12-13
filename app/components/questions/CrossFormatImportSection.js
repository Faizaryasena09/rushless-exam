'use client';

import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { AlertTriangle, CheckCircle2, ChevronDown, Download, FileUp, Loader2, Upload } from 'lucide-react';
import { INTEROP_FORMAT_LIST, getInteropFormat } from '@/app/lib/question-interop/formats';

function typeSummary(types) {
    if (!types || typeof types !== 'object') return '';
    return Object.entries(types)
        .map(([type, count]) => `${count} ${type.replace(/_/g, ' ')}`)
        .join(' · ');
}

export default function CrossFormatImportSection({
    endpoint,
    bodyExtra = {},
    onSuccess,
    collapsible = true,
    description = 'Aiken, Moodle GIFT, Moodle XML, Blackboard/ExamView, dan CSV Universal.',
}) {
    const [expanded, setExpanded] = useState(!collapsible);
    const [format, setFormat] = useState('aiken');
    const [file, setFile] = useState(null);
    const [importing, setImporting] = useState(false);
    const [result, setResult] = useState(null);
    const inputRef = useRef(null);
    const formatMeta = getInteropFormat(format) || INTEROP_FORMAT_LIST[0];
    const isOpen = !collapsible || expanded;

    const handleImport = async () => {
        if (!file) {
            toast.error('Pilih file terlebih dahulu.');
            return;
        }
        setImporting(true);
        setResult(null);
        try {
            const content = await file.text();
            const response = await fetch(endpoint, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ ...bodyExtra, format, content }),
            });
            const payload = await response.json().catch(() => ({}));
            if (!response.ok) {
                setResult({ error: payload.message || 'Gagal mengimpor soal', warnings: payload.warnings || [] });
                toast.error(payload.message || 'Gagal mengimpor soal');
                return;
            }
            setResult({
                message: payload.message || 'Import selesai',
                types: payload.types,
                warnings: payload.warnings || [],
            });
            toast.success(payload.message || 'Import selesai');
            setFile(null);
            if (inputRef.current) inputRef.current.value = '';
            onSuccess?.();
        } catch (error) {
            setResult({ error: error.message || 'Gagal mengimpor soal', warnings: [] });
            toast.error(error.message || 'Gagal mengimpor soal');
        } finally {
            setImporting(false);
        }
    };

    return (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-700 bg-slate-50/60 dark:bg-slate-950/30 overflow-hidden">
            {collapsible && (
                <button
                    type="button"
                    onClick={() => setExpanded(prev => !prev)}
                    aria-expanded={expanded}
                    className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left hover:bg-slate-100/70 dark:hover:bg-slate-800/50 transition-colors"
                >
                    <span className="flex min-w-0 items-center gap-2">
                        <FileUp size={15} className="shrink-0 text-indigo-600 dark:text-indigo-400" />
                        <span className="min-w-0">
                            <span className="block text-xs font-extrabold text-slate-700 dark:text-slate-200">
                                Format Lain (Aiken, GIFT, Moodle XML, dll.)
                            </span>
                            <span className="block text-[11px] font-medium text-slate-500 dark:text-slate-400">{description}</span>
                        </span>
                    </span>
                    <ChevronDown size={15} className={`shrink-0 text-slate-400 transition-transform ${expanded ? 'rotate-180' : ''}`} />
                </button>
            )}

            {isOpen && (
                <div className={`space-y-3 ${collapsible ? 'border-t border-slate-200 dark:border-slate-700 p-4' : 'p-4'}`}>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        {INTEROP_FORMAT_LIST.map(item => (
                            <button
                                key={item.id}
                                type="button"
                                onClick={() => {
                                    setFormat(item.id);
                                    setFile(null);
                                    setResult(null);
                                    if (inputRef.current) inputRef.current.value = '';
                                }}
                                className={`rounded-xl border p-2.5 text-left transition-colors ${format === item.id
                                    ? 'border-indigo-300 dark:border-indigo-800 bg-indigo-50 dark:bg-indigo-950/40'
                                    : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800'}`}
                            >
                                <span className="flex items-center justify-between gap-2">
                                    <span className="text-[11px] font-extrabold text-slate-800 dark:text-slate-100">{item.label}</span>
                                    <span className="rounded-md bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 text-[9px] font-bold text-slate-500 dark:text-slate-400">.{item.extension}</span>
                                </span>
                                <span className="mt-0.5 block text-[10px] font-medium text-slate-500 dark:text-slate-400">{item.description}</span>
                            </button>
                        ))}
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2.5">
                        <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                            Didukung: {formatMeta.supports}
                        </p>
                        <a
                            href={`${endpoint}?template=1&format=${format}`}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 text-[11px] font-extrabold text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
                        >
                            <Download size={12} /> Unduh Contoh Format
                        </a>
                    </div>

                    <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                        <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-xl border border-dashed border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2.5 hover:border-indigo-300 dark:hover:border-indigo-800">
                            <Upload size={15} className="shrink-0 text-indigo-600 dark:text-indigo-400" />
                            <span className="min-w-0">
                                <span className="block truncate text-[11px] font-extrabold text-slate-700 dark:text-slate-200">
                                    {file ? file.name : `Pilih file ${formatMeta.label}`}
                                </span>
                                <span className="block text-[10px] font-medium text-slate-400">{formatMeta.accept}</span>
                            </span>
                            <input
                                ref={inputRef}
                                type="file"
                                accept={formatMeta.accept}
                                className="hidden"
                                onChange={(event) => setFile(event.target.files?.[0] || null)}
                            />
                        </label>
                        <button
                            type="button"
                            onClick={handleImport}
                            disabled={importing || !file}
                            className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2.5 text-xs font-extrabold text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-40"
                        >
                            {importing ? <Loader2 size={13} className="animate-spin" /> : <Upload size={13} />}
                            {importing ? 'Mengimpor...' : 'Impor Soal'}
                        </button>
                    </div>

                    {result && (
                        <div className={`rounded-xl border p-3 ${result.error
                            ? 'border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/30'
                            : 'border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/30'}`}>
                            <p className={`flex items-center gap-1.5 text-xs font-extrabold ${result.error ? 'text-rose-700 dark:text-rose-300' : 'text-emerald-700 dark:text-emerald-300'}`}>
                                {result.error ? <AlertTriangle size={13} /> : <CheckCircle2 size={13} />}
                                {result.error || result.message}
                            </p>
                            {result.types && (
                                <p className="mt-1 text-[11px] font-semibold text-slate-600 dark:text-slate-300">{typeSummary(result.types)}</p>
                            )}
                            {result.warnings?.length > 0 && (
                                <ul className="mt-2 space-y-1 text-[11px] font-medium text-amber-700 dark:text-amber-300">
                                    {result.warnings.map((warning, index) => (
                                        <li key={`${warning}-${index}`}>• {warning}</li>
                                    ))}
                                </ul>
                            )}
                        </div>
                    )}
                </div>
            )}
        </div>
    );
}
