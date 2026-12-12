'use client';

import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

const CALC_HISTORY_LIMIT = 5;
const CANVAS_WIDTH = 640;
const CANVAS_HEIGHT = 400;

function evaluateExpression(expression, angleMode) {
    let expr = String(expression ?? '').trim();
    if (!expr) throw new Error('Ekspresi kosong');
    if (!/^[0-9+\-*/().^% πe√a-zA-Z\s]+$/u.test(expr)) {
        throw new Error('Ekspresi tidak valid');
    }

    expr = expr
        .replace(/×/g, '*')
        .replace(/÷/g, '/')
        .replace(/−/g, '-')
        .replace(/%/g, '/100')
        .replace(/\^/g, '**')
        .replace(/√/g, '__sqrt')
        .replace(/π/g, '__PI')
        .replace(/\bpi\b/gi, '__PI')
        .replace(/\b(sin|cos|tan|log|ln|sqrt)\b/g, (name) => `__${name}`)
        .replace(/\be\b/g, '__E');

    const radians = angleMode === 'DEG' ? Math.PI / 180 : 1;
    // Ekspresi hanya berasal dari tombol kalkulator yang dikontrol, bukan input bebas.
    const fn = new Function(
        '__sin', '__cos', '__tan', '__log', '__ln', '__sqrt', '__PI', '__E',
        `"use strict"; return (${expr});`
    );
    const value = fn(
        (x) => Math.sin(x * radians),
        (x) => Math.cos(x * radians),
        (x) => Math.tan(x * radians),
        Math.log10,
        Math.log,
        Math.sqrt,
        Math.PI,
        Math.E
    );

    if (!Number.isFinite(value)) throw new Error('Hasil tidak valid');
    return value;
}

function formatResult(value) {
    if (!Number.isFinite(value)) return '0';
    const rounded = Math.round(value * 1e10) / 1e10;
    return String(rounded);
}

const CALC_KEYS = [
    { id: 'deg', label: 'DEG', kind: 'mode' },
    { id: 'c', label: 'C', kind: 'action', tone: 'rose' },
    { id: 'back', label: '⌫', kind: 'action', tone: 'slate' },
    { id: 'pct', label: '%', kind: 'token', token: '%' },
    { id: 'div', label: '÷', kind: 'token', token: '÷', tone: 'indigo' },
    { id: 'sin', label: 'sin', kind: 'token', token: 'sin(', tone: 'sky' },
    { id: 'cos', label: 'cos', kind: 'token', token: 'cos(', tone: 'sky' },
    { id: 'tan', label: 'tan', kind: 'token', token: 'tan(', tone: 'sky' },
    { id: 'open', label: '(', kind: 'token', token: '(' },
    { id: 'close', label: ')', kind: 'token', token: ')' },
    { id: 'sqrt', label: '√', kind: 'token', token: '√(', tone: 'sky' },
    { id: 'square', label: 'x²', kind: 'token', token: '^2', tone: 'sky' },
    { id: 'pow', label: 'xʸ', kind: 'token', token: '^', tone: 'sky' },
    { id: 'log', label: 'log', kind: 'token', token: 'log(', tone: 'sky' },
    { id: 'ln', label: 'ln', kind: 'token', token: 'ln(', tone: 'sky' },
    { id: '7', label: '7', kind: 'token', token: '7' },
    { id: '8', label: '8', kind: 'token', token: '8' },
    { id: '9', label: '9', kind: 'token', token: '9' },
    { id: 'mul', label: '×', kind: 'token', token: '×', tone: 'indigo' },
    { id: 'sub', label: '−', kind: 'token', token: '−', tone: 'indigo' },
    { id: '4', label: '4', kind: 'token', token: '4' },
    { id: '5', label: '5', kind: 'token', token: '5' },
    { id: '6', label: '6', kind: 'token', token: '6' },
    { id: 'add', label: '+', kind: 'token', token: '+', tone: 'indigo' },
    { id: 'pi', label: 'π', kind: 'token', token: 'π', tone: 'sky' },
    { id: '1', label: '1', kind: 'token', token: '1' },
    { id: '2', label: '2', kind: 'token', token: '2' },
    { id: '3', label: '3', kind: 'token', token: '3' },
    { id: 'e', label: 'e', kind: 'token', token: 'e', tone: 'sky' },
    { id: 'eq', label: '=', kind: 'equals', tone: 'emerald' },
    { id: '0', label: '0', kind: 'token', token: '0' },
    { id: 'dot', label: '.', kind: 'token', token: '.' },
];

const KEY_TONE = {
    indigo: 'bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 border-indigo-200 dark:border-indigo-900/60 hover:bg-indigo-100 dark:hover:bg-indigo-950/70',
    sky: 'bg-sky-50 dark:bg-sky-950/40 text-sky-700 dark:text-sky-300 border-sky-200 dark:border-sky-900/60 hover:bg-sky-100 dark:hover:bg-sky-950/70',
    rose: 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-900/60 hover:bg-rose-100 dark:hover:bg-rose-950/70',
    emerald: 'bg-emerald-600 text-white border-emerald-600 hover:bg-emerald-700',
    slate: 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800',
};

