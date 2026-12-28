import { useState, useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { api } from '../lib/api.js';
import { MonitorResponse, MonitorStudentRow } from '@elite/shared';
import { useFeedback } from '../components/Feedback.js';

export default function MonitorView() {
  const { notify, confirm } = useFeedback();
  const [searchParams, setSearchParams] = useSearchParams();
  const examIdParam = searchParams.get('examId') || '';
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [selectedAttemptId, setSelectedAttemptId] = useState<string | null>(null);
  const [showRestartModal, setShowRestartModal] = useState(false);
  const [restartMode, setRestartMode] = useState<'separate' | 'merge'>('separate');
  const [restartTitle, setRestartTitle] = useState('');
  const [isRestarting, setIsRestarting] = useState(false);
  const [showExtendModal, setShowExtendModal] = useState(false);
  const [extendMinutes, setExtendMinutes] = useState(10);

  // Fetch all exams for dropdown
  const { data: exams = [], refetch: refetchExams } = useQuery({
    queryKey: ['adminExamsListForMonitor'],
    queryFn: () => api.get('/admin/exams')
  });

  useEffect(() => {
    if (exams.length > 0 && !examIdParam) {
      const live = exams.find((e: any) => e.status === 'live');
      setSearchParams({ examId: live ? live.id : exams[0].id }, { replace: true });
    }
  }, [exams, examIdParam, setSearchParams]);

  const selectedExamId = examIdParam || (exams[0]?.id || '');
  const currentExam = exams.find((e: any) => e.id === selectedExamId);

  // Poll monitor endpoint every 3 seconds
  const { data: monitorData, refetch } = useQuery<MonitorResponse>({
    queryKey: ['adminLiveMonitor', selectedExamId],
    queryFn: () => api.get(`/admin/exams/${selectedExamId}/monitor`),
    enabled: !!selectedExamId,
    refetchInterval: 3000,
    refetchIntervalInBackground: false
  });

  // Query for student attempt inspection
  const { data: inspectData, isLoading: isInspectLoading } = useQuery({
    queryKey: ['adminAttemptInspect', selectedAttemptId],
    queryFn: () => api.get(`/admin/attempts/${selectedAttemptId}/inspect`),
    enabled: !!selectedAttemptId
  });

  const handleRestartExam = async () => {
    if (!selectedExamId) return;
    setIsRestarting(true);
    try {
      const res = await api.post(`/admin/exams/${selectedExamId}/restart`, {
        mode: restartMode,
        title: restartTitle.trim() || undefined
      });
      setShowRestartModal(false);
      refetchExams();
      if (res.id) {
        setSearchParams({ examId: res.id });
      }
    } catch (err: any) {
      notify(err.message || 'Could not restart test', 'error');
    } finally {
      setIsRestarting(false);
    }
  };

  const handleForceSubmit = async (attemptId: string, rollNo: string) => {
    const ok = await confirm(`Submit the test right now for student ${rollNo}?`, { title: 'Submit for student', confirmLabel: 'Force Submit', danger: true });
    if (!ok) return;
    try {
      await api.post(`/admin/attempts/${attemptId}/force-submit`);
      refetch();
      notify(`Submitted test for ${rollNo}.`, 'success');
    } catch (err: any) {
      notify(err.message || 'Could not submit test', 'error');
    }
  };

  const handleExtendExam = async () => {
    if (!selectedExamId) return;
    try {
      await api.post(`/admin/exams/${selectedExamId}/extend`, { minutes: extendMinutes });
      setShowExtendModal(false);
      refetch();
      refetchExams();
      notify(`Added ${extendMinutes} minutes.`, 'success');
    } catch (err: any) {
      notify(err.message || 'Could not extend time', 'error');
    }
  };

  const handleStopExam = async () => {
    if (!selectedExamId) return;
    const ok = await confirm('End this live test now? Active students will have their answers turned in automatically.', { title: 'End test', confirmLabel: 'End Test', danger: true });
    if (!ok) return;
    try {
      await api.post(`/admin/exams/${selectedExamId}/stop`);
      refetch();
      refetchExams();
      notify('Test ended.', 'info');
    } catch (err: any) {
      notify(err.message || 'Could not end test', 'error');
    }
  };

  const handleResetAttempt = async (attemptId: string, rollNo: string) => {
    const ok = await confirm(`Reset test for ${rollNo}? This clears their answers so they can start over. Only use this if something went wrong on their device.`, { title: 'Reset student test', confirmLabel: 'Reset', danger: true });
    if (!ok) return;
    try {
      await api.post(`/admin/attempts/${attemptId}/reset`);
      refetch();
      notify(`Reset test for ${rollNo}.`, 'success');
    } catch (err: any) {
      notify(err.message || 'Could not reset test', 'error');
    }
  };

  const statusRank = (status: string) => {
    if (status === 'in_progress') return 0;
    if (status === 'submitted' || status === 'auto_submitted') return 1;
    return 2; // not_joined
  };

  const filteredStudents = (monitorData?.students || [])
    .filter((s: MonitorStudentRow) => {
      if (statusFilter && s.status !== statusFilter) return false;
      if (search) {
        const q = search.toLowerCase();
        return s.rollNo.toLowerCase().includes(q) || s.name.toLowerCase().includes(q);
      }
      return true;
    })
    .sort((a: MonitorStudentRow, b: MonitorStudentRow) => {
      const rankDiff = statusRank(a.status) - statusRank(b.status);
      if (rankDiff !== 0) return rankDiff;

      if (a.status !== 'not_joined') {
        const aTime = a.lastSavedAt ? new Date(a.lastSavedAt).getTime() : 0;
        const bTime = b.lastSavedAt ? new Date(b.lastSavedAt).getTime() : 0;
        if (bTime !== aTime) return bTime - aTime;
        if (b.answeredCount !== a.answeredCount) return b.answeredCount - a.answeredCount;
      }

      return a.rollNo.localeCompare(b.rollNo);
    });

  return (
    <div className="space-y-6 text-[#2a2424]">
      {/* Top Bar with Exam Selector */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-red-100 pb-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#2a2424]">Live Watch</h1>
          <p className="text-neutral-600 text-sm">See who is taking the test, their progress, and quick controls</p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <label className="text-xs font-medium text-neutral-600">Select Exam</label>
          <select
            value={selectedExamId}
            onChange={(e) => setSearchParams({ examId: e.target.value })}
            className="px-3.5 py-2 border border-red-200 rounded-lg text-sm bg-white font-medium text-[#2a2424] focus:outline-none focus:ring-2 focus:ring-red-100 focus:border-brand-500"
          >
            {exams.map((e: any) => (
              <option key={e.id} value={e.id}>
                [{e.status.toUpperCase()}] {e.title} {e.instanceNumber > 1 ? `(Run ${e.instanceNumber})` : ''}
              </option>
            ))}
          </select>

          <button
            onClick={() => refetch()}
            className="btn-secondary btn-md"
          >
            Refresh
          </button>

          {currentExam?.status === 'live' && (
            <>
              <button
                onClick={() => setShowExtendModal(true)}
                className="btn-secondary btn-md"
              >
                Extend Time
              </button>
              <button
                onClick={handleStopExam}
                className="btn-danger-solid btn-md"
              >
                End Exam
              </button>
            </>
          )}

          <button
            onClick={() => {
              setShowRestartModal(true);
              setRestartMode('separate');
              setRestartTitle('');
            }}
            className="btn-soft btn-md"
          >
            New Run
          </button>
        </div>
      </div>

      {/* Live Counter Cards */}
      {monitorData && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
          <div className="bg-white p-5 rounded border border-red-100">
            <span className="text-xs font-bold uppercase tracking-wider text-neutral-500">Total Eligible</span>
            <p className="text-2xl font-black text-ink mt-1">{monitorData.counts.eligible}</p>
          </div>
          <div className="bg-white p-5 rounded border border-red-100">
            <span className="text-xs font-bold uppercase tracking-wider text-neutral-500">Not Yet Joined</span>
            <p className="text-2xl font-black text-ink mt-1">{monitorData.counts.notJoined}</p>
          </div>
          <div className="bg-white p-5 rounded border border-red-100">
            <span className="text-xs font-bold uppercase tracking-wider text-neutral-500">In Progress</span>
            <p className="text-2xl font-black text-ink mt-1">{monitorData.counts.inProgress}</p>
          </div>
          <div className="bg-white p-5 rounded border border-red-100">
            <span className="text-xs font-bold uppercase tracking-wider text-neutral-500">Submitted</span>
            <p className="text-2xl font-black text-ink mt-1">{monitorData.counts.submitted}</p>
          </div>
        </div>
      )}

      {/* Filter and Table */}
      <div className="bg-white rounded border border-red-100 space-y-4 p-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <input
            type="text"
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder="Search student roll number or name..."
            className="w-full max-w-sm px-3.5 py-1.5 border border-red-100 rounded text-sm text-ink focus:outline-none focus:ring-1 focus:ring-brand-300"
          />

          <div className="flex items-center space-x-3">
            <select
              value={statusFilter}
              onChange={e => setStatusFilter(e.target.value)}
              className="px-3 py-1.5 border border-red-100 rounded text-xs bg-white text-ink font-semibold"
            >
              <option value="">All Statuses</option>
              <option value="in_progress">In Progress</option>
              <option value="submitted">Submitted</option>
              <option value="auto_submitted">Auto Submitted</option>
              <option value="not_joined">Not Joined</option>
            </select>
            <span className="text-xs text-neutral-600 font-bold uppercase flex items-center">
              <span className="w-2 h-2 rounded-full bg-brand-600 mr-1.5"></span>
              Updates automatically
            </span>
          </div>
        </div>

        {/* Monitor Table */}
        <div className="overflow-x-auto rounded border border-red-100">
          <table className="w-full text-left text-sm text-ink">
            <thead className="bg-neutral-100 text-xs text-ink font-bold border-b border-red-100 uppercase">
              <tr>
                <th className="py-3 px-4">Roll Number</th>
                <th className="py-3 px-4">Student Name</th>
                <th className="py-3 px-4">Status</th>
                <th className="py-3 px-4">Answer Progress</th>
                <th className="py-3 px-4">Live Score</th>
                <th className="py-3 px-4 text-center">Screen Lock</th>
                <th className="py-3 px-4 text-center">Left Window</th>
                <th className="py-3 px-4">Deadline</th>
                <th className="py-3 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y border-b border-red-100">
              {filteredStudents.length === 0 ? (
                <tr><td colSpan={9} className="py-8 text-center text-neutral-500">No students matching criteria.</td></tr>
              ) : (
                filteredStudents.map((s: MonitorStudentRow) => {
                  const pct = s.totalQuestions > 0 ? Math.round((s.answeredCount / s.totalQuestions) * 100) : 0;
                  const isInProgress = s.status === 'in_progress';
                  const isSubmitted = s.status === 'submitted' || s.status === 'auto_submitted';

                  let statusBadge = 'bg-neutral-100 text-neutral-600 border border-neutral-300';
                  if (isInProgress) statusBadge = 'bg-brand-600 text-white border border-red-100 font-bold';
                  if (isSubmitted) statusBadge = 'bg-neutral-100 text-ink border border-red-100 font-bold';

                  const securityCount = s.securityViolations || 0;

                  return (
                    <tr key={s.studentId} className="hover:bg-neutral-50">
                      <td className="py-3 px-4 font-mono font-bold text-ink">{s.rollNo}</td>
                      <td className="py-3 px-4 font-medium text-ink">{s.name}</td>
                      <td className="py-3 px-4">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className={`text-xs px-2.5 py-0.5 rounded uppercase font-bold ${statusBadge}`}>
                            {s.status.replace('_', ' ')}
                          </span>
                          {s.status === 'auto_submitted' && securityCount > 3 && (
                            <span className="text-xs px-2 py-0.5 rounded uppercase font-bold bg-red-600 text-white">
                              FLAGGED
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="py-3 px-4">
                        <div className="w-36 space-y-1">
                          <div className="flex justify-between text-xs text-neutral-600 font-semibold">
                            <span>{s.answeredCount} / {s.totalQuestions}</span>
                            <span>{pct}%</span>
                          </div>
                          <div className="w-full bg-neutral-200 rounded-full h-1.5 overflow-hidden">
                            <div className="bg-brand-600 h-1.5 rounded-full" style={{ width: `${pct}%` }}></div>
                          </div>
                        </div>
                      </td>
                      <td className="py-3 px-4">
                        {s.status === 'not_joined' ? (
                          <span className="text-xs text-neutral-600">—</span>
                        ) : (
                          <div className="space-y-0.5">
                            <div className="text-xs font-black text-ink">
                              {s.liveScore ?? 0} / {s.liveMaxMarks ?? s.totalQuestions} <span className="font-semibold text-neutral-600">({s.livePct ?? 0}%)</span>
                            </div>
                            <div className="text-xs font-mono text-neutral-600">
                              <span className="text-emerald-700 font-bold">✓{s.liveCorrect ?? 0}</span>{' '}
                              <span className="text-red-700 font-bold">✗{s.liveWrong ?? 0}</span>
                            </div>
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-4 text-center">
                        {s.status === 'not_joined' ? (
                          <span className="text-xs text-neutral-600">—</span>
                        ) : securityCount > 0 ? (
                          <span className="text-xs font-bold text-red-700 bg-red-50 border border-red-300 px-2 py-0.5 rounded inline-flex items-center space-x-1">
                            <span>⚠️ {securityCount} violations</span>
                          </span>
                        ) : (
                          <span className="text-xs font-bold text-emerald-700 bg-emerald-50 border border-emerald-300 px-2 py-0.5 rounded inline-flex items-center space-x-1">
                            <span>🛡️ Locked</span>
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-4 text-center">
                        {s.tabSwitches > 0 ? (
                          <span className="text-xs font-bold text-ink bg-neutral-100 px-2 py-0.5 rounded border border-red-100">
                            {s.tabSwitches} switches
                          </span>
                        ) : (
                          <span className="text-xs text-neutral-600">0</span>
                        )}
                      </td>
                      <td className="py-3 px-4 text-xs font-mono text-neutral-600">
                        {s.deadlineAt ? new Date(s.deadlineAt).toLocaleTimeString() : '—'}
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          {s.attemptId && (
                            <button
                              onClick={() => setSelectedAttemptId(s.attemptId!)}
                              className="btn-primary btn-sm"
                            >
                              Inspect
                            </button>
                          )}
                          {isInProgress && s.attemptId && (
                            <button
                              onClick={() => handleForceSubmit(s.attemptId!, s.rollNo)}
                              className="btn-danger btn-sm"
                            >
                              Force Submit
                            </button>
                          )}
                          {s.attemptId && (
                            <button
                              onClick={() => handleResetAttempt(s.attemptId!, s.rollNo)}
                              className="btn-secondary btn-sm"
                            >
                              Reset
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Student Attempt Live Inspection Drawer */}
      {selectedAttemptId && (
        <div className="fixed inset-0 bg-neutral-900/45 backdrop-blur-[2px] z-50 flex justify-end">
          <div className="bg-white max-w-2xl w-full h-full border-l-2 border-red-100 p-6 overflow-y-auto space-y-6 text-ink">
            <div className="flex items-center justify-between pb-4 border-b border-red-100">
              <div>
                <h3 className="text-xl font-black text-ink uppercase tracking-tight">
                  {inspectData?.student?.name || 'Student Attempt Inspection'}
                </h3>
                <p className="text-xs font-mono text-neutral-600">
                  Roll No: {inspectData?.student?.rollNo} | Status: <span className="font-bold uppercase text-ink">{inspectData?.attempt?.status}</span>
                </p>
              </div>
              <button
                aria-label="Close details"
                onClick={() => setSelectedAttemptId(null)}
                className="btn-ghost btn-sm text-lg px-2.5"
              >
                ✕
              </button>
            </div>

            {isInspectLoading ? (
              <div className="p-8 text-center text-neutral-500 font-bold">Loading student attempt details...</div>
            ) : inspectData ? (
              <>
                {/* Stats Summary */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 bg-neutral-50 p-4 rounded border border-red-100 text-center">
                  <div>
                    <span className="text-xs font-bold uppercase text-neutral-500">Progress</span>
                    <p className="text-lg font-black text-ink mt-0.5">
                      {inspectData.stats.answeredCount} / {inspectData.stats.totalQuestions}
                    </p>
                  </div>
                  <div>
                    <span className="text-xs font-bold uppercase text-neutral-500">Correct Est.</span>
                    <p className="text-lg font-black text-ink mt-0.5">{inspectData.stats.correctCount}</p>
                  </div>
                  <div>
                    <span className="text-xs font-bold uppercase text-neutral-500">Safe Browser</span>
                    <p className="text-xs font-bold text-emerald-700 mt-1">
                      {inspectData.attempt.isSafeBrowser ? '🛡️ Active' : 'Standard'}
                    </p>
                  </div>
                  <div>
                    <span className="text-xs font-bold uppercase text-neutral-500">Violations</span>
                    <p className="text-lg font-black text-red-600 mt-0.5">
                      {inspectData.attempt.securityViolations || 0}
                    </p>
                  </div>
                </div>

                {/* Emergency Controls */}
                <div className="flex items-center justify-between p-3 bg-neutral-100 rounded border border-red-100">
                  <span className="text-xs font-bold uppercase text-ink">Emergency Actions:</span>
                  <div className="flex items-center gap-2">
                    {inspectData.attempt.status === 'in_progress' && (
                      <button
                        onClick={async () => {
                          await handleForceSubmit(inspectData.attempt.id, inspectData.student.rollNo);
                          setSelectedAttemptId(null);
                        }}
                        className="btn-danger-solid btn-sm"
                      >
                        Force Submit
                      </button>
                    )}
                    <button
                      onClick={async () => {
                        await handleResetAttempt(inspectData.attempt.id, inspectData.student.rollNo);
                        setSelectedAttemptId(null);
                      }}
                      className="btn-secondary btn-sm"
                    >
                      Reset Attempt
                    </button>
                  </div>
                </div>

                {/* Question-by-Question Live View */}
                <div className="space-y-4">
                  <h4 className="font-bold text-sm uppercase text-ink border-b border-red-100 pb-2">
                    Questions Assigned & Answers Given ({inspectData.questions?.length})
                  </h4>

                  <div className="space-y-3">
                    {inspectData.questions?.map((q: any) => {
                      const isAnswered = q.studentAnswer !== null;

                      return (
                        <div key={q.questionId} className="p-4 bg-white rounded border border-red-100 space-y-2">
                          <div className="flex items-center justify-between text-xs">
                            <span className="font-bold uppercase text-ink">
                              Q{q.index}. {q.topic} {q.subtopic ? `(${q.subtopic})` : ''}
                            </span>
                            <span
                              className={`px-2 py-0.5 rounded text-xs font-bold uppercase border border-red-100 ${
                                !isAnswered
                                  ? 'bg-neutral-100 text-neutral-600'
                                  : q.isCorrect
                                  ? 'bg-brand-600 text-white'
                                  : 'bg-neutral-200 text-ink'
                              }`}
                            >
                              {!isAnswered ? 'Unanswered' : q.isCorrect ? '✓ Correct' : '✕ Wrong'}
                            </span>
                          </div>

                          <p className="text-xs text-ink leading-relaxed font-medium">{q.bodyMd}</p>

                          {q.codeSnippet && (
                            <pre className="p-2 bg-neutral-50 rounded border border-neutral-300 font-mono text-xs overflow-x-auto text-ink">
                              {q.codeSnippet}
                            </pre>
                          )}

                          <div className="grid grid-cols-2 gap-2 pt-1 text-xs">
                            {q.options?.map((opt: any) => {
                              const isSelected = q.studentAnswer === opt.key;
                              const isCorrectOpt = q.correctAnswer?.toLowerCase() === opt.key?.toLowerCase();

                              let optClass = 'border-neutral-200 bg-white text-neutral-700';
                              if (isSelected && isCorrectOpt) {
                                optClass = 'border-red-100 bg-neutral-900 text-white font-bold';
                              } else if (isSelected && !isCorrectOpt) {
                                optClass = 'border-red-100 bg-neutral-200 text-ink font-semibold';
                              } else if (isCorrectOpt) {
                                optClass = 'border-red-100 bg-neutral-100 text-ink font-bold';
                              }

                              return (
                                <div key={opt.key} className={`p-2 rounded border text-xs ${optClass}`}>
                                  <span className="font-bold mr-1.5 uppercase">[{opt.key}]</span>
                                  <span>{opt.text}</span>
                                  {isSelected && <span className="ml-1 text-xs font-black uppercase">(Chosen)</span>}
                                  {isCorrectOpt && <span className="ml-1 text-xs font-black uppercase">✓</span>}
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </>
            ) : null}
          </div>
        </div>
      )}

      {/* Extend Time Modal */}
      {showExtendModal && (
        <div className="fixed inset-0 bg-neutral-900/45 backdrop-blur-[2px] z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl max-w-sm w-full p-6 space-y-4 border border-red-100 shadow-xl">
            <h3 className="text-lg font-bold text-ink uppercase">Extend Active Exam Time</h3>
            <p className="text-xs text-neutral-600">
              Adds minutes immediately to all active students' deadlines.
            </p>
            <div className="flex space-x-2">
              {[5, 10, 15, 30].map(m => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setExtendMinutes(m)}
                  className={`flex-1 py-2 text-sm font-semibold rounded-lg border transition-colors ${
                    extendMinutes === m
                      ? 'bg-brand-600 text-white border-brand-600'
                      : 'bg-white text-[#2a2424] border-red-200 hover:bg-red-50'
                  }`}
                >
                  +{m}m
                </button>
              ))}
            </div>
            <div className="flex justify-end space-x-2 pt-2">
              <button type="button" onClick={() => setShowExtendModal(false)} className="btn-secondary btn-sm">Cancel</button>
              <button type="button" onClick={handleExtendExam} className="btn-primary btn-sm">Extend Time</button>
            </div>
          </div>
        </div>
      )}

      {/* Restart Modal */}
      {showRestartModal && currentExam && (
        <div className="fixed inset-0 bg-neutral-900/45 backdrop-blur-[2px] z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded max-w-lg w-full p-6 space-y-5 border-2 border-red-100">
            <div className="border-b border-red-100 pb-3">
              <h3 className="text-lg font-bold text-ink uppercase">Restart Exam: {currentExam.title}</h3>
                <p className="text-xs text-neutral-600 mt-1">
                Choose whether to start a separate session or add new students to this same test.
              </p>
            </div>

            <div className="space-y-3">
              <label
                onClick={() => setRestartMode('separate')}
                className={`block p-4 rounded border-2 cursor-pointer transition-all ${
                  restartMode === 'separate' ? 'border-red-100 bg-neutral-100' : 'border-neutral-300 hover:border-red-100'
                }`}
              >
                <div className="flex items-start space-x-3">
                  <input
                    type="radio"
                    name="restartMode"
                    checked={restartMode === 'separate'}
                    onChange={() => setRestartMode('separate')}
                    className="mt-1"
                  />
                  <div>
                    <p className="font-bold text-sm text-ink uppercase">Option 1: Start a Fresh Session</p>
                    <p className="text-xs text-neutral-600 mt-1">
                      <strong>Keeps results separate:</strong> Creates a new session (Run {(currentExam.instanceNumber || 1) + 1}). Past students&apos; results stay untouched.
                    </p>
                  </div>
                </div>
              </label>

              <label
                onClick={() => setRestartMode('merge')}
                className={`block p-4 rounded border-2 cursor-pointer transition-all ${
                  restartMode === 'merge' ? 'border-red-100 bg-neutral-100' : 'border-neutral-300 hover:border-red-100'
                }`}
              >
                <div className="flex items-start space-x-3">
                  <input
                    type="radio"
                    name="restartMode"
                    checked={restartMode === 'merge'}
                    onChange={() => setRestartMode('merge')}
                    className="mt-1"
                  />
                  <div>
                    <p className="font-bold text-sm text-ink uppercase">Option 2: Add to This Test</p>
                    <p className="text-xs text-neutral-600 mt-1">
                      <strong>Same result list:</strong> Keeps finished answers and lets more students take this test in the same result list.
                    </p>
                  </div>
                </div>
              </label>
            </div>

            {restartMode === 'separate' && (
              <div>
                <label className="block text-xs font-bold uppercase text-ink mb-1">
                  New Instance Title (Optional):
                </label>
                <input
                  type="text"
                  value={restartTitle}
                  onChange={e => setRestartTitle(e.target.value)}
                  placeholder={`${currentExam.title.replace(/\s*\(Run\s+\d+\)$/i, '')} (Run ${(currentExam.instanceNumber || 1) + 1})`}
                  className="w-full px-3 py-2 border border-red-100 rounded text-sm text-ink"
                />
              </div>
            )}

            <div className="flex justify-end space-x-2 pt-3 border-t border-red-100">
              <button
                type="button"
                onClick={() => setShowRestartModal(false)}
                className="btn-secondary btn-md"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleRestartExam}
                disabled={isRestarting}
                className="btn-primary btn-md"
              >
                {isRestarting ? 'Creating Run...' : 'Confirm Restart'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
