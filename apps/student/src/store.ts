import { create } from 'zustand';
import { api } from './lib/api.js';
import { StudentQuestionItem, StudentSpokenAnswerItem } from '@elite/shared';
import {
  savePendingSpoken,
  removePendingSpoken,
  listPendingSpoken,
  uploadSpokenItem
} from './lib/spokenQueue.js';

export interface QueueItem {
  qid: string;
  chosen: string | null;
  ts: number;
}

const getQueueKey = (attemptId: string | null) =>
  attemptId ? `elite_retry_queue_${attemptId}` : 'elite_retry_queue';

const readQueue = (attemptId: string | null): QueueItem[] => {
  try {
    return JSON.parse(localStorage.getItem(getQueueKey(attemptId)) || '[]');
  } catch {
    return [];
  }
};

const writeQueue = (attemptId: string | null, items: QueueItem[]) => {
  if (!attemptId) return;
  localStorage.setItem(getQueueKey(attemptId), JSON.stringify(items));
};

const clearQueue = (attemptId: string | null) => {
  if (attemptId) {
    localStorage.removeItem(getQueueKey(attemptId));
  }
  localStorage.removeItem('elite_retry_queue');
};

interface StudentExamStore {
  attemptId: string | null;
  status: string;
  questions: StudentQuestionItem[];
  currentIndex: number;
  answers: Record<string, string | null>;
  spokenAnswers: Record<string, StudentSpokenAnswerItem>;
  pendingSpokenQids: string[];
  marked: Set<string>;
  deadlineAt: Date | null;
  remainingSeconds: number;
  serverOffsetMs: number;
  saveStatus: 'saved' | 'saving' | 'offline';
  retryQueue: QueueItem[];
  securityViolations: number;
  requireSafeBrowser: boolean;
  lastViolationAt: number;
  warningMessage: string | null;
  cheatAutoSubmitted: boolean;

  initExam: (data: {
    attemptId: string;
    status: string;
    questions: StudentQuestionItem[];
    answers: Record<string, string | null>;
    spokenAnswers?: Record<string, StudentSpokenAnswerItem>;
    deadlineAt: string;
    serverTime: string;
    securityViolations?: number;
    requireSafeBrowser?: boolean;
  }) => void;
  setCurrentIndex: (idx: number) => void;
  nextQuestion: () => void;
  prevQuestion: () => void;
  toggleMarked: (qid: string) => void;
  selectOption: (qid: string, key: string | null) => Promise<void>;
  saveSpokenAnswer: (params: {
    qid: string;
    transcript: string;
    durationMs: number;
    sttError: string | null;
    audioBlob: Blob | null;
    audioMime: string | null;
  }) => Promise<void>;
  retrySpokenUpload: (qid: string) => Promise<void>;
  flushSpokenQueue: () => Promise<void>;
  flushQueue: () => Promise<void>;
  tickTimer: () => void;
  submitExam: () => Promise<void>;
  logTabEvent: () => void;
  logSecurityEvent: (eventType: string, details?: string) => void;
  dismissWarning: () => void;
  resetExam: () => void;
}

const MAX_WARNINGS = 3;
const VIOLATION_DEBOUNCE_MS = 1500;
const BATCH_FLUSH_INTERVAL_MS = 15_000;
let batchFlushTimer: ReturnType<typeof setTimeout> | null = null;

function clearBatchTimer() {
  if (batchFlushTimer) {
    clearTimeout(batchFlushTimer);
    batchFlushTimer = null;
  }
}

