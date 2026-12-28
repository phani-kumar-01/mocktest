import { useState, useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { api } from '../lib/api.js';

export default function DashboardView() {
  const navigate = useNavigate();

  const { data: exams = [] } = useQuery({
    queryKey: ['adminDashboardExams'],
    queryFn: () => api.get('/admin/exams')
  });

  const { data: scorerHealth } = useQuery({
    queryKey: ['adminDashboardScorerHealth'],
    queryFn: () => api.get('/admin/scorer/health'),
    refetchInterval: 30000
  });

  const [selectedExamId, setSelectedExamId] = useState<string>('');

  useEffect(() => {
    if (exams.length > 0 && !selectedExamId) {
      const live = exams.find((e: any) => e.status === 'live');
      setSelectedExamId(live ? live.id : exams[0].id);
    }
  }, [exams, selectedExamId]);

  const selectedExam = exams.find((e: any) => e.id === selectedExamId);

  const { data: resultsData } = useQuery({
    queryKey: ['adminDashboardExamResults', selectedExamId],
    queryFn: () => api.get(`/admin/exams/${selectedExamId}/results`),
    enabled: !!selectedExamId
  });

  const { data: monitorData } = useQuery({
    queryKey: ['adminDashboardExamMonitor', selectedExamId],
    queryFn: () => api.get(`/admin/exams/${selectedExamId}/monitor`),
    enabled: !!selectedExamId,
    refetchInterval: selectedExam?.status === 'live' ? 5000 : false
  });

  const summary = resultsData?.summary;
  const counts = monitorData?.counts;

  return (
    <div className="space-y-8 text-[#2a2424]">
      {/* Header + Exam Selector */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-red-100 pb-4">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-2xl font-bold text-[#2a2424] tracking-tight">Exam Overview</h1>
            {scorerHealth && (
              <span
                className={`px-2.5 py-0.5 rounded-full text-[11px] font-semibold border ${
                  scorerHealth.reachable || scorerHealth.status === 'ok'
                    ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                    : 'bg-amber-50 text-amber-800 border-amber-200'
                }`}
              >
                Scorer: {scorerHealth.reachable || scorerHealth.status === 'ok' ? 'Online' : 'Standby'}
              </span>
            )}
          </div>
          <p className="text-neutral-500 text-sm mt-1">All analytics and live metrics scoped per exam</p>
        </div>

        {exams.length > 0 && (
          <div className="flex items-center space-x-3">
            <label className="text-xs font-medium text-neutral-600">Select Exam</label>
            <select
              value={selectedExamId}
              onChange={e => setSelectedExamId(e.target.value)}
              className="px-3.5 py-2 border border-red-200 rounded-lg text-sm bg-white font-medium text-[#2a2424] min-w-[240px] focus:outline-none focus:ring-2 focus:ring-red-100 focus:border-brand-500"
            >
              {exams.map((e: any) => (
                <option key={e.id} value={e.id}>
                  [{e.status.toUpperCase()}] {e.title}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>

      {/* Selected Exam Banner */}
      {selectedExam ? (
        <>
          <div className={`rounded-xl border p-6 flex flex-col md:flex-row md:items-center justify-between gap-4 ${
            selectedExam.status === 'live'
              ? 'bg-brand-600 text-white border-brand-700 shadow-sm'
              : 'bg-white text-[#2a2424] border-red-100'
          }`}>
            <div className="space-y-1">
              <div className="flex items-center space-x-2">
                {selectedExam.status === 'live' && <span className="w-2 h-2 bg-white rounded-full animate-pulse"></span>}
                <span className={`text-xs font-semibold uppercase tracking-wider ${
                  selectedExam.status === 'live' ? 'text-red-100' : 'text-brand-700'
                }`}>
                  {selectedExam.status.toUpperCase()} EXAM
                  {selectedExam.subject ? ` • ${selectedExam.subject}` : ''}
                </span>
              </div>
              <h2 className="text-2xl font-bold">{selectedExam.title}</h2>
              <p className={`text-xs ${selectedExam.status === 'live' ? 'text-red-100' : 'text-neutral-500'}`}>
                {selectedExam.questionCount || 0} MCQs uploaded
                {selectedExam.sourceFilename ? ` (${selectedExam.sourceFilename})` : ''}
                {' • '}Duration: {selectedExam.durationMinutes} mins
                {' • '}Policy: {selectedExam.joinPolicy}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <button
                onClick={() => navigate(`/admin/monitor?examId=${selectedExam.id}`)}
                className={
                  selectedExam.status === 'live'
                    ? 'btn btn-md bg-white/15 hover:bg-white/25 text-white border border-white/30'
                    : 'btn-secondary btn-md'
                }
              >
                Open Proctoring
              </button>
              <button
                onClick={() => navigate(`/admin/speaking?examId=${selectedExam.id}`)}
                className={
                  selectedExam.status === 'live'
                    ? 'btn btn-md bg-white/15 hover:bg-white/25 text-white border border-white/30'
                    : 'btn-secondary btn-md'
                }
              >
                Speaking Review
              </button>
              <button
                onClick={() => navigate(`/admin/mail?examId=${selectedExam.id}`)}
                className={
                  selectedExam.status === 'live'
                    ? 'btn btn-md bg-white/15 hover:bg-white/25 text-white border border-white/30'
                    : 'btn-secondary btn-md'
                }
              >
                Mail
              </button>
              <button
                onClick={() => navigate(`/admin/results?examId=${selectedExam.id}`)}
                className={
                  selectedExam.status === 'live'
                    ? 'btn btn-md bg-white hover:bg-red-50 text-brand-700 border border-white shadow-sm'
                    : 'btn-primary btn-md'
                }
              >
                View Results
              </button>
            </div>
          </div>

          {/* Per-Exam Metric Strip (borderless oversized numerals + hairline dividers) */}
          <div className="grid grid-cols-2 sm:grid-cols-4 border-y border-neutral-200 divide-y sm:divide-y-0 sm:divide-x divide-neutral-200">
            <div className="py-6 sm:pr-6 space-y-1.5">
              <span className="text-[11px] font-medium uppercase text-neutral-500 tracking-[0.14em]">MCQ Questions</span>
              <p className="text-4xl font-semibold tracking-tight tabular-nums text-black">{selectedExam.questionCount || 0}</p>
              <span className="block text-xs text-neutral-500">
                {selectedExam.questionsPerStudent > 0 ? `${selectedExam.questionsPerStudent} per student` : 'All shown to students'}
              </span>
            </div>

            <div className="py-6 sm:px-6 space-y-1.5">
              <span className="text-[11px] font-medium uppercase text-neutral-500 tracking-[0.14em]">Participation</span>
              <p className="text-4xl font-semibold tracking-tight tabular-nums text-black">
                {counts ? `${counts.inProgress + counts.submitted}` : '—'}
                {counts ? <span className="text-xl font-normal text-neutral-400"> / {counts.eligible}</span> : null}
              </p>
              <span className="block text-xs text-neutral-500">
                {counts ? `${counts.inProgress} live · ${counts.submitted} submitted` : 'Loading...'}
              </span>
            </div>

            <div className="py-6 sm:px-6 space-y-1.5">
              <span className="text-[11px] font-medium uppercase text-neutral-500 tracking-[0.14em]">Pass Rate</span>
              <p className="text-4xl font-semibold tracking-tight tabular-nums text-black">
                {summary && summary.totalAttempts > 0 ? `${summary.passRate}%` : '—'}
              </p>
              <span className="block text-xs text-neutral-500">
                {summary && summary.totalAttempts > 0 ? `${summary.passedCount} passed of ${summary.totalAttempts}` : 'No results yet'}
              </span>
            </div>

            <div className="py-6 sm:pl-6 space-y-1.5">
              <span className="text-[11px] font-medium uppercase text-neutral-500 tracking-[0.14em]">Average Score</span>
              <p className="text-4xl font-semibold tracking-tight tabular-nums text-black">
                {summary && summary.totalAttempts > 0 ? summary.avgTotal : '—'}
              </p>
              <span className="block text-xs text-neutral-500">
                {summary && summary.totalAttempts > 0
                  ? `High ${summary.highestTotal} · Low ${summary.lowestTotal}`
                  : 'No results yet'}
              </span>
            </div>
          </div>
        </>
      ) : (
        <div className="bg-white rounded-xl border border-red-100 p-8 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h3 className="font-semibold text-[#2a2424] text-lg">No Exams Created Yet</h3>
            <p className="text-xs text-neutral-500 mt-0.5">Create an exam and upload its MCQ Excel sheet to see live monitoring and analytics.</p>
          </div>
          <button
            onClick={() => navigate('/admin/exams')}
            className="btn-primary btn-md"
          >
            New Exam
          </button>
        </div>
      )}

      {/* Exams Table */}
      <div className="bg-white rounded-xl border border-red-100 p-6 space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="font-semibold text-[#2a2424] text-base">Exams</h3>
          <button
            onClick={() => navigate('/admin/exams')}
            className="btn-ghost btn-sm text-brand-700"
          >
            Manage All Exams
          </button>
        </div>
        {exams.length === 0 ? (
          <p className="text-sm text-neutral-500">No exams yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm text-[#2a2424]">
              <thead className="bg-red-50/50 text-xs text-neutral-600 font-semibold border-b border-red-100">
                <tr>
                  <th className="py-2.5 px-3">Exam</th>
                  <th className="py-2.5 px-3">Status</th>
                  <th className="py-2.5 px-3">MCQs</th>
                  <th className="py-2.5 px-3">Duration</th>
                  <th className="py-2.5 px-3">Join Policy</th>
                  <th className="py-2.5 px-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-red-50 border-b border-red-100">
                {exams.map((e: any) => (
                  <tr
                    key={e.id}
                    onClick={() => setSelectedExamId(e.id)}
                    className={`cursor-pointer transition-colors ${
                      e.id === selectedExamId ? 'bg-red-50/60' : 'hover:bg-red-50/30'
                    }`}
                  >
                    <td className="py-3 px-3 font-semibold text-[#2a2424]">{e.title}</td>
                    <td className="py-3 px-3">
                      <span className={`text-[11px] font-semibold uppercase px-2 py-0.5 rounded-full border ${
                        e.status === 'live'
                          ? 'bg-brand-600 text-white border-brand-600'
                          : 'bg-brand-50 text-brand-700 border-red-100'
                      }`}>
                        {e.status}
                      </span>
                    </td>
                    <td className="py-3 px-3 font-mono text-xs">{e.questionCount || 0}</td>
                    <td className="py-3 px-3 text-neutral-600">{e.durationMinutes}m</td>
                    <td className="py-3 px-3 font-mono text-xs text-neutral-600">{e.joinPolicy}</td>
                    <td className="py-3 px-3 text-right" onClick={ev => ev.stopPropagation()}>
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          onClick={() => navigate(`/admin/monitor?examId=${e.id}`)}
                          className="btn-secondary btn-sm"
                        >
                          Proctor
                        </button>
                        <button
                          onClick={() => navigate(`/admin/results?examId=${e.id}`)}
                          className="btn-soft btn-sm"
                        >
                          Results
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
