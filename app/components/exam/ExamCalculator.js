'use client';

import { useState } from 'react';

const CALC_HISTORY_LIMIT = 5;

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

export default function ExamCalculator() {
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