function Calculator() {
    const [expression, setExpression] = useState('');
    const [result, setResult] = useState('0');
    const [angleMode, setAngleMode] = useState('DEG');
    const [history, setHistory] = useState([]);
    const [copied, setCopied] = useState(false);
    const [error, setError] = useState('');

    const append = (token) => {
        setError('');
        setExpression((prev) => `${prev}${token}`);
    };

    const handleKey = (key) => {
        if (key.kind === 'mode') {
            setAngleMode((prev) => (prev === 'DEG' ? 'RAD' : 'DEG'));
            return;
        }
        if (key.kind === 'action') {
            if (key.id === 'c') {
                setExpression('');
                setResult('0');
                setError('');
            } else {
                setExpression((prev) => prev.slice(0, -1));
            }
            return;
        }
        if (key.kind === 'equals') {
            try {
                const value = evaluateExpression(expression, angleMode);
                const formatted = formatResult(value);
                setResult(formatted);
                setHistory((prev) => [
                    { expression, result: formatted, angleMode },
                    ...prev,
                ].slice(0, CALC_HISTORY_LIMIT));
                setError('');
            } catch (err) {
                setError(err.message || 'Ekspresi tidak valid');
            }
            return;
        }
        append(key.token);
    };

    const copyResult = async () => {
        try {
            await navigator.clipboard.writeText(result);
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1500);
        } catch {
            setCopied(false);
        }
    };

    return (
        <div className="space-y-3">
            <div className="rounded-2xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950/40 p-3">
                <div className="flex items-center justify-between gap-2 mb-1">
                    <span className="text-[10px] font-extrabold uppercase tracking-wider text-slate-400">Ekspresi</span>
                    <button
                        type="button"
                        onClick={() => setAngleMode((prev) => (prev === 'DEG' ? 'RAD' : 'DEG'))}
                        className={`px-2 py-0.5 rounded-md border text-[10px] font-extrabold ${angleMode === 'DEG' ? 'bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 border-indigo-200 dark:border-indigo-900/60' : 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-900/60'}`}
                    >
                        {angleMode}
                    </button>
                </div>
                <div className="min-h-[2rem] overflow-x-auto whitespace-nowrap text-right text-sm font-semibold text-slate-700 dark:text-slate-200">
                    {expression || '0'}
                </div>
                <div className="mt-1 flex items-end justify-between gap-2 border-t border-slate-200 dark:border-slate-700 pt-2">
                    <span className="text-[10px] font-extrabold uppercase tracking-wider text-slate-400">Hasil</span>
                    <div className="flex items-center gap-2">
                        <span className="text-xl font-extrabold tabular-nums text-slate-900 dark:text-white">{result}</span>
                        <button
                            type="button"
                            onClick={copyResult}
                            className="px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 text-[10px] font-bold text-slate-500 dark:text-slate-300 hover:bg-white dark:hover:bg-slate-800"
                        >
                            {copied ? 'Tersalin' : 'Salin'}
                        </button>
                    </div>
                </div>
            </div>

            {error && (
                <p className="text-[11px] font-semibold text-rose-600 dark:text-rose-400">{error}</p>
            )}

            <div className="grid grid-cols-5 gap-1.5">
                {CALC_KEYS.map((key) => {
                    if (key.kind === 'mode') return null;
                    return (
                        <button
                            key={key.id}
                            type="button"
                            onClick={() => handleKey(key)}
                            className={`h-9 rounded-xl border text-[11px] font-extrabold tabular-nums transition-colors active:scale-95 ${KEY_TONE[key.tone] || KEY_TONE.slate}`}
                        >
                            {key.label}
                        </button>
                    );
                })}
            </div>

            {history.length > 0 && (
                <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-2.5">
                    <div className="text-[10px] font-extrabold uppercase tracking-wider text-slate-400 mb-1.5">Riwayat Terakhir</div>
                    <div className="space-y-1">
                        {history.map((item, index) => (
                            <div key={`${item.expression}-${index}`} className="flex items-center justify-between gap-2 text-[11px]">
                                <span className="truncate text-slate-500 dark:text-slate-400" title={item.expression}>{item.expression}</span>
                                <span className="shrink-0 font-bold tabular-nums text-slate-800 dark:text-slate-100">= {item.result}</span>
                            </div>
                        ))}
                    </div>
                </div>
            )}
        </div>
    );
}

