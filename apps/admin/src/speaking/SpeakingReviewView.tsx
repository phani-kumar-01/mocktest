import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { api, apiUrl } from '../lib/api.js';
import { useFeedback } from '../components/Feedback.js';

interface ReviewItem {
  id: string;
  attemptId: string;
  questionId: string;
  studentId: string;
  rollNo: string;
  studentName: string;
  questionBody: string;
  questionType: string;
  topic: string;
  maxMarks: number;
  keyPoints: { text: string; marks: number; alternatives?: string[] }[] | null;
  transcript: string;
  originalTranscript?: string | null;
  editedTranscript?: string | null;
  audioKey: string | null;
  durationMs: number | null;
  sttError: string | null;
  status: 'pending' | 'processing' | 'review' | 'final' | 'failed';
  tries: number;
  pointResults: {
    points?: {
      text: string;
      maxMarks: number;
      awardedMarks: number;
      similarity: number;
      matchedWindow: string;
      status: string;
      flags: string[];
    }[];
    flags?: string[];
    wordCount?: number;
    error?: string;
    minilmScore?: number | null;
    llmVerdict?: {
      provider: string;
      model: string;
      contradiction: boolean;
      shortFeedback: string;
      suggestedScore: number;
      maxMarks?: number;
      verified?: boolean;
      pointResults?: {
        text: string;
        status: 'covered' | 'partial' | 'missing';
        marks: number;
        reason: string;
      }[];
    };
  } | null;
  suggestedScore: number | null;
  finalScore: number | null;
  reviewedBy: string | null;
  reviewedAt: string | null;
  teacherNote?: string | null;
}

const stripMdBold = (s: string) => s.replace(/\*\*(.*?)\*\*/g, '$1');

