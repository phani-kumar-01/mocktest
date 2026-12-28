import { useStudentExamStore } from './store.js';
import { hasSavedTypingAnswer } from './TypingPanel.js';

export default function QuestionPalette() {
  const { attemptId, questions, currentIndex, answers, spokenAnswers, marked, setCurrentIndex } = useStudentExamStore();

  return (
    <div className="bg-white border-l border-red-100 w-80 flex flex-col h-full text-[#2a2424]">
      <div className="p-4 border-b border-red-100">
        <h3 className="font-semibold text-[#2a2424] text-sm">Question Palette</h3>
        {/* Legend */}
        <div className="grid grid-cols-2 gap-2 mt-3 text-xs">
          <div className="flex items-center space-x-2">
            <span className="w-3.5 h-3.5 rounded bg-brand-600"></span>
            <span className="text-[#2a2424] font-medium">Answered</span>
          </div>
          <div className="flex items-center space-x-2">
            <span className="w-3.5 h-3.5 rounded bg-white border border-red-200"></span>
            <span className="text-neutral-500">Unanswered</span>
          </div>
          <div className="flex items-center space-x-2">
            <span className="w-3.5 h-3.5 rounded bg-brand-50 border border-dashed border-brand-500"></span>
            <span className="text-brand-700 font-medium">Flagged</span>
          </div>
          <div className="flex items-center space-x-2">
            <span className="w-3.5 h-3.5 rounded border border-red-200 bg-white ring-2 ring-brand-500"></span>
            <span className="text-[#2a2424] font-medium">Current</span>
          </div>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-4">
        <div className="grid grid-cols-5 gap-2">
          {questions.map((q, idx) => {
            const hasAnswer =
              q.type === 'speak'
                ? Boolean(spokenAnswers[q.qid])
                : q.type === 'typing'
                ? hasSavedTypingAnswer(attemptId, q.qid)
                : answers[q.qid] != null;
            const isMarked = marked.has(q.qid);
            const isCurrent = idx === currentIndex;

            let badgeStyle = 'bg-white text-[#2a2424] hover:bg-red-50 border border-red-200';
            if (isMarked) {
              badgeStyle = 'bg-brand-50 text-brand-700 font-semibold border border-dashed border-brand-500';
            } else if (hasAnswer) {
              badgeStyle = 'bg-brand-600 text-white font-semibold border border-brand-600';
            }

            return (
              <button
                key={q.qid}
                onClick={() => setCurrentIndex(idx)}
                className={`h-10 rounded-lg text-sm transition-all flex items-center justify-center font-mono ${badgeStyle} ${
                  isCurrent ? 'ring-2 ring-brand-500 ring-offset-2 font-bold' : ''
                }`}
              >
                {idx + 1}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
