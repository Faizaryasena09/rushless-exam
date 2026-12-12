'use client';

import { useEffect, useState, useMemo, useCallback, useRef, memo } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { Toaster, toast } from 'sonner';
import { useUser } from '@/app/context/UserContext';
import dynamic from 'next/dynamic';
import MatrixTable from '@/app/components/exam/MatrixTable';
import ImageLightbox from '@/app/components/exam/ImageLightbox';
import ExamToolkit from '@/app/components/exam/ExamToolkit';
import { MATRIX_TYPE, normalizeMatrixColumns, normalizeMatrixItems, parseMatrixAnswer, isMatrixAnswerComplete } from '@/app/lib/matrix';

const JoditEditor = dynamic(() => import('jodit-react'), { ssr: false });

// --- Custom Hook for Debouncing ---
function useDebounce(value, delay) {
  const [debouncedValue, setDebouncedValue] = useState(value);
  useEffect(() => {
    const handler = setTimeout(() => {
      setDebouncedValue(value);
    }, delay);
    return () => {
      clearTimeout(handler);
    };
  }, [value, delay]);
  return debouncedValue;
}

// --- Helper Functions ---
// Tabel pernyataan baru bisa "ada isinya" tapi belum lengkap, jadi tidak boleh
// dihitung selesai hanya karena answers[qid] tidak undefined.
const isQuestionAnswered = (question, answer) => {
  if (answer === undefined || answer === null || answer === '') return false;
  if (question?.question_type === MATRIX_TYPE) {
    return isMatrixAnswerComplete(answer, question.matrix_items);
  }
  return true;
};

/**
 * Bangun Range dari offset teks relatif terhadap container soal.
 * Dipakai CSS Custom Highlight API agar stabilo tidak mengubah DOM/matematika.
 */
const createTextRangeFromOffsets = (root, start, end) => {
  if (!root || typeof document === 'undefined') return null;
  const startOffset = Math.max(0, Math.min(start, end));
  const endOffset = Math.max(startOffset, Math.max(start, end));
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let position = 0;
  let startNode = null;
  let endNode = null;
  let startNodeOffset = 0;
  let endNodeOffset = 0;

  while (walker.nextNode()) {
    const node = walker.currentNode;
    const length = node.textContent.length;
    if (!startNode && startOffset <= position + length) {
      startNode = node;
      startNodeOffset = Math.max(0, startOffset - position);
    }
    if (!endNode && endOffset <= position + length) {
      endNode = node;
      endNodeOffset = Math.max(0, endOffset - position);
      break;
    }
    position += length;
  }

  if (!startNode || !endNode) return null;
  const range = document.createRange();
  range.setStart(startNode, Math.min(startNodeOffset, startNode.textContent.length));
  range.setEnd(endNode, Math.min(endNodeOffset, endNode.textContent.length));
  return range;
};

/**
 * Bangun ulang HTML soal dengan <mark> stabilo. Dihitung sebagai string React
 * supaya highlight tidak hilang saat timer/re-render halaman.
 */
const buildHighlightedHtml = (html, ranges = []) => {
  if (!html || !Array.isArray(ranges) || ranges.length === 0 || typeof document === 'undefined') {
    return html || '';
  }
  const container = document.createElement('div');
  container.innerHTML = html;

  [...ranges]
    .sort((a, b) => b.start - a.start)
    .forEach(item => {
      const range = createTextRangeFromOffsets(container, item.start, item.end);
      if (!range) return;
      const mark = document.createElement('mark');
      mark.className = item.color === 'green' ? 'exam-highlight-green' : 'exam-highlight-yellow';
      try {
        const contents = range.extractContents();
        mark.appendChild(contents);
        range.insertNode(mark);
      } catch {
        // Lewati range yang tidak bisa dibungkus dengan aman.
      }
    });

  return container.innerHTML;
};

const formatTime = (seconds) => {
  if (seconds === null || seconds < 0) return '00:00:00';
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  return [h, m, s].map(v => v.toString().padStart(2, '0')).join(':');
};

// --- Icons Component ---
const Icons = {
  Clock: () => (
    <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
    </svg>
  ),
  CheckCircle: () => (
    <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
    </svg>
  ),
  Shield: () => (
    <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z" />
    </svg>
  ),
  List: () => (
    <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01" />
    </svg>
  ),
  ArrowLeft: () => (
    <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M10 19l-7-7m0 0l7-7m-7 7h18" />
    </svg>
  ),
  ChevronRight: () => (
    <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M9 5l7 7-7 7" />
    </svg>
  ),
  ChevronLeft: () => (
    <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M15 19l-7-7 7-7" />
    </svg>
  ),
  Flag: ({ filled = false }) => (
    <svg className={`w-4 h-4 transition-all duration-300 ${filled ? 'fill-current' : 'fill-none'}`} viewBox="0 0 24 24" stroke="currentColor">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M3 21v-4m0 0V5a2 2 0 012-2h6.5l1 1H21l-3 6 3 6H11l-1-1H5a2 2 0 00-2 2z" />
    </svg>
  ),
  Grid: () => (
    <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M4 6a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2H6a2 2 0 01-2-2V6zM14 6a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2h-2a2 2 0 01-2-2V6zM4 16a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2H6a2 2 0 01-2-2v-2zM14 16a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2h-2a2 2 0 01-2-2v-2z" />
    </svg>
  ),
  Trash: () => (
    <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
    </svg>
  ),
  XCircle: () => (
    <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M10 14l2-2m0 0l2-2m-2 2l-2-2m2 2l2 2m7-2a9 9 0 11-18 0 9 9 0 0118 0z" />
    </svg>
  ),
  CheckCircleSmall: () => (
    <svg className="w-3 h-3 text-emerald-600 dark:text-emerald-400" fill="currentColor" viewBox="0 0 20 20">
      <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.707-9.293a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z" clipRule="evenodd" />
    </svg>
  ),
  Sidebar: () => (
    <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2" />
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M9 14l2 2 4-4" />
    </svg>
  ),
  Type: () => (
    <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M3 5h12M9 5v12m0 0H7m2 0h2M13 12h7m-3.5 0v5m0 0H15m1.5 0H18" />
    </svg>
  ),
  Layout: () => (
    <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M4 5h16M4 12h10M4 19h7" />
      <rect x="17" y="10" width="3" height="9" rx="1" strokeWidth="2" />
    </svg>
  ),
  Toolkit: () => (
    <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M9 7h6m-6 4h6m-6 4h2m4 0h2M5 3h14a2 2 0 012 2v14a2 2 0 01-2 2H5a2 2 0 01-2-2V5a2 2 0 012-2z" />
    </svg>
  ),
  Strike: () => (
    <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
      <path strokeLinecap="round" strokeLinejoin="round" d="M3 12h18M7 16c.7 1.2 2.3 2 5 2 2.8 0 4.5-1 4.5-2.5 0-1.6-1.7-2.2-4.5-2.7M17 8c-.7-1.2-2.3-2-5-2-2.5 0-4.1.8-4.5 2" />
    </svg>
  ),
  Refresh: () => (
    <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
    </svg>
  ),
  ZoomIn: () => (
    <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M21 21l-4.35-4.35M17 11a6 6 0 11-12 0 6 6 0 0112 0zM8 11h6m-3-3v6" />
    </svg>
  )
};

// --- Timer Component ---
const Timer = memo(({ timeLeft, isHidden, onToggle }) => {
  const isCritical = timeLeft !== null && timeLeft <= 300;

  if (isHidden) {
    return (
      <button
        onClick={onToggle}
        aria-label="Tampilkan sisa waktu ujian"
        aria-pressed={true}
        className={`flex items-center justify-center w-8 h-8 md:w-10 md:h-10 rounded-xl transition-all active:scale-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-slate-800 ${isCritical ? 'bg-red-100 text-red-600 dark:bg-red-900/30 dark:text-red-400' : 'bg-slate-100 text-slate-500 dark:bg-slate-700 dark:text-slate-400'}`}
        title="Klik untuk melihat sisa waktu"
      >
        <Icons.Clock />
      </button>
    );
  }

  return (
    <button
      type="button"
      onClick={onToggle}
      aria-label="Sembunyikan sisa waktu ujian"
      aria-pressed={false}
      className={`flex-shrink-0 flex items-center gap-1.5 md:gap-2 font-mono px-2 md:px-3 py-1 md:py-1.5 rounded-lg cursor-pointer select-none transition-all active:scale-95 hover:brightness-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-slate-800 ${isCritical ? 'bg-red-100 dark:bg-red-900/30 text-red-700 dark:text-red-400' : 'bg-slate-100 dark:bg-slate-700 text-slate-700 dark:text-slate-300'}`}
    >
      <span className="hidden sm:inline-block"><Icons.Clock /></span>
      <span className="text-xs md:text-sm font-bold tracking-wider tabular-nums">{formatTime(timeLeft)}</span>
    </button>
  );
});
Timer.displayName = 'Timer';

// --- Save Status Indicator Component ---
const SaveStatusIndicator = memo(({ status }) => {
  if (status === 'idle') return null;

  return (
    <div role="status" aria-live="polite" className={`flex items-center gap-2 px-3 py-1.5 rounded-full text-[10px] font-bold uppercase tracking-wider transition-all duration-300 animate-in fade-in slide-in-from-top-2 ${status === 'saving'
        ? 'bg-indigo-50 dark:bg-indigo-900/30 text-indigo-600 dark:text-indigo-400'
        : status === 'saved'
          ? 'bg-emerald-50 dark:bg-emerald-900/30 text-emerald-600 dark:text-emerald-400'
          : 'bg-red-50 dark:bg-red-900/30 text-red-600 dark:text-red-400'
      }`}>
      {status === 'saving' && (
        <>
          <svg className="w-3 h-3 animate-spin" viewBox="0 0 24 24">
            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none" />
            <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
          </svg>
          <span className="animate-pulse">Menyimpan...</span>
        </>
      )}
      {status === 'saved' && (
        <>
          <Icons.CheckCircleSmall />
          <span>Tersimpan di Server</span>
        </>
      )}
      {status === 'error' && (
        <>
          <Icons.XCircle />
          <span>Gagal Menyimpan</span>
        </>
      )}
    </div>
  );
});
SaveStatusIndicator.displayName = 'SaveStatusIndicator';

// --- Question Navigation Component ---
const QuestionNavigation = memo(({ questions, answers, doubtful, currentIndex, onSelect }) => {
  const answeredCount = questions.filter(q => isQuestionAnswered(q, answers[q.id])).length;
  const doubtfulCount = Object.values(doubtful).filter(v => v).length;
  const remainingCount = questions.length - answeredCount;
  const progress = (answeredCount / questions.length) * 100;

  return (
    <div className="exam-surface bg-white dark:bg-slate-800 rounded-3xl shadow-xl shadow-slate-200/50 dark:shadow-none border border-slate-200 dark:border-slate-700 overflow-hidden sticky top-24 transition-all">
      {/* Header with Progress */}
      <div className="exam-surface-soft relative p-5 border-b border-slate-100 dark:border-slate-700 bg-slate-50/30 dark:bg-slate-800/50">
        <div className="flex justify-between items-center mb-4">
          <div>
            <h3 className="text-sm font-black text-slate-900 dark:text-white uppercase tracking-tight">Status Progres</h3>
            <p className="text-[10px] font-bold text-slate-400 uppercase tracking-widest">{Math.round(progress)}% Selesai</p>
          </div>
          <div className="w-10 h-10 rounded-2xl bg-indigo-50 dark:bg-indigo-900/40 flex items-center justify-center text-indigo-600 dark:text-indigo-400">
            <Icons.Grid />
          </div>
        </div>
        <div className="h-1.5 w-full bg-slate-200 dark:bg-slate-700 rounded-full overflow-hidden">
          <div className="h-full bg-indigo-600 transition-all duration-700 ease-out" style={{ width: `${progress}%` }}></div>
        </div>
      </div>

      {/* Quick Stats Grid */}
      <div className="grid grid-cols-3 divide-x divide-slate-100 dark:divide-slate-700 border-b border-slate-100 dark:border-slate-700">
        <div className="p-4 text-center">
          <div className="text-lg font-black text-emerald-600 dark:text-emerald-400 leading-none">{answeredCount}</div>
          <div className="text-[8px] font-bold text-slate-400 uppercase mt-1">Dijawab</div>
        </div>
        <div className="p-4 text-center">
          <div className="text-lg font-black text-amber-500 leading-none">{doubtfulCount}</div>
          <div className="text-[8px] font-bold text-slate-400 uppercase mt-1">Ragu</div>
        </div>
        <div className="p-4 text-center">
          <div className="text-lg font-black text-slate-400 leading-none">{remainingCount}</div>
          <div className="text-[8px] font-bold text-slate-400 uppercase mt-1">Belum</div>
        </div>
      </div>

      {/* Question Grid */}
      <div className="p-5 max-h-[400px] overflow-y-auto scrollbar-thin scrollbar-thumb-slate-200 dark:scrollbar-thumb-slate-700">
        <div className="grid grid-cols-5 gap-2.5">
          {questions.map((q, index) => {
            const answered = isQuestionAnswered(q, answers[q.id]);
            const isDoubtful = doubtful[q.id];
            const isActive = index === currentIndex;

            let btnStyle = "relative h-11 w-full rounded-xl text-xs font-black transition-all active:scale-90 flex items-center justify-center border-2 ";

            if (isActive) {
              btnStyle += "bg-indigo-600 text-white border-indigo-600 shadow-lg shadow-indigo-100 dark:shadow-none ring-4 ring-indigo-500/10";
            } else if (isDoubtful) {
              btnStyle += "bg-amber-50 dark:bg-amber-900/20 text-amber-600 dark:text-amber-400 border-amber-200 dark:border-amber-800/50 hover:bg-amber-100";
            } else if (answered) {
              btnStyle += "bg-emerald-50 dark:bg-emerald-900/20 text-emerald-600 dark:text-emerald-400 border-emerald-200 dark:border-emerald-800/50 hover:bg-emerald-100";
            } else {
              btnStyle += "bg-white dark:bg-slate-800 text-slate-400 dark:text-slate-500 border-slate-100 dark:border-slate-700 hover:border-indigo-400 dark:hover:border-indigo-600";
            }

            return (
              <button
                key={q.id}
                onClick={() => onSelect(index)}
                className={btnStyle}
                aria-label={`Soal ${index + 1}${isActive ? ', sedang dikerjakan' : ''}${answered ? ', sudah dijawab' : ''}${isDoubtful ? ', ditandai ragu' : ''}`}
                aria-current={isActive ? 'true' : undefined}
              >
                {index + 1}
                {isDoubtful && <span className="absolute top-1 right-1 w-2 h-2 bg-amber-500 rounded-full border border-white dark:border-slate-800"></span>}
                {answered && !isDoubtful && <span className="absolute bottom-1 right-1"><Icons.CheckCircleSmall /></span>}
              </button>
            );
          })}
        </div>
      </div>

      {/* Legend / Key */}
      <div className="exam-surface-soft p-4 bg-slate-50 dark:bg-slate-800/50 border-t border-slate-100 dark:border-slate-700">
        <div className="flex flex-wrap gap-y-2 gap-x-4 items-center justify-center">
          <div className="flex items-center gap-1.5">
            <div className="w-2.5 h-2.5 rounded-full bg-emerald-500"></div>
            <span className="text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase">Sudah</span>
          </div>
          <div className="flex items-center gap-1.5">
            <div className="w-2.5 h-2.5 rounded-full bg-amber-500"></div>
            <span className="text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase">Ragu</span>
          </div>
          <div className="flex items-center gap-1.5">
            <div className="w-2.5 h-2.5 rounded-full bg-slate-300 dark:bg-slate-600"></div>
            <span className="text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase">Belum</span>
          </div>
        </div>
      </div>
    </div>
  );
});

QuestionNavigation.displayName = 'QuestionNavigation';


// --- Finish Confirmation Modal ---
const FinishConfirmationModal = ({ isOpen, onClose, onConfirm, questions, answers, requireAllAnswered }) => {
  if (!isOpen) return null;

  const unansweredQuestions = questions.filter(q => !isQuestionAnswered(q, answers[q.id]));
  const isComplete = unansweredQuestions.length === 0;
  const blockSubmit = requireAllAnswered && !isComplete;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-slate-900/50 backdrop-blur-sm transition-opacity" onClick={onClose}></div>
      <div className="bg-white dark:bg-slate-800 rounded-2xl shadow-xl w-full max-w-md relative z-10 overflow-hidden transform transition-all scale-100">
        <div className="p-6">
          <div className="w-12 h-12 rounded-full bg-indigo-100 dark:bg-indigo-900/40 flex items-center justify-center mb-4 mx-auto text-indigo-600 dark:text-indigo-400">
            <Icons.CheckCircle />
          </div>
          <h3 className="text-xl font-bold text-slate-800 dark:text-slate-100 text-center mb-2">
            Selesai Ujian?
          </h3>

          {!isComplete ? (
            <div className={`${blockSubmit ? 'bg-red-50 dark:bg-red-900/20 border-red-200 dark:border-red-700' : 'bg-amber-50 dark:bg-amber-900/20 border-amber-200 dark:border-amber-700'} border rounded-lg p-4 mb-6`}>
              <div className="flex items-start gap-3">
                <div className={`${blockSubmit ? 'text-red-600 dark:text-red-400' : 'text-amber-600 dark:text-amber-400'} mt-0.5`}><Icons.Flag /></div>
                <div>
                  <h4 className={`font-bold ${blockSubmit ? 'text-red-800 dark:text-red-300' : 'text-amber-800 dark:text-amber-300'} text-sm`}>
                    {blockSubmit ? '⛔ Harus jawab semua soal terlebih dahulu!' : 'Masih ada soal yang belum dijawab!'}
                  </h4>
                  <p className={`${blockSubmit ? 'text-red-700 dark:text-red-400' : 'text-amber-700 dark:text-amber-400'} text-sm mt-1`}>
                    Anda belum menjawab <span className="font-bold">{unansweredQuestions.length}</span> dari <span className="font-bold">{questions.length}</span> soal.
                  </p>
                  {blockSubmit && (
                    <p className="text-red-700 dark:text-red-400 text-xs mt-2 font-medium">
                      Ujian ini mengharuskan semua soal dijawab sebelum bisa dikumpulkan.
                    </p>
                  )}
                  {!blockSubmit && (
                    <p className="text-amber-700 dark:text-amber-400 text-xs mt-2">
                      Sebaiknya periksa kembali jawaban Anda sebelum mengumpulkan.
                    </p>
                  )}
                </div>
              </div>
            </div>
          ) : (
            <p className="text-slate-600 dark:text-slate-400 text-center mb-6">
              Anda telah menjawab semua soal. Apakah Anda yakin ingin mengakhiri ujian ini? Jawaban tidak dapat diubah setelah dikirim.
            </p>
          )}

          <div className="flex gap-3">
            <button
              onClick={onClose}
              className="flex-1 px-4 py-2.5 bg-white dark:bg-slate-700 border border-slate-300 dark:border-slate-600 rounded-xl text-slate-700 dark:text-slate-300 font-semibold hover:bg-slate-50 dark:hover:bg-slate-600 transition-colors"
            >
              Batal &amp; Periksa
            </button>
            <button
              onClick={onConfirm}
              disabled={blockSubmit}
              className={`flex-1 px-4 py-2.5 rounded-xl font-semibold transition-colors shadow-lg ${blockSubmit
                  ? 'bg-slate-200 dark:bg-slate-700 text-slate-400 dark:text-slate-500 cursor-not-allowed shadow-none'
                  : 'bg-emerald-600 text-white hover:bg-emerald-700 shadow-emerald-100 dark:shadow-emerald-900/30'
                }`}
            >
              Ya, Selesaikan
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};


