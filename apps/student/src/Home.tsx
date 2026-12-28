import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from './lib/api.js';
import { StudentHomeResponse } from '@elite/shared';
import MicCheck from './MicCheck.js';

interface HomeProps {
  user: { name: string; rollNo?: string };
  onEnterExam: (attemptId: string, title?: string) => void;
  onLogout: () => void;
}

export default function StudentHome({ user, onEnterExam, onLogout }: HomeProps) {
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const [pendingStart, setPendingStart] = useState<{ examId: string; title?: string } | null>(null);
  const [micChecked, setMicChecked] = useState(false);

  // Poll /student/home every 10 seconds (~6 req/s for 60 students on Render free tier)
  const { data: homeState, isLoading } = useQuery<StudentHomeResponse>({
    queryKey: ['studentHome'],
    queryFn: () => api.get('/student/home'),
    refetchInterval: 10000
  });

  // Check Safe Exam Browser
  const { data: browserCheck } = useQuery({
    queryKey: ['browserCheck'],
    queryFn: () => api.get('/student/browser-check'),
    staleTime: 60000
  });

  const handleStartExam = async (examId: string, title?: string, bypassMicCheck = false) => {
    if (homeState?.exam?.hasSpeaking && !micChecked && !bypassMicCheck) {
      setPendingStart({ examId, title });
      return;
    }
    setStarting(true);
    setStartError(null);

    // Enter fullscreen synchronously inside the click gesture so the browser
    // allows it immediately without getting stuck on a second button prompt.
    try {
      const el = document.documentElement as any;
      const lockKeys = () => {
        const nav = navigator as any;
        if (nav.keyboard && typeof nav.keyboard.lock === 'function') {
          nav.keyboard.lock().catch(() => {});
        }
      };

      if (!document.fullscreenElement && !(document as any).webkitFullscreenElement) {
        if (el.requestFullscreen) {
          el.requestFullscreen().then(lockKeys).catch(() => {});
        } else if (el.webkitRequestFullscreen) {
          el.webkitRequestFullscreen();
          lockKeys();
        }
      } else {
        lockKeys();
      }
    } catch {
      // Ignore fullscreen/keyboard-lock errors on unsupported browsers
    }

    try {
      // Stagger exam start with a random 0-5s jitter to avoid thundering-herd CPU spikes on Render free tier
      const jitterMs = Math.floor(Math.random() * 5000);
      await new Promise(resolve => setTimeout(resolve, jitterMs));
      const res = await api.post(`/student/exams/${examId}/start`);
      onEnterExam(res.attemptId, title);
    } catch (err: any) {
      setStartError(err.message || 'Failed to start exam');
      if (document.fullscreenElement && document.exitFullscreen) {
        document.exitFullscreen().catch(() => {});
      }
    } finally {
      setStarting(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#fcfafa] flex flex-col text-[#2a2424]">
      {/* Top Navbar */}
      <header className="bg-white text-[#2a2424] border-b border-red-100 px-6 py-3.5 flex items-center justify-between">
        <div className="flex items-center space-x-3">
          <div className="w-8 h-8 rounded-lg bg-brand-50 text-brand-700 flex items-center justify-center font-bold text-sm border border-red-100">
            E
          </div>
          <span className="font-bold text-[#2a2424] text-base tracking-tight">Elite Mock Test</span>
        </div>

        <div className="flex items-center space-x-4">
          <div className="text-right">
            <p className="text-sm font-semibold text-[#2a2424] leading-tight">{user.name}</p>
            <p className="text-xs text-neutral-500 font-mono">{user.rollNo}</p>
          </div>
          <button
            onClick={onLogout}
            className="btn-secondary btn-sm"
          >
            Sign Out
          </button>
        </div>
      </header>

      {/* Main Content Area */}
      <main className="flex-1 flex items-center justify-center p-6">
        {pendingStart ? (
          <MicCheck
            onCancel={() => setPendingStart(null)}
            onReady={() => {
              const target = pendingStart;
              setMicChecked(true);
              setPendingStart(null);
              handleStartExam(target.examId, target.title, true);
            }}
          />
        ) : isLoading ? (
          <div className="text-neutral-500 font-medium text-sm">Checking exam server status...</div>
        ) : homeState?.state === 'live' && homeState.exam ? (
          <div className="bg-white max-w-lg w-full rounded-xl border border-red-100 p-8 text-center space-y-6 shadow-sm">
            <div className="inline-flex px-3 py-1 bg-brand-50 rounded-full border border-red-100 text-brand-700">
              <span className="text-xs font-semibold uppercase tracking-wider">● Exam is Live Now</span>
            </div>

            <div>
              <h2 className="text-2xl font-bold text-[#2a2424] tracking-tight">{homeState.exam.title}</h2>
              <p className="text-neutral-500 text-sm mt-1">Duration: {homeState.exam.durationMinutes} minutes</p>
            </div>

            {startError && (
              <div className="bg-red-50 text-red-800 text-sm p-3 rounded-lg border border-red-200 font-medium">
                {startError}
              </div>
            )}

            {/* Safe Browser Status & Notice */}
            <div className="bg-[#fcfafa] rounded-lg border border-red-100 p-4 text-left space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-[#2a2424] flex items-center">
                  <span className="w-2 h-2 rounded-full bg-emerald-600 mr-1.5"></span>
                  Safe Exam Browser Lockdown
                </span>
                {browserCheck?.isSeb ? (
                  <span className="text-[11px] font-medium text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-full border border-emerald-200">
                    SEB Client Verified
                  </span>
                ) : (
                  <span className="text-[11px] font-medium text-neutral-600 bg-white px-2 py-0.5 rounded-full border border-red-100">
                    In-Browser Safe Mode
                  </span>
                )}
              </div>
              <p className="text-xs text-neutral-500 leading-relaxed">
                This exam enforces full-screen lockdown, window focus tracking, anti-copy protection, and tab-switch audit logs. Exiting full-screen or switching windows will trigger a proctor warning.
              </p>
              <div className="pt-1">
                <a
                  href={`/api/student/exams/${homeState.exam.id}/seb-config`}
                  download
                  className="btn-soft btn-sm"
                >
                  Download SEB Config
                </a>
              </div>
            </div>

            {homeState.exam.canEnter ? (
              <button
                onClick={() => handleStartExam(homeState.exam!.id, homeState.exam!.title)}
                disabled={starting}
                className="btn-primary btn-lg w-full"
              >
                {starting ? 'Entering Exam...' : (homeState.attemptId ? 'Resume Exam' : "I'm Ready — Start Exam")}
              </button>
            ) : (
              <div className="bg-red-50 border border-red-200 text-red-800 p-4 rounded-lg text-sm">
                <p className="font-semibold">Entry Closed</p>
                <p className="text-xs mt-1">{homeState.exam.reason || 'Late join cutoff has passed.'}</p>
              </div>
            )}
          </div>
        ) : homeState?.state === 'submitted' ? (
          <div className="bg-white max-w-md w-full rounded-xl border border-red-100 p-8 text-center space-y-4">
            <div className="w-12 h-12 bg-brand-50 text-brand-700 border border-red-100 rounded-full flex items-center justify-center mx-auto text-xl font-bold">
              ✓
            </div>
            <h2 className="text-xl font-bold text-[#2a2424]">Exam Submitted</h2>
            <p className="text-neutral-500 text-sm">
              Your exam has been submitted successfully. Your score and topic report will be emailed once results are published.
            </p>
            <p className="text-xs text-neutral-400">Please wait for the next exam schedule.</p>
          </div>
        ) : (
          <div className="bg-white max-w-md w-full rounded-xl border border-red-100 p-8 text-center space-y-4">
            <div className="w-12 h-12 bg-brand-50 text-brand-700 border border-red-100 rounded-full flex items-center justify-center mx-auto text-xl font-bold">
              ⏳
            </div>
            <h2 className="text-xl font-bold text-[#2a2424]">No Exam Live Right Now</h2>
            <p className="text-neutral-500 text-sm">
              When the administrator starts an exam, the start button will appear automatically on this screen.
            </p>
            <div className="flex items-center justify-center space-x-2 text-xs text-neutral-500">
              <span className="w-2 h-2 bg-brand-500 rounded-full animate-pulse"></span>
              <span>Polling server every 5 seconds...</span>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
