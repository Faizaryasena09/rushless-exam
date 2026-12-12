'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useTheme } from '@/app/components/ThemeProvider';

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
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 focus-visible:ring-offset-0';

const THEME_STYLES = {
    dark: {
        overlay: 'bg-slate-950/95',
        glow: 'radial-gradient(circle at 50% 42%, rgba(99,102,241,0.16), transparent 58%)',
        title: 'text-indigo-300',
        muted: 'text-white/60',
        accentIcon: 'text-indigo-300',
        iconButton: 'text-white/85 hover:bg-white/10',
        closeButton: 'text-rose-300 hover:bg-rose-500/20',
        divider: 'bg-white/15',
        resetButton: 'text-white/80 hover:bg-white/10',
        percent: 'text-white/90',
        hint: 'text-white/45',
        imageRing: 'ring-white/10',
        imageShadow: 'shadow-black/60',
        errorBox: 'border-rose-400/20 bg-slate-900/85',
        errorIcon: 'bg-rose-500/15 text-rose-300',
        errorTitle: 'text-white',
        errorText: 'text-white/60',
        spinnerWrap: 'border-white/10 bg-slate-900/70',
        spinnerTrack: 'border-white/20',
        spinnerHead: 'border-t-indigo-400',
        spinnerText: 'text-white/60',
        scrollHint: 'border-white/10 bg-slate-950/70 text-white/60',
    },
    light: {
        overlay: 'bg-slate-100/95',
        glow: 'radial-gradient(circle at 50% 42%, rgba(99,102,241,0.12), transparent 58%)',
        title: 'text-indigo-600',
        muted: 'text-slate-500',
        accentIcon: 'text-indigo-600',
        iconButton: 'text-slate-600 hover:bg-slate-900/10',
        closeButton: 'text-rose-600 hover:bg-rose-500/10',
        divider: 'bg-slate-900/15',
        resetButton: 'text-slate-700 hover:bg-slate-900/10',
        percent: 'text-slate-700',
        hint: 'text-slate-500',
        imageRing: 'ring-slate-900/10',
        imageShadow: 'shadow-slate-400/40',
        errorBox: 'border-rose-300 bg-white/90',
        errorIcon: 'bg-rose-100 text-rose-600',
        errorTitle: 'text-slate-900',
        errorText: 'text-slate-500',
        spinnerWrap: 'border-slate-200 bg-white/80',
        spinnerTrack: 'border-slate-200',
        spinnerHead: 'border-t-indigo-500',
        spinnerText: 'text-slate-500',
        scrollHint: 'border-slate-200 bg-white/70 text-slate-600',
    },
    warm: {
        overlay: 'bg-[#f5ecdf]/95',
        glow: 'radial-gradient(circle at 50% 42%, rgba(180,83,9,0.12), transparent 58%)',
        title: 'text-amber-700',
        muted: 'text-stone-500',
        accentIcon: 'text-amber-700',
        iconButton: 'text-stone-700 hover:bg-stone-900/10',
        closeButton: 'text-rose-700 hover:bg-rose-500/10',
        divider: 'bg-stone-900/10',
        resetButton: 'text-stone-700 hover:bg-stone-900/10',
        percent: 'text-stone-700',
        hint: 'text-stone-500',
        imageRing: 'ring-stone-900/10',
        imageShadow: 'shadow-stone-400/40',
        errorBox: 'border-rose-300 bg-[#fffaf1]/90',
        errorIcon: 'bg-rose-100 text-rose-600',
        errorTitle: 'text-stone-900',
        errorText: 'text-stone-500',
        spinnerWrap: 'border-stone-200 bg-[#fffaf1]/80',
        spinnerTrack: 'border-stone-200',
        spinnerHead: 'border-t-amber-600',
        spinnerText: 'text-stone-500',
        scrollHint: 'border-stone-200 bg-[#fffaf1]/70 text-stone-600',
    },
};

function ToolbarButton({ label, onClick, disabled = false, className = '', children, ...rest }) {
    return (
        <button
            type="button"
            onClick={onClick}
            disabled={disabled}
            aria-label={label}
            title={label}
            {...rest}
            className={`grid h-10 w-10 place-items-center rounded-xl transition-colors active:scale-95 disabled:cursor-not-allowed disabled:opacity-40 ${FOCUS_RING} ${className}`}
        >
            {children}
        </button>
    );
}

