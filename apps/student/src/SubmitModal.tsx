import { useEffect } from 'react';
import { useState } from 'react';
import { useStudentExamStore } from './store.js';
import { hasSavedTypingAnswer } from './TypingPanel.js';

interface ModalProps {
  isOpen: boolean;
  onClose: () => void;
  onConfirm: () => Promise<void>;
}

export default function SubmitModal({ isOpen, onClose, onConfirm }: ModalProps) {
  const { attemptId, questions, answers, spokenAnswers, pendingSpokenQids, retryQueue, marked } = useStudentExamStore();
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, submitting, onClose]);

  if (!isOpen) return null;

  const total = questions.length;
  let answered = 0;
  for (const q of questions) {
    if (q.type === 'speak') {
      if (spokenAnswers[q.qid]) answered++;
    } else if (q.type === 'typing') {
      if (hasSavedTypingAnswer(attemptId, q.qid)) answered++;
    } else if (answers[q.qid] != null) {
      answered++;
    }
  }
  const unsentCount = retryQueue.length + pendingSpokenQids.length;
  const unanswered = total - answered;
  const markedCount = marked.size;

  const handleConfirm = async () => {
    setSubmitting(true);
    try {
      await onConfirm();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-neutral-900/45 flex items-center justify-center p-4" onClick={() => !submitting && onClose()}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="submit-modal-title"
        onClick={(e) => e.stopPropagation()}
        className="bg-white rounded-xl max-w-md w-full border border-red-100 overflow-hidden text-[#2a2424] shadow-xl"
      >
        <div className="p-6 text-center space-y-4">
          <h3 id="submit-modal-title" className="text-xl font-bold text-[#2a2424]">Finish &amp; Submit Test</h3>
          <p className="text-neutral-500 text-sm">
            Are you sure you want to submit? You will not be able to change your answers after this.
          </p>

          {unsentCount > 0 && (
            <div className="bg-amber-50 border border-amber-200 text-amber-900 rounded-lg p-3 text-xs text-left">
              <strong>Just a moment:</strong> {unsentCount} answer(s) are still being sent. We will finish sending them right before submitting.
            </div>
          )}

          <div className="grid grid-cols-3 gap-3 py-3 border-y border-red-100 text-center">
            <div className="bg-brand-50 p-3 rounded-lg border border-red-100">
              <span className="block text-2xl font-bold text-brand-700">{answered}</span>
              <span className="text-xs text-brand-700 font-medium uppercase">Answered</span>
            </div>
            <div className="bg-white p-3 rounded-lg border border-red-100">
              <span className="block text-2xl font-bold text-[#2a2424]">{unanswered}</span>
              <span className="text-xs text-neutral-500 font-medium uppercase">Unanswered</span>
            </div>
            <div className="bg-red-50/60 p-3 rounded-lg border border-red-100">
              <span className="block text-2xl font-bold text-[#2a2424]">{markedCount}</span>
              <span className="text-xs text-neutral-600 font-medium uppercase">Marked</span>
            </div>
          </div>
        </div>

        <div className="bg-[#fcfafa] px-6 py-4 flex items-center justify-end space-x-2.5 border-t border-red-100">
          <button
            onClick={onClose}
            disabled={submitting}
            className="btn-secondary btn-md"
          >
            Go Back
          </button>
          <button
            onClick={handleConfirm}
            disabled={submitting}
            className="btn-primary btn-md"
          >
            {submitting ? 'Submitting...' : 'Submit Test'}
          </button>
        </div>
      </div>
    </div>
  );
}
