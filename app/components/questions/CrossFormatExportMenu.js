'use client';

import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { ChevronDown, Download, Loader2 } from 'lucide-react';
import { INTEROP_FORMAT_LIST, getInteropFormat } from '@/app/lib/question-interop/formats';

function parseFilename(disposition, fallback) {
    if (!disposition) return fallback;
    const utf8 = disposition.match(/filename\*=UTF-8''([^;]+)/i);
    if (utf8) {
        try { return decodeURIComponent(utf8[1]); } catch { return fallback; }
    }
    const plain = disposition.match(/filename="?([^";]+)"?/i);
    return plain ? plain[1] : fallback;
}

export default function CrossFormatExportMenu({
    endpoint,
    params = {},
    disabled = false,
    label = 'Format Lain',
    className = '',
    inline = false,
}) {
    const [open, setOpen] = useState(false);
    const [loadingFormat, setLoadingFormat] = useState('');
    const rootRef = useRef(null);

    useEffect(() => {
        if (!open || inline) return undefined;
        const handler = (event) => {
            if (!rootRef.current?.contains(event.target)) setOpen(false);
        };
        document.addEventListener('pointerdown', handler);
        return () => document.removeEventListener('pointerdown', handler);
    }, [open, inline]);

    const handleExport = async (format) => {
        const formatMeta = getInteropFormat(format);
        if (!formatMeta) return;
        setLoadingFormat(format);
        try {
            const url = new URL(endpoint, window.location.origin);
            Object.entries(params).forEach(([key, value]) => {
                if (value !== undefined && value !== null && value !== '') {
                    url.searchParams.set(key, String(value));
                }
            });
            url.searchParams.set('format', format);
            const response = await fetch(url.toString(), { cache: 'no-store' });
            if (!response.ok) {
                const payload = await response.json().catch(() => ({}));
                throw new Error(payload.message || 'Gagal mengekspor soal');
            }
            const blob = await response.blob();
            const filename = parseFilename(
                response.headers.get('Content-Disposition') || '',
                `Soal_${format}.${formatMeta.extension}`
            );
            const objectUrl = URL.createObjectURL(blob);
            const anchor = document.createElement('a');
            anchor.href = objectUrl;
            anchor.download = filename;
            document.body.appendChild(anchor);
            anchor.click();
            anchor.remove();
            URL.revokeObjectURL(objectUrl);
            toast.success(`Export ${formatMeta.label} dimulai`);
            setOpen(false);
        } catch (error) {
            toast.error(error.message || 'Gagal mengekspor soal');
        } finally {
            setLoadingFormat('');
        }
    };

    return (
        <div ref={rootRef} className={inline ? `relative w-full ${className}` : `relative ${className}`}>
            <button
                type="button"
                onClick={() => setOpen(prev => !prev)}
                disabled={disabled}
                aria-expanded={open}
                aria-haspopup="menu"
                className={`inline-flex items-center gap-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-40 ${inline ? 'w-full justify-between' : ''}`}
            >
                <span className="inline-flex items-center gap-1.5">
                    <Download size={13} />
                    {label}
                </span>
                <ChevronDown size={13} className={`transition-transform ${open ? 'rotate-180' : ''}`} />
            </button>

            {open && (
                <div
                    role="menu"
                    className={inline
                        ? 'mt-2 w-full overflow-hidden rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900'
                        : 'absolute right-0 top-full z-50 mt-1.5 w-72 max-w-[calc(100vw-1.5rem)] overflow-hidden rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-sm'}
                >
                    <div className="border-b border-slate-100 dark:border-slate-800 px-3 py-2">
                        <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Format Lintas Platform</p>
                    </div>
                    <div className="p-1.5">
                        {INTEROP_FORMAT_LIST.map(item => (
                            <button
                                key={item.id}
                                type="button"
                                role="menuitem"
                                onClick={() => handleExport(item.id)}
                                disabled={Boolean(loadingFormat)}
                                className="flex w-full items-start gap-2 rounded-lg px-2.5 py-2 text-left hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
                            >
                                <span className="mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-indigo-50 dark:bg-indigo-950/40 text-indigo-600 dark:text-indigo-300">
                                    {loadingFormat === item.id ? <Loader2 size={13} className="animate-spin" /> : <Download size={13} />}
                                </span>
                                <span className="min-w-0">
                                    <span className="block text-[11px] font-extrabold text-slate-700 dark:text-slate-200">
                                        {item.label} <span className="font-bold text-slate-400">.{item.extension}</span>
                                    </span>
                                    <span className="block text-[10px] font-medium text-slate-500 dark:text-slate-400">{item.description}</span>
                                </span>
                            </button>
                        ))}
                    </div>
                </div>
            )}
        </div>
    );
}
