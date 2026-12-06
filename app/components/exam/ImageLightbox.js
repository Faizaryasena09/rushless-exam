'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Lightbox gambar soal.
 *
 * Kenapa ada komponen ini:
 * - Soal sering berisi gambar (peta, grafik, diagram) yang detailnya tidak
 *   terbaca di layar HP. Siswa harus bisa memperbesar gambar tanpa mengubah
 *   zoom seluruh halaman browser.
 * - Mendukung klik, keyboard (Enter/Space), scroll, tombol +/- dan pinch
 *   di layar sentuh — semuanya dengan target sentuh yang cukup besar.
 * - Body dikunci selama terbuka supaya halaman ujian di belakang tidak ikut
 *   ikut bergeser/scroll.
 */

const MIN_SCALE = 1;
const MAX_SCALE = 5;
const STEP = 0.5;

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

const FOCUS_RING =
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-950';

function ToolbarButton({ label, onClick, disabled = false, className = '', children, ...rest }) {
    return (
        <button
            type="button"
            onClick={onClick}
            disabled={disabled}
            aria-label={label}
            title={label}
            {...rest}
            className={`grid h-10 w-10 place-items-center rounded-xl text-white transition-colors hover:bg-white/15 active:scale-95 disabled:cursor-not-allowed disabled:opacity-40 ${FOCUS_RING} ${className}`}
        >
            {children}
        </button>
    );
}