const DEFAULT_LAYOUT_SETTINGS = {
  template: 'default',
  fontSize: 'md',
  fontScale: 'default',
  navPosition: 'right',
  contentWidth: 'standard',
  screenTheme: 'light',
  answerLayout: 'stacked',
};

const LAYOUT_PRESETS = [
  {
    id: 'default',
    label: 'Standar',
    desc: 'Default asli Rushless',
    values: { template: 'default', fontSize: 'md', navPosition: 'right', contentWidth: 'standard', screenTheme: 'light', answerLayout: 'stacked' },
  },
  {
    id: 'focus',
    label: 'Fokus',
    desc: 'Drawer + area terpusat',
    values: { template: 'focus', fontSize: 'md', navPosition: 'drawer', contentWidth: 'focus', screenTheme: 'light', answerLayout: 'stacked' },
  },
  {
    id: 'left',
    label: 'Navigasi Kiri',
    desc: 'Panel sticky di kiri',
    values: { template: 'left', fontSize: 'md', navPosition: 'left', contentWidth: 'standard', screenTheme: 'light', answerLayout: 'stacked' },
  },
  {
    id: 'split',
    label: 'Split Soal–Jawaban',
    desc: 'Soal & jawaban berdampingan',
    values: { template: 'split', fontSize: 'md', navPosition: 'right', contentWidth: 'standard', screenTheme: 'light', answerLayout: 'split' },
  },
  {
    id: 'warm',
    label: 'Kertas Nyaman',
    desc: 'Latar krem hangat',
    values: { template: 'warm', fontSize: 'md', navPosition: 'right', contentWidth: 'standard', screenTheme: 'warm', answerLayout: 'stacked' },
  },
];

const LAYOUT_STORAGE_PREFIX = 'exam_layout_';

const TEMP_TOOL_STORAGE_PREFIXES = [
  'exam_highlights_',
  'exam_strikes_',
  'exam_scratch_canvas_',
  'exam_scratch_notes_',
];

/** Hapus stabilo, coretan opsi, kanvas, dan catatan sementara setelah submit. */
const clearTemporaryExamTools = (examId) => {
  if (typeof window === 'undefined') return;
  TEMP_TOOL_STORAGE_PREFIXES.forEach(prefix => {
    try {
      window.sessionStorage.removeItem(`${prefix}${examId}`);
    } catch {
      // sessionStorage bisa diblokir; state React tetap dibersihkan saat unmount.
    }
  });
};