function Scratchpad({ examId, questionId }) {
    const canvasRef = useRef(null);
    const drawingRef = useRef(false);
    const lastPointRef = useRef(null);
    const [color, setColor] = useState('#0f172a');
    const [thickness, setThickness] = useState(3);
    const [eraser, setEraser] = useState(false);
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

    const getContext = () => {
        const canvas = canvasRef.current;
        if (!canvas) return null;
        const ctx = canvas.getContext('2d');
        if (!ctx) return null;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        return ctx;
    };

    useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        canvas.width = CANVAS_WIDTH;
        canvas.height = CANVAS_HEIGHT;

        let saved = null;
        try {
            saved = window.sessionStorage.getItem(canvasKey);
        } catch {
            saved = null;
        }
        if (saved) {
            const image = new Image();
            image.onload = () => {
                ctx.clearRect(0, 0, canvas.width, canvas.height);
                ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
            };
            image.src = saved;
        }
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
            x: ((event.clientX - rect.left) / rect.width) * canvas.width,
            y: ((event.clientY - rect.top) / rect.height) * canvas.height,
        };
    };

    const startDraw = (event) => {
        const point = getPoint(event);
        const ctx = getContext();
        if (!point || !ctx) return;
        event.preventDefault();
        drawingRef.current = true;
        lastPointRef.current = point;
        canvasRef.current?.setPointerCapture?.(event.pointerId);
        ctx.globalCompositeOperation = eraser ? 'destination-out' : 'source-over';
        ctx.strokeStyle = eraser ? 'rgba(0,0,0,1)' : color;
        ctx.lineWidth = eraser ? thickness * 3 : thickness;
        ctx.beginPath();
        ctx.moveTo(point.x, point.y);
        ctx.lineTo(point.x + 0.01, point.y + 0.01);
        ctx.stroke();
    };

    const moveDraw = (event) => {
        if (!drawingRef.current) return;
        const point = getPoint(event);
        const ctx = getContext();
        if (!point || !ctx || !lastPointRef.current) return;
        ctx.globalCompositeOperation = eraser ? 'destination-out' : 'source-over';
        ctx.strokeStyle = eraser ? 'rgba(0,0,0,1)' : color;
        ctx.lineWidth = eraser ? thickness * 3 : thickness;
        ctx.beginPath();
        ctx.moveTo(lastPointRef.current.x, lastPointRef.current.y);
        ctx.lineTo(point.x, point.y);
        ctx.stroke();
        lastPointRef.current = point;
    };

    const endDraw = (event) => {
        if (!drawingRef.current) return;
        drawingRef.current = false;
        lastPointRef.current = null;
        canvasRef.current?.releasePointerCapture?.(event.pointerId);
        saveCanvas();
    };

    const clearCanvas = () => {
        const canvas = canvasRef.current;
        const ctx = getContext();
        if (!canvas || !ctx) return;
        ctx.clearRect(0, 0, canvas.width, canvas.height);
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

export default function ExamToolkit({ allowCalculator, allowScratchpad, examId, questionId, onClose, anchorRef }) {
    const [tab, setTab] = useState(allowCalculator ? 'calculator' : 'scratchpad');
    const [minimized, setMinimized] = useState(false);
    const [position, setPosition] = useState(null);
    const [panelSize, setPanelSize] = useState(null);
    const panelRef = useRef(null);
    const dragRef = useRef(null);
    const resizeRef = useRef(null);
    const activeTab = allowCalculator && allowScratchpad
        ? tab
        : (allowCalculator ? 'calculator' : 'scratchpad');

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
    }, [anchorRef, onClose]);

    if (!allowCalculator && !allowScratchpad) return null;
    if (typeof document === 'undefined') return null;

    return createPortal(
        <div
            ref={panelRef}
            className={`fixed z-[120] flex w-[min(92vw,22rem)] flex-col overflow-hidden rounded-2xl border border-slate-200/80 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-2xl shadow-slate-900/20 ring-1 ring-slate-900/5 dark:ring-white/5 ${minimized || panelSize ? '' : 'max-h-[min(80vh,38rem)]'}`}
            style={{
                ...(position ? { left: position.x, top: position.y, right: 'auto', bottom: 'auto' } : { right: 12, bottom: 80 }),
                ...(panelSize ? { width: panelSize.width, height: minimized ? 'auto' : panelSize.height } : {}),
            }}
        >
            <div className="flex select-none items-center justify-between gap-2 border-b border-slate-200 dark:border-slate-700 bg-slate-50/80 dark:bg-slate-800/60 px-3 py-2">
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

            {!minimized && (
                <div className="min-h-0 flex-1 overflow-y-auto p-3">
                    {allowCalculator && allowScratchpad && (
                        <div className="mb-3 grid grid-cols-2 gap-1 rounded-xl bg-slate-100 dark:bg-slate-800 p-1">
                            <button
                                type="button"
                                onClick={() => setTab('calculator')}
                                className={`rounded-lg px-2 py-1.5 text-[11px] font-extrabold ${activeTab === 'calculator' ? 'bg-white dark:bg-slate-900 text-indigo-700 dark:text-indigo-300 shadow-sm' : 'text-slate-500 dark:text-slate-400'}`}
                            >
                                Kalkulator
                            </button>
                            <button
                                type="button"
                                onClick={() => setTab('scratchpad')}
                                className={`rounded-lg px-2 py-1.5 text-[11px] font-extrabold ${activeTab === 'scratchpad' ? 'bg-white dark:bg-slate-900 text-indigo-700 dark:text-indigo-300 shadow-sm' : 'text-slate-500 dark:text-slate-400'}`}
                            >
                                Coretan
                            </button>
                        </div>
                    )}

                    {activeTab === 'calculator' && allowCalculator ? (
                        <Calculator />
                    ) : (
                        <Scratchpad key={questionId} examId={examId} questionId={questionId} />
                    )}
                </div>
            )}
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