export default function ImageLightbox({ image, onClose, theme }) {
    const { theme: appTheme } = useTheme();
    const resolvedTheme = theme === 'warm'
        ? 'warm'
        : theme === 'dark'
            ? 'dark'
            : (appTheme === 'dark' ? 'dark' : 'light');
    const styles = THEME_STYLES[resolvedTheme] || THEME_STYLES.light;

    const [scale, setScale] = useState(1);
    const [position, setPosition] = useState({ x: 0, y: 0 });
    const [isInteracting, setIsInteracting] = useState(false);
    const [loadError, setLoadError] = useState(false);
    const [isLoaded, setIsLoaded] = useState(false);

    const dialogRef = useRef(null);
    const viewportRef = useRef(null);
    const imageRef = useRef(null);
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

    // Batas geser agar gambar tidak bisa hilang ke luar area pandang.
    const getPanBounds = useCallback((nextScale) => {
        const image = imageRef.current;
        const viewport = viewportRef.current;
        if (!image || !viewport) return { x: 0, y: 0 };

        const width = image.offsetWidth || 0;
        const height = image.offsetHeight || 0;
        if (width <= 0 || height <= 0) return { x: 0, y: 0 };

        return {
            x: Math.max(0, (width * nextScale - viewport.clientWidth) / 2),
            y: Math.max(0, (height * nextScale - viewport.clientHeight) / 2),
        };
    }, []);

    const clampPosition = useCallback((nextPosition, nextScale) => {
        const bounds = getPanBounds(nextScale);
        return {
            x: clamp(nextPosition.x, -bounds.x, bounds.x),
            y: clamp(nextPosition.y, -bounds.y, bounds.y),
        };
    }, [getPanBounds]);

    // Saat zoom berubah (tombol/wheel/pinch) atau layar di-resize, jaga posisi
    // gambar tetap berada di dalam batas yang masih terlihat.
    useEffect(() => {
        const keepInBounds = () => {
            setPosition(prev => {
                const next = clampPosition(prev, scale);
                return (next.x === prev.x && next.y === prev.y) ? prev : next;
            });
        };
        keepInBounds();
        window.addEventListener('resize', keepInBounds);
        return () => window.removeEventListener('resize', keepInBounds);
    }, [scale, clampPosition]);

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
                setPosition((prev) => clampPosition(
                    { x: prev.x + dx, y: prev.y + dy },
                    scale
                ));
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
            className={`fixed inset-0 z-[150] flex flex-col ${styles.overlay} backdrop-blur-md animate-in fade-in duration-200`}
        >
            <div className="pointer-events-none absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-indigo-500 via-sky-400 to-emerald-400" aria-hidden="true" />
            <div
                className="pointer-events-none absolute inset-0 opacity-70"
                aria-hidden="true"
                style={{ backgroundImage: styles.glow }}
            />

            {/* Header (overlay, tanpa kartu/background ikon) */}
            <header className="pointer-events-none absolute inset-x-0 top-0 z-30 flex items-start justify-between gap-3 px-3 pt-3 sm:px-5 sm:pt-4">
                <div className="pointer-events-auto flex min-w-0 items-center gap-2.5">
                    <svg className={`h-5 w-5 shrink-0 ${styles.accentIcon}`} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                        <path strokeLinecap="round" strokeLinejoin="round" d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" />
                    </svg>
                    <div className="min-w-0">
                        <p className={`text-[10px] font-extrabold uppercase tracking-widest ${styles.title}`}>Pratinjau Gambar</p>
                        <p className={`mt-0.5 truncate text-xs font-semibold ${styles.muted} sm:max-w-md`}>{alt}</p>
                    </div>
                </div>

                <div className="pointer-events-auto flex items-center gap-1">
                    <span className={`hidden text-[10px] font-bold tabular-nums sm:inline ${styles.muted}`}>{percent}%</span>
                    <ToolbarButton
                        label="Tutup pratinjau gambar"
                        onClick={onClose}
                        className={styles.closeButton}
                        data-close-lightbox
                    >
                        <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                            <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                        </svg>
                    </ToolbarButton>
                </div>
            </header>

            {/* Area gambar */}
            <div
                ref={viewportRef}
                onPointerDown={handlePointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={endPointer}
                onPointerCancel={endPointer}
                onDoubleClick={toggleDoubleClickZoom}
                className={`relative z-10 flex min-h-0 flex-1 touch-none select-none items-center justify-center overflow-hidden overscroll-contain px-2 pt-16 pb-20 sm:px-8 sm:pt-20 sm:pb-24 ${scale > 1 ? (isInteracting ? 'cursor-grabbing' : 'cursor-grab') : 'cursor-zoom-in'}`}
            >
                {loadError ? (
                    <div className={`max-w-sm rounded-2xl border px-5 py-4 text-center shadow-2xl backdrop-blur ${styles.errorBox}`}>
                        <div className={`mx-auto mb-2 grid h-10 w-10 place-items-center rounded-xl ${styles.errorIcon}`}>
                            <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
                                <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v4m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" />
                            </svg>
                        </div>
                        <p className={`text-sm font-semibold ${styles.errorTitle}`}>Gambar tidak dapat dimuat.</p>
                        <p className={`mt-1 text-xs ${styles.errorText}`}>Periksa koneksi atau hubungi pengawas ujian.</p>
                    </div>
                ) : (
                    <>
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                            ref={imageRef}
                            src={src}
                            alt={alt}
                            draggable={false}
                            onError={() => setLoadError(true)}
                            onLoad={() => {
                                setIsLoaded(true);
                                setPosition(prev => clampPosition(prev, scale));
                            }}
                            className={`max-h-full max-w-full rounded-xl object-contain shadow-2xl ring-1 will-change-transform ${styles.imageShadow} ${styles.imageRing} ${isLoaded ? 'opacity-100' : 'opacity-0'}`}
                            style={{
                                transform: `translate3d(${position.x}px, ${position.y}px, 0) scale(${scale})`,
                                transition: isInteracting ? 'none' : 'transform 120ms ease-out, opacity 220ms ease-out',
                            }}
                        />
                        {!isLoaded && (
                            <div className="pointer-events-none absolute inset-0 grid place-items-center">
                                <div className={`flex flex-col items-center gap-2 rounded-2xl border px-4 py-3 backdrop-blur ${styles.spinnerWrap}`}>
                                    <span className={`h-6 w-6 animate-spin rounded-full border-2 ${styles.spinnerTrack} ${styles.spinnerHead}`} />
                                    <span className={`text-[11px] font-semibold ${styles.spinnerText}`}>Memuat gambar...</span>
                                </div>
                            </div>
                        )}
                    </>
                )}
            </div>

            {/* Kontrol bawah (overlay, ikon tanpa background) */}
            <div className="pointer-events-none absolute inset-x-0 bottom-0 z-30 px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-2 sm:px-5 sm:pb-4">
                <div className="mx-auto flex w-full max-w-2xl flex-col items-center gap-1">
                    <div className="pointer-events-auto flex items-center gap-1">
                        <ToolbarButton label="Perkecil gambar" onClick={zoomOut} disabled={scale <= MIN_SCALE} className={styles.iconButton}>
                            <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                                <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-4.35-4.35M17 11a6 6 0 11-12 0 6 6 0 0112 0zM8 11h6" />
                            </svg>
                        </ToolbarButton>
                        <div className={`min-w-[4.25rem] select-none px-2 py-2 text-center text-xs font-extrabold tabular-nums ${styles.percent}`} aria-live="polite">
                            {percent}%
                        </div>
                        <ToolbarButton label="Perbesar gambar" onClick={zoomIn} disabled={scale >= MAX_SCALE} className={styles.iconButton}>
                            <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                                <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-4.35-4.35M17 11a6 6 0 11-12 0 6 6 0 0112 0zM8 11h6m-3-3v6" />
                            </svg>
                        </ToolbarButton>
                        <span className={`mx-0.5 h-6 w-px ${styles.divider}`} aria-hidden="true" />
                        <button
                            type="button"
                            onClick={resetZoom}
                            disabled={!canReset}
                            className={`inline-flex h-10 items-center gap-1.5 rounded-xl px-3 text-[11px] font-extrabold transition-colors active:scale-95 disabled:cursor-not-allowed disabled:opacity-40 ${styles.resetButton} ${FOCUS_RING}`}
                        >
                            <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                                <path strokeLinecap="round" strokeLinejoin="round" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                            </svg>
                            <span className="hidden sm:inline">Reset</span>
                        </button>
                    </div>
                    <p className={`text-center text-[10px] font-medium leading-relaxed sm:text-[11px] ${styles.hint}`}>
                        Cubit atau scroll untuk zoom · Geser gambar untuk menjelajah · Esc untuk menutup
                    </p>
                </div>
            </div>
        </div>
    );
}