export default function SpeakingReviewView() {
  const { confirm } = useFeedback();
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const [selectedExamId, setSelectedExamId] = useState<string>(() => searchParams.get('examId') || '');
  const [draftScores, setDraftScores] = useState<Record<string, string>>({});
  const [draftNotes, setDraftNotes] = useState<Record<string, string>>({});
  const [statusFilter, setStatusFilter] = useState<'all' | 'flagged' | 'review' | 'final' | 'failed'>('all');
  const [playbackRate, setPlaybackRate] = useState<number>(1);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedStudentId, setSelectedStudentId] = useState<string | null>(null);
  const [scoringEngine, setScoringEngine] = useState<'minilm' | 'openrouter'>('minilm');
  const [bulkApproving, setBulkApproving] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; msg: string } | null>(null);

  // Live Service 2 (ML Scorer & Analytics) health dot — Green = Connected, Red = Sleeping/Offline
  const { data: scorerHealth, refetch: refetchScorerHealth, isFetching: checkingScorer } = useQuery({
    queryKey: ['adminScorerHealth'],
    queryFn: () => api.get('/admin/scorer/health'),
    refetchInterval: 10000,
    refetchIntervalInBackground: false
  });

  const { data: exams = [] } = useQuery({
    queryKey: ['adminExams'],
    queryFn: () => api.get('/admin/exams')
  });

  const activeExamId = selectedExamId || exams[0]?.id || '';

  const { data: statusData } = useQuery({
    queryKey: ['speakingScoringStatus', activeExamId],
    queryFn: () => api.get(`/admin/exams/${activeExamId}/speaking/scoring-status`),
    enabled: Boolean(activeExamId),
    refetchInterval: (query: any) => (query?.state?.data?.scoringActive ? 4000 : false)
  });

  const { data: reviewsData, isLoading } = useQuery({
    queryKey: ['speakingReviews', activeExamId],
    queryFn: () => api.get(`/admin/exams/${activeExamId}/speaking/reviews`),
    enabled: Boolean(activeExamId)
  });

  const { data: calibration } = useQuery({
    queryKey: ['speakingCalibration', activeExamId],
    queryFn: () => api.get(`/admin/exams/${activeExamId}/speaking/calibration`),
    enabled: Boolean(activeExamId)
  });

  const startScoring = useMutation({
    mutationFn: () => api.post(`/admin/exams/${activeExamId}/speaking/start-scoring`),
    onSuccess: () => {
      setFeedback({ type: 'ok', msg: 'Auto-grading started! Draft scores will appear here shortly.' });
      queryClient.invalidateQueries({ queryKey: ['speakingScoringStatus', activeExamId] });
      queryClient.invalidateQueries({ queryKey: ['speakingReviews', activeExamId] });
    },
    onError: (err: any) => {
      setFeedback({ type: 'err', msg: err?.message || 'Failed to start scoring.' });
    }
  });

  const confirmScore = useMutation({
    mutationFn: ({ id, finalScore, teacherNote }: { id: string; finalScore: number; teacherNote?: string }) =>
      api.put(`/admin/speaking/${id}/review`, { finalScore, teacherNote }),
    onSuccess: () => {
      setFeedback({ type: 'ok', msg: 'Score saved and student result recalculated.' });
      queryClient.invalidateQueries({ queryKey: ['speakingReviews', activeExamId] });
      queryClient.invalidateQueries({ queryKey: ['speakingScoringStatus', activeExamId] });
      queryClient.invalidateQueries({ queryKey: ['speakingCalibration', activeExamId] });
    },
    onError: (err: any) => {
      setFeedback({ type: 'err', msg: err?.message || 'Failed to save score.' });
    }
  });

  const { data: batchJudgeStatus } = useQuery({
    queryKey: ['speakingBatchJudgeStatus', activeExamId],
    queryFn: () => api.get(`/admin/exams/${activeExamId}/speaking/batch-judge-status`),
    enabled: Boolean(activeExamId),
    refetchInterval: (query: any) => (query?.state?.data?.running ? 3000 : false)
  });

  const batchJudgeMutation = useMutation({
    mutationFn: () => api.post(`/admin/exams/${activeExamId}/speaking/batch-judge`, { async: true }),
    onSuccess: (res: any) => {
      if (res?.async) {
        setFeedback({
          type: 'ok',
          msg: `OpenRouter started ${res?.totalBatches ?? 0} batch(es) in background. Results will appear as each batch finishes.`
        });
        queryClient.invalidateQueries({ queryKey: ['speakingBatchJudgeStatus', activeExamId] });
      } else {
        const details = [
          `OpenRouter graded ${res?.judgedCount ?? 0} answer(s) in ${res?.batchesProcessed ?? 0} batch(es)`,
          res?.ungradedCount > 0 ? `${res.ungradedCount} ungraded` : null,
          res?.contradictionCount > 0 ? `${res.contradictionCount} contradiction(s)` : null,
          res?.mismatchCount > 0 ? `${res.mismatchCount} MiniLM mismatch(es)` : null,
          'ready for your approval.'
        ].filter(Boolean).join(' · ');
        setFeedback({ type: 'ok', msg: details });
      }
      queryClient.invalidateQueries({ queryKey: ['speakingReviews', activeExamId] });
      queryClient.invalidateQueries({ queryKey: ['speakingScoringStatus', activeExamId] });
    },
    onError: (err: any) => {
      setFeedback({ type: 'err', msg: err?.message || 'OpenRouter batch judging is not available right now.' });
    }
  });

  const deleteAudioMutation = useMutation({
    mutationFn: () => api.delete(`/admin/exams/${activeExamId}/speaking/audio`),
    onSuccess: (res: any) => {
      setFeedback({ type: 'ok', msg: `Removed ${res?.deletedCount ?? 0} audio recording(s) to free up space.` });
      queryClient.invalidateQueries({ queryKey: ['speakingReviews', activeExamId] });
    },
    onError: (err: any) => {
      setFeedback({ type: 'err', msg: err?.message || 'Failed to delete audio backups' });
    }
  });

  const retryFailedMutation = useMutation({
    mutationFn: () => api.post(`/admin/exams/${activeExamId}/speaking/retry-failed`),
    onSuccess: (res: any) => {
      setFeedback({ type: 'ok', msg: `Trying again for ${res?.retriedCount ?? 0} answer(s).` });
      queryClient.invalidateQueries({ queryKey: ['speakingScoringStatus', activeExamId] });
      queryClient.invalidateQueries({ queryKey: ['speakingReviews', activeExamId] });
    },
    onError: (err: any) => {
      setFeedback({ type: 'err', msg: err.message || 'Failed to retry failed answers' });
    }
  });

  const reviews: ReviewItem[] = reviewsData?.reviews || [];
  const counts = statusData?.counts || { pending: 0, processing: 0, review: 0, final: 0, failed: 0, total: 0 };
  const warningFlagsOf = (r: ReviewItem) => (r.pointResults?.flags || []).filter(f => f !== 'llm_judged');
  const cleanReviewables = reviews.filter(r => r.status === 'review' && warningFlagsOf(r).length === 0 && r.suggestedScore != null);

  // Group all spoken answers by student for scalable 50-200 student table view
  const studentGroupsMap = new Map<string, {
    studentId: string;
    rollNo: string;
    studentName: string;
    items: ReviewItem[];
    finalCount: number;
    reviewCount: number;
    flaggedCount: number;
    failedCount: number;
    earned: number;
    maxTotal: number;
  }>();

  for (const item of reviews) {
    let g = studentGroupsMap.get(item.studentId);
    if (!g) {
      g = {
        studentId: item.studentId,
        rollNo: item.rollNo,
        studentName: item.studentName,
        items: [],
        finalCount: 0,
        reviewCount: 0,
        flaggedCount: 0,
        failedCount: 0,
        earned: 0,
        maxTotal: 0
      };
      studentGroupsMap.set(item.studentId, g);
    }
    g.items.push(item);
    g.maxTotal += item.maxMarks;
    g.earned += item.finalScore ?? item.suggestedScore ?? 0;
    if (item.status === 'final') g.finalCount += 1;
    if (item.status === 'review') g.reviewCount += 1;
    if (item.status === 'failed') g.failedCount += 1;
    if (warningFlagsOf(item).length > 0) g.flaggedCount += 1;
  }

  const allStudentGroups = Array.from(studentGroupsMap.values()).sort((a, b) => {
    // Risk-first: students with pending review or flags come first, then by roll number
    if (a.reviewCount !== b.reviewCount) return b.reviewCount - a.reviewCount;
    if (a.flaggedCount !== b.flaggedCount) return b.flaggedCount - a.flaggedCount;
    return a.rollNo.localeCompare(b.rollNo);
  });

  const filteredStudentGroups = allStudentGroups.filter(g => {
    if (statusFilter === 'flagged' && g.flaggedCount === 0) return false;
    if (statusFilter === 'review' && g.reviewCount === 0) return false;
    if (statusFilter === 'final' && g.finalCount < g.items.length) return false;
    if (statusFilter === 'failed' && g.failedCount === 0) return false;
    const q = searchQuery.trim().toLowerCase();
    if (!q) return true;
    return (
      g.rollNo.toLowerCase().includes(q) ||
      g.studentName.toLowerCase().includes(q) ||
      g.items.some(i => i.topic.toLowerCase().includes(q) || i.questionBody.toLowerCase().includes(q))
    );
  });

  const selectedStudentIdx = selectedStudentId
    ? filteredStudentGroups.findIndex(g => g.studentId === selectedStudentId)
    : -1;
  const activeStudent = selectedStudentIdx >= 0 ? filteredStudentGroups[selectedStudentIdx] : null;

  const handleBulkApproveClean = async () => {
    if (cleanReviewables.length === 0) return;
    const confirmed = await confirm(`Confirm suggested scores for ${cleanReviewables.length} unflagged answer(s)?`, { title: 'Approve clean answers', confirmLabel: 'Approve All' });
    if (!confirmed) return;
    setBulkApproving(true);
    try {
      const res: any = await api.post(`/admin/exams/${activeExamId}/speaking/approve-clean`, {});
      setFeedback({ type: 'ok', msg: `Approved ${res?.approvedCount ?? 0} clean answer(s) and updated ${res?.attemptsRecomputed ?? 0} student result(s).` });
      queryClient.invalidateQueries({ queryKey: ['speakingReviews', activeExamId] });
      queryClient.invalidateQueries({ queryKey: ['speakingScoringStatus', activeExamId] });
      queryClient.invalidateQueries({ queryKey: ['speakingCalibration', activeExamId] });
    } catch (err: any) {
      setFeedback({ type: 'err', msg: err?.message || 'Could not approve clean answers.' });
    } finally {
      setBulkApproving(false);
    }
  };

  const exportCsv = () => {
    const header = [
      'RollNo', 'Name', 'QuestionNo', 'Topic', 'Type', 'Question', 'Status',
      'Suggested', 'Final', 'MaxMarks', 'DurationSec', 'HasAudio',
      'Flags', 'ReviewedBy', 'ReviewedAt', 'TeacherNote',
      'OriginalSTT', 'EditedTranscript', 'FinalTranscript'
    ];
    const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const lines = [header.join(',')];
    for (const g of filteredStudentGroups) {
      g.items.forEach((r, idx) => {
        lines.push([
          r.rollNo, r.studentName, `Q${idx + 1}`, r.topic, r.questionType, stripMdBold(r.questionBody), r.status,
          r.suggestedScore ?? '', r.finalScore ?? '', r.maxMarks,
          r.durationMs != null ? (r.durationMs / 1000).toFixed(1) : '',
          r.audioKey ? 'YES' : 'NO',
          (r.pointResults?.flags || []).join(';'),
          r.reviewedBy ?? '',
          r.reviewedAt ? new Date(r.reviewedAt).toLocaleString() : '',
          r.teacherNote ?? '',
          r.originalTranscript ?? '',
          r.editedTranscript ?? '',
          r.transcript ?? ''
        ].map(esc).join(','));
      });
    }
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `speaking-reviews-${activeExamId}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="flex items-center space-x-2.5">
            <h1 className="text-2xl font-bold text-[#2a2424]">Speaking Review</h1>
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
          <p className="text-sm text-neutral-500">
            Click any student to listen to their speaking answers and confirm their scores.
          </p>
        </div>

        <div className="flex items-center space-x-3">
          <select
            value={activeExamId}
            onChange={(e) => {
              setSelectedExamId(e.target.value);
              setSearchParams({ examId: e.target.value }, { replace: true });
              setSelectedStudentId(null);
              setFeedback(null);
            }}
            className="bg-white border border-red-200 rounded-lg px-3 py-2 text-sm"
          >
            {exams.map((ex: any) => (
              <option key={ex.id} value={ex.id}>
                {ex.title} ({ex.status})
              </option>
            ))}
          </select>

          <select
            value={scoringEngine}
            onChange={(e) => setScoringEngine(e.target.value as 'minilm' | 'openrouter')}
            className="bg-white border border-red-200 rounded-lg px-3 py-2 text-sm font-medium text-[#2a2424]"
            title="Choose scoring engine"
          >
            <option value="minilm">Engine: MiniLM (Local)</option>
            <option value="openrouter">Engine: OpenRouter (Batch LLM)</option>
          </select>

          <button
            type="button"
            disabled={
              !activeExamId ||
              statusData?.examStatus !== 'ended' ||
              (scoringEngine === 'minilm' && statusData?.pausedForLiveExam) ||
              startScoring.isPending ||
              batchJudgeMutation.isPending
            }
            onClick={() => {
              if (scoringEngine === 'openrouter') {
                batchJudgeMutation.mutate();
              } else {
                startScoring.mutate();
              }
            }}
            className="btn-primary btn-md"
          >
            {scoringEngine === 'openrouter'
              ? (batchJudgeMutation.isPending ? 'Judging Batches...' : 'Run OpenRouter Batches')
              : (startScoring.isPending ? 'Starting...' : statusData?.scoringActive ? 'Scoring Running...' : 'Run MiniLM Scoring')}
          </button>
        </div>
      </div>

      {feedback && (
        <div className={`px-4 py-2.5 rounded-lg text-sm border ${
          feedback.type === 'ok'
            ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
            : 'bg-red-50 border-red-200 text-red-800'
        }`}>
          {feedback.msg}
        </div>
      )}

      {batchJudgeStatus?.running && (
        <div className="bg-emerald-50 border border-emerald-200 text-emerald-900 px-4 py-2.5 rounded-lg text-sm flex items-center justify-between gap-3">
          <span>
            <strong>OpenRouter running in background:</strong> {batchJudgeStatus.batchesProcessed} / {batchJudgeStatus.totalBatches} batch(es) done · {batchJudgeStatus.judgedCount} graded so far.
          </span>
          <button
            type="button"
            onClick={() => queryClient.invalidateQueries({ queryKey: ['speakingReviews', activeExamId] })}
            className="btn-secondary btn-sm shrink-0"
          >
            Refresh
          </button>
        </div>
      )}

      {statusData?.pausedForLiveExam && (
        <div className="bg-amber-50 border border-amber-200 text-amber-900 px-4 py-3 rounded-lg text-sm">
          Scoring is paused because an exam is currently live.
        </div>
      )}

      {/* Summary & Overall % Bar */}
      {counts.total > 0 && (
        <div className="bg-white border border-red-100 rounded-xl p-4 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-semibold text-[#2a2424]">
              {allStudentGroups.length} student(s) · {counts.final} / {counts.total} answers finalized ({Math.round((counts.final / counts.total) * 100)}%)
            </span>
            <div className="flex flex-wrap items-center gap-2">
              {calibration?.reviewedPairs > 0 && (
                <span className="px-2 py-0.5 rounded-full bg-brand-50 text-brand-700 border border-red-100 font-medium">
                  Auto-grade match: {calibration.exactMatchPct}% (avg diff {calibration.avgAbsDelta})
                </span>
              )}
              {cleanReviewables.length > 0 && (
                <button type="button" onClick={handleBulkApproveClean} disabled={bulkApproving} className="btn-soft btn-sm">
                  {bulkApproving ? 'Approving...' : `Approve Clean (${cleanReviewables.length})`}
                </button>
              )}
              {counts.failed > 0 && (
                <button type="button" onClick={() => retryFailedMutation.mutate()} disabled={retryFailedMutation.isPending} className="btn-secondary btn-sm">
                  {retryFailedMutation.isPending ? 'Retrying...' : `Retry Failed (${counts.failed})`}
                </button>
              )}
              <button type="button" onClick={exportCsv} className="btn-secondary btn-sm">Download CSV</button>
              <button
                type="button"
                onClick={async () => {
                  const ok = await confirm('Delete all saved audio recordings for this test to free up space? Written answers and scores will be kept.', { title: 'Delete audio recordings', confirmLabel: 'Delete Audio', danger: true });
                  if (ok) {
                    deleteAudioMutation.mutate();
                  }
                }}
                disabled={deleteAudioMutation.isPending}
                className="btn-danger btn-sm"
              >
                {deleteAudioMutation.isPending ? 'Deleting...' : 'Delete Audio Files'}
              </button>
            </div>
          </div>
          <div className="w-full h-2 bg-red-50 rounded-full overflow-hidden border border-red-100">
            <div
              className="h-full bg-emerald-500 transition-all"
              style={{ width: `${Math.min(100, Math.round((counts.final / Math.max(counts.total, 1)) * 100))}%` }}
            />
          </div>
        </div>
      )}

      {/* Filter Tabs + Search */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-2">
          {([
            { id: 'all', label: `All Students (${allStudentGroups.length})` },
            { id: 'flagged', label: `Has Flags (${allStudentGroups.filter(g => g.flaggedCount > 0).length})` },
            { id: 'review', label: `Needs Review (${allStudentGroups.filter(g => g.reviewCount > 0).length})` },
            { id: 'final', label: `Completed (${allStudentGroups.filter(g => g.finalCount === g.items.length).length})` },
            { id: 'failed', label: `Failed (${allStudentGroups.filter(g => g.failedCount > 0).length})` }
          ] as const).map(tab => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setStatusFilter(tab.id)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors ${
                statusFilter === tab.id
                  ? 'bg-brand-600 text-white border-brand-600'
                  : 'bg-white text-[#2a2424] border-red-100 hover:bg-red-50'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <input
          type="text"
          value={searchQuery}
          onChange={e => setSearchQuery(e.target.value)}
          placeholder="Search roll no, name, or topic..."
          className="w-full max-w-xs px-3.5 py-1.5 border border-red-200 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-brand-500"
        />
      </div>

      {/* Compact Student Table (Scales cleanly to 50–200+ students) */}
      {isLoading ? (
        <div className="text-sm text-neutral-500">Loading spoken answers...</div>
      ) : filteredStudentGroups.length === 0 ? (
        <div className="bg-white border border-red-100 rounded-xl p-8 text-center text-neutral-500 text-sm">
          No students match this filter.
        </div>
      ) : (
        <div className="bg-white border border-red-100 rounded-xl overflow-hidden shadow-sm">
          <table className="w-full text-left text-sm">
            <thead className="bg-[#fcfafa] border-b border-red-100 text-xs uppercase text-neutral-500">
              <tr>
                <th className="py-3 px-4">#</th>
                <th className="py-3 px-4">Roll No</th>
                <th className="py-3 px-4">Student Name</th>
                <th className="py-3 px-4 text-center">Questions</th>
                <th className="py-3 px-4 text-center">Flags</th>
                <th className="py-3 px-4 text-center">Speaking Score</th>
                <th className="py-3 px-4 text-center">Status</th>
                <th className="py-3 px-4 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-red-50">
              {filteredStudentGroups.map((g, idx) => {
                const isDone = g.finalCount === g.items.length;
                return (
                  <tr
                    key={g.studentId}
                    tabIndex={0}
                    onClick={() => setSelectedStudentId(g.studentId)}
                    onKeyDown={(ev) => {
                      if (ev.key === 'Enter' || ev.key === ' ') {
                        ev.preventDefault();
                        setSelectedStudentId(g.studentId);
                      }
                    }}
                    className="hover:bg-red-50/40 cursor-pointer transition-colors focus:outline-none focus:ring-2 focus:ring-inset focus:ring-red-200"
                  >
                    <td className="py-3 px-4 font-mono text-xs text-neutral-600">{idx + 1}</td>
                    <td className="py-3 px-4 font-mono text-xs font-semibold text-[#2a2424]">{g.rollNo}</td>
                    <td className="py-3 px-4 font-medium text-[#2a2424]">{g.studentName}</td>
                    <td className="py-3 px-4 text-center font-mono text-xs">{g.finalCount} / {g.items.length}</td>
                    <td className="py-3 px-4 text-center">
                      {g.flaggedCount > 0 ? (
                        <span className="px-2 py-0.5 text-xs font-semibold rounded-full bg-amber-50 border border-amber-200 text-amber-800">
                          {g.flaggedCount} flagged
                        </span>
                      ) : (
                        <span className="text-xs text-neutral-600">—</span>
                      )}
                    </td>
                    <td className="py-3 px-4 text-center font-mono font-semibold text-[#2a2424]">
                      {g.earned.toFixed(1)} / {g.maxTotal}
                    </td>
                    <td className="py-3 px-4 text-center">
                      <span className={`px-2.5 py-0.5 text-xs font-semibold rounded-full border uppercase ${
                        isDone
                          ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                          : 'bg-brand-50 border-red-100 text-brand-700'
                      }`}>
                        {isDone ? 'Final' : `${g.reviewCount || g.items.length - g.finalCount} Pending`}
                      </span>
                    </td>
                    <td className="py-3 px-4 text-right">
                      <button
                        type="button"
                        onClick={(e) => { e.stopPropagation(); setSelectedStudentId(g.studentId); }}
                        className="btn-soft btn-sm"
                      >
                        Review ({g.items.length})
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Full-Screen Centered Popup Modal (Shows ALL speaking Qs for ONE student: Q1, Q2, Q3...) */}
      {activeStudent && (
        <div className="fixed inset-0 z-50 bg-neutral-900/55 backdrop-blur-[2px] flex items-center justify-center p-4 sm:p-6" onClick={() => setSelectedStudentId(null)}>
          <div
            className="bg-[#fcfafa] w-full max-w-5xl h-[92vh] rounded-2xl border border-red-200 shadow-2xl flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Overlay Header */}
            <div className="bg-white border-b border-red-100 px-6 py-4 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-lg font-bold text-[#2a2424]">
                  {activeStudent.studentName}
                  <span className="ml-2 font-mono text-xs text-neutral-500">({activeStudent.rollNo})</span>
                </h2>
                <p className="text-xs text-neutral-500">
                  {activeStudent.finalCount} / {activeStudent.items.length} finalized · Total: <strong>{activeStudent.earned.toFixed(1)} / {activeStudent.maxTotal}</strong>
                </p>
              </div>

              <div className="flex items-center space-x-2">
                <div className="flex items-center space-x-1 text-xs mr-2">
                  <span className="text-neutral-500">Speed:</span>
                  {[1, 1.25, 1.5, 2].map(rate => (
                    <button
                      key={rate}
                      type="button"
                      onClick={() => setPlaybackRate(rate)}
                      className={`px-2 py-0.5 rounded border font-mono ${playbackRate === rate ? 'bg-brand-600 text-white border-brand-600' : 'bg-white text-[#2a2424] border-red-100'}`}
                    >
                      {rate}x
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  disabled={selectedStudentIdx <= 0}
                  onClick={() => setSelectedStudentId(filteredStudentGroups[selectedStudentIdx - 1].studentId)}
                  className="btn-secondary btn-sm"
                >
                  ← Prev
                </button>
                <button
                  type="button"
                  disabled={selectedStudentIdx >= filteredStudentGroups.length - 1}
                  onClick={() => setSelectedStudentId(filteredStudentGroups[selectedStudentIdx + 1].studentId)}
                  className="btn-secondary btn-sm"
                >
                  Next →
                </button>
                <button
                  type="button"
                  aria-label="Close review"
                  onClick={() => setSelectedStudentId(null)}
                  className="btn-ghost btn-sm text-lg px-2.5"
                >
                  ✕
                </button>
              </div>
            </div>

            {/* Overlay Scrollable Body: Q1, Q2, Q3... */}
            <div className="flex-1 overflow-y-auto p-6 space-y-4">
              {activeStudent.items.map((item, qIdx) => {
                const flags = item.pointResults?.flags || [];
                const draftVal =
                  draftScores[item.id] !== undefined
                    ? draftScores[item.id]
                    : item.finalScore != null
                      ? String(item.finalScore)
                      : item.suggestedScore != null
                        ? String(item.suggestedScore)
                        : '0';

                return (
                  <div key={item.id} className="bg-white border border-red-100 rounded-xl p-5 space-y-3 shadow-sm">
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-red-50 pb-2.5">
                      <div className="flex items-center space-x-2">
                        <span className="px-2 py-0.5 rounded bg-brand-600 text-white text-xs font-mono font-bold">
                          Q{qIdx + 1}
                        </span>
                        <span className="text-xs font-semibold text-[#2a2424]">{item.topic} &bull; {item.questionType}</span>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className={`text-xs font-semibold px-2 py-0.5 rounded-full border uppercase ${
                          item.status === 'final'
                            ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                            : item.status === 'failed'
                              ? 'bg-red-50 border-red-200 text-red-700'
                              : 'bg-brand-50 border-red-100 text-brand-700'
                        }`}>
                          {item.status}
                        </span>
                        {flags.map(f => (
                          <span
                            key={f}
                            className={`text-xs font-medium px-2 py-0.5 rounded-full border ${
                              f === 'llm_judged'
                                ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                                : f === 'contradiction' || f === 'llm_minilm_mismatch'
                                ? 'bg-red-50 border-red-200 text-red-700'
                                : 'bg-amber-50 border-amber-200 text-amber-800'
                            }`}
                          >
                            {f === 'llm_judged' ? 'LLM verified' : f.replace(/_/g, ' ')}
                          </span>
                        ))}
                      </div>
                    </div>

                    <div className="text-sm font-medium text-[#2a2424]">{stripMdBold(item.questionBody)}</div>

                    <div className="bg-[#fcfafa] border border-red-100 rounded-lg p-3 text-sm text-[#2a2424] whitespace-pre-wrap space-y-2">
                      <div>
                        {item.transcript?.trim() ? item.transcript : <span className="italic text-neutral-600">No text captured — please listen to the recording</span>}
                      </div>
                      {item.originalTranscript && item.editedTranscript && item.originalTranscript !== item.editedTranscript && (
                        <div className="pt-2 border-t border-red-100 text-xs text-neutral-500">
                          <strong className="text-amber-800">First voice capture:</strong> {item.originalTranscript}
                        </div>
                      )}
                    </div>

                    {item.audioKey && (
                      <audio
                        controls
                        src={apiUrl(`/admin/speaking/${item.id}/audio`)}
                        onPlay={e => { e.currentTarget.playbackRate = playbackRate; }}
                        onLoadedMetadata={e => { e.currentTarget.playbackRate = playbackRate; }}
                        className="w-full h-9"
                      />
                    )}

                    {item.pointResults?.llmVerdict && (
                      <div className="bg-emerald-50/50 border border-emerald-200 rounded-lg p-3 text-xs space-y-1.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-semibold text-emerald-900">
                            LLM Judge ({item.pointResults.llmVerdict.model})
                          </span>
                          <div className="flex items-center gap-2 font-mono">
                            {typeof item.pointResults.minilmScore === 'number' && (
                              <span className="px-2 py-0.5 rounded bg-white border border-neutral-200 text-neutral-700">
                                MiniLM: {item.pointResults.minilmScore}/{item.maxMarks}
                              </span>
                            )}
                            <span className="px-2 py-0.5 rounded bg-emerald-100 border border-emerald-300 text-emerald-900 font-semibold">
                              LLM: {item.pointResults.llmVerdict.suggestedScore}/{item.maxMarks}
                            </span>
                          </div>
                        </div>
                        {item.pointResults.llmVerdict.shortFeedback && (
                          <p className="text-neutral-700">{item.pointResults.llmVerdict.shortFeedback}</p>
                        )}
                      </div>
                    )}

                    {Array.isArray(item.keyPoints) && item.keyPoints.length > 0 && (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        {item.keyPoints.map((kp, idx) => {
                          const match = item.pointResults?.points?.[idx];
                          const llmPoint = item.pointResults?.llmVerdict?.pointResults?.[idx];
                          return (
                            <div key={idx} className="bg-[#fcfafa] border border-red-100 rounded-lg p-2.5 text-xs space-y-0.5">
                              <div className="flex justify-between gap-2">
                                <span className="font-medium text-[#2a2424]">{kp.text}</span>
                                <span className="font-mono text-neutral-600 shrink-0">
                                  {llmPoint
                                    ? `${llmPoint.marks}/${kp.marks}`
                                    : match
                                    ? `${match.awardedMarks}/${kp.marks}`
                                    : `—/${kp.marks}`}
                                </span>
                              </div>
                              {llmPoint ? (
                                <div className="text-xs text-emerald-800">
                                  {llmPoint.status}{llmPoint.reason ? ` · ${llmPoint.reason}` : ''}
                                </div>
                              ) : match ? (
                                <div className="text-xs text-neutral-500">
                                  {match.status} &bull; match {match.similarity}
                                </div>
                              ) : null}
                              {Array.isArray(kp.alternatives) && kp.alternatives.length > 0 && (
                                <div className="pt-1 mt-1 border-t border-red-100/70 space-y-0.5">
                                  <span className="block text-xs font-semibold uppercase text-purple-700">
                                    Accepted Alternatives
                                  </span>
                                  {kp.alternatives.map((alt, ai) => (
                                    <p key={ai} className="text-xs text-neutral-600 leading-snug">
                                      &bull; {alt}
                                    </p>
                                  ))}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-red-50">
                      <div className="text-xs text-neutral-600">
                        Suggested:{' '}
                        <strong className="font-mono text-[#2a2424]">
                          {item.suggestedScore != null ? `${item.suggestedScore}/${item.maxMarks}` : 'Manual'}
                        </strong>
                        {item.reviewedBy && <span className="ml-2 text-emerald-700">✓ {item.reviewedBy}</span>}
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        {[
                          { label: '0', val: 0 },
                          { label: 'Half', val: Math.round((item.maxMarks / 2) * 100) / 100 },
                          { label: 'Full', val: item.maxMarks }
                        ].map(preset => (
                          <button
                            key={preset.label}
                            type="button"
                            onClick={() => setDraftScores(prev => ({ ...prev, [item.id]: String(preset.val) }))}
                            className="px-2.5 py-1.5 text-xs rounded-lg border border-red-200 bg-white hover:bg-red-50 font-medium"
                          >
                            {preset.label}
                          </button>
                        ))}
                        <input
                          type="text"
                          value={draftNotes[item.id] ?? item.teacherNote ?? ''}
                          onChange={e => setDraftNotes(prev => ({ ...prev, [item.id]: e.target.value }))}
                          placeholder="Note (optional)"
                          className="w-32 border border-red-200 rounded-lg px-2 py-1 text-xs"
                        />
                        <input
                          type="number"
                          step="0.5"
                          min="0"
                          max={item.maxMarks}
                          value={draftVal}
                          onChange={(e) => setDraftScores(prev => ({ ...prev, [item.id]: e.target.value }))}
                          className="w-16 border border-red-200 rounded-lg px-2 py-1 text-xs font-mono text-center"
                        />
                        <button
                          type="button"
                          disabled={confirmScore.isPending}
                          onClick={() => {
                            const val = Number(draftVal);
                            if (!Number.isFinite(val) || val < 0 || val > item.maxMarks) {
                              setFeedback({ type: 'err', msg: `Score must be between 0 and ${item.maxMarks}.` });
                              return;
                            }
                            confirmScore.mutate({
                              id: item.id,
                              finalScore: val,
                              teacherNote: draftNotes[item.id] ?? item.teacherNote ?? undefined
                            });
                          }}
                          className="btn-primary btn-sm"
                        >
                          Confirm
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
