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

  const handleStartExam = async (examId: string, title?: string, bypassMicCheck = false) => {
    if (homeState?.exam?.hasSpeaking && !micChecked && !bypassMicCheck) {
      setPendingStart({ examId, title });
      return;
    }
    setStarting(true);
    setStartError(null);

    try {
      // Stagger exam start with a random 0-5s jitter to avoid thundering-herd CPU spikes on Render free tier
      const jitterMs = Math.floor(Math.random() * 5000);
      await new Promise(resolve => setTimeout(resolve, jitterMs));
      const res = await api.post(`/student/exams/${examId}/start`);
      onEnterExam(res.attemptId, title);
    } catch (err: any) {
      setStartError(err.message || 'Could not start the test. Please try again.');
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
          <div className="text-neutral-500 font-medium text-sm">Checking for your test...</div>
        ) : homeState?.state === 'live' && homeState.exam ? (
          <div className="bg-white max-w-lg w-full rounded-xl border border-red-100 p-8 text-center space-y-6 shadow-sm">
            <div className="inline-flex px-3 py-1 bg-brand-50 rounded-full border border-red-100 text-brand-700">
              <span className="text-xs font-semibold uppercase tracking-wider">● Test is Open Now</span>
            </div>

            <div>
              <h2 className="text-2xl font-bold text-[#2a2424] tracking-tight">{homeState.exam.title}</h2>
              <p className="text-neutral-500 text-sm mt-1">Time allowed: {homeState.exam.durationMinutes} minutes</p>
            </div>

            {startError && (
              <div className="bg-red-50 text-red-800 text-sm p-3 rounded-lg border border-red-200 font-medium">
                {startError}
              </div>
            )}

            {homeState.exam.canEnter ? (
              <button
                onClick={() => handleStartExam(homeState.exam!.id, homeState.exam!.title)}
                disabled={starting}
                className="btn-primary btn-lg w-full"
              >
                {starting ? 'Opening Test...' : (homeState.attemptId ? 'Continue Test' : "I'm Ready — Start Test")}
              </button>
            ) : (
              <div className="bg-red-50 border border-red-200 text-red-800 p-4 rounded-lg text-sm">
                <p className="font-semibold">Entry Closed</p>
                <p className="text-xs mt-1">{homeState.exam.reason || 'The time to join this test has passed.'}</p>
              </div>
            )}
          </div>
        ) : homeState?.state === 'submitted' ? (
          <div className="bg-white max-w-md w-full rounded-xl border border-red-100 p-8 text-center space-y-4">
            <div className="w-12 h-12 bg-brand-50 text-brand-700 border border-red-100 rounded-full flex items-center justify-center mx-auto text-xl font-bold">
              ✓
            </div>
            <h2 className="text-xl font-bold text-[#2a2424]">Test Submitted</h2>
            <p className="text-neutral-500 text-sm">
              Great job! Your answers are turned in. Your score and report will be emailed to you once your teacher shares the results.
            </p>
            <p className="text-xs text-neutral-600">You can close this page or wait for the next test.</p>
          </div>
        ) : (
          <div className="bg-white max-w-md w-full rounded-xl border border-red-100 p-8 text-center space-y-4">
            <div className="w-12 h-12 bg-brand-50 text-brand-700 border border-red-100 rounded-full flex items-center justify-center mx-auto text-xl font-bold">
              ⏳
            </div>
            <h2 className="text-xl font-bold text-[#2a2424]">No Test Right Now</h2>
            <p className="text-neutral-500 text-sm">
              As soon as your teacher starts the test, a Start button will show up here automatically.
            </p>
            <div className="flex items-center justify-center space-x-2 text-xs text-neutral-500">
              <span className="w-2 h-2 bg-brand-500 rounded-full animate-pulse"></span>
              <span>Waiting for your teacher to start...</span>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
