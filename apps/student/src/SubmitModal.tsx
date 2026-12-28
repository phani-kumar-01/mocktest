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
    <div className="fixed inset-0 z-50 bg-neutral-900/45 backdrop-blur-[2px] flex items-center justify-center p-4">
      <div className="bg-white rounded-xl max-w-md w-full border border-red-100 overflow-hidden text-[#2a2424] shadow-xl">
        <div className="p-6 text-center space-y-4">
          <h3 className="text-xl font-bold text-[#2a2424]">Submit Exam</h3>
          <p className="text-neutral-500 text-sm">
            Are you sure you want to finish and submit your exam? You cannot modify answers after submission.
          </p>

          {unsentCount > 0 && (
            <div className="bg-amber-50 border border-amber-200 text-amber-900 rounded-lg p-3 text-xs text-left">
              <strong>Warning:</strong> You have {unsentCount} unsent answer(s) still waiting to upload. Submitting now will retry uploading them first.
            </div>
          )}

          <div className="grid grid-cols-3 gap-3 py-3 border-y border-red-100 text-center">
            <div className="bg-brand-50 p-3 rounded-lg border border-red-100">
              <span className="block text-2xl font-bold text-brand-700">{answered}</span>
              <span className="text-[11px] text-brand-700 font-medium uppercase">Answered</span>
            </div>
            <div className="bg-white p-3 rounded-lg border border-red-100">
              <span className="block text-2xl font-bold text-[#2a2424]">{unanswered}</span>
              <span className="text-[11px] text-neutral-500 font-medium uppercase">Unanswered</span>
            </div>
            <div className="bg-red-50/60 p-3 rounded-lg border border-red-100">
              <span className="block text-2xl font-bold text-[#2a2424]">{markedCount}</span>
              <span className="text-[11px] text-neutral-600 font-medium uppercase">Flagged</span>
            </div>
          </div>
        </div>

        <div className="bg-[#fcfafa] px-6 py-4 flex items-center justify-end space-x-2.5 border-t border-red-100">
          <button
            onClick={onClose}
            disabled={submitting}
            className="btn-secondary btn-md"
          >
            Continue Exam
          </button>
          <button
            onClick={handleConfirm}
            disabled={submitting}
            className="btn-primary btn-md"
          >
            {submitting ? 'Submitting...' : 'Confirm & Submit'}
          </button>
        </div>
      </div>
    </div>
  );
}
