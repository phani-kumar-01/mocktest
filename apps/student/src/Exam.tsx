import { useEffect, useRef, useState } from 'react';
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
    securityViolations,
    requireSafeBrowser,
    warningMessage,
    cheatAutoSubmitted,
    nextQuestion,
    prevQuestion,
    toggleMarked,
    selectOption,
    tickTimer,
    submitExam,
    logTabEvent,
    logSecurityEvent,
    dismissWarning
  } = useStudentExamStore();

  const [showSubmitModal, setShowSubmitModal] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(true);
  const [showCheatSubmittedNotice, setShowCheatSubmittedNotice] = useState(false);

  // Guard against false-positive violations triggered by our own fullscreen transitions
  const ignoreViolationsUntilRef = useRef<number>(Date.now() + 1500);

  const shouldIgnoreViolation = () => {
    const storeStatus = useStudentExamStore.getState().status;
    if (storeStatus !== 'in_progress') return true;
    return Date.now() < ignoreViolationsUntilRef.current;
  };

  // Fullscreen & Keyboard Lock helper
  const lockKeyboard = async () => {
    try {
      const nav = navigator as any;
      if (nav.keyboard && typeof nav.keyboard.lock === 'function') {
        await nav.keyboard.lock();
      }
    } catch {
      // Ignore on browsers without Keyboard Lock API support
    }
  };

  const enterFullscreen = async () => {
    ignoreViolationsUntilRef.current = Date.now() + 1500;
    try {
      const el = document.documentElement as any;
      if (!document.fullscreenElement && !el.webkitFullscreenElement) {
        if (el.requestFullscreen) {
          await el.requestFullscreen();
        } else if (el.webkitRequestFullscreen) {
          await el.webkitRequestFullscreen();
        }
      }
      await lockKeyboard();
      setIsFullscreen(true);
    } catch (err) {
      console.warn('Fullscreen request failed:', err);
      setIsFullscreen(true);
    }
  };

  // Safe Browser Fullscreen Lockdown Guard
  useEffect(() => {
    if (!requireSafeBrowser) return;

    const isFs = Boolean(document.fullscreenElement || (document as any).webkitFullscreenElement);
    if (isFs) {
      setIsFullscreen(true);
      lockKeyboard();
    } else {
      // Attempt automatic fullscreen once on mount (works if user gesture is still active)
      ignoreViolationsUntilRef.current = Date.now() + 1500;
      const el = document.documentElement as any;
      if (el.requestFullscreen) {
        el.requestFullscreen()
          .then(() => {
            setIsFullscreen(true);
            lockKeyboard();
          })
          .catch(() => {
            setIsFullscreen(false);
          });
      } else {
        setIsFullscreen(false);
      }
    }

    const handleFullscreenChange = () => {
      const activeFs = Boolean(document.fullscreenElement || (document as any).webkitFullscreenElement);
      setIsFullscreen(activeFs);
      if (activeFs) {
        lockKeyboard();
      } else if (!shouldIgnoreViolation()) {
        logSecurityEvent('fullscreen_exit', 'Exited fullscreen mode');
      }
    };

    document.addEventListener('fullscreenchange', handleFullscreenChange);
    document.addEventListener('webkitfullscreenchange', handleFullscreenChange);

    return () => {
      document.removeEventListener('fullscreenchange', handleFullscreenChange);
      document.removeEventListener('webkitfullscreenchange', handleFullscreenChange);
      const nav = navigator as any;
      if (nav.keyboard && typeof nav.keyboard.unlock === 'function') {
        nav.keyboard.unlock();
      }
    };
  }, [requireSafeBrowser, logSecurityEvent]);

  // Window Focus / Blur Guard (with short delay so momentary browser UI focus blips never count)
  useEffect(() => {
    if (!requireSafeBrowser) return;
    let blurTimer: ReturnType<typeof setTimeout> | null = null;

    const handleBlur = () => {
      if (blurTimer) clearTimeout(blurTimer);
      blurTimer = setTimeout(() => {
        if (!document.hasFocus() && !shouldIgnoreViolation()) {
          logSecurityEvent('window_blur', 'Window lost focus / switched app');
        }
      }, 250);
    };

    const handleFocus = () => {
      if (blurTimer) {
        clearTimeout(blurTimer);
        blurTimer = null;
      }
    };

    window.addEventListener('blur', handleBlur);
    window.addEventListener('focus', handleFocus);
    return () => {
      if (blurTimer) clearTimeout(blurTimer);
      window.removeEventListener('blur', handleBlur);
      window.removeEventListener('focus', handleFocus);
    };
  }, [requireSafeBrowser, logSecurityEvent]);

  // Clipboard & Context Menu Anti-Cheat Blockers
  useEffect(() => {
    if (!requireSafeBrowser) return;

    const handleContextMenu = (e: MouseEvent) => {
      e.preventDefault();
      logSecurityEvent('clipboard_attempt', 'Right-click context menu blocked');
    };

    const handleCopy = (e: ClipboardEvent) => {
      e.preventDefault();
      logSecurityEvent('clipboard_attempt', 'Copy attempt blocked');
    };

    const handleCut = (e: ClipboardEvent) => {
      e.preventDefault();
      logSecurityEvent('clipboard_attempt', 'Cut attempt blocked');
    };

    const handlePaste = (e: ClipboardEvent) => {
      e.preventDefault();
      logSecurityEvent('clipboard_attempt', 'Paste attempt blocked');
    };

    document.addEventListener('contextmenu', handleContextMenu);
    document.addEventListener('copy', handleCopy);
    document.addEventListener('cut', handleCut);
    document.addEventListener('paste', handlePaste);

    return () => {
      document.removeEventListener('contextmenu', handleContextMenu);
      document.removeEventListener('copy', handleCopy);
      document.removeEventListener('cut', handleCut);
      document.removeEventListener('paste', handlePaste);
    };
  }, [requireSafeBrowser, logSecurityEvent]);

  // 1-second interval for countdown timer
  useEffect(() => {
    const timer = setInterval(() => {
      tickTimer();
    }, 1000);
    return () => clearInterval(timer);
  }, [tickTimer]);

  // Tab switch listener
  useEffect(() => {
    const handleVisibility = () => {
      if (document.hidden && !shouldIgnoreViolation()) {
        logTabEvent();
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);
    return () => document.removeEventListener('visibilitychange', handleVisibility);
  }, [logTabEvent]);

  // Full Keyboard Lockdown (blocks all keys including Windows/Meta, PrintScreen, Esc, Alt, Ctrl, Function keys)
  useEffect(() => {
    const suspiciousKeys = new Set([
      'Meta', 'OS', 'PrintScreen', 'Escape', 'ContextMenu', 'Alt', 'Control',
      'F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9', 'F10', 'F11', 'F12'
    ]);

    const handleBlockKey = (e: KeyboardEvent) => {
      if (requireSafeBrowser) {
        e.preventDefault();
        e.stopPropagation();

        if (e.type === 'keydown' && !e.repeat) {
          if (e.key === 'PrintScreen') {
            navigator.clipboard?.writeText?.('').catch(() => {});
          }
          if (!shouldIgnoreViolation() && (suspiciousKeys.has(e.key) || e.metaKey || e.ctrlKey || e.altKey)) {
            logSecurityEvent('shortcut_blocked', `Key blocked: ${e.key}`);
          }
        }
        return false;
      }

      if (e.type !== 'keydown') return;
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;

      if (e.key === 'ArrowRight') {
        nextQuestion();
      } else if (e.key === 'ArrowLeft') {
        prevQuestion();
      } else if (['1', '2', '3', '4'].includes(e.key)) {
        const currentQ = questions[currentIndex];
        if (currentQ) {
          const optIdx = parseInt(e.key, 10) - 1;
          const chosenKey = currentQ.options[optIdx]?.key;
          if (chosenKey) {
            selectOption(currentQ.qid, chosenKey);
          }
        }
      }
    };

    window.addEventListener('keydown', handleBlockKey, true);
    window.addEventListener('keyup', handleBlockKey, true);
    window.addEventListener('keypress', handleBlockKey, true);
    return () => {
      window.removeEventListener('keydown', handleBlockKey, true);
      window.removeEventListener('keyup', handleBlockKey, true);
      window.removeEventListener('keypress', handleBlockKey, true);
    };
  }, [currentIndex, questions, nextQuestion, prevQuestion, selectOption, requireSafeBrowser, logSecurityEvent]);

  // Exit only by submit: warn on page close / refresh while exam is in progress
  useEffect(() => {
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (status === 'in_progress') {
        e.preventDefault();
        e.returnValue = 'You can only exit the exam by submitting it.';
      }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [status]);

  // Redirect on submitted (exit fullscreen cleanly first without triggering a violation)
  useEffect(() => {
    if (status === 'submitted' || status === 'auto_submitted') {
      ignoreViolationsUntilRef.current = Date.now() + 10000;
      if (document.fullscreenElement && document.exitFullscreen) {
        document.exitFullscreen().catch(() => {});
      }
      if (cheatAutoSubmitted) {
        setShowCheatSubmittedNotice(true);
        return;
      }
      onFinished();
    }
  }, [status, cheatAutoSubmitted, onFinished]);

  const currentQ = questions[currentIndex];
  if (!currentQ) {
    return <div className="p-8 text-center text-neutral-500 font-bold">Loading questions...</div>;
  }

  const isLastQuestion = currentIndex === questions.length - 1;
  const isFirstQuestion = currentIndex === 0;
  const currentChosen = answers[currentQ.qid];
  const isCurrentMarked = marked.has(currentQ.qid);
  const isLowTime = remainingSeconds < 300; // < 5 minutes

  return (
    <div className="h-screen flex flex-col bg-neutral-100 overflow-hidden select-none text-black">
      {/* Cheat Auto-Submit Notice (replaces native browser alert) */}
      {showCheatSubmittedNotice && (
        <div className="fixed inset-0 z-[60] bg-neutral-950/85 backdrop-blur-md flex items-center justify-center p-6 text-center">
          <div className="bg-white max-w-md w-full rounded-xl border border-red-200 p-8 space-y-5 shadow-2xl">
            <div className="w-14 h-14 bg-red-50 text-red-700 border border-red-200 rounded-full flex items-center justify-center mx-auto text-2xl font-bold">
              !
            </div>
            <div>
              <h2 className="text-xl font-bold text-[#2a2424] tracking-tight">Exam Auto-Submitted</h2>
              <p className="text-sm text-neutral-600 mt-2 leading-relaxed">
                Your exam was automatically submitted and flagged for cheating after exceeding 3 security warnings.
              </p>
            </div>
            <button
              onClick={() => {
                setShowCheatSubmittedNotice(false);
                onFinished();
              }}
              className="btn-primary btn-lg w-full"
            >
              Return to Home
            </button>
          </div>
        </div>
      )}

      {/* Safe Browser Warning / Fullscreen Blocker Overlay */}
      {requireSafeBrowser && (!isFullscreen || warningMessage) && (
        <div className="fixed inset-0 z-50 bg-neutral-950/85 backdrop-blur-md flex items-center justify-center p-6 text-center">
          <div className="bg-white max-w-md w-full rounded-xl border border-red-200 p-8 space-y-5 shadow-2xl">
            <div className="w-14 h-14 bg-red-50 text-brand-700 border border-red-200 rounded-full flex items-center justify-center mx-auto text-2xl font-bold">
              !
            </div>
            <div>
              <h2 className="text-xl font-bold text-[#2a2424] tracking-tight">
                {securityViolations > 3 ? 'Flagged for Cheating — Auto-Submitting' : `Security Warning ${Math.min(securityViolations, 3)} of 3`}
              </h2>
              <p className="text-sm text-neutral-600 mt-2 leading-relaxed">
                {warningMessage || 'You exited full-screen mode or switched away from the exam.'}{' '}
                {securityViolations <= 3
                  ? `You have ${Math.max(0, 3 - securityViolations)} warning(s) remaining. On the next violation after 3 warnings, your exam will be auto-submitted and marked as cheat.`
                  : 'Your exam is now being submitted automatically.'}
              </p>
            </div>
            <div className="bg-[#fcfafa] p-3 rounded-lg text-xs text-[#2a2424] font-semibold border border-red-100 flex items-center justify-between">
              <span>Violations Recorded</span>
              <span className="text-brand-700 text-sm font-bold">{securityViolations} / 3 max warnings</span>
            </div>
            {securityViolations <= 3 && (
              <button
                onClick={async () => {
                  dismissWarning();
                  await enterFullscreen();
                }}
                className="btn-primary btn-lg w-full"
              >
                I Understand — Return to Exam
              </button>
            )}
          </div>
        </div>
      )}

      {/* Top Navbar */}
      <header className="bg-white border-b-2 border-black px-6 py-3 flex items-center justify-between z-10">
        <div className="flex items-center space-x-3">
          <span className="font-bold text-black text-lg truncate max-w-md uppercase">{examTitle}</span>
          <span className="text-xs bg-neutral-100 text-black px-2.5 py-1 rounded font-bold border border-black uppercase">
            Question {currentIndex + 1} of {questions.length}
          </span>
          {requireSafeBrowser && (
            <span className="text-xs bg-emerald-50 text-emerald-800 px-2.5 py-1 rounded font-bold border border-emerald-600 flex items-center space-x-1 uppercase">
              <span className="w-2 h-2 rounded-full bg-emerald-600"></span>
              <span>Safe Browser Active</span>
              {securityViolations > 0 && (
                <span className="ml-1 bg-red-600 text-white px-1.5 py-0.2 rounded text-[10px]">
                  {securityViolations}
                </span>
              )}
            </span>
          )}
        </div>

        {/* Center / Right: Timer & Save Indicator */}
        <div className="flex items-center space-x-6">
          <div className="flex items-center space-x-2 text-xs">
            {saveStatus === 'saved' && (
              <span className="text-black font-bold flex items-center">
                <span className="w-2 h-2 bg-black rounded-full mr-1.5"></span>
                Saved ✓
              </span>
            )}
            {saveStatus === 'saving' && (
              <span className="text-neutral-500 font-bold flex items-center">
                <span className="w-2 h-2 bg-neutral-400 rounded-full mr-1.5"></span>
                Saving...
              </span>
            )}
            {saveStatus === 'offline' && (
              <span className="text-neutral-700 font-bold flex items-center">
                <span className="w-2 h-2 bg-neutral-600 rounded-full mr-1.5"></span>
                Offline (will retry)
              </span>
            )}
          </div>

          {/* Countdown timer */}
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

          <button
            onClick={() => setShowSubmitModal(true)}
            className="btn-primary btn-md"
          >
            Submit Exam
          </button>
        </div>
      </header>

      {/* Main Body: Question Left, Options Right, Palette Far Right */}
      <div className="flex-1 flex overflow-hidden">
        {/* Left / Center Area */}
        <div className="flex-1 flex flex-col overflow-hidden">
          {/* Scrollable Question and Options Area */}
          <div className="flex-1 overflow-y-auto p-6 grid grid-cols-1 lg:grid-cols-2 gap-6 bg-white">
            {/* Question Text & Code Snippet */}
            <div className="bg-white rounded border-2 border-black p-6 flex flex-col">
              <div className="flex items-center justify-between mb-4 pb-2 border-b border-black">
                <div className="flex items-center space-x-2">
                  <span className="font-bold text-black text-sm uppercase">Question {currentIndex + 1}</span>
                  {currentQ.groupId && (
                    <span className="bg-black text-white text-[11px] font-mono font-bold px-2 py-0.5 rounded uppercase">
                      Group {currentQ.groupId}
                    </span>
                  )}
                  {currentQ.concept && (
                    <span className="text-[11px] bg-neutral-100 text-neutral-800 border border-neutral-300 font-semibold px-2 py-0.5 rounded truncate max-w-xs">
                      {currentQ.concept}
                    </span>
                  )}
                </div>
                {isCurrentMarked && (
                  <span className="text-xs font-bold text-black bg-neutral-200 border border-black px-2.5 py-0.5 rounded uppercase">
                    Marked for Review
                  </span>
                )}
              </div>

              {currentQ.paragraph && (
                <div className="mb-4 p-4 rounded bg-neutral-50 border border-neutral-300 text-sm leading-relaxed text-neutral-800">
                  <div className="text-[10px] font-black uppercase tracking-wider text-neutral-500 mb-1">
                    Scenario / Common Context:
                  </div>
                  <div className="prose max-w-none text-sm text-neutral-900 leading-normal">
                    <ReactMarkdown remarkPlugins={[remarkGfm]}>{currentQ.paragraph}</ReactMarkdown>
                  </div>
                </div>
              )}

              <div className="prose max-w-none text-black text-base leading-relaxed">
                <ReactMarkdown remarkPlugins={[remarkGfm]}>{currentQ.bodyMd}</ReactMarkdown>
              </div>

              {currentQ.codeSnippet && (
                <div className="mt-4 rounded border-2 border-black bg-neutral-50 text-black p-4 font-mono text-sm leading-relaxed whitespace-pre overflow-x-auto">
                  <code>{currentQ.codeSnippet}</code>
                </div>
              )}
            </div>

            {/* Options, Speaking, or Typing Response */}
            <div className="flex flex-col space-y-3">
              {currentQ.type === 'typing' && attemptId ? (
                <TypingPanel
                  attemptId={attemptId}
                  qid={currentQ.qid}
                  referenceText={currentQ.codeSnippet || currentQ.bodyMd}
                />
              ) : currentQ.type !== 'speak' && (
                <>
                  <div className="text-sm font-bold uppercase text-black mb-1">Select one option:</div>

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
              )}

              {shouldOpenExplainPanel(currentQ.type, currentQ.explainOn, currentChosen) && (
                <SpeakingPanel
                  qid={currentQ.qid}
                  prepSeconds={currentQ.prepSeconds ?? 30}
                  speakSeconds={currentQ.speakSeconds ?? 120}
                />
              )}
            </div>
          </div>

          {/* Bottom Action Bar */}
          <footer className="bg-white border-t border-red-100 px-6 py-3 flex items-center justify-between z-10">
            <div className="flex items-center space-x-3">
              <button
                onClick={() => toggleMarked(currentQ.qid)}
                className={isCurrentMarked ? 'btn-soft btn-md border-brand-500 font-semibold' : 'btn-secondary btn-md'}
              >
                {isCurrentMarked ? 'Remove Flag' : 'Flag for Review'}
              </button>
            </div>

            <div className="flex items-center space-x-2.5">
              <button
                onClick={prevQuestion}
                disabled={isFirstQuestion}
                className="btn-secondary btn-md"
              >
                Previous
              </button>

              {isLastQuestion ? (
                <button
                  onClick={() => setShowSubmitModal(true)}
                  className="btn-primary btn-md"
                >
                  Review & Submit
                </button>
              ) : (
                <button
                  onClick={nextQuestion}
                  className="btn-primary btn-md"
                >
                  Save & Next
                </button>
              )}
            </div>
          </footer>
        </div>

        {/* Right Palette */}
        <QuestionPalette />
      </div>

      {/* Confirmation Modal */}
      <SubmitModal
        isOpen={showSubmitModal}
        onClose={() => setShowSubmitModal(false)}
        onConfirm={async () => {
          await submitExam();
          setShowSubmitModal(false);
          onFinished();
        }}
      />
    </div>
  );
}
