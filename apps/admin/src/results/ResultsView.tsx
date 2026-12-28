import { useState, useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useSearchParams, Link } from 'react-router-dom';
import { api, apiUrl } from '../lib/api.js';
import MailDispatchView from '../mail/MailDispatchView.js';
import { useFeedback } from '../components/Feedback.js';
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  Cell
} from 'recharts';

export default function ResultsView() {
  const { notify, confirm } = useFeedback();
  const [searchParams, setSearchParams] = useSearchParams();
  const examIdParam = searchParams.get('examId') || '';
  const [activeTab, setActiveTab] = useState<'table' | 'heatmap' | 'charts' | 'mail'>('table');
  const [selectedStudentId, setSelectedStudentId] = useState<string | null>(null);
  const [showScoringModal, setShowScoringModal] = useState(false);
  const [assignmentMarksInput, setAssignmentMarksInput] = useState(0);
  const [isPublishing, setIsPublishing] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const [topicFilter, setTopicFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [sortBy, setSortBy] = useState<'score_desc' | 'score_asc' | 'roll_asc'>('score_desc');
  const [isRecomputing, setIsRecomputing] = useState(false);
  const [questionFilter, setQuestionFilter] = useState<'all' | 'wrong' | 'correct'>('all');

  // Live Service 2 dot (Green = Online, Red = Sleeping/Offline)
  const { data: scorerHealth, refetch: refetchScorerHealth, isFetching: checkingScorer } = useQuery({
    queryKey: ['adminScorerHealth'],
    queryFn: () => api.get('/admin/scorer/health'),
    refetchInterval: 10000,
    refetchIntervalInBackground: false
  });

  // Exams list for dropdown
  const { data: exams = [] } = useQuery({
    queryKey: ['adminExamsListForResults'],
    queryFn: () => api.get('/admin/exams')
  });

  useEffect(() => {
    if (exams.length > 0 && !examIdParam) {
      setSearchParams({ examId: exams[0].id }, { replace: true });
    }
  }, [exams, examIdParam, setSearchParams]);

  const selectedExamId = examIdParam || (exams[0]?.id || '');
  const selectedExam = exams.find((e: any) => e.id === selectedExamId);

  useEffect(() => {
    if (selectedExam) {
      setAssignmentMarksInput(selectedExam.assignmentMarks != null ? Number(selectedExam.assignmentMarks) : 0);
    }
  }, [selectedExam?.id, selectedExam?.assignmentMarks]);

  // Results Query
  const { data: resultsData, refetch: refetchResults } = useQuery({
    queryKey: ['adminExamResults', selectedExamId],
    queryFn: () => api.get(`/admin/exams/${selectedExamId}/results`),
    enabled: !!selectedExamId
  });

  // Topic Matrix Query
  const { data: matrixData } = useQuery({
    queryKey: ['adminTopicMatrix', selectedExamId],
    queryFn: () => api.get(`/admin/exams/${selectedExamId}/topic-matrix`),
    enabled: !!selectedExamId && (activeTab === 'heatmap' || activeTab === 'table' || activeTab === 'charts')
  });

  // Service 2 Post-Exam Analytics Query (always enabled so Pending Review banner works on all tabs)
  const { data: service2Analytics, refetch: refetchAnalytics, isFetching: refreshingAnalytics } = useQuery({
    queryKey: ['adminExamAnalytics', selectedExamId],
    queryFn: () => api.get(`/admin/exams/${selectedExamId}/analytics`),
    enabled: !!selectedExamId
  });

  // Student Drilldown Query
  const { data: studentAnalysis } = useQuery({
    queryKey: ['adminStudentAnalysis', selectedExamId, selectedStudentId],
    queryFn: () => api.get(`/admin/exams/${selectedExamId}/students/${selectedStudentId}/analysis`),
    enabled: !!selectedExamId && !!selectedStudentId
  });

  const handleUpdateScoring = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api.put(`/admin/exams/${selectedExamId}/scoring`, { assignmentMarks: Number(assignmentMarksInput) });
      setShowScoringModal(false);
      refetchResults();
      notify('Scoring settings updated.', 'success');
    } catch (err: any) {
      notify(err.message || 'Could not update scoring', 'error');
    }
  };

  const handleRecompute = async () => {
    if (!selectedExamId) return;
    setIsRecomputing(true);
    try {
      await api.post(`/admin/exams/${selectedExamId}/compute`);
      await Promise.all([refetchResults(), refetchAnalytics()]);
      notify('Results recalculated.', 'success');
    } catch (err: any) {
      notify(err.message || 'Could not recalculate results', 'error');
    } finally {
      setIsRecomputing(false);
    }
  };

  const handlePublishMails = async () => {
    const ok = await confirm('Share results and send emails to all students?', { title: 'Send all reports', confirmLabel: 'Send All' });
    if (!ok) return;
    setIsPublishing(true);
    try {
      await api.post(`/admin/exams/${selectedExamId}/publish`);
      setActiveTab('mail');
      notify('Emails scheduled to send.', 'success');
    } catch (err: any) {
      notify(err.message || 'Could not send results', 'error');
    } finally {
      setIsPublishing(false);
    }
  };

  const summary = resultsData?.summary;
  const rawRows = resultsData?.rows || [];

  // Filter rows by search term, status, or topic weakness
  const filteredRows = rawRows.filter((r: any) => {
    if (searchTerm) {
      const q = searchTerm.toLowerCase();
      if (!r.rollNo.toLowerCase().includes(q) && !r.name.toLowerCase().includes(q)) {
        return false;
      }
    }
    if (statusFilter === 'passed' && !r.passed) return false;
    if (statusFilter === 'failed' && r.passed) return false;

    if (topicFilter) {
      const hasWeakness = r.leftToLearnTopics?.some((t: string) => t.toLowerCase() === topicFilter.toLowerCase());
      const isGood = r.goodAtTopics?.some((t: string) => t.toLowerCase() === topicFilter.toLowerCase());
      if (!hasWeakness && !isGood) return false;
    }
    return true;
  }).sort((a: any, b: any) => {
    if (sortBy === 'roll_asc') return String(a.rollNo || '').localeCompare(String(b.rollNo || ''));
    if (sortBy === 'score_asc') return Number(a.total || 0) - Number(b.total || 0);
    return Number(b.total || 0) - Number(a.total || 0);
  });

  const allTopics = matrixData?.topics || [];

  return (
    <div className="space-y-6 text-[#2a2424]">
      {/* Header & Exam Selector */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-red-100 pb-4">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-2xl font-bold tracking-tight text-[#2a2424]">Results &amp; Insights</h1>
            <button
              type="button"
              onClick={() => refetchScorerHealth()}
              disabled={checkingScorer}
              title="Click to check auto-grading status"
              className="inline-flex items-center space-x-1.5 px-2.5 py-1 rounded-full border border-red-100 bg-white text-xs font-medium text-[#2a2424]"
            >
              <span className={`w-2.5 h-2.5 rounded-full ${
                scorerHealth?.status === 'online'
                  ? 'bg-emerald-500'
                  : scorerHealth?.status === 'sleeping'
                  ? 'bg-red-500'
                  : 'bg-neutral-300'
              }`}></span>
              <span>
                {scorerHealth?.status === 'online'
                  ? 'Auto-Grading: Ready'
                  : scorerHealth?.status === 'sleeping'
                  ? 'Auto-Grading: Standby'
                  : 'Auto-Grading: Off'}
              </span>
            </button>
          </div>
          <p className="text-neutral-500 text-sm">See student scores, strong topics, and areas that need more practice</p>
        </div>

        {exams.length > 0 && (
          <div className="flex flex-wrap items-center gap-2.5">
            <select
              value={selectedExamId}
              onChange={(e) => setSearchParams({ examId: e.target.value })}
              className="px-3.5 py-2 border border-red-200 rounded-lg text-sm bg-white font-medium text-[#2a2424] focus:outline-none focus:ring-2 focus:ring-red-100 focus:border-brand-500"
            >
              {exams.map((e: any) => (
                <option key={e.id} value={e.id}>
                  {e.title} {e.instanceNumber > 1 ? `(Run ${e.instanceNumber})` : ''}
                </option>
              ))}
            </select>

            <button
              type="button"
              onClick={handleRecompute}
              disabled={isRecomputing}
              className="btn-secondary btn-md"
            >
              {isRecomputing ? 'Recalculating...' : 'Recalculate'}
            </button>

            <a
              href={apiUrl(`/admin/exams/${selectedExamId}/export.xlsx`)}
              download
              className="btn-secondary btn-md"
            >
              Export Excel
            </a>

            <a
              href={apiUrl(`/admin/exams/${selectedExamId}/report.pdf`)}
              target="_blank"
              rel="noreferrer"
              className="btn-secondary btn-md"
            >
              Export PDF
            </a>

            <button
              onClick={() => setShowScoringModal(true)}
              className="btn-secondary btn-md"
            >
              Scoring
            </button>

            <Link
              to={`/admin/mail?examId=${selectedExamId}`}
              className="btn-secondary btn-md"
            >
              Email Reports
            </Link>

            <button
              onClick={handlePublishMails}
              disabled={isPublishing}
              className="btn-primary btn-md"
            >
              {isPublishing ? 'Sending...' : 'Share & Email All'}
            </button>
          </div>
        )}
      </div>

      {/* Pending Speaking Review Banner */}
      {service2Analytics?.summary?.pendingReviewCount > 0 && (
        <div className="bg-amber-50 border border-amber-200 text-amber-900 px-4 py-3 rounded-xl flex flex-wrap items-center justify-between gap-3 text-sm">
          <span>
            <strong>{service2Analytics.summary.pendingReviewCount}</strong> student result(s) are waiting for your review before sending emails.
          </span>
          <Link to={`/admin/speaking?examId=${selectedExamId}`} className="btn-primary btn-sm">
            Open Speaking Review
          </Link>
        </div>
      )}

      {exams.length === 0 ? (
        <div className="bg-white rounded-xl border border-red-100 p-12 text-center space-y-2">
          <p className="text-base font-semibold text-ink">No tests created yet</p>
          <p className="text-sm text-slate-500">
            Create a test and upload its question sheet in <strong>Tests</strong> to see results and reports here.
          </p>
        </div>
      ) : (
        <>

      {/* Summary KPI Strip (borderless oversized numerals + hairline dividers) */}
      {summary && (
        <div className="grid grid-cols-2 sm:grid-cols-6 border-y border-neutral-200 divide-y sm:divide-y-0 sm:divide-x divide-neutral-200">
          <div className="py-5 sm:pr-5 space-y-1">
            <span className="text-xs font-medium uppercase tracking-[0.12em] text-neutral-500">Attempts</span>
            <p className="text-3xl font-semibold tracking-tight tabular-nums text-ink">{summary.totalAttempts}</p>
          </div>
          <div className="py-5 sm:px-5 space-y-1">
            <span className="text-xs font-medium uppercase tracking-[0.12em] text-neutral-500">Pass Rate</span>
            <p className="text-3xl font-semibold tracking-tight tabular-nums text-ink">{summary.passRate}%</p>
          </div>
          <div className="py-5 sm:px-5 space-y-1">
            <span className="text-xs font-medium uppercase tracking-[0.12em] text-neutral-500">Passed / Failed</span>
            <p className="text-3xl font-semibold tracking-tight tabular-nums text-ink">
              {summary.passedCount}<span className="text-lg font-normal text-neutral-600"> / {summary.totalAttempts - summary.passedCount}</span>
            </p>
          </div>
          <div className="py-5 sm:px-5 space-y-1">
            <span className="text-xs font-medium uppercase tracking-[0.12em] text-neutral-500">Average</span>
            <p className="text-3xl font-semibold tracking-tight tabular-nums text-ink">{summary.avgTotal}</p>
          </div>
          <div className="py-5 sm:px-5 space-y-1">
            <span className="text-xs font-medium uppercase tracking-[0.12em] text-neutral-500">Median</span>
            <p className="text-3xl font-semibold tracking-tight tabular-nums text-ink">{summary.medianTotal}</p>
          </div>
          <div className="py-5 sm:pl-5 space-y-1">
            <span className="text-xs font-medium uppercase tracking-[0.12em] text-neutral-500">High / Low</span>
            <p className="text-3xl font-semibold tracking-tight tabular-nums text-ink">
              {summary.highestTotal}<span className="text-lg font-normal text-neutral-600"> / {summary.lowestTotal}</span>
            </p>
          </div>
        </div>
      )}

      {/* Navigation Tabs */}
      <div className="flex border-b border-red-100 space-x-2 overflow-x-auto">
        <button
          onClick={() => setActiveTab('table')}
          className={activeTab === 'table' ? 'btn-tab-active' : 'btn-tab-idle'}
        >
          Student Results ({rawRows.length})
        </button>
        <button
          onClick={() => setActiveTab('heatmap')}
          className={activeTab === 'heatmap' ? 'btn-tab-active' : 'btn-tab-idle'}
        >
          Topic Heatmap
        </button>
        <button
          onClick={() => setActiveTab('charts')}
          className={activeTab === 'charts' ? 'btn-tab-active' : 'btn-tab-idle'}
        >
          Charts & Insights
        </button>
        <button
          onClick={() => setActiveTab('mail')}
          className={activeTab === 'mail' ? 'btn-tab-active' : 'btn-tab-idle'}
        >
          Mail Dispatch
        </button>
      </div>

      {/* Tab 1: Student Analytics Table with Good At & Left to Learn topics */}
      {activeTab === 'table' && (
        <div className="space-y-4">
          {/* Filter Bar */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 bg-neutral-50 border border-red-100 rounded">
            <div className="flex items-center space-x-3 flex-1 max-w-lg">
              <input
                type="text"
                value={searchTerm}
                onChange={e => setSearchTerm(e.target.value)}
                placeholder="Search by student name or roll number..."
                className="w-full px-3.5 py-1.5 border border-red-100 rounded text-xs bg-white text-ink"
              />
            </div>

            <div className="flex items-center space-x-3">
              <select
                value={topicFilter}
                onChange={e => setTopicFilter(e.target.value)}
                className="px-3 py-1.5 border border-red-100 rounded text-xs bg-white text-ink font-semibold"
              >
                <option value="">All Topics</option>
                {allTopics.map((t: string) => (
                  <option key={t} value={t}>Topic: {t}</option>
                ))}
              </select>

              <select
                value={statusFilter}
                onChange={e => setStatusFilter(e.target.value)}
                className="px-3 py-1.5 border border-red-100 rounded text-xs bg-white text-ink font-semibold"
              >
                <option value="">All Results</option>
                <option value="passed">Passed Only</option>
                <option value="failed">Not Passed Only</option>
              </select>

              <select
                value={sortBy}
                onChange={e => setSortBy(e.target.value as 'score_desc' | 'score_asc' | 'roll_asc')}
                className="px-3 py-1.5 border border-red-100 rounded text-xs bg-white text-ink font-semibold"
              >
                <option value="score_desc">Sort: High → Low</option>
                <option value="score_asc">Sort: Low → High</option>
                <option value="roll_asc">Sort: Roll A → Z</option>
              </select>

              <span className="text-xs text-neutral-600 font-bold">Showing {filteredRows.length} / {rawRows.length}</span>
            </div>
          </div>

          <div className="bg-white rounded border border-red-100 overflow-hidden">
            <table className="w-full text-left text-xs text-ink">
              <thead className="bg-neutral-100 text-xs text-ink font-bold border-b border-red-100 uppercase">
                <tr>
                  <th className="py-3 px-3">Roll No</th>
                  <th className="py-3 px-3">Student Name</th>
                  <th className="py-3 px-2 text-center">Score</th>
                  <th className="py-3 px-2">Status</th>
                  <th className="py-3 px-4 min-w-[200px]">🏆 Topics Good At (Mastered)</th>
                  <th className="py-3 px-4 min-w-[220px]">⚠️ Left to Learn (Needs Revision)</th>
                  <th className="py-3 px-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y border-b border-red-100">
                {filteredRows.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-8 text-center text-neutral-500 font-bold">
                      No student results found matching filter criteria.
                    </td>
                  </tr>
                ) : (
                  filteredRows.map((r: any) => (
                    <tr key={r.studentId} className="hover:bg-neutral-50">
                      <td className="py-3 px-3 font-mono font-bold text-ink">{r.rollNo}</td>
                      <td className="py-3 px-3 font-semibold text-ink">
                        <div>{r.name}</div>
                        <div className="text-xs text-neutral-500">{r.correctCount} Correct, {r.wrongCount} Wrong, {r.unansweredCount} Left</div>
                      </td>
                      <td className="py-3 px-2 text-center font-mono font-bold text-sm">
                        {r.total.toFixed(1)} <span className="text-xs text-neutral-500 font-normal">/ 100</span>
                      </td>
                      <td className="py-3 px-2">
                        <span className={`text-xs font-bold px-2 py-0.5 rounded border border-red-100 uppercase ${r.passed ? 'bg-brand-600 text-white' : 'bg-neutral-100 text-ink'}`}>
                          {r.passed ? 'PASS' : 'FAIL'}
                        </span>
                      </td>
                      <td className="py-3 px-4">
                        <div className="flex flex-wrap gap-1.5">
                          {r.goodAtTopics && r.goodAtTopics.length > 0 ? (
                            Array.from(new Set<string>(r.goodAtTopics)).map((topic: string) => (
                              <span
                                key={topic}
                                className="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-800 border border-emerald-200 font-medium text-xs inline-flex items-center"
                              >
                                ✓ {topic}
                              </span>
                            ))
                          ) : (
                            <span className="text-neutral-600 italic text-xs">No topics above 70%</span>
                          )}
                        </div>
                      </td>
                      <td className="py-3 px-4">
                        <div className="flex flex-wrap gap-1.5">
                          {r.leftToLearnTopics && r.leftToLearnTopics.length > 0 ? (
                            Array.from(new Set<string>(r.leftToLearnTopics)).map((topic: string) => (
                              <span
                                key={topic}
                                className="px-2 py-0.5 rounded-full bg-red-50 text-brand-700 border border-red-200 font-medium text-xs inline-flex items-center"
                              >
                                ⚠ {topic}
                              </span>
                            ))
                          ) : (
                            <span className="text-emerald-700 font-semibold text-xs">✓ Mastered all topics</span>
                          )}
                        </div>
                      </td>
                      <td className="py-3 px-3 text-right">
                        <button
                          onClick={() => setSelectedStudentId(r.studentId)}
                          className="btn-soft btn-sm"
                        >
                          View Report
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Tab 2: Topic Mastery Heatmap */}
      {activeTab === 'heatmap' && matrixData && (
        <div className="bg-white rounded border border-red-100 p-5 space-y-4">
          <div className="flex items-center justify-between text-xs text-neutral-600 pb-2 border-b border-red-100 font-semibold">
            <span>Guide: Black (≥70% Strong - Good At), Gray (50–69% Average), White/Light (&lt;50% Weak - Left to Learn).</span>
            <span>{matrixData.rows?.length} Students × {matrixData.topics?.length} Topics</span>
          </div>

          <div className="overflow-x-auto max-h-[600px] overflow-y-auto border border-red-100">
            <table className="w-full text-xs text-center border-collapse">
              <thead className="bg-neutral-100 sticky top-0 z-10 font-bold text-ink border-b border-red-100">
                <tr>
                  <th className="p-2 text-left sticky left-0 bg-neutral-100 min-w-[120px] border-r border-red-100">Roll Number</th>
                  {matrixData.topics.map((t: string) => (
                    <th key={t} className="p-2 min-w-[90px] border-r border-red-100">{t}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y border-b border-red-100">
                {matrixData.rows.map((row: any) => (
                  <tr key={row.studentId}>
                    <td className="p-2 text-left font-mono font-bold sticky left-0 bg-white border-r border-red-100">
                      {row.rollNo}
                    </td>
                    {matrixData.topics.map((topic: string) => {
                      const score = row.scores[topic];
                      if (!score) return <td key={topic} className="p-2 text-neutral-600 border-r border-neutral-200">—</td>;

                      let cellBg = 'bg-neutral-200 text-ink font-semibold';
                      if (score.level === 'strong') cellBg = 'bg-brand-600 text-white font-bold';
                      if (score.level === 'weak') cellBg = 'bg-neutral-50 text-neutral-600';

                      return (
                        <td key={topic} className={`p-2 border-r border-neutral-200 ${cellBg}`}>
                          {score.pct.toFixed(0)}%
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Tab 3: Charts */}
      {activeTab === 'charts' && summary && (
        <div className="space-y-6">
          {service2Analytics && (
            <div className="bg-white rounded-xl border border-red-100 p-6 space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-red-50 pb-3">
                <div>
                  <h3 className="text-sm font-bold text-[#2a2424] uppercase tracking-wide">Test Summary</h3>
                  <p className="text-xs text-neutral-500">
                    Generated {new Date(service2Analytics.generatedAt).toLocaleString()}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="px-2.5 py-1 rounded-full bg-white text-[#2a2424] border border-red-200 font-semibold">
                    Analysed: {Math.max(0, (service2Analytics.summary?.submittedCount ?? 0) - (service2Analytics.summary?.pendingReviewCount ?? 0))} / {service2Analytics.summary?.totalAttempts ?? 0} students
                  </span>
                  <span className="px-2.5 py-1 rounded-full bg-brand-50 text-brand-700 border border-red-100 font-semibold">
                    Speaking Queue: {service2Analytics.speakingReviewQueue?.review ?? 0} to review / {service2Analytics.speakingReviewQueue?.flaggedCount ?? 0} flagged
                  </span>
                  {service2Analytics.typingSummary?.responses > 0 && (
                    <span className="px-2.5 py-1 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 font-semibold">
                      Typing: {service2Analytics.typingSummary.avgWpm} words/min · {service2Analytics.typingSummary.avgAccuracyPct}% accurate
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => refetchAnalytics()}
                    disabled={refreshingAnalytics}
                    className="btn-secondary btn-sm"
                  >
                    {refreshingAnalytics ? 'Refreshing...' : 'Refresh Analysis'}
                  </button>
                </div>
              </div>

              {service2Analytics.summary?.totalAttempts > 0 && (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs text-neutral-600">
                    <span>Student Analysis Progress</span>
                    <span className="font-semibold text-[#2a2424]">
                      {Math.round((Math.max(0, (service2Analytics.summary.submittedCount - service2Analytics.summary.pendingReviewCount)) / Math.max(service2Analytics.summary.totalAttempts, 1)) * 100)}% complete
                      {service2Analytics.summary.pendingReviewCount > 0 ? ` (${service2Analytics.summary.pendingReviewCount} pending review)` : ''}
                    </span>
                  </div>
                  <div className="w-full h-2.5 bg-red-50 rounded-full overflow-hidden border border-red-100">
                    <div
                      className="h-full bg-brand-600 transition-all"
                      style={{
                        width: `${Math.min(100, Math.round((Math.max(0, (service2Analytics.summary.submittedCount - service2Analytics.summary.pendingReviewCount)) / Math.max(service2Analytics.summary.totalAttempts, 1)) * 100))}%`
                      }}
                    />
                  </div>
                </div>
              )}

              {Array.isArray(service2Analytics.scoreSpread) && service2Analytics.scoreSpread.length > 0 && (
                <div className="grid grid-cols-5 gap-3">
                  {service2Analytics.scoreSpread.map((b: any) => (
                    <div key={b.bucket} className="p-3 rounded-lg bg-[#fcfafa] border border-red-100 text-center">
                      <div className="text-lg font-bold text-[#2a2424] tabular-nums">{b.count}</div>
                      <div className="text-xs text-neutral-500 font-medium">{b.bucket}%</div>
                    </div>
                  ))}
                </div>
              )}

              {Array.isArray(service2Analytics.hardestQuestions) && service2Analytics.hardestQuestions.length > 0 && (
                <div className="space-y-2">
                  <p className="text-xs font-semibold text-neutral-600 uppercase">Hardest Questions</p>
                  <div className="divide-y divide-red-50 border border-red-100 rounded-lg overflow-hidden">
                    {service2Analytics.hardestQuestions.slice(0, 5).map((q: any) => (
                      <div key={q.questionId} className="px-4 py-2.5 bg-white flex items-center justify-between gap-4 text-xs">
                        <div className="min-w-0">
                          <span className="font-semibold text-brand-700 mr-2">[{q.type}]</span>
                          <span className="font-medium text-[#2a2424]">{q.topic}:</span>{' '}
                          <span className="text-neutral-600 truncate">{q.promptPreview}</span>
                        </div>
                        <span className="shrink-0 font-mono font-bold text-[#2a2424]">{q.correctRatePct}%</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="bg-white p-6 rounded border border-red-100 space-y-3">
            <h4 className="font-bold text-ink text-base uppercase">Score Distribution</h4>
            <div className="h-64">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={summary.distribution}>
                  <XAxis dataKey="bin" stroke="#8a7979" />
                  <YAxis stroke="#8a7979" />
                  <Tooltip />
                  <Bar dataKey="count" fill="#b44c4c" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="bg-white p-6 rounded border border-red-100 space-y-3">
            <h4 className="font-bold text-ink text-base uppercase">Class Weak Topics (Lowest Average %)</h4>
            <div className="h-64">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={matrixData?.classWeak || []} layout="vertical">
                  <XAxis type="number" domain={[0, 100]} stroke="#8a7979" />
                  <YAxis type="category" dataKey="topic" width={110} stroke="#8a7979" />
                  <Tooltip />
                  <Bar dataKey="avgPct" fill="#b44c4c" radius={[0, 4, 4, 0]}>
                    {(matrixData?.classWeak || []).map((entry: any, index: number) => (
                      <Cell key={`cell-${index}`} fill={entry.avgPct < 50 ? '#e5b8b8' : '#b44c4c'} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>
        </div>
        </div>
      )}

      {/* Tab 4: Email Queue Status */}
      {activeTab === 'mail' && (
        <MailDispatchView />
      )}

      {/* Complete Student Sub-Analytics Drilldown Drawer */}
      {selectedStudentId && studentAnalysis && (
        <div className="fixed inset-0 z-50 bg-neutral-900/45 backdrop-blur-[2px] flex justify-end">
          <div className="bg-white w-full max-w-3xl h-full border-l-2 border-red-100 p-6 overflow-y-auto space-y-6 text-ink">
            {/* Header */}
            <div className="flex items-center justify-between pb-4 border-b border-red-100">
              <div>
                <h3 className="text-xl font-black text-ink uppercase tracking-tight">{studentAnalysis.studentName}</h3>
                <p className="text-xs font-mono text-neutral-600">Roll No: {studentAnalysis.rollNo} | Exam: {studentAnalysis.examTitle}</p>
              </div>
              <div className="flex items-center space-x-2">
                <a
                  href={apiUrl(`/admin/exams/${selectedExamId}/students/${selectedStudentId}/report.pdf${studentAnalysis.resultStatus === 'pending_review' ? '?allowPending=1' : ''}`)}
                  target="_blank"
                  rel="noreferrer"
                  className="btn-primary btn-sm"
                >
                  {studentAnalysis.resultStatus === 'pending_review' ? 'Preview Draft PDF' : 'Download PDF'}
                </a>
                <button onClick={() => setSelectedStudentId(null)} aria-label="Close report" className="btn-ghost btn-sm text-lg px-2.5">✕</button>
              </div>
            </div>

            {studentAnalysis.resultStatus === 'pending_review' && (
              <div className="bg-amber-50 border border-amber-200 text-amber-900 px-3.5 py-2.5 rounded-lg text-xs">
                <strong>Review Pending:</strong> {studentAnalysis.pendingReviewCount || 1} speaking/explain response(s) must be finalized in <strong>Speaking Review</strong> before the final PDF can be emailed.
              </div>
            )}

            {/* Score Summary Box */}
            <div className="bg-neutral-50 p-4 rounded border border-red-100 grid grid-cols-4 gap-2 text-center">
              <div><span className="text-xs text-neutral-500 uppercase font-bold">Assignment</span><p className="text-base font-bold text-ink">{studentAnalysis.assignmentMax > 0 ? `${studentAnalysis.assignmentMarks} / ${studentAnalysis.assignmentMax}` : 'N/A'}</p></div>
              <div><span className="text-xs text-neutral-500 uppercase font-bold">Scaled Exam</span><p className="text-base font-bold text-ink">{studentAnalysis.examScaled.toFixed(2)} / {studentAnalysis.examMax}</p></div>
              <div><span className="text-xs text-neutral-500 uppercase font-bold">Total Score</span><p className="text-2xl font-black text-ink">{studentAnalysis.total.toFixed(2)}</p></div>
              <div><span className="text-xs text-neutral-500 uppercase font-bold">Grade & Status</span><p className="text-xs font-bold text-ink uppercase mt-1">{studentAnalysis.passed ? '✓ PASSED' : '✕ FAILED'}</p><p className="text-xs text-neutral-600 font-semibold">{studentAnalysis.gradeLabel}</p></div>
            </div>

            {/* Safe Browser & Security Violations Audit Bar */}
            <div className="bg-[#fcfafa] p-3 rounded-lg border border-red-100 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex items-center space-x-2">
                <span className="font-semibold text-[#2a2424] uppercase tracking-wide">Screen Lock:</span>
                <span className={`px-2 py-0.5 rounded-full font-semibold text-xs border ${
                  studentAnalysis.attemptMeta?.isSafeBrowser
                    ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                    : 'bg-neutral-100 text-neutral-600 border-neutral-200'
                }`}>
                  {studentAnalysis.attemptMeta?.isSafeBrowser ? 'On' : 'Off'}
                </span>
              </div>
              <div className="flex items-center space-x-4 text-xs font-medium text-neutral-600">
                <span>
                  Left Window: <strong className="text-[#2a2424]">{studentAnalysis.attemptMeta?.tabSwitches || 0}</strong>
                </span>
                <span>
                  Total Alerts: <strong className={((studentAnalysis.attemptMeta?.securityViolations || 0) + (studentAnalysis.attemptMeta?.tabSwitches || 0)) > 0 ? "text-red-600 font-bold" : "text-[#2a2424]"}>
                    {(studentAnalysis.attemptMeta?.securityViolations || 0) + (studentAnalysis.attemptMeta?.tabSwitches || 0)}
                  </strong>
                </span>
              </div>
            </div>

            {/* 1. Strong Topics (Mastered) */}
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <h4 className="font-semibold text-[#2a2424] text-sm uppercase tracking-wide flex items-center">
                  <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 mr-2"></span>
                  Strong Topics (Mastered)
                </h4>
                <span className="text-xs font-medium text-neutral-500">{studentAnalysis.goodAtTopics?.length || 0} Topics</span>
              </div>

              {studentAnalysis.goodAtTopics && studentAnalysis.goodAtTopics.length > 0 ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {studentAnalysis.goodAtTopics.map((g: any, i: number) => (
                    <div key={i} className="p-3 bg-emerald-50/70 text-[#2a2424] rounded-lg border border-emerald-200 flex items-center justify-between">
                      <div>
                        <p className="font-semibold text-xs uppercase text-emerald-900">{g.topic}</p>
                        {g.subtopic && <p className="text-xs text-emerald-700">{g.subtopic}</p>}
                        <p className="text-xs text-emerald-700/80 mt-1">{g.correct} of {g.total} correct</p>
                      </div>
                      <div className="text-right">
                        <span className="text-lg font-bold text-emerald-800">{g.pct.toFixed(0)}%</span>
                        <span className="block text-xs text-emerald-700 font-semibold uppercase">Strong</span>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="p-3 bg-[#fcfafa] rounded-lg border border-red-100 text-xs text-neutral-500 italic">
                  No topics reached the 70% mastery threshold yet.
                </div>
              )}
            </div>

            {/* 2. Topics to Revise (Needs Practice) */}
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <h4 className="font-semibold text-[#2a2424] text-sm uppercase tracking-wide flex items-center">
                  <span className="w-2.5 h-2.5 rounded-full bg-brand-600 mr-2"></span>
                  Topics to Revise (Needs Practice)
                </h4>
                <span className="text-xs font-medium text-neutral-500">{studentAnalysis.leftToLearnTopics?.length || 0} Areas</span>
              </div>

              {studentAnalysis.leftToLearnTopics && studentAnalysis.leftToLearnTopics.length > 0 ? (
                <div className="space-y-2">
                  {[...studentAnalysis.leftToLearnTopics]
                    .sort((a: any, b: any) => {
                      const topicCmp = String(a.topic).localeCompare(String(b.topic));
                      if (topicCmp !== 0) return topicCmp;
                      const diffOrder: Record<string, number> = { easy: 0, medium: 1, hard: 2 };
                      return (diffOrder[String(a.subtopic || '').toLowerCase()] ?? 9) - (diffOrder[String(b.subtopic || '').toLowerCase()] ?? 9);
                    })
                    .map((l: any, i: number) => (
                    <div key={i} className="p-3 bg-white text-[#2a2424] rounded-lg border border-red-100 flex items-center justify-between">
                      <div className="space-y-0.5">
                        <p className="font-semibold text-xs uppercase text-[#2a2424]">{l.topic}{l.subtopic ? ` · ${l.subtopic}` : ''}</p>
                        <p className="text-xs text-neutral-500">{l.recommendation}</p>
                        <p className="text-xs text-neutral-600">{l.correct} of {l.total} questions answered correctly</p>
                      </div>
                      <div className="text-right pl-4">
                        <span className={`text-base font-bold ${l.pct < 50 ? 'text-brand-700' : 'text-neutral-700'}`}>
                          {l.pct.toFixed(0)}%
                        </span>
                        <span className="block text-xs uppercase font-semibold text-neutral-500">
                          {l.pct < 50 ? 'Critical' : 'Moderate'}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="p-3 bg-emerald-50 rounded-lg border border-emerald-200 text-xs text-emerald-800 font-semibold">
                  ✓ Perfect topic coverage! No weak areas identified.
                </div>
              )}
            </div>

            {/* 3. Comprehensive Topic Breakdown Table */}
            <div className="space-y-3">
              <h4 className="font-bold text-ink text-sm uppercase">Full Topic-by-Topic Sub-Analytics</h4>
              <div className="border border-red-100 rounded overflow-hidden">
                <table className="w-full text-xs text-left">
                  <thead className="bg-neutral-100 font-bold border-b border-red-100 uppercase">
                    <tr>
                      <th className="p-2">Topic</th>
                      <th className="p-2">Subtopic</th>
                      <th className="p-2 text-center">Correct / Total</th>
                      <th className="p-2 text-center">Score %</th>
                      <th className="p-2 text-right">Mastery Level</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y border-b border-red-100">
                    {studentAnalysis.topicScores?.map((ts: any, i: number) => (
                      <tr key={i} className="hover:bg-neutral-50">
                        <td className="p-2 font-bold text-ink">{ts.topic}</td>
                        <td className="p-2 text-neutral-600">{ts.subtopic || '—'}</td>
                        <td className="p-2 text-center font-mono">{ts.correct} / {ts.total}</td>
                        <td className="p-2 text-center font-mono font-bold">{ts.pct.toFixed(0)}%</td>
                        <td className="p-2 text-right">
                          <span className={`px-2 py-0.5 rounded text-xs font-bold uppercase border border-red-100 ${
                            ts.level === 'strong'
                              ? 'bg-brand-600 text-white'
                              : ts.level === 'weak'
                              ? 'bg-neutral-100 text-ink'
                              : 'bg-neutral-200 text-ink'
                          }`}>
                            {ts.level}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* 4. Complete Individual Question Review */}
            <div className="space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-red-100 pb-2">
                <h4 className="font-bold text-ink text-sm uppercase">
                  Individual Question Review ({studentAnalysis.allQuestions?.length || studentAnalysis.wrongQuestions?.length || 0})
                </h4>
                <div className="flex items-center space-x-1.5 text-xs">
                  <button
                    type="button"
                    onClick={() => setQuestionFilter('all')}
                    className={questionFilter === 'all' ? 'btn-primary btn-sm' : 'btn-secondary btn-sm'}
                  >
                    All ({studentAnalysis.allQuestions?.length || 0})
                  </button>
                  <button
                    type="button"
                    onClick={() => setQuestionFilter('wrong')}
                    className={questionFilter === 'wrong' ? 'btn-primary btn-sm' : 'btn-secondary btn-sm'}
                  >
                    Missed ({studentAnalysis.wrongQuestions?.length || 0})
                  </button>
                  <button
                    type="button"
                    onClick={() => setQuestionFilter('correct')}
                    className={questionFilter === 'correct' ? 'btn-primary btn-sm' : 'btn-secondary btn-sm'}
                  >
                    Correct ({(studentAnalysis.allQuestions?.length || 0) - (studentAnalysis.wrongQuestions?.length || 0)})
                  </button>
                </div>
              </div>

              {/* Questions List */}
              <div className="space-y-3 max-h-[500px] overflow-y-auto pr-1">
                {(studentAnalysis.allQuestions || []).filter((q: any) => {
                  if (questionFilter === 'wrong') return !q.isCorrect;
                  if (questionFilter === 'correct') return q.isCorrect;
                  return true;
                }).map((q: any, i: number) => {
                  const isAnswered = q.studentAnswer !== null;

                  return (
                    <div key={q.questionId || i} className="p-4 bg-neutral-50 rounded border border-red-100 space-y-2.5 text-xs">
                      <div className="flex items-center justify-between">
                        <span className="font-bold text-ink uppercase">
                          Q{q.index || i + 1}. Topic: {q.topic} {q.subtopic ? `(${q.subtopic})` : ''}
                        </span>
                        <div className="flex items-center space-x-2">
                          <span
                            className={`px-2 py-0.5 rounded text-xs font-bold uppercase border border-red-100 ${
                              !isAnswered
                                ? 'bg-neutral-200 text-neutral-700'
                                : q.isCorrect
                                ? 'bg-brand-600 text-white'
                                : 'bg-neutral-100 text-ink'
                            }`}
                          >
                            {!isAnswered
                              ? '⚪ Unanswered'
                              : q.isCorrect
                              ? `✓ Correct (${q.marksAwarded ?? 1}${q.maxMarks != null ? `/${q.maxMarks}` : ''})`
                              : `✕ Incorrect (${q.marksAwarded ?? 0}${q.maxMarks != null ? `/${q.maxMarks}` : ''})`}
                          </span>
                        </div>
                      </div>

                      <p className="text-neutral-900 leading-relaxed font-medium">{q.bodyMd}</p>

                      {q.codeSnippet && (
                        <pre className="p-2.5 bg-white rounded border border-neutral-300 font-mono text-xs overflow-x-auto text-ink">
                          {q.codeSnippet}
                        </pre>
                      )}

                      {/* Non-MCQ Answer Box (Speaking transcript / Typing text) OR 4 Options Grid */}
                      {(!q.options || q.options.length === 0) ? (
                        <div className="p-3 bg-white rounded border border-neutral-300 space-y-1.5">
                          <div className="text-xs font-bold uppercase text-neutral-500">Student Response:</div>
                          <div className="text-xs text-[#2a2424] whitespace-pre-wrap">
                            {q.studentAnswer?.trim() ? q.studentAnswer : <span className="italic text-neutral-600">Not answered</span>}
                          </div>
                          {q.marksAwarded != null && (
                            <div className="text-xs font-mono font-semibold text-brand-700">
                              Marks awarded: {q.marksAwarded}
                            </div>
                          )}
                        </div>
                      ) : (
                      <div className="grid grid-cols-2 gap-2 pt-1">
                        {q.options?.map((opt: any) => {
                          const isSelected = q.studentAnswer?.toLowerCase() === opt.key?.toLowerCase();
                          const isCorrect = q.correctAnswer?.toLowerCase() === opt.key?.toLowerCase();

                          let optBorder = 'border-neutral-200 bg-white text-neutral-800';
                          if (isSelected && isCorrect) {
                            optBorder = 'border-red-100 bg-neutral-900 text-white font-bold';
                          } else if (isSelected && !isCorrect) {
                            optBorder = 'border-red-100 bg-neutral-200 text-ink font-semibold';
                          } else if (isCorrect) {
                            optBorder = 'border-red-100 bg-neutral-100 text-ink font-bold';
                          }

                          return (
                            <div key={opt.key} className={`p-2 rounded border text-xs ${optBorder}`}>
                              <span className="font-bold mr-1.5 uppercase">[{opt.key.toUpperCase()}]</span>
                              <span>{opt.text}</span>
                              {isSelected && <span className="ml-1 text-xs uppercase font-black">(Student Pick)</span>}
                              {isCorrect && <span className="ml-1 text-xs uppercase font-black">✓ Correct</span>}
                            </div>
                          );
                        })}
                      </div>
                      )}

                      {q.explanationMd && (
                        <p className="text-neutral-600 italic pt-1 border-t border-neutral-200">
                          Explanation: {q.explanationMd}
                        </p>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Scoring Config Modal */}
      {showScoringModal && (
        <div className="fixed inset-0 bg-neutral-900/45 backdrop-blur-[2px] z-50 flex items-center justify-center p-4">
          <form onSubmit={handleUpdateScoring} className="bg-white rounded max-w-sm w-full p-6 space-y-4 border-2 border-red-100">
            <h3 className="text-lg font-bold text-ink uppercase">Update Scoring Configuration</h3>
            <div>
              <label className="block text-xs font-bold uppercase text-ink mb-1">Assignment Marks (out of 25)</label>
              <input
                type="number"
                min={0}
                max={25}
                required
                value={assignmentMarksInput}
                onChange={e => setAssignmentMarksInput(Number(e.target.value))}
                className="w-full px-3 py-2 border border-red-100 rounded text-sm text-ink"
              />
              <p className="text-xs text-neutral-600 mt-1">Updates optional assignment marks and updates all grades right away.</p>
            </div>
            <div className="flex justify-end space-x-2 pt-3 border-t border-red-100">
              <button type="button" onClick={() => setShowScoringModal(false)} className="btn-secondary btn-sm">Cancel</button>
              <button type="submit" className="btn-primary btn-sm">Save & Recalculate</button>
            </div>
          </form>
        </div>
      )}
        </>
      )}
    </div>
  );
}