export default function ExamTakingPage() {
  const router = useRouter();
  const params = useParams();
  const examId = params.id;
  const { user } = useUser();
  // Halaman ujian hanya menampilkan nama lengkap peserta, bukan username.
  const participantName = user?.name?.trim() || 'Peserta';

  const [examDetails, setExamDetails] = useState(null);
  const [attemptDetails, setAttemptDetails] = useState(null);
  const [timeLeft, setTimeLeft] = useState(null);
  const [questions, setQuestions] = useState([]);
  const [currentQuestionIndex, setCurrentQuestionIndex] = useState(0);
  const [answers, setAnswers] = useState({});
  const [doubtfulAnswers, setDoubtfulAnswers] = useState({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [saveStatus, setSaveStatus] = useState('idle'); // 'idle', 'saving', 'saved', 'error'
  const [isDesktopSidebarOpen, setIsDesktopSidebarOpen] = useState(true);
  const [layoutSettings, setLayoutSettings] = useState(DEFAULT_LAYOUT_SETTINGS);
  const [layoutReady, setLayoutReady] = useState(false);
  const [showLayoutMenu, setShowLayoutMenu] = useState(false);
  const layoutMenuRef = useRef(null);
  const [highlights, setHighlights] = useState({});
  const [strikeMap, setStrikeMap] = useState({});
  const [reviewToolsReady, setReviewToolsReady] = useState(false);
  const [highlightToolbar, setHighlightToolbar] = useState(null);
  const questionTextRef = useRef(null);
  const [showToolkit, setShowToolkit] = useState(false);
  const toolkitRef = useRef(null);
  const fontSize = layoutSettings.fontSize;
  const [isOnline, setIsOnline] = useState(true);
  const [isTimerHidden, setIsTimerHidden] = useState(false);
  const [contentZoom, setContentZoom] = useState(100);
  const [lightboxImage, setLightboxImage] = useState(null);
  const questionCardRef = useRef(null);

  // --- Derived State (Must be before hooks that use these) ---
  const currentQuestion = questions[currentQuestionIndex];
  const supportsCssHighlights = typeof CSS !== 'undefined'
    && Boolean(CSS.highlights)
    && typeof window.Highlight !== 'undefined';
  const highlightedQuestionHtml = useMemo(() => {
    const originalHtml = currentQuestion?.question_text || '';
    if (supportsCssHighlights) return originalHtml;
    return buildHighlightedHtml(
      originalHtml,
      highlights[String(currentQuestion?.id)] || []
    );
  }, [currentQuestion?.id, currentQuestion?.question_text, highlights, supportsCssHighlights]);

  // Font Size Classes Mapping
  const fontSizeClasses = {
    sm: { question: 'text-base', options: 'text-sm' },
    md: { question: 'text-lg md:text-xl', options: 'text-base' },
    lg: { question: 'text-xl md:text-2xl', options: 'text-lg' },
    xl: { question: 'text-2xl md:text-3xl', options: 'text-xl' }
  };
  // Skala eksplisit dari panel Tampilan/Layout. Default tetap memakai
  // fontSizeClasses lama agar tampilan awal 100% sama seperti sebelumnya.
  const layoutFontSizeClasses = {
    sm: { question: 'text-sm', options: 'text-xs' },
    md: { question: 'text-base', options: 'text-sm' },
    lg: { question: 'text-lg', options: 'text-base' },
    xl: { question: 'text-xl', options: 'text-lg' }
  };
  const fsClasses = layoutSettings.fontScale && layoutSettings.fontScale !== 'default'
    ? (layoutFontSizeClasses[layoutSettings.fontScale] || layoutFontSizeClasses.md)
    : (fontSizeClasses[fontSize] || fontSizeClasses.md);

  const allowCalculator = Boolean(examDetails?.allow_calculator);
  const allowScratchpad = Boolean(examDetails?.allow_scratchpad);

  const applyLayoutPreset = useCallback((preset) => {
    setLayoutSettings({ ...DEFAULT_LAYOUT_SETTINGS, ...preset.values });
    setIsDesktopSidebarOpen(preset.values.navPosition !== 'drawer');
    setIsSidebarVisible(false);
    setShowLayoutMenu(false);
  }, []);

  const updateLayoutSettings = useCallback((patch) => {
    if (patch.navPosition) {
      setIsDesktopSidebarOpen(patch.navPosition !== 'drawer');
      if (patch.navPosition === 'drawer') setIsSidebarVisible(false);
    }
    setLayoutSettings(prev => ({ ...prev, ...patch, template: patch.template ?? 'custom' }));
  }, []);

  const resetLayoutSettings = useCallback(() => {
    setLayoutSettings(DEFAULT_LAYOUT_SETTINGS);
    setIsDesktopSidebarOpen(true);
    setIsSidebarVisible(false);
    setContentZoom(100);
    setShowLayoutMenu(false);
  }, []);

  // Muat preferensi tampilan sementara. Tidak ada request ke server.
  useEffect(() => {
    let saved = null;
    try {
      const raw = window.sessionStorage.getItem(`${LAYOUT_STORAGE_PREFIX}${examId}`);
      if (raw) saved = JSON.parse(raw);
    } catch {
      // sessionStorage bisa diblokir; state React tetap menjadi fallback memori.
    }
    if (saved && typeof saved === 'object') {
      setLayoutSettings(prev => ({ ...prev, ...saved }));
    }
    setLayoutReady(true);
  }, [examId]);

  // Simpan hanya di sessionStorage — sementara dan tidak menyentuh database.
  useEffect(() => {
    if (!layoutReady) return;
    try {
      window.sessionStorage.setItem(`${LAYOUT_STORAGE_PREFIX}${examId}`, JSON.stringify(layoutSettings));
    } catch {
      // Diamkan saja; fallback memori tetap aktif sampai tab ditutup.
    }
  }, [layoutReady, layoutSettings, examId]);

  // Stabilo & coret opsi: hanya sessionStorage, per ujian.
  useEffect(() => {
    try {
      const rawHighlights = window.sessionStorage.getItem(`exam_highlights_${examId}`);
      const rawStrikes = window.sessionStorage.getItem(`exam_strikes_${examId}`);
      setHighlights(rawHighlights ? JSON.parse(rawHighlights) : {});
      setStrikeMap(rawStrikes ? JSON.parse(rawStrikes) : {});
    } catch {
      setHighlights({});
      setStrikeMap({});
    }
    setReviewToolsReady(true);
  }, [examId]);

  useEffect(() => {
    if (!reviewToolsReady) return;
    try {
      window.sessionStorage.setItem(`exam_highlights_${examId}`, JSON.stringify(highlights));
    } catch {
      // fallback memori
    }
  }, [highlights, reviewToolsReady, examId]);

  useEffect(() => {
    if (!reviewToolsReady) return;
    try {
      window.sessionStorage.setItem(`exam_strikes_${examId}`, JSON.stringify(strikeMap));
    } catch {
      // fallback memori
    }
  }, [strikeMap, reviewToolsReady, examId]);

  // Browser modern: stabilo via CSS Custom Highlight API agar DOM & seleksi
  // native tidak disentuh. Browser lama memakai fallback <mark> di HTML.
  useEffect(() => {
    if (!supportsCssHighlights) return undefined;
    const clear = () => {
      CSS.highlights.delete('exam-yellow');
      CSS.highlights.delete('exam-green');
    };
    clear();

    const container = questionTextRef.current;
    if (!container || !currentQuestion?.id) return clear;

    const ranges = highlights[String(currentQuestion.id)] || [];
    const yellow = [];
    const green = [];
    ranges.forEach(item => {
      const range = createTextRangeFromOffsets(container, item.start, item.end);
      if (!range) return;
      if (item.color === 'green') green.push(range);
      else yellow.push(range);
    });

    if (yellow.length > 0) CSS.highlights.set('exam-yellow', new window.Highlight(...yellow));
    if (green.length > 0) CSS.highlights.set('exam-green', new window.Highlight(...green));
    return clear;
  }, [supportsCssHighlights, highlights, currentQuestion?.id, highlightedQuestionHtml, fontSize, contentZoom]);

  // Tutup popover saat klik di luar atau menekan Escape.
  useEffect(() => {
    if (!showLayoutMenu) return undefined;
    const handlePointerDown = (event) => {
      if (layoutMenuRef.current && !layoutMenuRef.current.contains(event.target)) {
        setShowLayoutMenu(false);
      }
    };
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') setShowLayoutMenu(false);
    };
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [showLayoutMenu]);

  const handleQuestionTextSelection = useCallback(() => {
    const container = questionTextRef.current;
    if (!container || !currentQuestion?.id) return;
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) return;
    const range = selection.getRangeAt(0);
    if (range.collapsed || !container.contains(range.commonAncestorContainer)) {
      setHighlightToolbar(null);
      return;
    }

    const prefix = document.createRange();
    prefix.selectNodeContents(container);
    prefix.setEnd(range.startContainer, range.startOffset);
    const start = prefix.toString().length;
    prefix.setEnd(range.endContainer, range.endOffset);
    const end = prefix.toString().length;
    if (end <= start) return;

    const rect = range.getBoundingClientRect();
    setHighlightToolbar({
      questionId: currentQuestion.id,
      start,
      end,
      x: rect.left + rect.width / 2,
      y: rect.top,
    });
  }, [currentQuestion?.id]);

  const applyTextHighlight = useCallback((color) => {
    if (!highlightToolbar || highlightToolbar.questionId !== currentQuestion?.id) return;
    const qid = String(currentQuestion.id);
    setHighlights(prev => {
      const next = [...(prev[qid] || []), {
        start: highlightToolbar.start,
        end: highlightToolbar.end,
        color,
      }].slice(-60);
      return { ...prev, [qid]: next };
    });
    setHighlightToolbar(null);
  }, [highlightToolbar, currentQuestion?.id]);

  const removeTextHighlight = useCallback(() => {
    if (!highlightToolbar || highlightToolbar.questionId !== currentQuestion?.id) return;
    const qid = String(currentQuestion.id);
    const { start, end } = highlightToolbar;
    setHighlights(prev => ({
      ...prev,
      [qid]: (prev[qid] || []).filter(item => !(item.end > start && item.start < end)),
    }));
    setHighlightToolbar(null);
  }, [highlightToolbar, currentQuestion?.id]);

  const toggleStrike = useCallback((questionId, optionKey) => {
    const qid = String(questionId);
    setStrikeMap(prev => {
      const keys = new Set(prev[qid] || []);
      if (keys.has(optionKey)) keys.delete(optionKey);
      else keys.add(optionKey);
      return { ...prev, [qid]: [...keys] };
    });
  }, []);

  // Elemen soal di-memo agar perubahan state mini-toolbar tidak membuat ulang
  // DOM soal. Ini menjaga seleksi teks native (biru) tetap terlihat.
  const questionTextElement = useMemo(() => (
    <div
      ref={questionTextRef}
      onMouseUp={handleQuestionTextSelection}
      onTouchEnd={() => window.setTimeout(handleQuestionTextSelection, 0)}
      className={`${fsClasses.question} font-medium text-slate-800 dark:text-slate-100 leading-relaxed overflow-x-auto custom-content-wrapper transition-all duration-300 min-w-0 break-words`}
      style={{ zoom: `${contentZoom}%` }}
      dangerouslySetInnerHTML={{ __html: highlightedQuestionHtml }}
    />
  ), [fsClasses.question, contentZoom, highlightedQuestionHtml, handleQuestionTextSelection]);

  const navPosition = layoutSettings.navPosition;
  const isSplitAnswer = layoutSettings.answerLayout === 'split';
  const showDesktopNav = navPosition !== 'drawer' && isDesktopSidebarOpen;
  const contentWidthClass = layoutSettings.contentWidth === 'focus'
    ? 'max-w-3xl'
    : layoutSettings.contentWidth === 'full'
      ? 'max-w-none'
      : 'max-w-7xl';
  const layoutThemeClass = layoutSettings.screenTheme === 'dark'
    ? 'dark'
    : layoutSettings.screenTheme === 'warm'
      ? 'exam-warm'
      : '';

  // Jawaban tabel pernyataan disimpan sebagai JSON string, jadi di-decode di sini
  // supaya tabel bisa menerima objek biasa.
  const matrixChoice = useMemo(
    () => parseMatrixAnswer(answers[currentQuestion?.id]),
    [answers, currentQuestion?.id]
  );

  // --- Zoom gambar soal ---
  // Gambar dirender lewat dangerouslySetInnerHTML, jadi klik ditangkap lewat
  // event delegation. Hanya gambar di dalam konten soal yang bisa di-zoom,
  // bukan ikon atau avatar.
  const openImageElement = useCallback((img) => {
    const src = img.currentSrc || img.src;
    if (!src) return;
    const altText = (img.getAttribute('alt') || '').trim();
    setLightboxImage({ src, alt: altText || 'Gambar soal' });
  }, []);

  const openLightboxFromEvent = useCallback((event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const img = target.closest('img');
    if (!img || !img.closest('.custom-content-wrapper')) return;
    // Hentikan bubbling supaya klik gambar di dalam opsi tidak ikut
    // memilih jawaban.
    event.preventDefault();
    event.stopPropagation();
    openImageElement(img);
  }, [openImageElement]);

  const handleQuestionAreaKeyDown = useCallback((event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    const target = event.target;
    if (!(target instanceof Element) || target.tagName !== 'IMG') return;
    event.preventDefault();
    event.stopPropagation();
    openImageElement(target);
  }, [openImageElement]);

  const hasContentImages = useMemo(() => {
    if (!currentQuestion) return false;
    const parts = [currentQuestion.question_text || ''];
    if (Array.isArray(currentQuestion.options)) {
      currentQuestion.options.forEach((option) => parts.push(option?.text || ''));
    }
    if (Array.isArray(currentQuestion.matrix_items)) {
      currentQuestion.matrix_items.forEach((item) => parts.push(item?.text || ''));
    }
    if (Array.isArray(currentQuestion.options?.pairs)) {
      currentQuestion.options.pairs.forEach((pair) => parts.push(pair?.p || ''));
    }
    return /<img[\s>]/i.test(parts.join(' '));
  }, [currentQuestion]);

  // Gambar dari HTML soal belum punya atribut aksesibilitas. Lengkapi supaya
  // bisa difokus dengan Tab dan dibuka dengan Enter/Space.
  useEffect(() => {
    const root = questionCardRef.current;
    if (!root) return undefined;

    const decorate = () => {
      root.querySelectorAll('.custom-content-wrapper img').forEach((img) => {
        if (img.dataset.zoomReady === '1') return;
        img.dataset.zoomReady = '1';
        img.tabIndex = 0;
        img.setAttribute('role', 'button');
        img.setAttribute('decoding', 'async');
        const altText = (img.getAttribute('alt') || '').trim();
        img.setAttribute('aria-label', `Perbesar gambar${altText ? `: ${altText}` : ''}`);
        img.setAttribute('title', 'Klik untuk memperbesar gambar');
      });
    };

    decorate();
    const observer = new MutationObserver(decorate);
    observer.observe(root, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [currentQuestion?.id]);


  // Instruction State
  const [showInstructionsScreen, setShowInstructionsScreen] = useState(false);
  const [startingExam, setStartingExam] = useState(false);
  const [showTokenModal, setShowTokenModal] = useState(false);
  const [tokenInput, setTokenInput] = useState('');

  const [branding, setBranding] = useState({ site_name: 'Rushless Exam', site_logo: '/favicon.ico' });
  const [isSidebarVisible, setIsSidebarVisible] = useState(false);
  const editorRef = useRef(null);

  const editorConfig = useMemo(() => ({
    readonly: false,
    toolbar: true,
    placeholder: 'Tulis jawaban esai Anda di sini...',
    height: 300,
    hidePoweredByJodit: true,
    buttons: ['bold', 'italic', 'underline', 'strikethrough', '|', 'ul', 'ol', '|', 'font', 'fontsize', 'brush', 'paragraph', '|', 'image', 'table', 'link', '|', 'align', 'undo', 'redo', '|', 'hr', 'eraser', 'fullsize']
  }), []);
  const finishExamHandled = useRef(false);
  const initExamRef = useRef(false);
  // Menahan enforceRushlessSafer supaya hanya dieksekusi sekali (lihat fungsinya).
  const secureBrowserCheckedRef = useRef(false);
  const [showTimeAddedAlert, setShowTimeAddedAlert] = useState(false);

  // Modal State
  const [showFinishModal, setShowFinishModal] = useState(false);
  const [isViolationLocked, setIsViolationLocked] = useState(false);

  // Instruction confirmation state (persisted per-exam in localStorage)
  const [instructionsConfirmed, setInstructionsConfirmed] = useState(false);
  const lsConfirmKey = `exam_instructions_ack_${examId}`;

  // Jawaban juga dicerminkan ke localStorage sebagai cadangan terakhir,
  // supaya tidak hilang saat tab ditutup / koneksi putus.
  const lsAnswersKey = `exam_answers_backup_${examId}`;

  // Flush semua jawaban ke server (dipakai saat unload / sebelum menutup halaman)
  const flushAnswersBeacon = useCallback(() => {
    if (typeof window === 'undefined') return;
    try {
      const raw = window.localStorage.getItem(`exam_answers_backup_${examId}`);
      if (!raw) return;
      const payload = JSON.parse(raw);
      if (!payload || Object.keys(payload).length === 0) return;

      const blob = new Blob(
        [JSON.stringify({ examId: Number(examId), answers: payload })],
        { type: 'application/json' }
      );
      if (navigator.sendBeacon) {
        navigator.sendBeacon('/api/exams/temporary-answer', blob);
      }
    } catch (e) {
      // diam-diam saja,Answers tetap ada di state & akan terkirim saat submit
    }
  }, [examId]);

  const logAction = useCallback(async (actionType, description) => {
    if (!attemptDetails?.id) return;
    try {
      const res = await fetch('/api/exams/logs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          attemptId: attemptDetails.id,
          actionType,
          description
        })
      });

      if (res.ok) {
        const data = await res.json();
        if (data.locked) {
          setIsViolationLocked(true);
        }
      }
    } catch (err) {
      console.error("Failed to log action:", err);
    }
  }, [attemptDetails?.id]);

  // --- Handlers (Must be before Effects) ---
  const submitExam = useCallback(async (isAutoSubmit = false) => {
    if (finishExamHandled.current) return;
    finishExamHandled.current = true;

    // Close modal if open
    setShowFinishModal(false);

    if (isAutoSubmit) {
      alert('Time is up! Your answers will be submitted automatically.');
    }

    try {
      logAction('SUBMIT', isAutoSubmit ? 'Dikumpulkan otomatis oleh sistem (Waktu habis)' : 'Dikumpulkan secara manual oleh siswa');
      const response = await fetch('/api/exams/submit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ examId, answers, attemptId: attemptDetails.id, isForce: isAutoSubmit }),
      });

      const resultData = await response.json();
      if (!response.ok) throw new Error(resultData.message || 'Failed to submit exam.');

      // Clear instruction confirmation + backup jawaban untuk exam ini on successful submit
      if (typeof window !== 'undefined') {
        localStorage.removeItem(`exam_instructions_ack_${examId}`);
        localStorage.removeItem(`exam_answers_backup_${examId}`);
        clearTemporaryExamTools(examId);
      }

      // Improved check: handles true, 1, or "1" from database response OR falling back to local state
      const backendShowResult = resultData.show_result;
      const shouldShowResult = backendShowResult === true ||
        backendShowResult === 1 ||
        String(backendShowResult) === '1' ||
        (backendShowResult === undefined && (
          examDetails?.show_result === true ||
          examDetails?.show_result === 1 ||
          String(examDetails?.show_result) === '1'
        ));

      // If we need to show results, we navigate FIRST and do NOT send quit signals yet.
      // The quit signal will be handled by the exit button on the results page.
      if (shouldShowResult && attemptDetails?.id) {
        router.push(`/dashboard/exams/hasil/${attemptDetails.id}`);
        return; // EXIT early, do not trigger quit signals or dashboard navigation
      }

      // -------------------------------------------------------------------------
      // ONLY IF NOT SHOWING RESULTS: Trigger Quit Signals
      // -------------------------------------------------------------------------

      // Notify Safe Browser or Android app if running inside it
      if (window.chrome && window.chrome.webview) {
        window.chrome.webview.postMessage('submit_success');
      }

      if (window.RushlessSafer && typeof window.RushlessSafer.finishExam === 'function') {
        window.RushlessSafer.finishExam();
        return;
      } else if (window.SafeExamBrowser && typeof window.SafeExamBrowser.quit === 'function') {
        window.SafeExamBrowser.quit();
        return;
      } else if (navigator.userAgent.toLowerCase().includes('seb')) {
        window.location.href = "/seb-quit-signal";
        return;
      } else if (navigator.userAgent.toLowerCase().includes('geschool-secure') || navigator.userAgent.toLowerCase().includes('gsms')) {
        window.location.href = "geschool://close";
        return;
      }

      router.push('/dashboard/exams');
    } catch (err) {
      alert(`Error: ${err.message}`);
      finishExamHandled.current = false;
    }
  }, [examId, answers, router, attemptDetails, logAction, examDetails?.show_result]);

  // Pengaman jawaban: kirim jawaban yang ada di memory ke server tanpa
  // langsung berpindah halaman. Aman dipanggil saat attempt sudah completed
  // karena server memakai upsert dan tidak menimpa skor.
  const submitAnswersSafeguard = useCallback(() => {
    if (!attemptDetails?.id) return;
    try {
      fetch('/api/exams/submit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          examId: Number(examId),
          answers,
          attemptId: attemptDetails.id,
          isForce: true
        }),
        keepalive: true
      }).catch(() => {});
    } catch (e) {
      // abaikan
    }
  }, [examId, answers, attemptDetails?.id]);

  // Disimpan lewat ref supaya handler SSE tidak perlu re-subscribe
  // setiap kali ada jawaban yang berubah.
  const safeguardRef = useRef(() => {});
  useEffect(() => {
    safeguardRef.current = submitAnswersSafeguard;
  });

  const handleFinishRequest = () => {
    setShowFinishModal(true);
  };

  const startExamProcess = useCallback(async (settingsData) => {
    setStartingExam(true);
    setError(null);

    const payload = { examId };
    if (settingsData?.require_token) {
      payload.token = tokenInput;
    }

    try {
      const [attemptRes, questionsRes, tempAnswersRes] = await Promise.all([
        fetch('/api/exams/start-attempt', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        }),
        fetch(`/api/exams/questions?exam_id=${examId}`),
        fetch(`/api/exams/temporary-answer?exam_id=${examId}`)
      ]);

      if (!attemptRes.ok) {
        const apiMessage = (await attemptRes.json()).message;
        throw new Error(apiMessage || (settingsData?.require_token
          ? 'Token Ujian tidak valid atau sudah kadaluarsa.'
          : 'Could not start exam.'));
      }
      if (!questionsRes.ok) throw new Error((await questionsRes.json()).message || 'Could not fetch questions.');

      const attemptData = await attemptRes.json();
      const questionsData = await questionsRes.json();

      setExamDetails(settingsData);
      setAttemptDetails(attemptData.attempt);
      setIsViolationLocked(!!attemptData.attempt.is_violation_locked);
      setTimeLeft(attemptData.initial_seconds_left);
      setQuestions(questionsData);

      if (attemptData.attempt.last_question_index) setCurrentQuestionIndex(attemptData.attempt.last_question_index);

      // Log start/resume
      await fetch('/api/exams/logs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          attemptId: attemptData.attempt.id,
          actionType: 'START',
          description: attemptData.status === 'resumed' ? 'Sesi ujian dilanjutkan (Resume)' : 'Sesi ujian dimulai'
        })
      });

      if (attemptData.attempt.doubtful_questions) {
        try {
          const doubtful = typeof attemptData.attempt.doubtful_questions === 'string'
            ? JSON.parse(attemptData.attempt.doubtful_questions)
            : attemptData.attempt.doubtful_questions;
          setDoubtfulAnswers(doubtful || {});
        } catch (e) {
          console.error("Failed to parse doubtful questions:", e);
          setDoubtfulAnswers({});
        }
      }
      if (tempAnswersRes.ok) {
        const serverAnswers = (await tempAnswersRes.json()) || {};
        // Gabungkan dengan cadangan localStorage (kasinirhaven't terkirim
        // sebelumnya karena koneksi putus / tab ditutup mendadak)
        let recovered = {};
        try {
          const raw = window.localStorage.getItem(`exam_answers_backup_${examId}`);
          if (raw) recovered = JSON.parse(raw) || {};
        } catch (e) {
          recovered = {};
        }

        const missing = {};
        Object.keys(recovered).forEach(qid => {
          const val = recovered[qid];
          if (val === null || val === undefined || val === '') return;
          if (serverAnswers[qid] === undefined || serverAnswers[qid] === null || serverAnswers[qid] === '') {
            missing[qid] = val;
          }
        });

        const merged = { ...recovered, ...serverAnswers };
        // Buang kunci yang memang dikosongkan siswa
        Object.keys(merged).forEach(qid => {
          if (merged[qid] === null || merged[qid] === undefined || merged[qid] === '') delete merged[qid];
        });
        setAnswers(merged);

        // Kirim ulang jawaban yang berhasil dipulihkan ke server
        if (Object.keys(missing).length > 0) {
          fetch('/api/exams/temporary-answer', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ examId: Number(examId), answers: missing }),
          }).catch(() => {});
          console.log('[Exam] Memulihkan jawaban dari backup lokal:', Object.keys(missing).length);
        }
      }

      setShowInstructionsScreen(false); // Hide instructions
      setShowTokenModal(false); // Hide token modal
      setTokenInput(''); // Clear token input
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
      setStartingExam(false);
    }
  }, [examId, tokenInput, setCurrentQuestionIndex, setQuestions, setAttemptDetails, setIsViolationLocked, setTimeLeft, setAnswers, setDoubtfulAnswers]);

  const updateAttemptState = useCallback(async (dataToUpdate) => {
    if (!attemptDetails?.id) return;
    try {
      await fetch('/api/exams/update-attempt', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          attemptId: attemptDetails.id,
          ...dataToUpdate
        })
      });
    } catch (err) {
      console.error("Failed to update attempt state:", err);
    }
  }, [attemptDetails?.id]);

  const handleAnswerSelect = useCallback(async (questionId, option) => {
    const qIndex = questions.findIndex(q => q.id === questionId);
    const qType = questions[qIndex].question_type || 'multiple_choice';
    let newAnswer;

    if (qType === 'multiple_choice_complex') {
      const currentAnswer = answers[questionId] || '';
      const selectedOptions = currentAnswer ? currentAnswer.split(',') : [];
      if (selectedOptions.includes(option)) {
        newAnswer = selectedOptions.filter(o => o !== option).sort().join(',');
      } else {
        newAnswer = [...selectedOptions, option].sort().join(',');
      }
    } else {
      newAnswer = option;
    }

    logAction('ANSWER', `Memperbarui jawaban untuk soal nomor ${qIndex + 1}`);
    setAnswers((prev) => {
      if (!newAnswer) {
        const next = { ...prev };
        delete next[questionId];
        return next;
      }
      return { ...prev, [questionId]: newAnswer };
    });

    try {
      setSaveStatus('saving');
      const response = await fetch('/api/exams/temporary-answer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ examId, questionId, selectedOption: newAnswer || null }),
      });
      if (response.ok) {
        setSaveStatus('saved');
        setTimeout(() => setSaveStatus('idle'), 3000);
      } else {
        setSaveStatus('error');
      }
    } catch (error) {
      console.error('Failed to save temporary answer:', error);
      setSaveStatus('error');
    }
  }, [examId, questions, answers, logAction]);

  const handleMatrixSelect = useCallback(async (questionId, itemId, columnKey) => {
    const qIndex = questions.findIndex(q => q.id === questionId);

    // Jawaban disimpan sebagai JSON string { itemId: columnKey }, sama seperti
    // soal menjodohkan, jadi hanya bisa satu kolom per baris.
    const nextChoices = { ...parseMatrixAnswer(answers[questionId]) };
    if (nextChoices[itemId] === columnKey) {
      delete nextChoices[itemId];
    } else {
      nextChoices[itemId] = columnKey;
    }

    const newAnswer = Object.keys(nextChoices).length > 0 ? JSON.stringify(nextChoices) : '';

    logAction('ANSWER', `Memperbarui jawaban tabel untuk soal nomor ${qIndex + 1}`);
    setAnswers((prev) => {
      if (!newAnswer) {
        const next = { ...prev };
        delete next[questionId];
        return next;
      }
      return { ...prev, [questionId]: newAnswer };
    });

    try {
      setSaveStatus('saving');
      const response = await fetch('/api/exams/temporary-answer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ examId, questionId, selectedOption: newAnswer || null }),
      });
      if (response.ok) {
        setSaveStatus('saved');
        setTimeout(() => setSaveStatus('idle'), 3000);
      } else {
        setSaveStatus('error');
      }
    } catch (error) {
      console.error('Failed to save matrix answer:', error);
      setSaveStatus('error');
    }
  }, [examId, questions, answers, logAction]);

  const handleEssayChange = async (questionId, text) => {
    // Guard: jangan buat objek baru bila isinya sama (cekal loop render)
    setAnswers((prev) => (prev[questionId] === text ? prev : { ...prev, [questionId]: text }));
  };

  const saveEssayAnswer = useCallback(async (questionId, text) => {
    try {
      setSaveStatus('saving');
      const response = await fetch('/api/exams/temporary-answer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ examId, questionId, selectedOption: text }),
      });
      if (response.ok) {
        setSaveStatus('saved');
        setTimeout(() => setSaveStatus('idle'), 3000);
      } else {
        setSaveStatus('error');
      }
    } catch (error) {
      console.error('Failed to save essay answer:', error);
      setSaveStatus('error');
    }
  }, [examId]);

  // Debounce: jawaban essay disimpan otomatis 1.2 detik setelah berhenti mengetik,
  // supaya tidak hilang walau tab ditutup / koneksi terputus di tengah mengetik.
  const essaySaveTimer = useRef(null);
  const scheduleEssaySave = useCallback((questionId, text) => {
    handleEssayChange(questionId, text);
    if (essaySaveTimer.current) clearTimeout(essaySaveTimer.current);
    essaySaveTimer.current = setTimeout(() => {
      saveEssayAnswer(questionId, text);
    }, 1200);
  }, [saveEssayAnswer]);

  const handleClearAnswer = async (questionId) => {
    const qIndex = questions.findIndex(q => q.id === questionId);
    logAction('ANSWER', `Menghapus jawaban untuk soal nomor ${qIndex + 1}`);
    setAnswers((prev) => {
      const newAnswers = { ...prev };
      delete newAnswers[questionId];
      return newAnswers;
    });

    // Reset matching state if applicable (Frontend only)
    if (currentQuestion?.id === questionId && currentQuestion?.question_type === 'matching') {
      // Force re-render of matching select
    }
    try {
      setSaveStatus('saving');
      const response = await fetch('/api/exams/temporary-answer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ examId, questionId, selectedOption: null }),
      });
      if (response.ok) {
        setSaveStatus('saved');
        setTimeout(() => setSaveStatus('idle'), 3000);
      } else {
        setSaveStatus('error');
      }
    } catch (error) {
      console.error('Failed to clear temporary answer:', error);
      setSaveStatus('error');
    }
  };

  const handleToggleDoubtful = (questionId) => {
    const qIndex = questions.findIndex(q => q.id === questionId);
    const isNowDoubtful = !doubtfulAnswers[questionId];
    logAction('FLAG', `${isNowDoubtful ? 'Menandai' : 'Menghapus tanda'} ragu-ragu untuk soal nomor ${qIndex + 1}`);
    const newDoubtful = { ...doubtfulAnswers, [questionId]: isNowDoubtful };
    setDoubtfulAnswers(newDoubtful);
    updateAttemptState({ doubtfulQuestions: newDoubtful });
  };

  const [refreshingQuestions, setRefreshingQuestions] = useState(false);

  const handleRefreshQuestions = useCallback(async () => {
    if (refreshingQuestions) return;
    setRefreshingQuestions(true);
    try {
      const res = await fetch(`/api/exams/questions?exam_id=${examId}`);
      if (!res.ok) throw new Error((await res.json()).message || 'Gagal memuat soal');
      const data = await res.json();
      setQuestions(data);
      toast.success('Soal berhasil diperbarui');
    } catch (err) {
      toast.error(err.message);
    } finally {
      setRefreshingQuestions(false);
    }
  }, [examId, refreshingQuestions]);

  const handleNextQuestion = useCallback(() => {
    if (currentQuestionIndex < questions.length - 1) {
      setCurrentQuestionIndex((prev) => prev + 1);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }, [currentQuestionIndex, questions.length]);

  const handlePrevQuestion = useCallback(() => {
    if (currentQuestionIndex > 0) {
      setCurrentQuestionIndex((prev) => prev - 1);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }, [currentQuestionIndex]);

  const handleSelectQuestion = useCallback((index) => {
    setCurrentQuestionIndex(index);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  const enforceRushlessSafer = useCallback(async () => {
    // Tunggu pengaturan ujian selesai dimuat dulu. Kalau dicek saat examDetails
    // masih null, kita tidak tahu apakah secure browser diwajibkan atau tidak,
    // sehingga pengecek-an jadi tidak berarti.
    if (!examDetails) return;

    // Jalankan HANYA SEKALI per ujian.
    //
    // Fungsi ini menulis document.body.innerHTML untuk menampilkan halaman
    // launcher, yang menghapus seluruh DOM React. Kalau dipanggil ulang
    // (mis. examDetails dapat objek baru dari polling/SSE), React bereaksi
    // terus terhadap DOM yang sudah dihancurkan -> halaman bisa ter-render
    // ulang berulang kali.
    if (secureBrowserCheckedRef.current) return;
    secureBrowserCheckedRef.current = true;

    // 1. Detect All Possible Secure Environments
    const userAgent = navigator.userAgent.toLowerCase();
    const isRushless = userAgent.includes('rushless') || (window.chrome && window.chrome.webview) || (typeof window !== 'undefined' && !!window.RushlessSafer);
    const isSEB = userAgent.includes('seb');
    const isGeschool = userAgent.includes('geschool-secure') || userAgent.includes('gsms');

    // UNIFIED CHECK: If the exam requires ANY secure browser, and we are in ANY secure browser, we PASS.
    const isAnySecureRequired = examDetails?.require_safe_browser || examDetails?.require_seb || examDetails?.require_geschool;
    const isAnySecureDetected = isRushless || isSEB || isGeschool;

    if (isAnySecureRequired && isAnySecureDetected) {
      // Student is using a supported secure browser, access granted!
      return;
    }

    // 2. If NO secure browser is detected but one is required, show the appropriate locker.

    // Rushless Safer Locker
    if (examDetails?.require_safe_browser && !isRushless) {
      let handoffToken = '';
      try {
        const tokenRes = await fetch('/api/auth/generate-token', { method: 'POST' });
        if (tokenRes.ok) {
          const tokenData = await tokenRes.json();
          handoffToken = tokenData.token;
        }
      } catch (e) {
        console.error("Failed to generate handoff token for enforcement screen:", e);
      }

      const baseUrl = window.location.href;
      const launchUrl = `rushless-safer://lock?url=${encodeURIComponent(baseUrl)}${handoffToken ? `&handoff_token=${handoffToken}` : ''}`;

      document.body.innerHTML = `
                <div style="display:flex;flex-direction:column;align-items:center;justify-content:center;height:100vh;background:#f1f5f9;font-family:sans-serif;text-align:center;padding:24px;">
                    <div style="font-size:5rem;margin-bottom:24px;">🛡️</div>
                    <h1 style="color:#0f172a;font-size:2.5rem;font-weight:900;margin-bottom:12px;letter-spacing:-0.05em;">Rushless Safer Required</h1>
                    <div style="background:white;padding:40px;border-radius:32px;box-shadow:0 20px 25px -5px rgba(0,0,0,0.05), 0 10px 10px -5px rgba(0,0,0,0.02);max-width:500px;width:100%;border:1px solid #e2e8f0;">
                        <p style="color:#475569;font-size:1.1rem;line-height:1.6;margin-bottom:32px;">Ujian ini diproteksi dan hanya bisa dikerjakan melalui aplikasi <strong>Rushless Safer</strong> untuk menjaga integritas ujian.</p>
                        
                        <a id="launchBtn" href="${launchUrl}" style="display:block;width:100%;padding:18px;background:#4f46e5;color:white;text-decoration:none;border-radius:16px;font-weight:800;font-size:1.1rem;margin-bottom:12px;transition:all 0.2s;box-shadow:0 10px 15px -3px rgba(79,70,229,0.3);">Buka di Rushless Safer</a>
                        
                        <a href="/dashboard/exams" style="display:block;width:100%;padding:16px;background:transparent;color:#64748b;text-decoration:none;border-radius:16px;font-weight:600;font-size:0.95rem;border:1px solid #e2e8f0;">Kembali ke Dashboard</a>
                    </div>
                    <div id="autoLaunchToast" style="margin-top:24px;background:#e2e8f0;padding:8px 16px;border-radius:full;font-size:0.75rem;color:#64748b;font-weight:600;display:none;">Membuka aplikasi otomatis dlm 2 detik...</div>
                    <p style="color:#94a3b8;font-size:0.875rem;margin-top:32px;font-weight:500;">Belum punya aplikasinya? Hubungi proktor ujian Anda.</p>
                </div>
                <script>
                    (function () {
                        var isMobileLookup = /iPhone|iPad|iPod|Android/i.test(navigator.userAgent);
                        if (!isMobileLookup) return;

                        // Auto-launch hanya SEKALI per sesi.
                        // Tanpa penanda ini, jika aplikasi tidak berhasil
                        // mendeteksi dirinya sendiri, halaman akan membuka
                        // aplikasi -> aplikasi membuka halaman -> ulangi,
                        // sehingga aplikasi terus-terusan显示 layar splash.
                        var flag = 'rushless_launcher_autolaunched';
                        try {
                            if (sessionStorage.getItem(flag)) return;
                            sessionStorage.setItem(flag, '1');
                        } catch (e) {
                            // storage diblokir: lebih baik tidak auto-launch
                            // daripada risking loop tanpa batas.
                            return;
                        }

                        var toast = document.getElementById('autoLaunchToast');
                        if (toast) toast.style.display = 'block';
                        setTimeout(function () {
                            window.location.href = "${launchUrl}";
                        }, 2000);
                    })();
                </script>
            `;
      return;
    }

    // Safe Exam Browser (SEB) Locker
    if (examDetails?.require_seb && !isSEB) {
      document.body.innerHTML = `
                <div style="display:flex;flex-direction:column;align-items:center;justify-content:center;height:100vh;background:#f8fafc;font-family:sans-serif;text-align:center;padding:24px;">
                    <div style="font-size:5rem;margin-bottom:24px; animation: pulse 2s infinite;">🔒</div>
                    <h1 style="color:#1e293b;font-size:2.5rem;font-weight:900;margin-bottom:12px;letter-spacing:-0.05em;">SEB Login Required</h1>
                    <div style="background:white;padding:40px;border-radius:32px;box-shadow:0 20px 25px -5px rgba(0,0,0,0.05), 0 10px 10px -5px rgba(0,0,0,0.02);max-width:500px;width:100%;border:1px solid #e2e8f0;">
                        <p style="color:#64748b;font-size:1.1rem;line-height:1.6;margin-bottom:32px;">Ujian ini hanya dapat dikerjakan melalui <strong>Safe Exam Browser</strong> dengan session yang valid.</p>
                        
                        <button id="launchBtn" style="display:block;width:100%;padding:18px;background:#4f46e5;color:white;text-decoration:none;border-radius:16px;font-weight:800;font-size:1.1rem;margin-bottom:12px;transition:all 0.2s;box-shadow:0 10px 15px -3px rgba(79,70,229,0.3);border:none;cursor:pointer;">Buka & Login SEB Otomatis</button>
                        
                        <a href="/dashboard/exams" style="display:block;width:100%;padding:16px;background:transparent;color:#64748b;text-decoration:none;border-radius:16px;font-weight:600;font-size:0.95rem;border:1px solid #e2e8f0;">Kembali ke Dashboard</a>
                    </div>
                    
                    <div id="countdownContainer" style="margin-top:32px; opacity:0; transition: opacity 0.5s;">
                        <div style="width:240px; height:8px; background:#e2e8f0; border-radius:99px; overflow:hidden; margin:0 auto 16px; border:1px solid #cbd5e1;">
                            <div id="progressBar" style="width:100%; height:100%; background:linear-gradient(90deg, #4f46e5, #818cf8); transition: width 1s linear;"></div>
                        </div>
                        <p style="color:#475569; font-size:0.95rem; font-weight:700;">Membuka Safe Exam Browser dalam <span id="countdownSec" style="color:#4f46e5; font-size:1.25rem;">3</span> detik...</p>
                    </div>

                    <p style="color:#94a3b8;font-size:0.875rem;margin-top:32px;font-weight:500;">Jika SEB tidak terbuka, pastikan aplikasi sudah terinstal.</p>
                    
                    <style>
                        @keyframes pulse {
                            0% { transform: scale(1); opacity: 1; }
                            50% { transform: scale(1.05); opacity: 0.9; }
                            100% { transform: scale(1); opacity: 1; }
                        }
                    </style>
                </div>
            `;

      let isLaunching = false;
      const launchBtn = document.getElementById('launchBtn');
      const countdownContainer = document.getElementById('countdownContainer');
      const countdownSec = document.getElementById('countdownSec');
      const progressBar = document.getElementById('progressBar');

      const launchSeb = async (e) => {
        if (e) e.preventDefault();
        if (isLaunching) return;
        isLaunching = true;

        const oldText = launchBtn.innerText;
        launchBtn.innerText = 'Mempersiapkan Ujian...';

        try {
          const resCount = await fetch('/api/auth/generate-token', { method: 'POST' });
          if (resCount.ok) {
            const dataRes = await resCount.json();
            const protocol = window.location.protocol === 'https:' ? 'sebs://' : 'seb://';
            const host = window.location.host;
            const clientProtocol = window.location.protocol.replace(':', '');
            const clientHost = window.location.host;
            const launchUrl = `${protocol}${host}/api/exams/${examId}/seb-config?token=${dataRes.token}&clientProtocol=${clientProtocol}&clientHost=${clientHost}`;
            window.location.href = launchUrl;
          } else {
            alert('Gagal membuat token autentikasi SEB. Coba muat ulang halaman.');
          }
        } catch (err) {
          console.error(err);
          alert('Gagal menghubungi server.');
        } finally {
          launchBtn.innerText = oldText;
          isLaunching = false;
        }
      };

      launchBtn.addEventListener('click', (e) => {
        clearInterval(countdownTimer);
        countdownContainer.style.opacity = '0';
        launchSeb(e);
      });

      // Auto auto-redirect when SEB finishes the exam
      let attemptWasRunning = false;
      const pollInterval = setInterval(async () => {
        try {
          const res = await fetch('/api/exams/attempt-details?exam_id=' + examId);
          if (res.ok) {
            attemptWasRunning = true; // Exam is being taken inside SEB
          } else if (res.status === 404 && attemptWasRunning) {
            // If it was running and now it's 404, it means the attempt is completed/deleted.
            clearInterval(pollInterval);
            const shouldShowResult = examDetails?.show_result === true ||
              examDetails?.show_result === 1 ||
              String(examDetails?.show_result) === '1';

            if (shouldShowResult && attemptDetails?.id) {
              window.location.href = `/dashboard/exams/hasil/${attemptDetails.id}`;
            } else {
              window.location.href = '/dashboard/exams';
            }
          }
        } catch (e) { }
      }, 3000);

      // Auto launch logic with countdown
      let secondsLeftCountdown = 3;
      countdownContainer.style.opacity = '1';

      const countdownTimer = setInterval(() => {
        secondsLeftCountdown--;
        if (secondsLeftCountdown >= 0) {
          countdownSec.innerText = secondsLeftCountdown;
          progressBar.style.width = (secondsLeftCountdown / 3 * 100) + '%';
        }

        if (secondsLeftCountdown <= 0) {
          clearInterval(countdownTimer);
          launchSeb();
        }
      }, 1000);

      return;
    }

    // Geschool Secure Mode (GSMS) Locker
    if (examDetails?.require_geschool && !isGeschool) {
      let handoffToken = '';
      try {
        const tokenRes = await fetch('/api/auth/generate-token', { method: 'POST' });
        if (tokenRes.ok) {
          const tokenData = await tokenRes.json();
          handoffToken = tokenData.token;
        }
      } catch (e) {
        console.error("Failed to generate handoff token for Geschool enforcement screen:", e);
      }

      const baseUrl = window.location.origin + window.location.pathname;
      const finalRedirectUrl = window.location.origin + `/api/auth/handoff?token=${handoffToken}&redirect=${encodeURIComponent(window.location.href)}`;
      const launchUrl = `geschool://open?url=${encodeURIComponent(finalRedirectUrl)}`;

      document.body.innerHTML = `
                <div style="display:flex;flex-direction:column;align-items:center;justify-content:center;height:100vh;background:#eff6ff;font-family:sans-serif;text-align:center;padding:24px;">
                    <div style="font-size:5rem;margin-bottom:24px;">🛡️</div>
                    <h1 style="color:#1d4ed8;font-size:2.5rem;font-weight:900;margin-bottom:12px;letter-spacing:-0.05em;">Geschool Secure Mode</h1>
                    <div style="background:white;padding:40px;border-radius:32px;box-shadow:0 20px 25px -5px rgba(0,0,0,0.05), 0 10px 10px -5px rgba(0,0,0,0.02);max-width:500px;width:100%;border:1px solid #dbeafe;">
                        <p style="color:#1e40af;font-size:1.1rem;line-height:1.6;margin-bottom:32px;">Ujian ini wajib dikerjakan menggunakan aplikasi <strong>Geschool Secure Mode (GSMS)</strong>.</p>
                        
                        <a href="${launchUrl}" style="display:block;width:100%;padding:18px;background:#2563eb;color:white;text-decoration:none;border-radius:16px;font-weight:800;font-size:1.1rem;margin-bottom:12px;transition:all 0.2s;box-shadow:0 10px 15px -3px rgba(37,99,235,0.3);">Buka di Geschool</a>
                        
                        <a href="/dashboard/exams" style="display:block;width:100%;padding:16px;background:transparent;color:#4b5563;text-decoration:none;border-radius:16px;font-weight:600;font-size:0.95rem;border:1px solid #e5e7eb;">Kembali ke Dashboard</a>
                    </div>
                    <p style="color:#60a5fa;font-size:0.875rem;margin-top:32px;font-weight:500;">Sandi Emergency Exit: <strong>${examDetails.geschool_exit_password || 'rushless'}</strong></p>
                </div>
            `;
      return;
    }
  }, [examDetails, examId]);

  // --- Effects (Must be after Handlers) ---
  // 0. Cadangan jawaban di localStorage + flush saat halaman ditutup
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (!attemptDetails?.id) return;

    try {
      window.localStorage.setItem(lsAnswersKey, JSON.stringify(answers));
    } catch (e) {
      // localStorage penuh / tidak tersedia — tidak mengganggu alur ujian
    }
  }, [answers, lsAnswersKey, attemptDetails?.id]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (!attemptDetails?.id) return;

    const handleUnload = () => flushAnswersBeacon();
    const handleVisibility = () => {
      if (document.visibilityState === 'hidden') flushAnswersBeacon();
    };

    window.addEventListener('beforeunload', handleUnload);
    window.addEventListener('pagehide', handleUnload);
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      window.removeEventListener('beforeunload', handleUnload);
      window.removeEventListener('pagehide', handleUnload);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [flushAnswersBeacon, attemptDetails?.id]);

  // 1. Logic for 1-second decrement
  useEffect(() => {
    if (timeLeft === null) return;
    if (timeLeft <= 0) {
      if (!finishExamHandled.current) submitExam(true);
      return;
    }
    const interval = setInterval(() => setTimeLeft(prev => prev > 0 ? prev - 1 : 0), 1000);
    return () => clearInterval(interval);
  }, [timeLeft, submitExam]);

  // 2. Logic for SSE Server Sync
  useEffect(() => {
    if (!examId || !attemptDetails?.id) return;

    let sse;
    try {
      sse = new EventSource(`/api/exams/timer-stream?exam_id=${examId}`);

      sse.onmessage = (event) => {
        try {
          const data = JSON.parse(event.data);
          if (data.error) {
            console.error("SSE Error:", data.error);
            if (data.error === "Not found" || data.error === "No active attempt" || data.error === "Unauthorized") {
              sse.close();
              router.push('/dashboard/exams');
            }
            return;
          }

          // Handle force_logout signal from Admin
          if (data.force_logout) {
            sse.close();
            if (typeof window !== 'undefined') {
              localStorage.removeItem(`exam_instructions_ack_${examId}`);
            }
            // Notify Rushless Safer to unlock before redirect
            if (window.RushlessSafer && typeof window.RushlessSafer.finishExam === 'function') {
              window.RushlessSafer.finishExam();
            } else if (window.SafeExamBrowser && typeof window.SafeExamBrowser.quit === 'function') {
              window.SafeExamBrowser.quit();
            } else if (navigator.userAgent.toLowerCase().includes('seb')) {
              window.location.href = "/seb-quit-signal";
              return;
            } else if (navigator.userAgent.toLowerCase().includes('geschool-secure') || navigator.userAgent.toLowerCase().includes('gsms')) {
              window.location.href = "geschool://close";
              return;
            }
            window.location.href = '/';
            return;
          }

          // Handle force_submit signal from Admin
          if (data.force_submit) {
            submitExam(true); // Call existing submit logic with isAutoSubmit=true
            return;
          }

          // Handle refresh signal from Admin
          if (data.refresh) {
            // If we are currently locked, a refresh might clear it if the teacher unlocked it in DB
            window.location.reload();
            return;
          }

          // Handle real-time violation lock
          if (data.violation_lock) {
            setIsViolationLocked(true);
            return;
          }

          // Handle settings updated by admin
          if (data.settings_updated) {
            fetch(`/api/exams/settings?exam_id=${examId}`)
              .then(res => res.json())
              .then(settingsData => {
                setExamDetails(settingsData);
                toast.success('Pengaturan ujian diperbarui oleh pengawas');
              })
              .catch(err => console.error('Failed to refresh settings:', err));
            return;
          }

          // Server auto-submitted the exam (student was offline when timer expired)
          if (data.auto_submitted) {
            finishExamHandled.current = true;
            sse.close();
            if (typeof window !== 'undefined') {
              localStorage.removeItem(`exam_instructions_ack_${examId}`);
              clearTemporaryExamTools(examId);
            }
            setTimeLeft(0);

            // Pengaman: kirim jawaban yang masih ada di memory siswa.
            // Server akan menyimpan (upsert) tanpa menimpa skor yang sudah dihitung.
            safeguardRef.current();

            const shouldShowResult = examDetails?.show_result === true ||
              examDetails?.show_result === 1 ||
              String(examDetails?.show_result) === '1';

            if (shouldShowResult && attemptDetails?.id) {
              toast.info('Waktu habis! Jawaban Anda telah dikumpulkan. Mengalihkan ke halaman hasil...', { duration: 5000 });
              router.push(`/dashboard/exams/hasil/${attemptDetails?.id}`);
            } else {
              alert('Waktu ujian telah habis. Jawaban Anda telah dikumpulkan secara otomatis oleh server.');
              router.push('/dashboard/exams');
            }
            return;
          }

          setTimeLeft(prevTime => {
            if (prevTime !== null && data.seconds_left > prevTime + 5) {
              setShowTimeAddedAlert(true);
              setTimeout(() => setShowTimeAddedAlert(false), 5000);
            }
            return data.seconds_left;
          });

          if (data.status && data.status !== 'in_progress') {
            sse.close();
            // Admin force-ended this attempt — clear the instruction confirmation for this exam
            if (typeof window !== 'undefined') {
              localStorage.removeItem(`exam_instructions_ack_${examId}`);
              clearTemporaryExamTools(examId);
            }

            // Unlock Android App if running in Rushless Safer
            if (window.RushlessSafer && typeof window.RushlessSafer.remoteUnlock === 'function') {
              window.RushlessSafer.remoteUnlock();
            }

            // Pengaman: pastikan jawaban terakhir siswa ikut tersimpan
            safeguardRef.current();

            // If the student already submitted manually, let the submit function handle navigation.
            // If we get here because of force-submit or other status change, we handle it here.
            if (finishExamHandled.current) return;

            const shouldShowResult = examDetails?.show_result === true ||
              examDetails?.show_result === 1 ||
              String(examDetails?.show_result) === '1';

            if (shouldShowResult && attemptDetails?.id) {
              router.push(`/dashboard/exams/hasil/${attemptDetails.id}`);
            } else {
              if (data.status === 'completed') {
                router.push('/dashboard/exams');
              }
            }
          }
        } catch (err) {
          console.error("Failed to parse SSE data", err);
        }
      };

      sse.onerror = (err) => {
        console.error("EventSource failed:", err);
      };
    } catch (e) {
      console.error("Failed to connect to SSE", e);
    }

    return () => {
      if (sse) sse.close();
    };
  }, [examId, router, attemptDetails?.id, examDetails?.show_result, submitExam]);

  // 3. Security & Activity Logging
  useEffect(() => {
    if (!attemptDetails?.id) return;

    const handleVisibilityChange = () => {
      if (document.hidden) {
        logAction('SECURITY', 'Siswa meninggalkan halaman ujian (pindah tab atau minimalkan)');
      } else {
        logAction('SECURITY', 'Siswa kembali ke halaman ujian');
        // Show warning if configured
        if (examDetails?.violation_action === 'peringatan' && !isViolationLocked) {
          toast.warning('Peringatan: Anda terdeteksi meninggalkan halaman ujian. Aktivitas ini telah dicatat.', {
            duration: 5000,
            position: 'top-center',
          });
        }
      }
    };

    const handleBlur = () => logAction('SECURITY', 'Jendela kehilangan fokus');
    const handleFocus = () => logAction('SECURITY', 'Jendela mendapatkan fokus kembali');
    const handleCopy = () => logAction('SECURITY', 'Siswa menyalin (copy) teks');
    const handlePaste = () => logAction('SECURITY', 'Siswa menempel (paste) teks');

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('blur', handleBlur);
    window.addEventListener('focus', handleFocus);
    document.addEventListener('copy', handleCopy);
    document.addEventListener('paste', handlePaste);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('blur', handleBlur);
      window.removeEventListener('focus', handleFocus);
      document.removeEventListener('copy', handleCopy);
      document.removeEventListener('paste', handlePaste);
    };
  }, [attemptDetails?.id, logAction, examDetails?.violation_action, isViolationLocked]);

  const debouncedQuestionIndex = useDebounce(currentQuestionIndex, 1000);

  const progressPercentage = useMemo(() => {
    if (questions.length === 0) return 0;
    const answeredCount = questions.filter(q => isQuestionAnswered(q, answers[q.id])).length;
    return Math.round((answeredCount / questions.length) * 100);
  }, [answers, questions]);

  useEffect(() => {
    // Removed redundant /api/user-session fetch. DashboardLayout monitors this via SSE.

    // Fetch site branding
    fetch('/api/web-settings?mode=branding')
      .then(res => res.json())
      .then(data => {
        setBranding(data);
        if (data.site_name) {
          const plainTextName = data.site_name.replace(/<[^>]*>?/gm, '').trim();
          document.title = `${plainTextName || 'Rushless Exam'} - Ujian`;
        }
      })
      .catch(err => console.error(err));

    // Load confirmation state from localStorage
    if (typeof window !== 'undefined' && examId) {
      const confirmed = localStorage.getItem(`exam_instructions_ack_${examId}`);
      if (confirmed === 'true') setInstructionsConfirmed(true);
    }
  }, [router, examId]);


  // Enforce Browser Checks
  useEffect(() => {
    enforceRushlessSafer();
  }, [enforceRushlessSafer]);

  useEffect(() => {
    if (!examId || initExamRef.current) return;
    initExamRef.current = true;

    async function loadExamSettings() {
      try {
        setLoading(true);
        const settingsRes = await fetch(`/api/exams/settings?exam_id=${examId}`);
        if (!settingsRes.ok) throw new Error((await settingsRes.json()).message || 'Could not fetch exam settings.');
        const settingsData = await settingsRes.json();
        setExamDetails(settingsData);

        if (settingsData.show_instructions) {
          const alreadyConfirmed = typeof window !== 'undefined' &&
            localStorage.getItem(`exam_instructions_ack_${examId}`) === 'true';

          if (alreadyConfirmed) {
            // Already confirmed — skip instruction screen, go straight to exam
            setInstructionsConfirmed(true);
            if (settingsData.require_token) {
              setShowTokenModal(true);
              setLoading(false);
            } else {
              await startExamProcess(settingsData);
            }
          } else {
            setShowInstructionsScreen(true);
            setLoading(false);
          }
        } else {
          // No instructions configured, automatically start
          if (settingsData.require_token) {
            setShowTokenModal(true);
            setLoading(false);
          } else {
            await startExamProcess(settingsData);
          }
        }
      } catch (err) {
        setError(err.message);
        setLoading(false);
        initExamRef.current = false;
        // Izinkan pengecekan secure browser diulang saat halaman dicoba lagi.
        secureBrowserCheckedRef.current = false;
      }
    }
    loadExamSettings();
  }, [examId, startExamProcess]);


  // Instruction State


  // Keyboard Shortcuts & Offline Detection
  useEffect(() => {
    // 1. Offline Detection
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    if (typeof navigator !== 'undefined') setIsOnline(navigator.onLine);

    // 2. Keyboard Shortcuts
    const handleKeyDown = (e) => {
      // Lightbox punya shortcut sendiri; jangan sampai panah ikut ganti soal.
      if (lightboxImage) return;

      // Ignore if in input or editor
      const target = e.target;
      const isInput = target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable;
      if (isInput) return;

      if (!currentQuestion) return;

      // Navigation
      if (e.key === 'ArrowLeft') {
        handlePrevQuestion();
      } else if (e.key === 'ArrowRight') {
        handleNextQuestion();
      }

      // Answering (A, B, C, D, E or 1, 2, 3, 4, 5)
      if (currentQuestion.question_type === 'multiple_choice') {
        const optionKeys = ['a', 'b', 'c', 'd', 'e'];
        const numberKeys = ['1', '2', '3', '4', '5'];
        const key = e.key.toLowerCase();

        let index = -1;
        if (optionKeys.includes(key)) index = optionKeys.indexOf(key);
        else if (numberKeys.includes(key)) index = numberKeys.indexOf(key);

        if (index !== -1 && currentQuestion.options && currentQuestion.options[index]) {
          handleAnswerSelect(currentQuestion.id, currentQuestion.options[index].originalKey);
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [currentQuestion, currentQuestionIndex, questions.length, handleAnswerSelect, handleNextQuestion, handlePrevQuestion, lightboxImage]);

  useEffect(() => {
    if (debouncedQuestionIndex !== undefined && attemptDetails) {
      updateAttemptState({ lastQuestionIndex: debouncedQuestionIndex });
      logAction('NAVIGATE', `Siswa berpindah ke soal nomor ${debouncedQuestionIndex + 1}`);
    }
  }, [debouncedQuestionIndex, attemptDetails, updateAttemptState, logAction]);



  // --- DERIVED STATE FOR UI ---
  const minTimeLockoutSeconds = (examDetails?.min_time_minutes || 0) * 60;
  const requireAllAnswered = !!examDetails?.require_all_answered;
  const allAnswered = questions.length > 0 && Object.keys(answers).length >= questions.length;

  let isSubmitDisabled = true;
  let submitTitle = 'Finish and submit your answers';

  if (minTimeLockoutSeconds === 0) {
    isSubmitDisabled = false;
  } else if (timeLeft !== null) {
    isSubmitDisabled = timeLeft > minTimeLockoutSeconds;
    if (isSubmitDisabled) {
      submitTitle = `Submission is locked until the final ${examDetails.min_time_minutes} minute(s).`;
    }
  }

  // Block submit button entirely if require_all_answered is enabled and not all answered
  if (requireAllAnswered && !allAnswered) {
    isSubmitDisabled = true;
    submitTitle = 'Semua soal harus dijawab terlebih dahulu sebelum bisa mengumpulkan.';
  }

  if (loading) { return <div className="text-center p-20 dark:text-slate-300">Loading...</div> }
  if (error && !showTokenModal && !showInstructionsScreen) { return <div className="text-center p-20 text-red-500">Error: {error}</div> }


  if (showInstructionsScreen) {
    const handleConfirmationChange = (e) => {
      const checked = e.target.checked;
      setInstructionsConfirmed(checked);
      if (typeof window !== 'undefined') {
        if (checked) {
          localStorage.setItem(lsConfirmKey, 'true');
        } else {
          localStorage.removeItem(lsConfirmKey);
        }
      }
    };

return (
      <div className="min-h-screen bg-slate-50 dark:bg-slate-950 px-4 py-8 sm:py-12 flex items-start sm:items-center justify-center">
        <div className="w-full max-w-2xl">
          {/* Kartu */}
          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xl shadow-slate-900/5 dark:shadow-black/40 overflow-hidden">

            {/* Header */}
            <div className="px-5 sm:px-7 pt-6 sm:pt-7 pb-5 border-b border-slate-100 dark:border-slate-800 flex items-center gap-4">
              <span className="shrink-0 w-12 h-12 rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 flex items-center justify-center overflow-hidden">
                <img src={branding.site_logo} alt={branding.site_name} className="h-7 w-7 object-contain" />
              </span>
              <div className="min-w-0">
                <h1 className="text-base sm:text-lg font-bold text-slate-900 dark:text-white">Petunjuk Ujian</h1>
                <p className="text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5">{examDetails?.exam_name}</p>
              </div>
            </div>

            {/* Ringkasan info */}
            <div className="px-5 sm:px-7 py-4 border-b border-slate-100 dark:border-slate-800 flex flex-wrap gap-2">
              {examDetails?.duration_minutes ? (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-semibold">
                  <Icons.Clock />
                  {examDetails.duration_minutes} menit
                </span>
              ) : null}
              {questions.length > 0 && (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-semibold">
                  {questions.length} soal
                </span>
              )}
              {(examDetails?.require_safe_browser || examDetails?.require_seb || examDetails?.require_geschool) && (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-semibold">
                  <Icons.Shield />
                  Mode ujian aman
                </span>
              )}
              {examDetails?.require_all_answered && (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-amber-50 dark:bg-amber-900/30 text-amber-700 dark:text-amber-300 text-xs font-semibold">
                  Wajib menjawab semua soal
                </span>
              )}
              {examDetails?.require_token && (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-semibold">
                  Memerlukan token
                </span>
              )}
            </div>

            <div className="px-5 sm:px-7 py-5 space-y-4">
              {/* Data peserta */}
              {user && (
                <div className="flex items-center gap-3 px-3.5 py-3 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-800">
                  <span className="shrink-0 w-9 h-9 rounded-lg bg-slate-900 dark:bg-white text-white dark:text-slate-900 flex items-center justify-center text-sm font-bold">
                    {participantName.charAt(0).toUpperCase()}
                  </span>
                  <div className="min-w-0">
                    <p className="text-[11px] uppercase tracking-wide font-semibold text-slate-400">Peserta</p>
                    <p className="text-sm font-semibold text-slate-800 dark:text-white truncate">{participantName}</p>
                  </div>
                </div>
              )}

              {/* Isi petunjuk */}
              <div className="px-4 sm:px-5 py-4 rounded-xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-800 max-h-[45vh] overflow-y-auto">
                {examDetails?.instruction_type === 'custom' && examDetails?.custom_instructions ? (
                  <div
                    className="prose prose-slate dark:prose-invert max-w-none text-sm text-slate-700 dark:text-slate-300"
                    dangerouslySetInnerHTML={{ __html: examDetails.custom_instructions }}
                  />
                ) : (
                  <ul className="space-y-2.5 text-sm text-slate-700 dark:text-slate-300 list-disc list-inside">
                    <li>Berdoalah sebelum mengerjakan ujian.</li>
                    <li>Periksa daftar soal untuk melihat ragam pertanyaan yang tersedia.</li>
                    <li>Silakan gunakan fitur <strong>Tandai Ragu</strong> jika belum yakin dengan jawaban.</li>
                    <li>Kerjakan dengan jujur dan teliti.</li>
                    <li>Pastikan untuk menekan <strong>Selesai Ujian</strong> sebelum waktu habis.</li>
                  </ul>
                )}
              </div>

              {/* Konfirmasi */}
              <label className={`flex items-start gap-3 px-4 py-3 rounded-xl border cursor-pointer transition-colors ${instructionsConfirmed
                ? 'border-slate-900 dark:border-white bg-slate-900 dark:bg-white'
                : 'border-slate-200 dark:border-slate-700 hover:border-slate-400 dark:hover:border-slate-600'}`}
              >
                <input
                  type="checkbox"
                  checked={instructionsConfirmed}
                  onChange={handleConfirmationChange}
                  className="sr-only"
                />
                <span className={`shrink-0 mt-0.5 w-5 h-5 rounded border-2 flex items-center justify-center transition-colors ${instructionsConfirmed
                  ? 'bg-transparent border-transparent'
                  : 'border-slate-300 dark:border-slate-600'}`}
                >
                  {instructionsConfirmed && (
                    <svg className="w-3 h-3 text-white dark:text-slate-900" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="3" d="M5 13l4 4L19 7" />
                    </svg>
                  )}
                </span>
                <span className="min-w-0">
                  <span className={`block text-sm font-semibold ${instructionsConfirmed
                    ? 'text-white dark:text-slate-900'
                    : 'text-slate-800 dark:text-slate-100'}`}
                  >
                    Saya sudah membaca dan memahami petunjuk ujian
                  </span>
                  <span className={`block text-xs mt-0.5 ${instructionsConfirmed
                    ? 'text-white/70 dark:text-slate-900/70'
                    : 'text-slate-500 dark:text-slate-400'}`}
                  >
                    Wajib dicentang sebelum dapat memulai ujian.
                  </span>
                </span>
              </label>

              {/* Tombol */}
              <button
                onClick={() => {
                  if (examDetails?.require_token) {
                    setShowInstructionsScreen(false);
                    setShowTokenModal(true);
                  } else {
                    startExamProcess(examDetails);
                  }
                }}
                disabled={startingExam || !instructionsConfirmed}
                className={`w-full inline-flex items-center justify-center gap-2 px-4 py-3 rounded-lg font-semibold transition-colors ${!instructionsConfirmed
                  ? 'bg-slate-100 dark:bg-slate-800 text-slate-400 dark:text-slate-500 cursor-not-allowed'
                  : 'bg-slate-900 dark:bg-white text-white dark:text-slate-900 hover:bg-slate-800 dark:hover:bg-slate-200 disabled:opacity-60'}`}
              >
                {startingExam ? 'Memulai...' : instructionsConfirmed ? 'Mulai Ujian Sekarang' : 'Centang konfirmasi untuk melanjutkan'}
                {!startingExam && instructionsConfirmed && <Icons.ChevronRight />}
              </button>

              <p className="text-[11px] text-slate-400 text-center">
                Waktu ujian mulai berjalan setelah kamu menekan tombol Mulai Ujian.
              </p>
            </div>
          </div>
        </div>
      </div>
    );
  }

if (showTokenModal) {
    const handleTokenKeyDown = (e) => {
      if (e.key === 'Enter' && tokenInput.length >= 1 && !startingExam) {
        e.preventDefault();
        startExamProcess(examDetails);
      }
    };

    return (
      <div className="min-h-screen bg-slate-50 dark:bg-slate-950 px-4 py-10 flex items-center justify-center">
        <div className="w-full max-w-[400px] rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xl shadow-slate-900/5 dark:shadow-black/40 overflow-hidden">

          {/* Header */}
          <div className="px-6 pt-6 pb-5 border-b border-slate-100 dark:border-slate-800 flex items-start gap-3">
            <span className="shrink-0 w-10 h-10 rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 flex items-center justify-center">
              <svg className="w-5 h-5 text-slate-700 dark:text-slate-200" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M15 7a2 2 0 012 2m4 0a6 6 0 01-7.743 5.743L11 17H9v2H7v2H4a1 1 0 01-1-1v-2.586a1 1 0 01.293-.707l5.964-5.964A6 6 0 1121 9z" />
              </svg>
            </span>
            <div className="min-w-0 flex-1">
              <h1 className="text-base font-bold text-slate-900 dark:text-white">Masukkan Token Ujian</h1>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 truncate">{examDetails?.exam_name}</p>
            </div>
            <button
              onClick={() => { setShowTokenModal(false); setTokenInput(''); setError(null); setShowInstructionsScreen(true); }}
              aria-label="Kembali ke petunjuk ujian"
              className="shrink-0 -mr-1.5 -mt-1 p-1.5 rounded-md text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            >
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M6 18L18 6M6 6l12 12" /></svg>
            </button>
          </div>

<div className="px-6 py-5 space-y-4">
            <div>
              <label htmlFor="token-input" className="sr-only">Token ujian</label>
              <input
                id="token-input"
                type="text"
                inputMode="text"
                autoComplete="off"
                spellCheck={false}
                value={tokenInput}
                onChange={(e) => setTokenInput(e.target.value.toUpperCase())}
                onKeyDown={handleTokenKeyDown}
                placeholder="••••••"
                maxLength={6}
                autoFocus
                className="w-full text-center text-2xl font-mono font-bold tracking-[0.35em] uppercase py-3.5 rounded-lg bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-white placeholder:text-slate-300 dark:placeholder:text-slate-600 placeholder:tracking-[0.35em] focus:outline-none focus:border-slate-500 focus:ring-4 focus:ring-slate-900/5 dark:focus:ring-white/5 transition-colors"
              />
              <p className="text-[11px] text-slate-400 mt-2 text-center">
                Token terdiri dari 6 karakter dan tidak membedakan huruf besar-kecil.
              </p>
            </div>

            <button
              onClick={() => startExamProcess(examDetails)}
              disabled={startingExam || tokenInput.length < 1}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-3 rounded-lg text-sm font-semibold bg-slate-900 dark:bg-white text-white dark:text-slate-900 hover:bg-slate-800 dark:hover:bg-slate-200 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {startingExam ? 'Memverifikasi...' : 'Verifikasi & Mulai Ujian'}
              {!startingExam && <Icons.ChevronRight />}
            </button>
          </div>
        </div>

        {/* Modal error verifikasi token */}
        {error && !startingExam && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 dark:bg-black/70 backdrop-blur-sm">
            <div className="w-full max-w-sm rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden">
              <div className="px-6 pt-6 pb-4 text-center">
                <div className="w-12 h-12 rounded-xl bg-red-50 dark:bg-red-900/30 border border-red-100 dark:border-red-900/60 flex items-center justify-center mx-auto mb-4">
                  <svg className="w-6 h-6 text-red-600 dark:text-red-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 9v2m0 4h.01M5.07 19h13.86a2 2 0 001.74-3L13.74 4a2 2 0 00-3.48 0l-7 12a2 2 0 001.74 3z" />
                  </svg>
                </div>
                <h2 className="text-base font-bold text-slate-900 dark:text-white">Error</h2>
                <p className="text-sm text-slate-600 dark:text-slate-300 mt-1.5 break-words">
                  {error || 'Token Ujian tidak valid atau sudah kadaluarsa.'}
                </p>
              </div>

              <div className="px-6 pb-6 space-y-2">
                <button
                  onClick={() => { setTokenInput(''); setError(null); }}
                  className="w-full inline-flex items-center justify-center px-4 py-2.5 rounded-lg text-sm font-semibold bg-slate-900 dark:bg-white text-white dark:text-slate-900 hover:bg-slate-800 dark:hover:bg-slate-200 transition-colors"
                >
                  Masukkan Ulang Token
                </button>
                <button
                  onClick={() => router.push('/dashboard')}
                  className="w-full inline-flex items-center justify-center px-4 py-2.5 rounded-lg text-sm font-semibold border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/60 transition-colors"
                >
                  Kembali ke Dashboard
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  // --- RENDERING ACTUAL EXAM ---
  return (
    <div className={`min-h-screen bg-slate-50/50 dark:bg-transparent pb-20 ${layoutThemeClass}`}>
      <style dangerouslySetInnerHTML={{ __html: `
          @keyframes fadeInUp {
            from {
              opacity: 0;
              transform: translateY(15px);
            }
            to {
              opacity: 1;
              transform: translateY(0);
            }
          }
          @keyframes fadeInDown {
            from {
              opacity: 0;
              transform: translateY(-15px);
            }
            to {
              opacity: 1;
              transform: translateY(0);
            }
          }
          .animate-fade-in-down {
            animation: fadeInDown 0.6s cubic-bezier(0.16, 1, 0.3, 1) forwards;
          }
          .animate-fade-in-up {
            animation: fadeInUp 0.6s cubic-bezier(0.16, 1, 0.3, 1) forwards;
            opacity: 0;
          }
          @keyframes questionFade {
            from {
              opacity: 0;
              transform: translateY(6px);
            }
            to {
              opacity: 1;
              transform: translateY(0);
            }
          }
          .animate-question-fade {
            animation: questionFade 0.25s cubic-bezier(0.16, 1, 0.3, 1) forwards;
          }
          /* Template Kertas Nyaman: hanya aktif lewat class .exam-warm. */
          .exam-warm {
            background-color: #f3ebdd !important;
          }
          .exam-warm header,
          .exam-warm .exam-surface {
            background-color: #fffaf1 !important;
            border-color: #e6dac5 !important;
          }
          .exam-warm .exam-surface-soft {
            background-color: #efe3d0 !important;
            border-color: #e6dac5 !important;
          }
          .exam-warm .custom-content-wrapper,
          .exam-warm .exam-text {
            color: #3f3a33 !important;
          }
          .exam-warm .bg-white { background-color: #fffaf1 !important; }
          .exam-warm .bg-slate-50,
          .exam-warm .bg-slate-50\\/30,
          .exam-warm .bg-slate-50\\/50,
          .exam-warm .bg-slate-50\\/60,
          .exam-warm .bg-slate-50\\/70 { background-color: #f1e6d5 !important; }
          .exam-warm .bg-slate-100 { background-color: #ece0cd !important; }
          .exam-warm .text-slate-900,
          .exam-warm .text-slate-800,
          .exam-warm .text-slate-700 { color: #3f3a33 !important; }
          .exam-warm .text-slate-600,
          .exam-warm .text-slate-500 { color: #6b6257 !important; }
          ::highlight(exam-yellow) {
            background-color: rgba(250, 204, 21, 0.55);
            color: inherit;
          }
          ::highlight(exam-green) {
            background-color: rgba(52, 211, 153, 0.45);
            color: inherit;
          }
          mark.exam-highlight-yellow {
            background-color: rgba(250, 204, 21, 0.55);
            color: inherit;
            border-radius: 2px;
            padding: 0;
          }
          mark.exam-highlight-green {
            background-color: rgba(52, 211, 153, 0.45);
            color: inherit;
            border-radius: 2px;
            padding: 0;
          }
      ` }} />
      {/* Offline Alert Banner */}
      {!isOnline && (
        <div className="fixed top-0 left-0 right-0 z-[100] animate-in slide-in-from-top duration-300">
          <div className="bg-red-600 text-white px-6 py-2 shadow-2xl flex items-center justify-center gap-3">
            <Icons.XCircle />
            <span className="font-bold text-sm tracking-tight animate-pulse">Koneksi Terputus! Cek internet Anda agar jawaban tetap tersinkron.</span>
          </div>
        </div>
      )}

      {/* Time Added Notification */}
      {showTimeAddedAlert && (
        <div className="fixed top-20 left-1/2 -translate-x-1/2 z-50 animate-bounce">
          <div className="bg-indigo-600 text-white px-6 py-3 rounded-2xl shadow-2xl flex items-center gap-3 border-2 border-white dark:border-slate-700">
            <Icons.Clock />
            <span className="font-bold">Waktu ujian telah ditambahkan oleh pengawas!</span>
          </div>
        </div>
      )}


      <header className="exam-surface animate-fade-in-down bg-white dark:bg-slate-800 border-b border-slate-200 dark:border-slate-700 sticky top-0 z-30 shadow-sm">
        <div className="max-w-7xl mx-auto px-3 md:px-8 h-16 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2 md:gap-4 min-w-0 flex-1">
            <button onClick={() => router.back()} className="p-2 hover:bg-slate-100 dark:hover:bg-slate-700 rounded-full text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-100 transition-colors flex-shrink-0">
              <Icons.ArrowLeft />
            </button>
            <div className="min-w-0">
              <h1 className="text-base md:text-lg font-bold text-slate-800 dark:text-white truncate" title={examDetails?.exam_name}>
                {examDetails?.exam_name}
              </h1>
            </div>
          </div>
          <div className="flex items-center gap-2 md:gap-4 flex-shrink-0">
            {user && (
              <div className="hidden md:flex flex-col text-right">
                <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider leading-none">Peserta</span>
                <span className="text-sm font-black text-slate-800 dark:text-white mt-1 leading-none">{participantName}</span>
              </div>
            )}
            <div className="hidden sm:block">
              <SaveStatusIndicator status={saveStatus} />
            </div>

            {/* Refresh Questions Button */}
            <button
              onClick={handleRefreshQuestions}
              disabled={refreshingQuestions}
              aria-label="Muat ulang soal"
              title="Muat Ulang Soal"
              className="flex p-2.5 rounded-xl transition-all active:scale-95 bg-white text-slate-500 hover:bg-slate-50 hover:text-slate-800 border border-slate-200 dark:bg-slate-800 dark:border-slate-700 dark:text-slate-400 dark:hover:bg-slate-700 dark:hover:text-slate-100 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-slate-800"
            >
              <Icons.Refresh />
            </button>

            {(allowCalculator || allowScratchpad) && (
              <div ref={toolkitRef} className="relative">
                <button
                  onClick={() => setShowToolkit(prev => !prev)}
                  aria-label="Buka alat bantu kalkulator dan coretan"
                  aria-expanded={showToolkit}
                  className={`flex items-center gap-1.5 p-2.5 rounded-xl transition-all active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-slate-800 ${showToolkit
                    ? 'bg-indigo-50 text-indigo-600 dark:bg-indigo-900/40 dark:text-indigo-400 border border-indigo-200 dark:border-indigo-800'
                    : 'bg-white text-slate-500 hover:bg-slate-50 hover:text-slate-800 border border-slate-200 dark:bg-slate-800 dark:border-slate-700 dark:text-slate-400 dark:hover:bg-slate-700 dark:hover:text-slate-100'
                    }`}
                  title="Alat Bantu"
                >
                  <Icons.Toolkit />
                  <span className="hidden lg:inline text-xs font-bold">Alat Bantu</span>
                </button>
                {showToolkit && (
                  <ExamToolkit
                    allowCalculator={allowCalculator}
                    allowScratchpad={allowScratchpad}
                    examId={examId}
                    questionId={currentQuestion?.id}
                    onClose={() => setShowToolkit(false)}
                    anchorRef={toolkitRef}
                  />
                )}
              </div>
            )}

            {/* Layout & Tampilan Sementara */}
            <div ref={layoutMenuRef} className="relative">
              <button
                onClick={() => setShowLayoutMenu(!showLayoutMenu)}
                aria-label="Pilihan template dan tampilan ujian"
                aria-expanded={showLayoutMenu}
                aria-haspopup="true"
                className={`flex p-2.5 rounded-xl transition-all active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-slate-800 ${showLayoutMenu
                    ? 'bg-indigo-50 text-indigo-600 dark:bg-indigo-900/40 dark:text-indigo-400 border border-indigo-200 dark:border-indigo-800'
                    : 'bg-white text-slate-500 hover:bg-slate-50 hover:text-slate-800 border border-slate-200 dark:bg-slate-800 dark:border-slate-700 dark:text-slate-400 dark:hover:bg-slate-700 dark:hover:text-slate-100'
                  }`}
                title="Tampilan / Layout"
              >
                <Icons.Layout />
              </button>

              {showLayoutMenu && (
                <>
                  <div className="absolute right-0 mt-2 w-[21rem] max-w-[calc(100vw-1.5rem)] max-h-[80vh] overflow-y-auto bg-white dark:bg-slate-800 rounded-2xl shadow-2xl border border-slate-200 dark:border-slate-700 z-50 p-4 animate-in zoom-in-95 duration-200 origin-top-right">
                    <div className="flex items-start justify-between gap-3 mb-3">
                      <div>
                        <h3 className="text-sm font-black text-slate-900 dark:text-white">Tampilan / Layout</h3>
                        <p className="text-[10px] text-slate-400 font-semibold mt-0.5">Sementara di perangkat ini. Tidak mengubah ujian.</p>
                      </div>
                      <button onClick={() => setShowLayoutMenu(false)} className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-700 dark:hover:text-slate-100" aria-label="Tutup panel tampilan">
                        <Icons.XCircle />
                      </button>
                    </div>

                    <div className="grid grid-cols-2 gap-2 mb-4">
                      {LAYOUT_PRESETS.map(preset => {
                        const active = layoutSettings.template === preset.id;
                        return (
                          <button
                            key={preset.id}
                            type="button"
                            onClick={() => applyLayoutPreset(preset)}
                            className={`text-left rounded-xl border p-2.5 transition-all ${active
                              ? 'border-indigo-400 dark:border-indigo-600 bg-indigo-50/70 dark:bg-indigo-950/40 ring-2 ring-indigo-500/10'
                              : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:border-indigo-300 dark:hover:border-indigo-700'
                              }`}
                          >
                            <div className="h-9 rounded-lg bg-slate-100 dark:bg-slate-700/60 mb-2 p-1 flex gap-1 overflow-hidden">
                              {preset.id === 'focus' ? (
                                <div className="flex-1 rounded bg-indigo-200 dark:bg-indigo-800/70 my-0.5" />
                              ) : preset.id === 'left' ? (
                                <>
                                  <div className="w-3 rounded bg-indigo-300 dark:bg-indigo-700" />
                                  <div className="flex-1 rounded bg-indigo-200 dark:bg-indigo-800/70" />
                                </>
                              ) : preset.id === 'split' ? (
                                <>
                                  <div className="w-1/2 rounded bg-indigo-200 dark:bg-indigo-800/70" />
                                  <div className="w-1/2 rounded bg-emerald-200 dark:bg-emerald-800/70" />
                                </>
                              ) : preset.id === 'warm' ? (
                                <div className="flex-1 rounded bg-amber-100 dark:bg-amber-900/40 border border-amber-200 dark:border-amber-800/60" />
                              ) : (
                                <>
                                  <div className="flex-1 rounded bg-slate-200 dark:bg-slate-600" />
                                  <div className="w-3 rounded bg-slate-300 dark:bg-slate-500" />
                                </>
                              )}
                            </div>
                            <div className="text-[11px] font-extrabold text-slate-800 dark:text-slate-100">{preset.label}</div>
                            <div className="text-[9px] font-semibold text-slate-400">{preset.desc}</div>
                          </button>
                        );
                      })}
                    </div>

                    <div className="space-y-3">
                      <div>
                        <div className="text-[10px] font-black uppercase tracking-widest text-slate-400 mb-1.5">Ukuran Teks</div>
                        <div className="grid grid-cols-2 gap-1.5">
                          {[
                            { id: 'sm', label: 'Kecil' },
                            { id: 'md', label: 'Normal' },
                            { id: 'lg', label: 'Besar' },
                            { id: 'xl', label: 'Ekstra Besar' },
                          ].map(option => (
                            <button
                              key={option.id}
                              type="button"
                              onClick={() => updateLayoutSettings({ fontScale: option.id })}
                              className={`px-1 py-1.5 rounded-lg border text-[10px] font-bold transition-colors ${layoutSettings.fontScale === option.id
                                ? 'border-indigo-400 dark:border-indigo-600 bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300'
                                : 'border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-slate-700/50'
                                }`}
                            >
                              {option.label}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div>
                        <div className="text-[10px] font-black uppercase tracking-widest text-slate-400 mb-1.5">Posisi Panel Nomor</div>
                        <div className="grid grid-cols-3 gap-1.5">
                          {[
                            { id: 'right', label: 'Kanan' },
                            { id: 'left', label: 'Kiri' },
                            { id: 'drawer', label: 'Drawer' },
                          ].map(option => (
                            <button
                              key={option.id}
                              type="button"
                              onClick={() => updateLayoutSettings({ navPosition: option.id })}
                              className={`px-1 py-1.5 rounded-lg border text-[10px] font-bold transition-colors ${navPosition === option.id
                                ? 'border-indigo-400 dark:border-indigo-600 bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300'
                                : 'border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-slate-700/50'
                                }`}
                            >
                              {option.label}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div>
                        <div className="text-[10px] font-black uppercase tracking-widest text-slate-400 mb-1.5">Susunan Soal &amp; Jawaban</div>
                        <div className="grid grid-cols-2 gap-1.5">
                          {[
                            { id: 'stacked', label: 'Atas – Bawah' },
                            { id: 'split', label: 'Kiri – Kanan' },
                          ].map(option => (
                            <button
                              key={option.id}
                              type="button"
                              onClick={() => updateLayoutSettings({ answerLayout: option.id })}
                              className={`px-1 py-1.5 rounded-lg border text-[10px] font-bold transition-colors ${layoutSettings.answerLayout === option.id
                                ? 'border-indigo-400 dark:border-indigo-600 bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300'
                                : 'border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-slate-700/50'
                                }`}
                            >
                              {option.label}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div>
                        <div className="text-[10px] font-black uppercase tracking-widest text-slate-400 mb-1.5">Lebar Area Soal</div>
                        <div className="grid grid-cols-3 gap-1.5">
                          {[
                            { id: 'focus', label: 'Ringkas' },
                            { id: 'standard', label: 'Standar' },
                            { id: 'full', label: 'Penuh' },
                          ].map(option => (
                            <button
                              key={option.id}
                              type="button"
                              onClick={() => updateLayoutSettings({ contentWidth: option.id })}
                              className={`px-1 py-1.5 rounded-lg border text-[10px] font-bold transition-colors ${layoutSettings.contentWidth === option.id
                                ? 'border-indigo-400 dark:border-indigo-600 bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300'
                                : 'border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-slate-700/50'
                                }`}
                            >
                              {option.label}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div>
                        <div className="text-[10px] font-black uppercase tracking-widest text-slate-400 mb-1.5">Tema Layar</div>
                        <div className="grid grid-cols-3 gap-1.5">
                          {[
                            { id: 'light', label: 'Terang' },
                            { id: 'warm', label: 'Kertas Hangat' },
                            { id: 'dark', label: 'Gelap' },
                          ].map(option => (
                            <button
                              key={option.id}
                              type="button"
                              onClick={() => updateLayoutSettings({ screenTheme: option.id })}
                              className={`px-1 py-1.5 rounded-lg border text-[10px] font-bold transition-colors ${layoutSettings.screenTheme === option.id
                                ? 'border-indigo-400 dark:border-indigo-600 bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300'
                                : 'border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-slate-700/50'
                                }`}
                            >
                              {option.label}
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>

                    <div className="mt-3 border-t border-slate-100 dark:border-slate-700 pt-3">
                      <div className="flex items-center justify-between gap-3">
                        <span className="text-[10px] font-black uppercase tracking-widest text-slate-400">Zoom Tampilan</span>
                        <span className="text-[11px] font-bold tabular-nums text-indigo-600 dark:text-indigo-400">{contentZoom}%</span>
                      </div>
                      <div className="mt-2 flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setContentZoom((value) => Math.max(80, value - 10))}
                          disabled={contentZoom <= 80}
                          aria-label="Perkecil tampilan soal"
                          className="grid h-8 w-8 shrink-0 place-items-center rounded-lg border border-slate-200 text-sm font-bold text-slate-600 transition-colors hover:bg-slate-50 hover:text-slate-900 disabled:cursor-not-allowed disabled:opacity-40 dark:border-slate-600 dark:text-slate-300 dark:hover:bg-slate-700 dark:hover:text-white"
                        >
                          −
                        </button>
                        <input
                          type="range"
                          min="80"
                          max="200"
                          step="10"
                          value={contentZoom}
                          onChange={(event) => setContentZoom(Number(event.target.value))}
                          className="h-1.5 flex-1 cursor-pointer accent-indigo-600"
                          aria-label="Zoom tampilan soal"
                        />
                        <button
                          type="button"
                          onClick={() => setContentZoom((value) => Math.min(200, value + 10))}
                          disabled={contentZoom >= 200}
                          aria-label="Perbesar tampilan soal"
                          className="grid h-8 w-8 shrink-0 place-items-center rounded-lg border border-slate-200 text-sm font-bold text-slate-600 transition-colors hover:bg-slate-50 hover:text-slate-900 disabled:cursor-not-allowed disabled:opacity-40 dark:border-slate-600 dark:text-slate-300 dark:hover:bg-slate-700 dark:hover:text-white"
                        >
                          +
                        </button>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={resetLayoutSettings}
                      className="mt-4 w-full px-3 py-2 rounded-xl border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/30 text-[11px] font-extrabold text-rose-700 dark:text-rose-300 hover:bg-rose-100 dark:hover:bg-rose-950/50 transition-colors"
                    >
                      Reset ke Standar
                    </button>
                  </div>
                </>
              )}
            </div>

            <Timer
              timeLeft={timeLeft}
              isHidden={isTimerHidden}
              onToggle={() => setIsTimerHidden(!isTimerHidden)}
            />
          </div>
        </div>
        <div className="h-1 w-full bg-slate-100 dark:bg-slate-700 md:hidden"><div className="h-full bg-indigo-600 transition-all duration-500" style={{ width: `${progressPercentage}%` }}></div></div>
      </header>

      {/* Floating Question List Button (Mobile only, floats at the bottom right) */}
      <button
        onClick={() => setIsSidebarVisible(true)}
        aria-label="Tampilkan daftar soal"
        className={`${navPosition === 'drawer' ? '' : 'md:hidden'} fixed bottom-16 right-4 z-40 flex items-center justify-center w-12 h-12 bg-indigo-600 hover:bg-indigo-700 text-white rounded-full shadow-lg hover:scale-105 active:scale-95 transition-all border border-indigo-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-indigo-700`}
        title="Tampilkan Daftar Soal"
      >
        <Icons.Grid />
      </button>

      <div className={`${contentWidthClass} mx-auto px-4 py-3 md:p-8 w-full min-w-0 overflow-hidden`}>
        <div className="grid grid-cols-1 md:grid-cols-12 gap-6 md:gap-8">
          {showDesktopNav && navPosition === 'left' && (
            <div className="animate-fade-in-up hidden md:block md:col-span-4 lg:col-span-3 transition-all duration-500 ease-in-out" style={{ animationDelay: '200ms', animationFillMode: 'forwards' }}>
              <QuestionNavigation questions={questions} answers={answers} doubtful={doubtfulAnswers} currentIndex={currentQuestionIndex} onSelect={handleSelectQuestion} />
            </div>
          )}
          <div className={`${showDesktopNav ? 'md:col-span-8 lg:col-span-9' : 'md:col-span-12'} animate-fade-in-up space-y-6 transition-all duration-500 ease-in-out min-w-0 w-full`} style={{ animationDelay: '150ms', animationFillMode: 'forwards' }}>
            <div
              ref={questionCardRef}
              onClickCapture={openLightboxFromEvent}
              onKeyDownCapture={handleQuestionAreaKeyDown}
              className="exam-surface bg-white dark:bg-slate-800 rounded-2xl shadow-sm border border-slate-200 dark:border-slate-700 overflow-hidden min-h-[500px] flex flex-col w-full min-w-0"
            >
              {currentQuestion ? (
                <>
                  <div key={currentQuestion.id} className="animate-question-fade p-4 md:p-8 flex-1 min-w-0 w-full">
                    <div className="flex flex-wrap items-center justify-between gap-3 mb-6">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="inline-flex items-center justify-center px-3 py-1 rounded-full bg-slate-100 dark:bg-slate-700 text-slate-600 dark:text-slate-300 text-xs font-bold uppercase tracking-wider">Soal No. {currentQuestionIndex + 1}</span>
                        {hasContentImages && (
                          <span className="inline-flex items-center gap-1.5 rounded-full border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-[10px] font-bold uppercase tracking-wide text-indigo-700 dark:border-indigo-900/60 dark:bg-indigo-950/40 dark:text-indigo-300">
                            <Icons.ZoomIn />
                            Klik gambar untuk zoom
                          </span>
                        )}
                      </div>
                      <button
                        onClick={() => handleToggleDoubtful(currentQuestion.id)}
                        aria-pressed={!!doubtfulAnswers[currentQuestion.id]}
                        aria-label={doubtfulAnswers[currentQuestion.id] ? 'Hapus tanda ragu untuk soal ini' : 'Tandai soal ini ragu-ragu'}
                        className={`group flex items-center gap-2 px-4 py-2 rounded-2xl text-xs font-black transition-all duration-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-slate-800 ${doubtfulAnswers[currentQuestion.id]
                            ? 'bg-amber-500 text-white shadow-lg shadow-amber-200 dark:shadow-none border-transparent'
                            : 'bg-white dark:bg-slate-800 text-slate-500 dark:text-slate-400 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700 hover:border-amber-400'
                          }`}
                      >
                        <Icons.Flag filled={!!doubtfulAnswers[currentQuestion.id]} />
                        <span className="tracking-tight">
                          {doubtfulAnswers[currentQuestion.id] ? 'Ditandai Ragu' : 'Tandai Ragu'}
                        </span>
                      </button>
                    </div>
                    <div className={isSplitAnswer ? 'grid grid-cols-1 lg:grid-cols-2 gap-6 lg:gap-8 items-start' : ''}>
                    <div className={`prose prose-slate dark:prose-invert max-w-none min-w-0 w-full ${isSplitAnswer ? 'mb-0 lg:max-h-[calc(100vh-14rem)] lg:overflow-y-auto lg:pr-2' : 'mb-8 overflow-hidden'}`}>
                      {questionTextElement}
                    </div>
                    <div
                      className={`space-y-3 ${isSplitAnswer ? 'min-w-0 lg:max-h-[calc(100vh-14rem)] lg:overflow-y-auto lg:pr-1' : ''}`}
                      style={currentQuestion.question_type === 'essay' ? undefined : { zoom: `${contentZoom}%` }}
                    >
                      {currentQuestion.question_type === 'essay' ? (
                        <div className="mt-4">
                          <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-2">Jawaban Anda:</label>
                          <div className="bg-white dark:bg-slate-800 rounded-xl border border-slate-200 dark:border-slate-700 overflow-hidden">
                            <JoditEditor
                              ref={editorRef}
                              value={answers[currentQuestion.id] || ''}
                              config={editorConfig}
                              onChange={(newContent) => scheduleEssaySave(currentQuestion.id, newContent)}
                              onBlur={(newContent) => {
                                handleEssayChange(currentQuestion.id, newContent);
                                saveEssayAnswer(currentQuestion.id, newContent);
                              }}
                            />
                          </div>
                          <p className="mt-2 text-xs text-slate-400 italic font-medium flex items-center gap-1.5">
                            <Icons.CheckCircleSmall /> Jawaban otomatis tersimpan saat Anda pindah soal atau selesai mengetik.
                          </p>
                        </div>
                      ) : currentQuestion.question_type === MATRIX_TYPE ? null : (
                        currentQuestion.options && Array.isArray(currentQuestion.options) && (
                          <div
                            role={currentQuestion.question_type === 'multiple_choice_complex' ? 'group' : 'radiogroup'}
                            aria-label={`Pilihan jawaban soal nomor ${currentQuestionIndex + 1}`}
                            className="space-y-3"
                          >
                            {currentQuestion.options.map((option, idx) => {
                              const optionLabel = String.fromCharCode(65 + idx);
                              const isComplex = currentQuestion.question_type === 'multiple_choice_complex';
                              const isSelected = isComplex
                                ? (answers[currentQuestion.id] || '').split(',').includes(option.originalKey)
                                : answers[currentQuestion.id] === option.originalKey;
                              const supportsStrike = currentQuestion.question_type === 'multiple_choice' || isComplex;
                              const isStruck = supportsStrike
                                && (strikeMap[String(currentQuestion.id)] || []).includes(option.originalKey);

                              return (
                                <div
                                  key={option.originalKey}
                                  role={isComplex ? 'checkbox' : 'radio'}
                                  aria-checked={isSelected}
                                  tabIndex={0}
                                  onClick={() => handleAnswerSelect(currentQuestion.id, option.originalKey)}
                                  onContextMenu={(event) => {
                                    if (!supportsStrike) return;
                                    event.preventDefault();
                                    event.stopPropagation();
                                    toggleStrike(currentQuestion.id, option.originalKey);
                                  }}
                                  onKeyDown={(event) => {
                                    if (event.key === 'Enter' || event.key === ' ') {
                                      event.preventDefault();
                                      handleAnswerSelect(currentQuestion.id, option.originalKey);
                                    }
                                  }}
                                  className={`group flex items-center gap-3 md:gap-4 p-3 md:p-4 rounded-xl border transition-all cursor-pointer relative overflow-hidden focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-slate-800 ${isSelected ? 'bg-indigo-50 dark:bg-indigo-900/30 border-indigo-500 dark:border-indigo-500 shadow-sm ring-1 ring-indigo-500' : 'bg-white dark:bg-slate-700/50 border-slate-200 dark:border-slate-600 hover:border-indigo-400 dark:hover:border-indigo-500 hover:bg-slate-50 dark:hover:bg-slate-700'} ${isStruck ? 'opacity-60 hover:opacity-85' : ''}`}
                                  title={supportsStrike ? 'Klik kanan untuk mencoret opsi ini' : undefined}
                                >
                                  <div aria-hidden="true" className={`flex-shrink-0 w-8 h-8 flex items-center justify-center rounded-lg text-sm font-bold transition-colors ${isSelected ? 'bg-indigo-600 text-white' : 'bg-slate-100 dark:bg-slate-600 text-slate-500 dark:text-slate-300 group-hover:bg-indigo-600 group-hover:text-white'}`}>{optionLabel}</div>
                                  <div className="overflow-x-auto flex-1 min-w-0 custom-content-wrapper">
                                    <div className={`${fsClasses.options} font-medium transition-all duration-300 ${isSelected ? 'text-indigo-900 dark:text-indigo-200' : 'text-slate-700 dark:text-slate-300 group-hover:text-indigo-900 dark:group-hover:text-white'} break-words ${isStruck ? 'line-through opacity-60' : ''}`} dangerouslySetInnerHTML={{ __html: option.text }} />
                                  </div>
                                  {supportsStrike && (
                                    <button
                                      type="button"
                                      onClick={(event) => {
                                        event.preventDefault();
                                        event.stopPropagation();
                                        toggleStrike(currentQuestion.id, option.originalKey);
                                      }}
                                      aria-label={isStruck ? `Batalkan coretan opsi ${optionLabel}` : `Coret opsi ${optionLabel}`}
                                      aria-pressed={isStruck}
                                      className={`shrink-0 grid h-8 w-8 place-items-center rounded-lg border transition-colors ${isStruck ? 'border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300' : 'border-transparent text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-600 hover:text-slate-600 dark:hover:text-slate-200'}`}
                                      title={isStruck ? 'Batalkan coretan' : 'Coret opsi pengecoh'}
                                    >
                                      <Icons.Strike />
                                    </button>
                                  )}
                                  {isComplex ? (
                                    <div aria-hidden="true" className={`w-6 h-6 rounded flex items-center justify-center border-2 transition-all ${isSelected ? 'bg-indigo-600 border-indigo-600' : 'border-slate-300 dark:border-slate-500'}`}>
                                      {isSelected && <svg className="w-4 h-4 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="3" d="M5 13l4 4L19 7" /></svg>}
                                    </div>
                                  ) : null}
                                </div>
                              );
                            })}
                          </div>
                        )
                      )}

                      {currentQuestion.question_type === 'matching' && currentQuestion.options && (
                        <div className="mt-4 space-y-6 animate-in fade-in slide-in-from-bottom-4 duration-500">
                          <div className="grid grid-cols-1 gap-4">
                            {currentQuestion.options.pairs.map((pair, pIdx) => {
                              let currentAnswerObj = {};
                              try {
                                currentAnswerObj = typeof answers[currentQuestion.id] === 'string'
                                  ? JSON.parse(answers[currentQuestion.id])
                                  : (answers[currentQuestion.id] || {});
                              } catch (e) { currentAnswerObj = {}; }

                              const selectedValue = currentAnswerObj[pair.id] || "";

                              return (
                                <div key={pair.id} className="flex flex-col md:flex-row gap-4 items-stretch md:items-center p-5 rounded-2xl bg-white dark:bg-slate-700/30 border-2 border-slate-100 dark:border-slate-700 hover:border-indigo-200 dark:hover:border-indigo-900/30 transition-all duration-300 group shadow-sm hover:shadow-md">
                                  <div className="flex-1 flex gap-5 items-center">
                                    <div className="flex-shrink-0 w-10 h-10 rounded-2xl bg-slate-50 dark:bg-slate-800 border-2 border-slate-100 dark:border-slate-700 flex items-center justify-center font-black text-sm text-slate-400 group-hover:bg-indigo-600 group-hover:text-white group-hover:border-indigo-600 transition-all">
                                      {pIdx + 1}
                                    </div>
                                    <div className="flex-1 prose prose-sm dark:prose-invert max-w-none">
                                      <div dangerouslySetInnerHTML={{ __html: pair.p }} className="custom-content-wrapper text-slate-700 dark:text-slate-200 font-bold leading-relaxed" />
                                    </div>
                                  </div>
                                  <div className="hidden md:flex items-center">
                                    <svg className="w-6 h-6 text-slate-200 group-hover:text-indigo-300 transition-colors" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M13 5l7 7-7 7M5 5l7 7-7 7" />
                                    </svg>
                                  </div>
                                  <div className="w-full md:w-72 relative">
                                    <select
                                      value={selectedValue}
                                      aria-label={`Pasangan untuk pernyataan nomor ${pIdx + 1}`}
                                      onChange={(e) => {
                                        const newMatchingAnswer = { ...currentAnswerObj, [pair.id]: e.target.value };
                                        handleAnswerSelect(currentQuestion.id, JSON.stringify(newMatchingAnswer));
                                      }}
                                      className={`w-full p-4 pr-12 rounded-2xl border-2 transition-all font-black text-sm outline-none appearance-none cursor-pointer ${selectedValue ? 'bg-indigo-50 dark:bg-indigo-900/20 border-indigo-500 text-indigo-600 dark:text-indigo-400 shadow-sm ring-4 ring-indigo-500/5' : 'bg-slate-50 dark:bg-slate-800 border-slate-100 dark:border-slate-700 text-slate-400 focus:bg-white dark:focus:bg-slate-700 focus:border-indigo-400'}`}
                                    >
                                      <option value="">Pilih Pasangan...</option>
                                      {currentQuestion.options.responses.map((resp, rIdx) => (
                                        <option key={rIdx} value={resp}>{resp.replace(/<[^>]*>?/gm, '').trim()}</option>
                                      ))}
                                    </select>
                                    <div className={`absolute right-4 top-1/2 -translate-y-1/2 pointer-events-none transition-colors ${selectedValue ? 'text-indigo-500' : 'text-slate-300'}`}>
                                      <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M19 9l-7 7-7-7" /></svg>
                                    </div>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      )}

                      {currentQuestion.question_type === MATRIX_TYPE && (
                        <div className="mt-4 animate-in fade-in slide-in-from-bottom-4 duration-500">
                          <MatrixTable
                            groupId={`q${currentQuestion.id}`}
                            columns={normalizeMatrixColumns(currentQuestion.options)}
                            items={normalizeMatrixItems(currentQuestion.matrix_items)}
                            value={matrixChoice}
                            statementClass={`${fsClasses.question} font-medium`}
                            onChange={(itemId, columnKey) => handleMatrixSelect(currentQuestion.id, itemId, columnKey)}
                          />
                          <p className="mt-3 text-xs text-slate-400 italic font-medium flex items-center gap-1.5">
                            <Icons.CheckCircle /> Pilih satu kolom untuk setiap pernyataan. Jawaban otomatis tersimpan.
                          </p>
                        </div>
                      )}
                    </div>
                    </div>

                    <style jsx global>{`
                        html, body, main {
                            max-width: 100vw !important;
                            overflow-x: hidden !important;
                        }
                        .custom-content-wrapper img {
                            max-width: 100% !important;
                            max-height: 70vh;
                            width: auto;
                            height: auto !important;
                            object-fit: contain;
                            border-radius: 12px;
                            margin: 1rem auto;
                            display: block;
                            cursor: zoom-in;
                            background-color: rgb(248 250 252);
                            transition: opacity 0.2s ease, box-shadow 0.2s ease;
                        }
                        .dark .custom-content-wrapper img {
                            background-color: rgb(30 41 59);
                        }
                        .custom-content-wrapper img:hover {
                            opacity: 1;
                            box-shadow: 0 10px 25px -10px rgba(15, 23, 42, 0.35);
                            outline: 2px solid rgba(99, 102, 241, 0.35);
                            outline-offset: 2px;
                        }
                        .custom-content-wrapper img:focus-visible {
                            outline: 2px solid #6366f1;
                            outline-offset: 3px;
                        }
                        @media (max-width: 640px) {
                            .custom-content-wrapper img {
                                max-height: 55vh;
                                margin: 0.75rem auto;
                            }
                        }
                        @media (prefers-reduced-motion: reduce) {
                            .custom-content-wrapper img {
                                transition: none;
                            }
                        }
                        .custom-content-wrapper table {
                            width: 100% !important;
                            border-collapse: collapse !important;
                            margin: 1rem 0 !important;
                            min-width: 300px;
                        }
                        .custom-content-wrapper table td, 
                        .custom-content-wrapper table th {
                            border: 1px solid #e2e8f0;
                            padding: 8px 12px;
                            text-align: left;
                        }
                        .dark .custom-content-wrapper table td, 
                        .dark .custom-content-wrapper table th {
                            border-color: #334155;
                        }
                        .custom-content-wrapper p {
                            margin-bottom: 0.5rem;
                        }
                        .custom-content-wrapper blockquote {
                            border-left: 4px solid #6366f1;
                            padding-left: 1rem;
                            font-style: italic;
                            color: #64748b;
                        `}</style>
                  </div>
                  <div className="exam-surface-soft bg-slate-50 dark:bg-slate-800/50 px-2 md:px-8 py-5 md:py-8 border-t border-slate-200 dark:border-slate-700 flex flex-col-reverse md:flex-row justify-between items-center gap-4">
                    <button onClick={() => handleClearAnswer(currentQuestion.id)} disabled={!answers[currentQuestion.id]} className={`text-[10px] md:text-sm font-black flex items-center gap-2 px-4 py-2.5 rounded-xl transition-all ${!answers[currentQuestion.id] ? 'opacity-0 pointer-events-none' : 'text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-900/20 active:scale-95'}`}>
                      <Icons.Trash />
                      Hapus <span className="hidden sm:inline">Jawaban</span>
                    </button>
                    <div className="flex w-full md:w-auto gap-2">
                      <button onClick={handlePrevQuestion} disabled={currentQuestionIndex === 0} className="flex-1 md:flex-none flex items-center justify-center gap-1.5 px-3 md:px-6 py-3.5 text-xs md:text-sm font-black text-slate-700 dark:text-slate-300 bg-white dark:bg-slate-700 border-2 border-slate-200 dark:border-slate-600 rounded-xl hover:bg-slate-50 dark:hover:bg-slate-600 disabled:opacity-30 disabled:cursor-not-allowed transition-all active:scale-95">
                        <Icons.ChevronLeft />
                        Prev
                      </button>
                      {currentQuestionIndex === questions.length - 1 ? (
                        <div className="relative flex-[2] md:flex-none">
                          <button onClick={handleFinishRequest} disabled={isSubmitDisabled} title={submitTitle} className={`w-full flex items-center justify-center gap-2 px-4 md:px-8 py-3.5 text-xs md:text-sm font-black text-white rounded-xl active:scale-95 transition-all shadow-xl disabled:cursor-not-allowed ${requireAllAnswered && !allAnswered
                              ? 'bg-slate-300 dark:bg-slate-700 text-slate-500 dark:text-slate-400 shadow-none'
                              : 'bg-emerald-600 hover:bg-emerald-700 shadow-emerald-100 dark:shadow-none disabled:bg-emerald-300 dark:disabled:bg-emerald-800'
                            }`}>
                            <Icons.CheckCircleSmall />
                            {requireAllAnswered && !allAnswered ? (
                              <span>Jawab ({Object.keys(answers).length})</span>
                            ) : isSubmitDisabled && minTimeLockoutSeconds > 0 && timeLeft !== null ? (
                              <span>({formatTime(timeLeft - minTimeLockoutSeconds)})</span>
                            ) : (
                              <span>Selesai</span>
                            )}
                          </button>
                        </div>
                      ) : (
                        <button onClick={handleNextQuestion} className="flex-[2] md:flex-none flex items-center justify-center gap-2 px-4 md:px-8 py-3.5 text-xs md:text-sm font-black text-white bg-indigo-600 rounded-xl hover:bg-indigo-700 active:scale-95 transition-all shadow-xl shadow-indigo-100 dark:shadow-none text-center">
                          Next
                          <Icons.ChevronRight />
                        </button>
                      )}
                    </div>
                  </div>
                </>
              ) : (
                !loading && <div className="flex-1 flex flex-col items-center justify-center text-center p-10"><div className="w-16 h-16 bg-slate-100 dark:bg-slate-700 rounded-full flex items-center justify-center mb-4 text-slate-400"><Icons.Flag /></div><h2 className="text-xl font-semibold text-slate-800 dark:text-white">Tidak ada soal dimuat.</h2><p className="text-slate-500 dark:text-slate-400 mt-2">Mungkin ada masalah dengan konfigurasi ujian ini.</p></div>
              )}
            </div>
          </div>
          {showDesktopNav && navPosition !== 'left' && (
            <div className="animate-fade-in-up hidden md:block md:col-span-4 lg:col-span-3 transition-all duration-500 ease-in-out" style={{ animationDelay: '200ms', animationFillMode: 'forwards' }}>
              <QuestionNavigation questions={questions} answers={answers} doubtful={doubtfulAnswers} currentIndex={currentQuestionIndex} onSelect={handleSelectQuestion} />
            </div>
          )}
        </div>
      </div>
      {/* Question Navigation Drawer (Mobile only) */}
      <div className={`fixed inset-0 z-50 ${navPosition === 'drawer' ? '' : 'md:hidden'} pointer-events-none`}>
        {/* Backdrop */}
        <div 
          className={`absolute inset-0 bg-slate-900/60 backdrop-blur-md transition-opacity duration-300 ${isSidebarVisible ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'}`} 
          onClick={() => setIsSidebarVisible(false)}
        ></div>
        
        {/* Drawer Content */}
        <div 
          role="dialog"
          aria-modal="true"
          aria-label="Daftar soal"
          aria-hidden={!isSidebarVisible}
          inert={!isSidebarVisible}
          className={`exam-surface absolute right-0 top-0 h-full w-[85%] sm:w-80 bg-white dark:bg-slate-900 shadow-2xl flex flex-col transition-transform duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] pointer-events-auto ${isSidebarVisible ? 'translate-x-0' : 'translate-x-full'}`}
        >

            {/* Drawer Header */}
            <div className="p-6 border-b border-slate-100 dark:border-slate-800 flex justify-between items-center bg-white dark:bg-slate-900 sticky top-0 z-10">
              <div>
                <h3 className="text-lg font-black text-slate-900 dark:text-white flex items-center gap-2">
                  <Icons.Grid />
                  Daftar Soal
                </h3>
                <p className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mt-1">Ujian: {examDetails?.exam_name}</p>
                {user && (
                  <p className="text-[10px] font-bold text-indigo-600 dark:text-indigo-400 uppercase tracking-widest mt-0.5">Peserta: {participantName}</p>
                )}
              </div>
              <button
                onClick={() => setIsSidebarVisible(false)}
                className="p-3 bg-slate-50 dark:bg-slate-800 rounded-2xl text-slate-400 hover:text-slate-900 dark:hover:text-white transition-all active:scale-90 shadow-sm border border-slate-100 dark:border-slate-800"
              >
                <Icons.XCircle />
              </button>
            </div>

            {/* Stats Summary */}
            <div className="px-6 py-5 bg-slate-50 dark:bg-slate-800/50 border-b border-slate-100 dark:border-slate-800">
              <div className="grid grid-cols-3 gap-3">
                <div className="text-center p-2 bg-white dark:bg-slate-900 rounded-2xl border border-slate-100 dark:border-slate-700 shadow-sm">
                  <div className="text-sm font-black text-emerald-600">{Object.keys(answers).length}</div>
                  <div className="text-[8px] font-bold text-slate-400 uppercase tracking-tighter">Dijawab</div>
                </div>
                <div className="text-center p-2 bg-white dark:bg-slate-900 rounded-2xl border border-slate-100 dark:border-slate-700 shadow-sm">
                  <div className="text-sm font-black text-amber-600">{Object.values(doubtfulAnswers).filter(v => v).length}</div>
                  <div className="text-[8px] font-bold text-slate-400 uppercase tracking-tighter">Ragu</div>
                </div>
                <div className="text-center p-2 bg-white dark:bg-slate-900 rounded-2xl border border-slate-100 dark:border-slate-700 shadow-sm">
                  <div className="text-sm font-black text-slate-500">{questions.length - Object.keys(answers).length}</div>
                  <div className="text-[8px] font-bold text-slate-400 uppercase tracking-tighter">Belum</div>
                </div>
              </div>
            </div>

            {/* Question Grid */}
            <div className="p-6 overflow-y-auto flex-1 bg-white dark:bg-slate-900 scrollbar-thin scrollbar-thumb-slate-200 dark:scrollbar-thumb-slate-800">
              <div className="grid grid-cols-4 sm:grid-cols-5 gap-3 pb-8">
                {questions.map((q, index) => {
                  const answered = isQuestionAnswered(q, answers[q.id]);
                  const isDoubtful = doubtfulAnswers[q.id];
                  const isActive = index === currentQuestionIndex;

                  let buttonClass = 'h-12 rounded-2xl text-sm font-black transition-all border-2 relative active:scale-90 flex items-center justify-center ';

                  if (isActive) {
                    buttonClass += 'bg-indigo-600 text-white border-indigo-600 shadow-lg shadow-indigo-200 dark:shadow-none ring-4 ring-indigo-500/10 drop-shadow-md';
                  } else if (isDoubtful) {
                    buttonClass += 'bg-amber-50 dark:bg-amber-900/20 text-amber-600 dark:text-amber-400 border-amber-200 dark:border-amber-800/50 hover:bg-amber-100';
                  } else if (answered) {
                    buttonClass += 'bg-emerald-50 dark:bg-emerald-900/20 text-emerald-600 dark:text-emerald-400 border-emerald-200 dark:border-emerald-800/50 hover:bg-emerald-100';
                  } else {
                    buttonClass += 'bg-white dark:bg-slate-800 text-slate-400 dark:text-slate-500 border-slate-100 dark:border-slate-700 hover:border-indigo-400 dark:hover:border-indigo-600 hover:text-indigo-600';
                  }

                  return (
                    <button
                      key={q.id}
                      onClick={() => { handleSelectQuestion(index); setIsSidebarVisible(false); }}
                      className={buttonClass}
                      aria-label={`Soal ${index + 1}${isActive ? ', sedang dikerjakan' : ''}${answered ? ', sudah dijawab' : ''}${isDoubtful ? ', ditandai ragu' : ''}`}
                      aria-current={isActive ? 'true' : undefined}
                    >
                      {index + 1}
                      {isDoubtful && <span className="absolute top-1 right-1 w-2 h-2 bg-amber-500 rounded-full border border-white dark:border-slate-900 animate-pulse"></span>}
                      {answered && !isDoubtful && <span className="absolute bottom-1 right-1"><Icons.CheckCircleSmall /></span>}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Drawer Footer */}
            <div className="p-6 border-t border-slate-100 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/30">
              <button
                onClick={() => setIsSidebarVisible(false)}
                className="w-full py-4 bg-slate-900 dark:bg-white text-white dark:text-slate-900 font-black rounded-2xl shadow-xl hover:bg-slate-800 dark:hover:bg-slate-100 active:scale-[0.98] transition-all uppercase tracking-widest text-xs"
              >
                Tutup Panel
              </button>
            </div>
        </div>
      </div>

      {/* Confirmation Modal */}
      <FinishConfirmationModal
        isOpen={showFinishModal}
        onClose={() => setShowFinishModal(false)}
        onConfirm={() => submitExam(false)}
        questions={questions}
        answers={answers}
        requireAllAnswered={requireAllAnswered}
      />

      {/* Violation Locked Overlay */}
      {isViolationLocked && (
        <div className="fixed inset-0 z-[100] bg-slate-900/90 backdrop-blur-md flex items-center justify-center p-4 overflow-hidden">
          <div className="bg-white dark:bg-slate-800 rounded-3xl p-8 max-w-md w-full shadow-2xl border border-red-200 dark:border-red-900/30 text-center animate-in zoom-in duration-300">
            <div className="w-20 h-20 bg-red-100 dark:bg-red-900/40 rounded-full flex items-center justify-center mx-auto mb-6 text-red-600 dark:text-red-400">
              <svg className="w-10 h-10" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 15v2m0 0v2m0-2h2m-2 0H10m4-11a4 4 0 11-8 0 4 4 0 018 0zm-4 7v1a3 3 0 00-3 3v1h10v-1a3 3 0 00-3-3v-1" />
              </svg>
            </div>
            <h2 className="text-2xl font-black text-slate-800 dark:text-white mb-4 uppercase tracking-tight">Ujian Terkunci!</h2>
            <p className="text-slate-600 dark:text-slate-400 mb-8 leading-relaxed">
              Ujian Anda telah dikunci secara otomatis karena terdeteksi meninggalkan halaman pengerjaan.
              <br /><br />
              Silakan <strong>hubungi pengawas atau admin ujian</strong> untuk membuka kembali akses Anda.
            </p>
            <div className="space-y-3">
              <button
                onClick={() => window.location.reload()}
                className="w-full py-4 bg-indigo-600 text-white font-bold rounded-2xl shadow-lg hover:bg-indigo-700 active:scale-95 transition-all"
              >
                Cek Status Kunci (Refresh)
              </button>
              <button
                onClick={() => router.push('/dashboard/exams')}
                className="w-full py-4 bg-slate-100 dark:bg-slate-700 text-slate-600 dark:text-slate-300 font-bold rounded-2xl hover:bg-slate-200 dark:hover:bg-slate-600 transition-all"
              >
                Kembali ke Dashboard
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Floating toolbar stabilo teks soal */}
      {highlightToolbar && highlightToolbar.questionId === currentQuestion?.id && (
        <div
          data-highlight-toolbar
          className="fixed z-[140] flex items-center gap-1 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-1.5 py-1 shadow-xl"
          style={{
            left: Math.min(
              Math.max(highlightToolbar.x, 120),
              (typeof window !== 'undefined' ? window.innerWidth - 120 : highlightToolbar.x)
            ),
            top: Math.max(56, highlightToolbar.y - 8),
            transform: 'translate(-50%, -100%)',
          }}
          onMouseDown={(event) => event.preventDefault()}
        >
          <button
            type="button"
            onClick={() => applyTextHighlight('yellow')}
            className="inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-[10px] font-extrabold text-amber-700 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-950/40"
          >
            <span className="h-2.5 w-2.5 rounded-sm bg-amber-400" /> Kuning
          </button>
          <button
            type="button"
            onClick={() => applyTextHighlight('green')}
            className="inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-[10px] font-extrabold text-emerald-700 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/40"
          >
            <span className="h-2.5 w-2.5 rounded-sm bg-emerald-400" /> Hijau
          </button>
          <button
            type="button"
            onClick={removeTextHighlight}
            className="inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-[10px] font-extrabold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            Hapus
          </button>
          <button
            type="button"
            onClick={() => setHighlightToolbar(null)}
            aria-label="Tutup toolbar stabilo"
            className="grid h-7 w-7 place-items-center rounded-lg text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-700 dark:hover:text-slate-200"
          >
            ×
          </button>
        </div>
      )}

      {/* Lightbox / zoom gambar soal */}
      {lightboxImage && (
        <ImageLightbox key={lightboxImage.src} image={lightboxImage} theme={layoutSettings.screenTheme} onClose={() => setLightboxImage(null)} />
      )}
    </div>
  );
}