export default function ImageLightbox({ image, onClose }) {
    const [scale, setScale] = useState(1);
    const [position, setPosition] = useState({ x: 0, y: 0 });
    const [isInteracting, setIsInteracting] = useState(false);

    const dialogRef = useRef(null);
    const viewportRef = useRef(null);
    const previousFocusRef = useRef(null);
    const onCloseRef = useRef(onClose);
    const pointersRef = useRef(new Map());
    const gestureRef = useRef({ startDist: 0, startScale: 1, last: null });

    useEffect(() => {
        onCloseRef.current = onClose;
    });

    const src = image?.src || '';
    const alt = image?.alt || 'Gambar soal';

    const resetZoom = useCallback(() => {
        setScale(1);
        setPosition({ x: 0, y: 0 });
    }, []);

    const changeZoom = useCallback((delta) => {
        setScale((prev) => {
            const next = clamp(prev + delta, MIN_SCALE, MAX_SCALE);
            if (next === MIN_SCALE) setPosition({ x: 0, y: 0 });
            return next;
        });
    }, []);

    const zoomIn = useCallback(() => changeZoom(STEP), [changeZoom]);
    const zoomOut = useCallback(() => changeZoom(-STEP), [changeZoom]);

    // Kunci scroll body selama lightbox terbuka.
    useEffect(() => {
        if (typeof document === 'undefined') return;
        const previousOverflow = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        return () => {
            document.body.style.overflow = previousOverflow;
        };
    }, []);

    // Fokus awal, restore fokus, shortcut keyboard, dan focus trap.
    useEffect(() => {
        previousFocusRef.current = document.activeElement;
        const focusTimer = window.setTimeout(() => {
            const closeButton = dialogRef.current?.querySelector('[data-close-lightbox]');
            closeButton?.focus();
        }, 30);

        const handleKeyDown = (event) => {
            if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                onCloseRef.current?.();
                return;
            }

            // Jangan biarkan panah mengubah nomor soal saat lightbox terbuka.
            if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) {
                event.preventDefault();
                event.stopPropagation();
                return;
            }

            if (event.key === '+' || event.key === '=') {
                event.preventDefault();
                event.stopPropagation();
                zoomIn();
                return;
            }

            if (event.key === '-' || event.key === '_') {
                event.preventDefault();
                event.stopPropagation();
                zoomOut();
                return;
            }

            if (event.key === '0') {
                event.preventDefault();
                event.stopPropagation();
                resetZoom();
                return;
            }

            if (event.key === 'Tab') {
                const nodes = dialogRef.current
                    ? Array.from(dialogRef.current.querySelectorAll('button:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])'))
                    : [];
                if (nodes.length === 0) return;
                const first = nodes[0];
                const last = nodes[nodes.length - 1];
                if (event.shiftKey && document.activeElement === first) {
                    event.preventDefault();
                    last.focus();
                } else if (!event.shiftKey && document.activeElement === last) {
                    event.preventDefault();
                    first.focus();
                }
            }
        };

        window.addEventListener('keydown', handleKeyDown, true);
        return () => {
            window.clearTimeout(focusTimer);
            window.removeEventListener('keydown', handleKeyDown, true);
            const previous = previousFocusRef.current;
            if (previous && typeof previous.focus === 'function' && document.contains(previous)) {
                previous.focus({ preventScroll: true });
            }
        };
    }, [resetZoom, zoomIn, zoomOut]);

    // Wheel untuk zoom (event native supaya preventDefault bekerja).
    useEffect(() => {
        const viewport = viewportRef.current;
        if (!viewport) return;

        const handleWheel = (event) => {
            event.preventDefault();
            changeZoom(event.deltaY > 0 ? -0.25 : 0.25);
        };

        viewport.addEventListener('wheel', handleWheel, { passive: false });
        return () => viewport.removeEventListener('wheel', handleWheel);
    }, [changeZoom]);

    const handlePointerDown = (event) => {
        if (event.pointerType === 'mouse' && event.button !== 0) return;
        const viewport = viewportRef.current;
        pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
        viewport?.setPointerCapture?.(event.pointerId);
        setIsInteracting(true);

        if (pointersRef.current.size === 2) {
            const [first, second] = Array.from(pointersRef.current.values());
            const distance = Math.hypot(first.x - second.x, first.y - second.y);
            gestureRef.current = {
                startDist: distance || 1,
                startScale: scale,
                last: null,
            };
        } else if (pointersRef.current.size === 1) {
            gestureRef.current.last = { x: event.clientX, y: event.clientY };
        }
    };

    const handlePointerMove = (event) => {
        if (!pointersRef.current.has(event.pointerId)) return;
        pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });

        const points = Array.from(pointersRef.current.values());

        if (points.length >= 2) {
            const distance = Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y);
            const gesture = gestureRef.current;
            if (gesture.startDist > 0) {
                const next = clamp(gesture.startScale * (distance / gesture.startDist), MIN_SCALE, MAX_SCALE);
                setScale(next);
                if (next === MIN_SCALE) setPosition({ x: 0, y: 0 });
            }
            return;
        }

        if (points.length === 1 && scale > 1) {
            const last = gestureRef.current.last;
            if (last) {
                const dx = event.clientX - last.x;
                const dy = event.clientY - last.y;
                setPosition((prev) => ({ x: prev.x + dx, y: prev.y + dy }));
            }
            gestureRef.current.last = { x: event.clientX, y: event.clientY };
        }
    };

    const endPointer = (event) => {
        pointersRef.current.delete(event.pointerId);
        if (pointersRef.current.size < 2) {
            gestureRef.current.startDist = 0;
        }
        if (pointersRef.current.size === 1) {
            const [remaining] = Array.from(pointersRef.current.values());
            gestureRef.current.last = { x: remaining.x, y: remaining.y };
        }
        if (pointersRef.current.size === 0) {
            gestureRef.current.last = null;
            setIsInteracting(false);
        }
    };

    const toggleDoubleClickZoom = () => {
        if (scale > 1) {
            resetZoom();
        } else {
            setScale(2.5);
        }
    };

    if (!src) return null;

    const percent = Math.round(scale * 100);
    const canReset = scale !== MIN_SCALE || position.x !== 0 || position.y !== 0;

    return (
        <div
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-label={`Pratinjau gambar: ${alt}`}
            className="fixed inset-0 z-[150] flex flex-col bg-slate-950/95 backdrop-blur-sm animate-in fade-in duration-200"
        >
            {/* Garis aksen tipis di tepi atas */}
            <div className="pointer-events-none absolute inset-x-0 top-0 h-0.5 bg-gradient-to-r from-indigo-500 via-sky-400 to-emerald-400" aria-hidden="true" />

            {/* Toolbar */}
            <div className="relative z-20 flex items-start justify-between gap-3 p-3 sm:p-4">
                <div className="flex min-w-0 items-center gap-2.5 pt-1">
                    <span className="hidden h-9 w-9 shrink-0 place-items-center rounded-xl bg-indigo-500/20 text-indigo-300 ring-1 ring-indigo-400/30 sm:grid" aria-hidden="true">
                        <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
                            <path strokeLinecap="round" strokeLinejoin="round" d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" />
                        </svg>
                    </span>
                    <div className="min-w-0">
                        <p className="text-xs font-bold uppercase tracking-widest text-indigo-300">Pratinjau Gambar</p>
                        <p className="mt-0.5 truncate text-[11px] font-medium text-white/60 sm:max-w-md">{alt}</p>
                    </div>
                </div>

                <div className="flex shrink-0 items-center gap-1 rounded-2xl border border-white/15 bg-slate-950/70 p-1 shadow-lg backdrop-blur">
                    <ToolbarButton label="Perkecil gambar" onClick={zoomOut} disabled={scale <= MIN_SCALE}>
                        <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                            <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-4.35-4.35M17 11a6 6 0 11-12 0 6 6 0 0112 0zM8 11h6" />
                        </svg>
                    </ToolbarButton>
                    <span className="w-12 select-none text-center text-xs font-bold tabular-nums text-white/90" aria-live="polite">
                        {percent}%
                    </span>
                    <ToolbarButton label="Perbesar gambar" onClick={zoomIn} disabled={scale >= MAX_SCALE}>
                        <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                            <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-4.35-4.35M17 11a6 6 0 11-12 0 6 6 0 0112 0zM8 11h6m-3-3v6" />
                        </svg>
                    </ToolbarButton>
                    <ToolbarButton label="Reset zoom" onClick={resetZoom} disabled={!canReset}>
                        <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                            <path strokeLinecap="round" strokeLinejoin="round" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                        </svg>
                    </ToolbarButton>
                    <span className="mx-0.5 h-6 w-px bg-white/15" aria-hidden="true" />
                    <ToolbarButton label="Tutup pratinjau gambar" onClick={onClose} className="hover:bg-rose-500/25" data-close-lightbox>
                        <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                            <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                        </svg>
                    </ToolbarButton>
                </div>
            </div>

            {/* Area gambar */}
            <div
                ref={viewportRef}
                onPointerDown={handlePointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={endPointer}
                onPointerCancel={endPointer}
                onDoubleClick={toggleDoubleClickZoom}
                className={`relative flex flex-1 touch-none select-none items-center justify-center overflow-hidden px-3 pb-16 pt-2 sm:px-8 ${scale > 1 ? (isInteracting ? 'cursor-grabbing' : 'cursor-grab') : 'cursor-zoom-in'}`}
            >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                    src={src}
                    alt={alt}
                    draggable={false}
                    className="max-h-[78vh] max-w-[94vw] rounded-lg object-contain shadow-2xl shadow-black/50 will-change-transform"
                    style={{
                        transform: `translate3d(${position.x}px, ${position.y}px, 0) scale(${scale})`,
                        transition: isInteracting ? 'none' : 'transform 120ms ease-out',
                    }}
                />
            </div>

            {/* Petunjuk penggunaan */}
            <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 flex justify-center p-3 sm:p-4">
                <p className="rounded-full border border-white/10 bg-slate-950/80 px-3 py-1.5 text-center text-[11px] font-medium text-white/65 backdrop-blur">
                    Cubit atau scroll untuk zoom · Geser gambar untuk menjelajah · Esc untuk menutup
                </p>
            </div>
        </div>
    );
}
