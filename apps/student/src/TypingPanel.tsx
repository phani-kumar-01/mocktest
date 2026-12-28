import { useEffect, useRef, useState } from 'react';
import { api } from './lib/api.js';

interface TypingPanelProps {
  attemptId: string;
  qid: string;
  referenceText: string;
}

const draftKey = (attemptId: string, qid: string) => `elite_typing_${attemptId}_${qid}`;

export function hasSavedTypingAnswer(attemptId: string | null, qid: string): boolean {
  if (!attemptId) return false;
  try {
    const raw = localStorage.getItem(draftKey(attemptId, qid));
    if (!raw) return false;
    const parsed = JSON.parse(raw) as { saved?: boolean; typedText?: string };
    return Boolean(parsed.saved && parsed.typedText?.trim());
  } catch {
    return false;
  }
}

export default function TypingPanel({ attemptId, qid, referenceText }: TypingPanelProps) {
  const readDraft = () => {
    try {
      const raw = localStorage.getItem(draftKey(attemptId, qid));
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  };

  const [typedText, setTypedText] = useState<string>(() => readDraft()?.typedText || '');
  const [backspaceCount, setBackspaceCount] = useState<number>(() => readDraft()?.backspaceCount || 0);
  const [status, setStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>(() => (readDraft()?.saved ? 'saved' : 'idle'));
  const [result, setResult] = useState<{ wpm: number; accuracyPct: number } | null>(() => readDraft()?.result || null);
  const startedAtRef = useRef<number | null>(readDraft()?.startedAt || null);
  const autoSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeQidRef = useRef(qid);
  activeQidRef.current = qid;

  // Reload draft cleanly when switching questions
  useEffect(() => {
    if (autoSaveTimerRef.current) {
      clearTimeout(autoSaveTimerRef.current);
      autoSaveTimerRef.current = null;
    }
    const d = readDraft();
    setTypedText(d?.typedText || '');
    setBackspaceCount(d?.backspaceCount || 0);
    setStatus(d?.saved ? 'saved' : 'idle');
    setResult(d?.result || null);
    startedAtRef.current = d?.startedAt || null;
    return () => {
      if (autoSaveTimerRef.current) {
        clearTimeout(autoSaveTimerRef.current);
        autoSaveTimerRef.current = null;
      }
    };
  }, [attemptId, qid]);

  const persistDraft = (patch: Partial<{ typedText: string; backspaceCount: number; startedAt: number | null; saved: boolean; result: { wpm: number; accuracyPct: number } | null }>) => {
    const next = {
      typedText,
      backspaceCount,
      startedAt: startedAtRef.current,
      saved: status === 'saved',
      result,
      ...patch
    };
    try {
      localStorage.setItem(draftKey(attemptId, qid), JSON.stringify(next));
    } catch {
      // Ignore quota errors
    }
  };

  const savePayload = async (textToSave: string, bsCount: number, targetQid: string) => {
    if (!textToSave.trim()) return;
    if (activeQidRef.current === targetQid) setStatus('saving');
    const durationMs = startedAtRef.current ? Math.max(1000, Date.now() - startedAtRef.current) : 1000;
    try {
      const res = await api.put(`/student/attempts/${attemptId}/typing/${targetQid}`, {
        typedText: textToSave,
        durationMs,
        backspaceCount: bsCount
      });
      const score = { wpm: res.wpm, accuracyPct: res.accuracyPct };
      try {
        localStorage.setItem(draftKey(attemptId, targetQid), JSON.stringify({
          typedText: textToSave,
          backspaceCount: bsCount,
          startedAt: startedAtRef.current,
          saved: true,
          result: score
        }));
      } catch {
        // Ignore quota errors
      }
      if (activeQidRef.current === targetQid) {
        setResult(score);
        setStatus('saved');
      }
    } catch {
      if (activeQidRef.current === targetQid) setStatus('error');
    }
  };

  const handleChange = (value: string) => {
    if (startedAtRef.current === null && value.length > 0) {
      startedAtRef.current = Date.now();
    }
    setTypedText(value);
    if (status === 'saved') setStatus('idle');
    persistDraft({ typedText: value, saved: false, startedAt: startedAtRef.current });

    if (autoSaveTimerRef.current) clearTimeout(autoSaveTimerRef.current);
    const currentQid = qid;
    const currentBs = backspaceCount;
    if (value.trim()) {
      autoSaveTimerRef.current = setTimeout(() => {
        savePayload(value, currentBs, currentQid);
      }, 1500);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Backspace') {
      const next = backspaceCount + 1;
      setBackspaceCount(next);
      persistDraft({ backspaceCount: next });
    }
  };

  const handleSave = async () => {
    if (autoSaveTimerRef.current) {
      clearTimeout(autoSaveTimerRef.current);
      autoSaveTimerRef.current = null;
    }
    await savePayload(typedText, backspaceCount, qid);
  };

  return (
    <div className="space-y-4">
      <div className="p-4 rounded-xl bg-white border border-red-100 select-none font-mono text-sm leading-relaxed whitespace-pre-wrap text-[#2a2424]">
        {referenceText}
      </div>
      <textarea
        value={typedText}
        onChange={e => handleChange(e.target.value)}
        onKeyDown={handleKeyDown}
        onPaste={e => e.preventDefault()}
        rows={6}
        placeholder="Type the passage shown above..."
        className="w-full p-3 rounded-xl border border-red-200 bg-white focus:outline-none focus:ring-2 focus:ring-brand-500 font-mono text-sm text-[#2a2424]"
      />
      <div className="flex items-center justify-between gap-3">
        <div className="text-xs text-neutral-500 space-x-3">
          <span>Characters: {typedText.length} / {referenceText.length}</span>
          <span>Backspaces: {backspaceCount}</span>
          {result && status === 'saved' && (
            <span className="font-semibold text-emerald-700">
              Saved · {result.wpm} words/min · {result.accuracyPct}% accurate
            </span>
          )}
          {status === 'idle' && typedText.trim().length > 0 && (
            <span className="font-medium text-amber-700">Unsaved changes (auto-saving...)</span>
          )}
          {status === 'saving' && (
            <span className="font-medium text-neutral-500">Saving...</span>
          )}
          {status === 'error' && (
            <span className="font-semibold text-red-700">Could not save — please try again</span>
          )}
        </div>
        <button
          type="button"
          onClick={handleSave}
          disabled={status === 'saving' || !typedText.trim()}
          className="btn-primary btn-sm"
        >
          {status === 'saving' ? 'Saving...' : 'Save Answer'}
        </button>
      </div>
    </div>
  );
}