export const useStudentExamStore = create<StudentExamStore>((set, get) => ({
  attemptId: null,
  status: 'idle',
  questions: [],
  currentIndex: 0,
  answers: {},
  spokenAnswers: {},
  pendingSpokenQids: [],
  marked: new Set<string>(),
  deadlineAt: null,
  remainingSeconds: 0,
  serverOffsetMs: 0,
  saveStatus: 'saved',
  retryQueue: [],
  securityViolations: 0,
  requireSafeBrowser: true,
  lastViolationAt: 0,
  warningMessage: null,
  cheatAutoSubmitted: false,

  initExam: (data) => {
    const serverTimeMs = new Date(data.serverTime).getTime();
    const clientTimeMs = Date.now();
    const serverOffsetMs = serverTimeMs - clientTimeMs;
    const deadlineAt = new Date(data.deadlineAt);

    // Clear legacy unscoped queue key so answers never leak across students
    localStorage.removeItem('elite_retry_queue');

    // Merge unsent local queue scoped to THIS attemptId with server answers (local newer wins)
    const localQueue: QueueItem[] = readQueue(data.attemptId);
    const mergedAnswers = { ...data.answers };
    for (const item of localQueue) {
      mergedAnswers[item.qid] = item.chosen;
    }

    const diffSecs = Math.max(0, Math.floor((deadlineAt.getTime() - (Date.now() + serverOffsetMs)) / 1000));

    set({
      attemptId: data.attemptId,
      status: data.status,
      questions: data.questions,
      currentIndex: 0,
      answers: mergedAnswers,
      spokenAnswers: data.spokenAnswers || {},
      pendingSpokenQids: [],
      deadlineAt,
      serverOffsetMs,
      remainingSeconds: diffSecs,
      retryQueue: localQueue,
      securityViolations: data.securityViolations || 0,
      requireSafeBrowser: data.requireSafeBrowser !== false
    });

    if (localQueue.length > 0) {
      get().flushQueue();
    }
    get().flushSpokenQueue();
  },

  setCurrentIndex: (idx) => set({ currentIndex: idx }),
  nextQuestion: () => {
    const { currentIndex, questions } = get();
    if (currentIndex < questions.length - 1) {
      set({ currentIndex: currentIndex + 1 });
    }
  },
  prevQuestion: () => {
    const { currentIndex } = get();
    if (currentIndex > 0) {
      set({ currentIndex: currentIndex - 1 });
    }
  },
  toggleMarked: (qid) => {
    const marked = new Set(get().marked);
    if (marked.has(qid)) marked.delete(qid);
    else marked.add(qid);
    set({ marked });
  },

  selectOption: async (qid, key) => {
    const { attemptId, answers, retryQueue } = get();
    // Toggle: if clicking already selected, clear it
    const newChosen = answers[qid] === key ? null : key;

    // Optimistic UI update + immediate localStorage persistence
    const updatedAnswers = { ...answers, [qid]: newChosen };
    set({ answers: updatedAnswers, saveStatus: 'saving' });

    const queueItem: QueueItem = { qid, chosen: newChosen, ts: Date.now() };
    const updatedQueue = [...retryQueue.filter(q => q.qid !== qid), queueItem];
    set({ retryQueue: updatedQueue });
    writeQueue(attemptId, updatedQueue);

    if (!attemptId) return;

    // Schedule a single batched flush every 15s (~4 req/s for 60 students) instead of 1 request per click
    if (!batchFlushTimer) {
      batchFlushTimer = setTimeout(() => {
        batchFlushTimer = null;
        get().flushQueue();
      }, BATCH_FLUSH_INTERVAL_MS);
    }
  },

  flushQueue: async () => {
    clearBatchTimer();
    const { attemptId, retryQueue } = get();
    if (!attemptId || retryQueue.length === 0) return;

    set({ saveStatus: 'saving' });
    const currentQueue = [...retryQueue];
    const flushedTsMap = new Map<string, number>();
    const payload = currentQueue.map(item => {
      flushedTsMap.set(item.qid, item.ts);
      return { qid: item.qid, chosen: item.chosen };
    });

    try {
      const res = await api.put(`/student/attempts/${attemptId}/answers/batch`, { answers: payload });
      const remaining = get().retryQueue.filter(q => {
        const flushedTs = flushedTsMap.get(q.qid);
        return flushedTs === undefined || q.ts > flushedTs;
      });
      set({
        retryQueue: remaining,
        saveStatus: remaining.length === 0 && get().pendingSpokenQids.length === 0 ? 'saved' : 'saving',
        remainingSeconds: res?.remainingSeconds != null ? res.remainingSeconds : get().remainingSeconds
      });
      writeQueue(attemptId, remaining);

      // If more answers arrived mid-flight, schedule another flush
      if (remaining.length > 0 && !batchFlushTimer) {
        batchFlushTimer = setTimeout(() => {
          batchFlushTimer = null;
          get().flushQueue();
        }, BATCH_FLUSH_INTERVAL_MS);
      }
    } catch {
      set({ saveStatus: 'offline' });
    }
  },

  tickTimer: () => {
    const { deadlineAt, serverOffsetMs } = get();
    if (!deadlineAt) return;
    const nowServerMs = Date.now() + serverOffsetMs;
    const remaining = Math.max(0, Math.floor((deadlineAt.getTime() - nowServerMs) / 1000));
    set({ remainingSeconds: remaining });

    if (remaining === 0 && get().status === 'in_progress') {
      set({ status: 'submitting' }); // guard against multiple calls
      get().submitExam();
    }
  },

  saveSpokenAnswer: async ({ qid, transcript, durationMs, sttError, audioBlob, audioMime }) => {
    const { attemptId, spokenAnswers, pendingSpokenQids } = get();
    if (!attemptId) return;

    const localRecord: StudentSpokenAnswerItem = {
      transcript,
      durationMs,
      sttError,
      savedAt: new Date().toISOString()
    };

    set({
      spokenAnswers: { ...spokenAnswers, [qid]: localRecord },
      pendingSpokenQids: Array.from(new Set([...pendingSpokenQids, qid])),
      saveStatus: 'saving'
    });

    await savePendingSpoken({
      attemptId,
      qid,
      transcript,
      durationMs,
      sttError,
      audioBlob,
      audioMime,
      savedAt: Date.now()
    }).catch(() => {});

    try {
      const res = await uploadSpokenItem({ attemptId, qid, transcript, durationMs, sttError, audioBlob, audioMime });
      await removePendingSpoken(attemptId, qid);
      const remaining = get().pendingSpokenQids.filter(id => id !== qid);
      set({
        pendingSpokenQids: remaining,
        spokenAnswers: {
          ...get().spokenAnswers,
          [qid]: {
            ...localRecord,
            audioKey: res.audioKey ?? null,
            savedAt: res.savedAt ?? localRecord.savedAt
          }
        },
        saveStatus: remaining.length === 0 && get().retryQueue.length === 0 ? 'saved' : 'saving',
        remainingSeconds: res.remainingSeconds != null ? res.remainingSeconds : get().remainingSeconds
      });
    } catch {
      set({ saveStatus: 'offline' });
    }
  },

  retrySpokenUpload: async (qid) => {
    const { attemptId } = get();
    if (!attemptId) return;
    const items = await listPendingSpoken(attemptId);
    const target = items.find(i => i.qid === qid);
    if (!target) return;
    set({ saveStatus: 'saving' });
    try {
      const res = await uploadSpokenItem(target);
      await removePendingSpoken(attemptId, qid);
      const remaining = get().pendingSpokenQids.filter(id => id !== qid);
      set({
        pendingSpokenQids: remaining,
        spokenAnswers: {
          ...get().spokenAnswers,
          [qid]: {
            transcript: target.transcript,
            durationMs: target.durationMs,
            sttError: target.sttError,
            audioKey: res.audioKey ?? null,
            savedAt: res.savedAt
          }
        },
        saveStatus: remaining.length === 0 && get().retryQueue.length === 0 ? 'saved' : 'offline'
      });
    } catch {
      set({ saveStatus: 'offline' });
    }
  },

  flushSpokenQueue: async () => {
    const { attemptId } = get();
    if (!attemptId) return;
    const items = await listPendingSpoken(attemptId);
    if (items.length === 0) return;

    set({
      pendingSpokenQids: Array.from(new Set([...get().pendingSpokenQids, ...items.map(i => i.qid)]))
    });

    for (const item of items) {
      try {
        const res = await uploadSpokenItem(item);
        await removePendingSpoken(attemptId, item.qid);
        set({
          pendingSpokenQids: get().pendingSpokenQids.filter(id => id !== item.qid),
          spokenAnswers: {
            ...get().spokenAnswers,
            [item.qid]: {
              transcript: item.transcript,
              durationMs: item.durationMs,
              sttError: item.sttError,
              audioKey: res.audioKey ?? null,
              savedAt: res.savedAt
            }
          }
        });
      } catch {
        set({ saveStatus: 'offline' });
        return;
      }
    }

    if (get().pendingSpokenQids.length === 0 && get().retryQueue.length === 0) {
      set({ saveStatus: 'saved' });
    }
  },

  submitExam: async () => {
    const { attemptId, status, flushQueue, flushSpokenQueue } = get();
    if (!attemptId || status === 'submitted' || status === 'auto_submitted') return;
    set({ status: 'submitting' });
    try {
      await flushQueue();
      await flushSpokenQueue();
      await api.post(`/student/attempts/${attemptId}/submit`);
      set({ status: 'submitted' });
      clearQueue(attemptId);
    } catch (err) {
      console.error('Submit failed:', err);
      // Allow retry if submit failed transiently
      if (get().status === 'submitting') {
        set({ status: 'in_progress' });
      }
    }
  },

  logTabEvent: () => {
    const { attemptId, status, lastViolationAt } = get();
    if (!attemptId || status !== 'in_progress') return;
    const now = Date.now();
    if (now - lastViolationAt < VIOLATION_DEBOUNCE_MS) return;

    const nextCount = get().securityViolations + 1;
    set({
      lastViolationAt: now,
      securityViolations: nextCount,
      warningMessage:
        nextCount <= MAX_WARNINGS
          ? `Warning ${nextCount} of ${MAX_WARNINGS}: You switched tabs or left the exam window.`
          : 'Maximum warnings exceeded. Your exam is being auto-submitted and flagged for cheating.'
    });

    api.post(`/student/attempts/${attemptId}/tab-event`).catch(() => {});

    if (nextCount > MAX_WARNINGS) {
      set({ cheatAutoSubmitted: true });
      get().submitExam();
    }
  },

  logSecurityEvent: (eventType: string, details?: string) => {
    const { attemptId, status, lastViolationAt } = get();
    if (!attemptId || status !== 'in_progress') return;
    const now = Date.now();
    if (now - lastViolationAt < VIOLATION_DEBOUNCE_MS) return;

    const nextCount = get().securityViolations + 1;
    set({
      lastViolationAt: now,
      securityViolations: nextCount,
      warningMessage:
        nextCount <= MAX_WARNINGS
          ? `Warning ${nextCount} of ${MAX_WARNINGS}: ${details || eventType.replace(/_/g, ' ')}.`
          : 'Maximum warnings exceeded. Your exam is being auto-submitted and flagged for cheating.'
    });

    api.post(`/student/attempts/${attemptId}/security-event`, { eventType, details }).catch(() => {});

    if (nextCount > MAX_WARNINGS) {
      set({ cheatAutoSubmitted: true });
      get().submitExam();
    }
  },

  dismissWarning: () => set({ warningMessage: null }),

  resetExam: () => {
    clearQueue(get().attemptId);
    set({
      attemptId: null,
      status: 'idle',
      questions: [],
      currentIndex: 0,
      answers: {},
      spokenAnswers: {},
      pendingSpokenQids: [],
      marked: new Set(),
      deadlineAt: null,
      remainingSeconds: 0,
      saveStatus: 'saved',
      retryQueue: [],
      securityViolations: 0,
      requireSafeBrowser: true,
      lastViolationAt: 0,
      warningMessage: null,
      cheatAutoSubmitted: false
    });
  }
}));
