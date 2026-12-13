'use client';

import { useEffect, useRef, useState } from 'react';

const CANVAS_WIDTH = 640;
const CANVAS_HEIGHT = 400;
const MAX_DPR = 1.5;

export default function ExamScratchpad({ examId, questionId }) {
    const canvasRef = useRef(null);
    const ctxRef = useRef(null);
    const dprRef = useRef(1);
    const drawingRef = useRef(false);
    const lastPointRef = useRef(null);
    const pendingRef = useRef([]);
    const frameRef = useRef(0);
    const [color, setColor] = useState('#0f172a');
    const [thickness, setThickness] = useState(3);
    const [eraser, setEraser] = useState(false);
    const settingsRef = useRef({ color, thickness, eraser });
    useEffect(() => {
        settingsRef.current = { color, thickness, eraser };
    }, [color, thickness, eraser]);

    const canvasKey = `exam_scratch_canvas_${examId}`;
    const notesKey = `exam_scratch_notes_${examId}`;
    const [note, setNote] = useState(() => {
        try {
            const raw = window.sessionStorage.getItem(`exam_scratch_notes_${examId}`);
            const all = raw ? JSON.parse(raw) : {};
            return all[String(questionId)] || '';
        } catch {
            return '';
        }
    });

    useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas) return undefined;

        // Batasi devicePixelRatio agar kanvas tetap ringan di smartphone low-end.
        const dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
        dprRef.current = dpr;
        canvas.width = Math.round(CANVAS_WIDTH * dpr);
        canvas.height = Math.round(CANVAS_HEIGHT * dpr);

        const ctx = canvas.getContext('2d', { desynchronized: true });
        if (!ctx) return undefined;
        ctxRef.current = ctx;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

        let saved = null;
        try {
            saved = window.sessionStorage.getItem(canvasKey);
        } catch {
            saved = null;
        }
        if (saved) {
            const image = new Image();
            image.onload = () => {
                if (!ctxRef.current) return;
                ctxRef.current.setTransform(1, 0, 0, 1, 0, 0);
                ctxRef.current.clearRect(0, 0, canvas.width, canvas.height);
                ctxRef.current.drawImage(image, 0, 0, canvas.width, canvas.height);
                ctxRef.current.setTransform(dpr, 0, 0, dpr, 0, 0);
            };
            image.src = saved;
        }

        return () => {
            if (frameRef.current) {
                window.cancelAnimationFrame(frameRef.current);
                frameRef.current = 0;
            }
            pendingRef.current = [];
            ctxRef.current = null;
        };
    }, [canvasKey]);

    const saveCanvas = () => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        try {
            window.sessionStorage.setItem(canvasKey, canvas.toDataURL('image/png'));
        } catch {
            // Abaikan kuota storage; coretan tetap tersedia selama panel terbuka.
        }
    };

    const handleNoteChange = (value) => {
        setNote(value);
        try {
            const raw = window.sessionStorage.getItem(notesKey);
            const all = raw ? JSON.parse(raw) : {};
            all[String(questionId)] = value;
            window.sessionStorage.setItem(notesKey, JSON.stringify(all));
        } catch {
            // Fallback memori tetap aktif.
        }
    };

    const getPoint = (event) => {
        const canvas = canvasRef.current;
        if (!canvas) return null;
        const rect = canvas.getBoundingClientRect();
        if (!rect.width || !rect.height) return null;
        return {
            x: ((event.clientX - rect.left) / rect.width) * CANVAS_WIDTH,
            y: ((event.clientY - rect.top) / rect.height) * CANVAS_HEIGHT,
        };
    };

    const strokeSegment = (from, to) => {
        const ctx = ctxRef.current;
        if (!ctx) return;
        const { color: strokeColor, thickness: strokeWidth, eraser: isEraser } = settingsRef.current;
        const dpr = dprRef.current;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.globalCompositeOperation = isEraser ? 'destination-out' : 'source-over';
        ctx.strokeStyle = isEraser ? 'rgba(0,0,0,1)' : strokeColor;
        ctx.lineWidth = isEraser ? strokeWidth * 3 : strokeWidth;
        ctx.beginPath();
        ctx.moveTo(from.x, from.y);
        ctx.lineTo(to.x, to.y);
        ctx.stroke();
    };

    // Semua segmen pointer digambar sekali per frame (rAF), bukan per event.
    const flushPending = () => {
        frameRef.current = 0;
        const points = pendingRef.current;
        if (!points.length) return;
        pendingRef.current = [];
        let previous = lastPointRef.current;
        points.forEach((point) => {
            if (previous) strokeSegment(previous, point);
            previous = point;
        });
        lastPointRef.current = previous;
    };

    const scheduleFlush = () => {
        if (frameRef.current) return;
        frameRef.current = window.requestAnimationFrame(flushPending);
    };

    const startDraw = (event) => {
        const point = getPoint(event);
        if (!point) return;
        event.preventDefault();
        drawingRef.current = true;
        lastPointRef.current = point;
        pendingRef.current = [];
        canvasRef.current?.setPointerCapture?.(event.pointerId);
        strokeSegment(point, { x: point.x + 0.01, y: point.y + 0.01 });
    };

    const moveDraw = (event) => {
        if (!drawingRef.current) return;
        const point = getPoint(event);
        if (!point) return;
        pendingRef.current.push(point);
        scheduleFlush();
    };

    const endDraw = (event) => {
        if (!drawingRef.current) return;
        drawingRef.current = false;
        if (frameRef.current) {
            window.cancelAnimationFrame(frameRef.current);
            frameRef.current = 0;
        }
        flushPending();
        lastPointRef.current = null;
        canvasRef.current?.releasePointerCapture?.(event.pointerId);
        saveCanvas();
    };

    const clearCanvas = () => {
        const canvas = canvasRef.current;
        const ctx = ctxRef.current;
        if (!canvas || !ctx) return;
        if (frameRef.current) {
            window.cancelAnimationFrame(frameRef.current);
            frameRef.current = 0;
        }
        pendingRef.current = [];
        lastPointRef.current = null;
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.setTransform(dprRef.current, 0, 0, dprRef.current, 0, 0);
        try {
            window.sessionStorage.removeItem(canvasKey);
        } catch {
            // abaikan
        }
    };

    return (
        <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-1.5">
                {[
                    { value: '#0f172a', label: 'Hitam' },
                    { value: '#2563eb', label: 'Biru' },
                    { value: '#dc2626', label: 'Merah' },
                ].map((item) => (
                    <button
                        key={item.value}
                        type="button"
                        onClick={() => { setColor(item.value); setEraser(false); }}
                        title={item.label}
                        aria-label={`Pensil ${item.label}`}
                        className={`h-7 w-7 rounded-full border-2 transition-all ${color === item.value && !eraser ? 'border-indigo-500 scale-110' : 'border-white dark:border-slate-700'}`}
                        style={{ backgroundColor: item.value }}
                    />
                ))}
                <span className="mx-1 h-5 w-px bg-slate-200 dark:bg-slate-700" />
                {[2, 4, 8].map((size) => (
                    <button
                        key={size}
                        type="button"
                        onClick={() => setThickness(size)}
                        className={`h-7 min-w-7 px-1.5 rounded-lg border text-[10px] font-bold ${thickness === size ? 'border-indigo-400 bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300' : 'border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400'}`}
                    >
                        {size}px
                    </button>
                ))}
                <button
                    type="button"
                    onClick={() => setEraser((prev) => !prev)}
                    className={`h-7 px-2 rounded-lg border text-[10px] font-bold ${eraser ? 'border-amber-400 bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300' : 'border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400'}`}
                >
                    Penghapus
                </button>
                <button
                    type="button"
                    onClick={clearCanvas}
                    className="h-7 px-2 rounded-lg border border-rose-200 dark:border-rose-900/60 text-[10px] font-bold text-rose-600 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/30"
                >
                    Bersihkan
                </button>
            </div>

            <div className="overflow-hidden rounded-2xl border border-slate-200 dark:border-slate-700 bg-white">
                <canvas
                    ref={canvasRef}
                    className="block w-full touch-none cursor-crosshair"
                    style={{ aspectRatio: `${CANVAS_WIDTH} / ${CANVAS_HEIGHT}` }}
                    onPointerDown={startDraw}
                    onPointerMove={moveDraw}
                    onPointerUp={endDraw}
                    onPointerCancel={endDraw}
                />
            </div>

            <div>
                <label htmlFor="scratch-note" className="block text-[10px] font-extrabold uppercase tracking-wider text-slate-400 mb-1.5">
                    Catatan Soal No. {questionId ? 'ini' : '—'}
                </label>
                <textarea
                    id="scratch-note"
                    value={note}
                    onChange={(event) => handleNoteChange(event.target.value)}
                    rows={3}
                    placeholder="Tulis catatan singkat untuk soal ini..."
                    className="w-full resize-none rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs text-slate-700 dark:text-slate-200 outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-500/10"
                />
            </div>
        </div>
    );
}
