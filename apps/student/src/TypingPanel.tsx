import { useRef, useState } from 'react';
import { api } from './lib/api.js';

interface TypingPanelProps {
  attemptId: string;
  qid: string;
  referenceText: string;
}

export default function TypingPanel({ attemptId, qid, referenceText }: TypingPanelProps) {
  const [typedText, setTypedText] = useState('');
  const [backspaceCount, setBackspaceCount] = useState(0);
  const [status, setStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [result, setResult] = useState<{ wpm: number; accuracyPct: number } | null>(null);
  const startedAtRef = useRef<number | null>(null);

  const handleChange = (value: string) => {
    if (startedAtRef.current === null && value.length > 0) {
      startedAtRef.current = Date.now();
    }
    setTypedText(value);
    if (status === 'saved') setStatus('idle');
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Backspace') {
      setBackspaceCount(c => c + 1);
    }
  };

  const handleSave = async () => {
    setStatus('saving');
    const durationMs = startedAtRef.current ? Math.max(1000, Date.now() - startedAtRef.current) : 1000;
    try {
      const res = await api.put(`/student/attempts/${attemptId}/typing/${qid}`, {
        typedText,
        durationMs,
        backspaceCount
      });
      setResult({ wpm: res.wpm, accuracyPct: res.accuracyPct });
      setStatus('saved');
    } catch {
      setStatus('error');
    }
  };

  return (
    <div className="space-y-4">
      <div className="p-4 rounded-lg bg-[#fcfafa] border border-red-100 select-none font-mono text-sm leading-relaxed whitespace-pre-wrap text-[#2a2424]">
        {referenceText}
      </div>
      <textarea
        value={typedText}
        onChange={e => handleChange(e.target.value)}
        onKeyDown={handleKeyDown}
        onPaste={e => e.preventDefault()}
        rows={6}
        placeholder="Type the passage above accurately..."
        className="w-full p-3 rounded-lg border border-red-200 focus:outline-none focus:ring-2 focus:ring-brand-500 font-mono text-sm"
      />
      <div className="flex items-center justify-between">
        <div className="text-xs text-neutral-500 space-x-3">
          <span>Chars: {typedText.length} / {referenceText.length}</span>
          <span>Backspaces: {backspaceCount}</span>
          {result && (
            <span className="font-semibold text-emerald-700">
              Saved · {result.wpm} WPM · {result.accuracyPct}% accuracy
            </span>
          )}
          {status === 'error' && (
            <span className="font-semibold text-red-700">Save failed — retry</span>
          )}
        </div>
        <button
          type="button"
          onClick={handleSave}
          disabled={status === 'saving' || !typedText.trim()}
          className="btn-primary btn-sm"
        >
          {status === 'saving' ? 'Saving...' : 'Save Typing Answer'}
        </button>
      </div>
    </div>
  );
}
