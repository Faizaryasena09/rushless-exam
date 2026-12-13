'use client';

import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import dynamic from 'next/dynamic';

// Kalkulator & scratchpad dimuat lazy hanya saat tab benar-benar dibuka.
const Calculator = dynamic(() => import('./ExamCalculator'), {
    ssr: false,
    loading: () => <p className="p-2 text-[11px] font-semibold text-slate-400">Memuat kalkulator…</p>,
});

const Scratchpad = dynamic(() => import('./ExamScratchpad'), {
    ssr: false,
    loading: () => <p className="p-2 text-[11px] font-semibold text-slate-400">Memuat coretan…</p>,
});

export default function ExamToolkit({ allowCalculator, allowScratchpad, examId, questionId, visible = true, lowEnd = false, onClose, anchorRef }) {
    const initialTab = allowCalculator ? 'calculator' : 'scratchpad';
    const [tab, setTab] = useState(initialTab);
    const [loadedTabs, setLoadedTabs] = useState(() => ({
        calculator: Boolean(allowCalculator) && initialTab === 'calculator',
        scratchpad: Boolean(allowScratchpad) && initialTab === 'scratchpad',
    }));
    const [minimized, setMinimized] = useState(false);
    const [position, setPosition] = useState(null);
    const [panelSize, setPanelSize] = useState(null);
    const panelRef = useRef(null);
    const dragRef = useRef(null);
    const resizeRef = useRef(null);
    const activeTab = allowCalculator && allowScratchpad
        ? tab
        : (allowCalculator ? 'calculator' : 'scratchpad');

    const selectTab = (nextTab) => {
        setTab(nextTab);
        setLoadedTabs((prev) => (prev[nextTab] ? prev : { ...prev, [nextTab]: true }));
    };

    const startDrag = (event) => {
        if (event.pointerType === 'mouse' && event.button !== 0) return;
        const panel = panelRef.current;
        if (!panel) return;
        const rect = panel.getBoundingClientRect();
        dragRef.current = {
            offsetX: event.clientX - rect.left,
            offsetY: event.clientY - rect.top,
        };
        event.currentTarget.setPointerCapture?.(event.pointerId);
    };

    const moveDrag = (event) => {
        if (!dragRef.current || !panelRef.current) return;
        const panel = panelRef.current;
        const width = panel.offsetWidth;
        const height = panel.offsetHeight;
        const maxX = Math.max(8, window.innerWidth - width - 8);
        const maxY = Math.max(8, window.innerHeight - height - 8);
        setPosition({
            x: Math.min(Math.max(8, event.clientX - dragRef.current.offsetX), maxX),
            y: Math.min(Math.max(8, event.clientY - dragRef.current.offsetY), maxY),
        });
    };

    const endDrag = (event) => {
        dragRef.current = null;
        event?.currentTarget?.releasePointerCapture?.(event.pointerId);
    };

    const startResize = (event) => {
        if (event.pointerType === 'mouse' && event.button !== 0) return;
        event.stopPropagation();
        const panel = panelRef.current;
        if (!panel) return;
        const rect = panel.getBoundingClientRect();
        resizeRef.current = {
            startX: event.clientX,
            startY: event.clientY,
            startWidth: rect.width,
            startHeight: rect.height,
        };
        event.currentTarget.setPointerCapture?.(event.pointerId);
    };

    const moveResize = (event) => {
        if (!resizeRef.current) return;
        const maxWidth = Math.max(260, window.innerWidth - 16);
        const maxHeight = Math.max(220, window.innerHeight - 16);
        setPanelSize({
            width: Math.min(maxWidth, Math.max(260, resizeRef.current.startWidth + (event.clientX - resizeRef.current.startX))),
            height: Math.min(maxHeight, Math.max(220, resizeRef.current.startHeight + (event.clientY - resizeRef.current.startY))),
        });
    };

    const endResize = (event) => {
        resizeRef.current = null;
        event?.currentTarget?.releasePointerCapture?.(event.pointerId);
    };

    useEffect(() => {
        if (!visible) return undefined;
        const handlePointerDown = (event) => {
            const target = event.target;
            if (!(target instanceof Node)) return;
            if (panelRef.current?.contains(target)) return;
            if (anchorRef?.current?.contains(target)) return;
            onClose?.();
        };
        const handleKeyDown = (event) => {
            if (event.key === 'Escape') onClose?.();
        };
        document.addEventListener('pointerdown', handlePointerDown);
        document.addEventListener('keydown', handleKeyDown);
        return () => {
            document.removeEventListener('pointerdown', handlePointerDown);
            document.removeEventListener('keydown', handleKeyDown);
        };
    }, [anchorRef, onClose, visible]);

    if (!allowCalculator && !allowScratchpad) return null;
    if (typeof document === 'undefined') return null;

    return createPortal(
        <div
            ref={panelRef}
            aria-hidden={!visible}
            className={`fixed z-[120] flex w-[min(92vw,22rem)] flex-col overflow-hidden rounded-2xl border border-slate-200/80 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-sm ring-1 ring-slate-900/5 dark:ring-white/5 ${lowEnd ? 'exam-lowend' : ''} ${visible ? '' : 'hidden'} ${minimized || panelSize ? '' : 'max-h-[min(80vh,38rem)]'}`}
            style={{
                ...(position ? { left: position.x, top: position.y, right: 'auto', bottom: 'auto' } : { right: 12, bottom: 80 }),
                ...(panelSize ? { width: panelSize.width, height: minimized ? 'auto' : panelSize.height } : {}),
            }}
        >
            <div className="flex select-none items-center justify-between gap-2 border-b border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2">
                <div className="flex min-w-0 items-center gap-2">
                    <button
                        type="button"
                        onPointerDown={startDrag}
                        onPointerMove={moveDrag}
                        onPointerUp={endDrag}
                        onPointerCancel={endDrag}
                        aria-label="Geser panel alat bantu"
                        title="Geser panel"
                        className="grid h-7 w-5 shrink-0 cursor-move touch-none place-items-center rounded-md text-slate-400 hover:bg-slate-200/70 hover:text-slate-700 dark:hover:bg-slate-700 dark:hover:text-slate-200"
                    >
                        <svg className="h-4 w-4" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                            <circle cx="9" cy="6" r="1.5" /><circle cx="15" cy="6" r="1.5" />
                            <circle cx="9" cy="12" r="1.5" /><circle cx="15" cy="12" r="1.5" />
                            <circle cx="9" cy="18" r="1.5" /><circle cx="15" cy="18" r="1.5" />
                        </svg>
                    </button>
                    <span className="grid h-7 w-7 place-items-center rounded-lg bg-indigo-100 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300">
                        <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
                            <path strokeLinecap="round" strokeLinejoin="round" d="M9 7h6m-6 4h6m-6 4h2m4 0h2M5 3h14a2 2 0 012 2v14a2 2 0 01-2 2H5a2 2 0 01-2-2V5a2 2 0 012-2z" />
                        </svg>
                    </span>
                    <span className="truncate text-xs font-extrabold text-slate-800 dark:text-slate-100">Alat Bantu</span>
                </div>
                <div className="flex items-center gap-1">
                    <button
                        type="button"
                        onClick={() => setMinimized((prev) => !prev)}
                        aria-label={minimized ? 'Perbesar alat bantu' : 'Perkecil alat bantu'}
                        className="grid h-7 w-7 place-items-center rounded-lg text-slate-500 dark:text-slate-400 hover:bg-white hover:text-slate-800 dark:hover:bg-slate-700 dark:hover:text-slate-100"
                    >
                        {minimized ? '+' : '−'}
                    </button>
                    <button
                        type="button"
                        onClick={onClose}
                        aria-label="Tutup alat bantu"
                        className="grid h-7 w-7 place-items-center rounded-lg text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30"
                    >
                        ×
                    </button>
                </div>
            </div>

            <div className={`min-h-0 flex-1 overflow-y-auto p-3 ${minimized ? 'hidden' : ''}`}>
                {allowCalculator && allowScratchpad && (
                    <div className="mb-3 grid grid-cols-2 gap-1 rounded-xl bg-slate-100 dark:bg-slate-800 p-1">
                        <button
                            type="button"
                            onClick={() => selectTab('calculator')}
                            className={`rounded-lg px-2 py-1.5 text-[11px] font-extrabold ${activeTab === 'calculator' ? 'bg-white dark:bg-slate-900 text-indigo-700 dark:text-indigo-300 shadow-sm' : 'text-slate-500 dark:text-slate-400'}`}
                        >
                            Kalkulator
                        </button>
                        <button
                            type="button"
                            onClick={() => selectTab('scratchpad')}
                            className={`rounded-lg px-2 py-1.5 text-[11px] font-extrabold ${activeTab === 'scratchpad' ? 'bg-white dark:bg-slate-900 text-indigo-700 dark:text-indigo-300 shadow-sm' : 'text-slate-500 dark:text-slate-400'}`}
                        >
                            Coretan
                        </button>
                    </div>
                )}

                {allowCalculator && loadedTabs.calculator && (
                    <div className={activeTab === 'calculator' ? '' : 'hidden'}>
                        <Calculator />
                    </div>
                )}
                {allowScratchpad && loadedTabs.scratchpad && (
                    <div className={activeTab === 'scratchpad' ? '' : 'hidden'}>
                        <Scratchpad key={questionId} examId={examId} questionId={questionId} />
                    </div>
                )}
            </div>

            {!minimized && (
                <button
                    type="button"
                    onPointerDown={startResize}
                    onPointerMove={moveResize}
                    onPointerUp={endResize}
                    onPointerCancel={endResize}
                    aria-label="Ubah ukuran panel alat bantu"
                    title="Tarik untuk mengubah ukuran"
                    className="absolute bottom-0 right-0 grid h-5 w-5 cursor-nwse-resize touch-none place-items-center text-slate-400/80 hover:text-indigo-600 dark:hover:text-indigo-300"
                >
                    <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                        <path strokeLinecap="round" d="M4 20L20 4M12 20L20 12M20 20h.01" />
                    </svg>
                </button>
            )}
        </div>,
        document.body
    );
}
