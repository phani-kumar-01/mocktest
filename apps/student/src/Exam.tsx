import { useEffect, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { useStudentExamStore } from './store.js';
import QuestionPalette from './Palette.js';
import SubmitModal from './SubmitModal.js';
import SpeakingPanel from './SpeakingPanel.js';
import TypingPanel from './TypingPanel.js';
import { shouldOpenExplainPanel } from './lib/speech.js';
import { formatSecondsToTime } from './lib/time.js';

interface ExamProps {
  examTitle: string;
  onFinished: () => void;
}

export default function StudentExam({ examTitle, onFinished }: ExamProps) {
  const {
    attemptId,
    questions,
    currentIndex,
    answers,
    marked,
    remainingSeconds,
    saveStatus,
    status,
    nextQuestion,
    prevQuestion,
    toggleMarked,
    selectOption,
    tickTimer,
    flushQueue,
    submitExam,
    logTabEvent,
    warningMessage,
    dismissWarning
  } = useStudentExamStore();

  const [showSubmitModal, setShowSubmitModal] = useState(false);
  const [showMobilePalette, setShowMobilePalette] = useState(false);

  // 1-second interval for authoritative countdown timer
  useEffect(() => {
    const timer = setInterval(() => tickTimer(), 1000);
    return () => clearInterval(timer);
  }, [tickTimer]);

  // Flush batched answers + log tab switch if student hides/leaves the tab
  useEffect(() => {
    const handleVisibility = () => {
      if (document.hidden && useStudentExamStore.getState().status === 'in_progress') {
        flushQueue();
        logTabEvent();
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);
    return () => document.removeEventListener('visibilitychange', handleVisibility);
  }, [flushQueue, logTabEvent]);

  // Lightweight navigation shortcuts (never block typing or fire behind modals)
  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (showSubmitModal || showMobilePalette) return;
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        (e.target instanceof HTMLElement && e.target.isContentEditable)
      ) return;
      if (e.key === 'ArrowRight') nextQuestion();
      else if (e.key === 'ArrowLeft') prevQuestion();
      else if (['1', '2', '3', '4'].includes(e.key)) {
        const currentQ = questions[currentIndex];
        if (currentQ && currentQ.type !== 'speak' && currentQ.type !== 'typing') {
          const chosenKey = currentQ.options[parseInt(e.key, 10) - 1]?.key;
          if (chosenKey) selectOption(currentQ.qid, chosenKey);
        }
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [currentIndex, questions, nextQuestion, prevQuestion, selectOption, showSubmitModal, showMobilePalette]);

  // Warn on close/refresh while exam is in progress & flush queued answers
  useEffect(() => {
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (status === 'in_progress') {
        flushQueue();
        e.preventDefault();
        e.returnValue = 'Are you sure you want to leave? Your saved answers are safe.';
      }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [status, flushQueue]);

  useEffect(() => {
    if (status === 'submitted' || status === 'auto_submitted') {
      onFinished();
    }
  }, [status, onFinished]);

  const currentQ = questions[currentIndex];
  if (!currentQ) {
    return <div className="p-8 text-center text-neutral-500 font-bold">Loading questions...</div>;
  }

  const isLastQuestion = currentIndex === questions.length - 1;
  const isFirstQuestion = currentIndex === 0;
  const currentChosen = answers[currentQ.qid];
  const isCurrentMarked = marked.has(currentQ.qid);
  const isLowTime = remainingSeconds < 300;

  return (
    <div className="h-screen flex flex-col bg-neutral-100 overflow-hidden text-ink">
      {/* Top Navbar */}
      <header className="bg-white border-b border-red-100 px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-2 z-10">
        <div className="flex items-center space-x-2.5 min-w-0">
          <span className="font-bold text-[#2a2424] text-sm sm:text-base truncate max-w-[180px] sm:max-w-md">{examTitle}</span>
          <span className="text-xs bg-brand-50 text-brand-700 px-2.5 py-1 rounded-full font-semibold border border-red-100 shrink-0">
            Q {currentIndex + 1} / {questions.length}
          </span>
          <button
            type="button"
            onClick={() => setShowMobilePalette(true)}
            className="md:hidden btn-secondary btn-sm"
            aria-label="Open question list"
          >
            Questions
          </button>
        </div>

        <div className="flex items-center space-x-3 sm:space-x-5">
          <div className="flex items-center space-x-2 text-xs">
            {saveStatus === 'saved' && (
              <span className="text-emerald-700 font-semibold flex items-center">
                <span className="w-2 h-2 bg-emerald-500 rounded-full mr-1.5"></span>
                Saved
              </span>
            )}
            {saveStatus === 'saving' && (
              <span className="text-neutral-500 font-semibold flex items-center">
                <span className="w-2 h-2 bg-amber-400 rounded-full mr-1.5"></span>
                Saving...
              </span>
            )}
            {saveStatus === 'offline' && (
              <span className="text-amber-700 font-semibold flex items-center">
                <span className="w-2 h-2 bg-amber-500 rounded-full mr-1.5"></span>
                No internet (saved on device)
              </span>
            )}
          </div>

          <div
            className={`px-3.5 py-1.5 rounded-lg font-mono font-semibold text-sm flex items-center space-x-2 border transition-colors ${
              isLowTime
                ? 'bg-red-600 text-white border-red-600'
                : 'bg-brand-50 text-brand-700 border-red-100'
            }`}
          >
            <span className="text-xs font-medium">Time Left</span>
            <span>{formatSecondsToTime(remainingSeconds)}</span>
          </div>

          <button onClick={() => setShowSubmitModal(true)} className="btn-primary btn-md">
            Finish Test
          </button>
        </div>
      </header>

      {/* Tab-leave reminder banner (P0 fix: was stored in state but never rendered) */}
      {warningMessage && (
        <div
          role="alert"
          className="bg-amber-50 border-b border-amber-200 text-amber-900 px-4 sm:px-6 py-2.5 flex items-center justify-between gap-3 text-xs sm:text-sm font-medium z-20"
        >
          <span>{warningMessage}</span>
          <button
            type="button"
            onClick={dismissWarning}
            className="btn-secondary btn-sm shrink-0"
          >
            Got it
          </button>
        </div>
      )}

      {/* Main Body */}
      <div className="flex-1 flex overflow-hidden">
        <div className="flex-1 flex flex-col overflow-hidden">
          <div className="flex-1 overflow-y-auto p-6 grid grid-cols-1 lg:grid-cols-2 gap-6 bg-[#fcfafa]">
            {/* Left: Question Text & Code */}
            <div className="bg-white rounded-xl border border-red-100 p-6 flex flex-col">
              <div className="flex items-center justify-between mb-4 pb-2 border-b border-red-50">
                <div className="flex items-center space-x-2">
                  <span className="font-bold text-[#2a2424] text-sm">Question {currentIndex + 1}</span>
                  {currentQ.type && currentQ.type !== 'mcq' && (
                    <span className="bg-brand-50 text-brand-700 border border-red-100 text-xs font-semibold px-2 py-0.5 rounded-full uppercase">
                      {currentQ.type}
                    </span>
                  )}
                  {currentQ.concept && (
                    <span className="text-xs bg-neutral-100 text-neutral-700 border border-neutral-200 font-medium px-2 py-0.5 rounded-full truncate max-w-xs">
                      {currentQ.concept}
                    </span>
                  )}
                </div>
                {isCurrentMarked && (
                  <span className="text-xs font-semibold text-brand-700 bg-brand-50 border border-brand-300 px-2.5 py-0.5 rounded-full">
                    Marked
                  </span>
                )}
              </div>

              {currentQ.paragraph && (
                <div className="mb-4 p-4 rounded-lg bg-[#fcfafa] border border-red-100 text-sm leading-relaxed text-[#2a2424]">
                  <div className="text-xs font-bold uppercase tracking-wider text-neutral-500 mb-1">
                    Passage
                  </div>
                  <div className="prose max-w-none text-sm leading-normal">
                    <ReactMarkdown remarkPlugins={[remarkGfm]}>{currentQ.paragraph}</ReactMarkdown>
                  </div>
                </div>
              )}

              <div className="prose max-w-none text-[#2a2424] text-base leading-relaxed">
                <ReactMarkdown remarkPlugins={[remarkGfm]}>{currentQ.bodyMd}</ReactMarkdown>
              </div>

              {currentQ.codeSnippet && currentQ.type !== 'typing' && (
                <div className="mt-4 rounded-lg border border-red-100 bg-[#fcfafa] text-[#2a2424] p-4 font-mono text-sm leading-relaxed whitespace-pre overflow-x-auto">
                  <code>{currentQ.codeSnippet}</code>
                </div>
              )}
            </div>

            {/* Right: Options / Speaking / Typing */}
            <div className="flex flex-col space-y-3">
              {currentQ.type === 'typing' && attemptId ? (
                <TypingPanel
                  attemptId={attemptId}
                  qid={currentQ.qid}
                  referenceText={currentQ.codeSnippet || currentQ.bodyMd}
                />
              ) : currentQ.type !== 'speak' ? (
                <>
                  <div className="text-xs font-bold uppercase tracking-wide text-neutral-500 mb-1">Select one option</div>

                  {currentQ.options.map((opt, idx) => {
                    const label = ['A', 'B', 'C', 'D'][idx];
                    const isSelected = currentChosen === opt.key;

                    return (
                      <button
                        key={opt.key}
                        type="button"
                        onClick={() => selectOption(currentQ.qid, opt.key)}
                        className={`w-full text-left p-4 rounded-xl border transition-all flex items-start space-x-4 ${
                          isSelected
                            ? 'border-brand-600 bg-brand-50/70 font-medium shadow-sm'
                            : 'border-red-100 bg-white hover:border-red-300 hover:bg-red-50/40'
                        }`}
                      >
                        <div
                          className={`w-8 h-8 rounded-full flex items-center justify-center font-semibold text-sm shrink-0 transition-colors border ${
                            isSelected ? 'bg-brand-600 text-white border-brand-600' : 'bg-white text-[#2a2424] border-red-200'
                          }`}
                        >
                          {label}
                        </div>
                        <div className="text-[#2a2424] text-base pt-1 leading-relaxed">
                          {opt.text}
                        </div>
                      </button>
                    );
                  })}

                  {currentChosen && (
                    <button
                      type="button"
                      onClick={() => selectOption(currentQ.qid, null)}
                      className="btn-ghost btn-sm self-start mt-1"
                    >
                      Clear Answer
                    </button>
                  )}
                </>
              ) : null}

              {shouldOpenExplainPanel(currentQ.type, currentQ.explainOn, currentChosen) && (
                <SpeakingPanel
                  qid={currentQ.qid}
                  prepSeconds={currentQ.prepSeconds ?? 30}
                  speakSeconds={currentQ.speakSeconds ?? 120}
                />
              )}
            </div>
          </div>

          <footer className="bg-white border-t border-red-100 px-6 py-3 flex items-center justify-between z-10">
            <button
              onClick={() => toggleMarked(currentQ.qid)}
              className={isCurrentMarked ? 'btn-soft btn-md border-brand-500 font-semibold' : 'btn-secondary btn-md'}
            >
                {isCurrentMarked ? 'Unmark' : 'Mark to Check Later'}
            </button>

            <div className="flex items-center space-x-2.5">
              <button onClick={prevQuestion} disabled={isFirstQuestion} className="btn-secondary btn-md">
                Previous
              </button>
              {isLastQuestion ? (
                <button onClick={() => setShowSubmitModal(true)} className="btn-primary btn-md">
                  Review &amp; Submit
                </button>
              ) : (
                <button onClick={nextQuestion} className="btn-primary btn-md">
                  Next Question
                </button>
              )}
            </div>
          </footer>
        </div>

        <div className="hidden md:flex">
          <QuestionPalette />
        </div>
      </div>

      {/* Mobile Question Palette Drawer */}
      {showMobilePalette && (
        <div
          className="fixed inset-0 z-50 md:hidden bg-neutral-900/45 flex justify-end"
          onClick={() => setShowMobilePalette(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Question list"
            className="relative bg-white h-full max-w-[90vw] shadow-xl flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-4 py-3 border-b border-red-100">
              <span className="text-sm font-semibold text-[#2a2424]">Jump to Question</span>
              <button
                type="button"
                onClick={() => setShowMobilePalette(false)}
                aria-label="Close question list"
                className="btn-ghost btn-sm text-base px-2.5"
              >
                ✕
              </button>
            </div>
            <div className="flex-1 overflow-y-auto" onClick={() => setShowMobilePalette(false)}>
              <QuestionPalette />
            </div>
          </div>
        </div>
      )}

      <SubmitModal
        isOpen={showSubmitModal}
        onClose={() => setShowSubmitModal(false)}
        onConfirm={async () => {
          setShowSubmitModal(false);
          await submitExam();
        }}
      />
    </div>
  );
}
