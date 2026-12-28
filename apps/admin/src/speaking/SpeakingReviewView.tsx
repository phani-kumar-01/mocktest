import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { api, apiUrl } from '../lib/api.js';

interface ReviewItem {
  id: string;
  attemptId: string;
  questionId: string;
  rollNo: string;
  studentName: string;
  questionBody: string;
  questionType: string;
  topic: string;
  maxMarks: number;
  keyPoints: { text: string; marks: number }[] | null;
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
  } | null;
  suggestedScore: number | null;
  finalScore: number | null;
  reviewedBy: string | null;
  reviewedAt: string | null;
  teacherNote?: string | null;
}

export default function SpeakingReviewView() {
  const queryClient = useQueryClient();
  const [selectedExamId, setSelectedExamId] = useState<string>('');
  const [draftScores, setDraftScores] = useState<Record<string, string>>({});
  const [draftNotes, setDraftNotes] = useState<Record<string, string>>({});
  const [statusFilter, setStatusFilter] = useState<'all' | 'flagged' | 'review' | 'final' | 'failed'>('all');
  const [groupByQuestion, setGroupByQuestion] = useState(false);
  const [playbackRate, setPlaybackRate] = useState<number>(1);
  const [searchQuery, setSearchQuery] = useState('');
  const [visibleLimit, setVisibleLimit] = useState(20);
  const [bulkApproving, setBulkApproving] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; msg: string } | null>(null);

  // Live Service 2 (ML Scorer & Analytics) health dot — Green = Connected, Red = Sleeping/Offline
  const { data: scorerHealth, refetch: refetchScorerHealth, isFetching: checkingScorer } = useQuery({
    queryKey: ['adminScorerHealth'],
    queryFn: () => api.get('/admin/scorer/health'),
    refetchInterval: 10000
  });

  const { data: examsData } = useQuery({
    queryKey: ['adminExams'],
    queryFn: () => api.get('/admin/exams')
  });

  const exams: any[] = Array.isArray(examsData) ? examsData : (examsData?.exams || []);
  const activeExamId = selectedExamId || exams[0]?.id || '';

  // Poll every 60s — also keeps free Render awake while scoring runs
  const { data: statusData } = useQuery({
    queryKey: ['speakingScoringStatus', activeExamId],
    queryFn: () => api.get(`/admin/exams/${activeExamId}/speaking/scoring-status`),
    enabled: Boolean(activeExamId),
    refetchInterval: 60_000
  });

  const { data: reviewsData, isLoading } = useQuery({
    queryKey: ['speakingReviews', activeExamId],
    queryFn: () => api.get(`/admin/exams/${activeExamId}/speaking/reviews`),
    enabled: Boolean(activeExamId)
  });

  const startScoring = useMutation({
    mutationFn: () => api.post(`/admin/exams/${activeExamId}/speaking/start-scoring`),
    onSuccess: () => {
      setFeedback({ type: 'ok', msg: 'Scoring started. Progress refreshes every 60 seconds.' });
      queryClient.invalidateQueries({ queryKey: ['speakingScoringStatus', activeExamId] });
    },
    onError: (err: any) => {
      setFeedback({ type: 'err', msg: err?.message || 'Could not start scoring.' });
    }
  });

  const confirmScore = useMutation({
    mutationFn: ({ id, finalScore, teacherNote }: { id: string; finalScore: number; teacherNote?: string }) =>
      api.put(`/admin/speaking/${id}/review`, { finalScore, teacherNote }),
    onSuccess: () => {
      setFeedback({ type: 'ok', msg: 'Score saved and student result recalculated.' });
      queryClient.invalidateQueries({ queryKey: ['speakingReviews', activeExamId] });
      queryClient.invalidateQueries({ queryKey: ['speakingScoringStatus', activeExamId] });
    },
    onError: (err: any) => {
      setFeedback({ type: 'err', msg: err?.message || 'Failed to save score.' });
    }
  });

  // Calibration stats (MiniLM vs teacher agreement)
  const { data: calibration } = useQuery({
    queryKey: ['speakingCalibration', activeExamId],
    queryFn: () => api.get(`/admin/exams/${activeExamId}/speaking/calibration`),
    enabled: Boolean(activeExamId)
  });

  const batchJudgeMutation = useMutation({
    mutationFn: () => api.post(`/admin/exams/${activeExamId}/speaking/batch-judge`),
    onSuccess: (res: any) => {
      setFeedback({ type: 'ok', msg: `Bulk LLM Judge graded ${res?.judgedCount ?? 0} answer(s) using anonymous A0542-style codes.` });
      queryClient.invalidateQueries({ queryKey: ['speakingReviews', activeExamId] });
    },
    onError: (err: any) => {
      setFeedback({ type: 'err', msg: err?.message || 'Bulk LLM Judge unavailable' });
    }
  });

  const deleteAudioMutation = useMutation({
    mutationFn: () => api.delete(`/admin/exams/${activeExamId}/speaking/audio`),
    onSuccess: (res: any) => {
      setFeedback({ type: 'ok', msg: `Deleted ${res?.deletedCount ?? 0} audio backup(s) to free storage.` });
      queryClient.invalidateQueries({ queryKey: ['speakingReviews', activeExamId] });
    },
    onError: (err: any) => {
      setFeedback({ type: 'err', msg: err?.message || 'Failed to delete audio backups' });
    }
  });

  const retryFailedMutation = useMutation({
    mutationFn: () => api.post(`/admin/exams/${activeExamId}/speaking/retry-failed`),
    onSuccess: (res: any) => {
      setFeedback({ type: 'ok', msg: `Re-queued ${res?.retriedCount ?? 0} failed answer(s) for scoring.` });
      queryClient.invalidateQueries({ queryKey: ['speakingScoringStatus', activeExamId] });
      queryClient.invalidateQueries({ queryKey: ['speakingReviews', activeExamId] });
    },
    onError: (err: any) => {
      setFeedback({ type: 'err', msg: err.message || 'Failed to retry failed answers' });
    }
  });

  const reviews: ReviewItem[] = reviewsData?.reviews || [];
  const cleanReviewables = reviews.filter(r => r.status === 'review' && (r.pointResults?.flags?.length || 0) === 0 && r.suggestedScore != null);

  const filteredReviews = reviews.filter(item => {
    if (statusFilter === 'flagged' && (item.pointResults?.flags?.length || 0) === 0) return false;
    if (statusFilter !== 'all' && statusFilter !== 'flagged' && item.status !== statusFilter) return false;
    const q = searchQuery.trim().toLowerCase();
    if (!q) return true;
    return (
      item.rollNo?.toLowerCase().includes(q) ||
      item.studentName?.toLowerCase().includes(q) ||
      item.topic?.toLowerCase().includes(q) ||
      item.questionBody?.toLowerCase().includes(q)
    );
  });
  const displayedReviews = (
    groupByQuestion
      ? [...filteredReviews].sort((a, b) => a.questionBody.localeCompare(b.questionBody))
      : filteredReviews
  ).slice(0, visibleLimit);

  const exportCsv = () => {
    const header = ['RollNo', 'Name', 'Topic', 'Type', 'Status', 'Suggested', 'Final', 'MaxMarks', 'Flags', 'TeacherNote', 'Transcript'];
    const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const lines = [
      header.join(','),
      ...filteredReviews.map(r => [
        r.rollNo, r.studentName, r.topic, r.questionType, r.status,
        r.suggestedScore ?? '', r.finalScore ?? '', r.maxMarks,
        (r.pointResults?.flags || []).join(';'), r.teacherNote ?? '', r.transcript ?? ''
      ].map(esc).join(','))
    ];
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `speaking-reviews-${activeExamId}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleBulkApproveClean = async () => {
    if (cleanReviewables.length === 0) return;
    if (!confirm(`Confirm suggested scores for ${cleanReviewables.length} unflagged answer(s)?`)) return;
    setBulkApproving(true);
    let ok = 0;
    try {
      for (const item of cleanReviewables) {
        await api.put(`/admin/speaking/${item.id}/review`, { finalScore: Number(item.suggestedScore) });
        ok += 1;
      }
      setFeedback({ type: 'ok', msg: `Approved ${ok} clean answer(s).` });
      queryClient.invalidateQueries({ queryKey: ['speakingReviews', activeExamId] });
      queryClient.invalidateQueries({ queryKey: ['speakingScoringStatus', activeExamId] });
    } catch (err: any) {
      setFeedback({ type: 'err', msg: err?.message || `Approved ${ok}, then hit an error.` });
    } finally {
      setBulkApproving(false);
    }
  };
  const counts = statusData?.counts || { pending: 0, processing: 0, review: 0, final: 0, failed: 0, total: 0 };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="flex items-center space-x-2.5">
            <h1 className="text-2xl font-bold text-[#2a2424]">Speaking Review</h1>
            <button
              type="button"
              onClick={() => refetchScorerHealth()}
              disabled={checkingScorer}
              title="Click to check / wake Service 2"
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
                  ? `Service 2 Online${scorerHealth.memoryMb ? ` (${scorerHealth.memoryMb.rss} MB)` : ''}`
                  : scorerHealth?.status === 'sleeping'
                  ? 'Service 2 Sleeping'
                  : 'Local Mode'}
              </span>
            </button>
          </div>
          <p className="text-sm text-neutral-500">
            Start post-exam scoring, inspect flagged transcripts &amp; audio, and confirm every final score before publishing.
          </p>
        </div>

        <div className="flex items-center space-x-3">
          <select
            value={activeExamId}
            onChange={(e) => {
              setSelectedExamId(e.target.value);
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

          <button
            type="button"
            disabled={!activeExamId || statusData?.examStatus !== 'ended' || statusData?.pausedForLiveExam || startScoring.isPending}
            onClick={() => startScoring.mutate()}
            className="btn-primary btn-md"
          >
            {startScoring.isPending ? 'Starting...' : 'Start Scoring'}
          </button>
        </div>
      </div>

      {feedback && (
        <div className={`px-4 py-3 rounded-lg border text-sm ${
          feedback.type === 'ok'
            ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
            : 'bg-red-50 border-red-200 text-red-800'
        }`}>
          {feedback.msg}
        </div>
      )}

      {statusData?.pausedForLiveExam && (
        <div className="bg-amber-50 border border-amber-200 text-amber-900 px-4 py-3 rounded-lg text-sm">
          Scoring is paused because an exam is currently live.
        </div>
      )}

      {/* Progress Summary */}
      <div className="grid grid-cols-2 sm:grid-cols-6 gap-3">
        {[
          { label: 'Total', value: counts.total },
          { label: 'Pending', value: counts.pending },
          { label: 'Processing', value: counts.processing },
          { label: 'Needs Review', value: counts.review },
          { label: 'Final', value: counts.final },
          { label: 'Failed', value: counts.failed }
        ].map(stat => (
          <div key={stat.label} className="bg-white border border-red-100 rounded-lg p-3 text-center">
            <div className="text-xl font-bold text-[#2a2424]">{stat.value}</div>
            <div className="text-[11px] uppercase tracking-wide text-neutral-500 font-medium">{stat.label}</div>
          </div>
        ))}
      </div>

      {/* Overall % Complete Progress Bar + Calibration + Utility Actions */}
      {counts.total > 0 && (
        <div className="bg-white border border-red-100 rounded-xl p-4 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-semibold text-[#2a2424]">
              Scoring &amp; Review Progress: {counts.final} / {counts.total} finalized ({Math.round((counts.final / counts.total) * 100)}%)
            </span>
            <div className="flex flex-wrap items-center gap-2">
              {calibration?.reviewedPairs > 0 && (
                <span className="px-2 py-0.5 rounded-full bg-brand-50 text-brand-700 border border-red-100 font-medium">
                  Model agreement: {calibration.exactMatchPct}% (avg Δ {calibration.avgAbsDelta})
                </span>
              )}
              <button type="button" onClick={() => batchJudgeMutation.mutate()} disabled={batchJudgeMutation.isPending} className="btn-soft btn-sm">
                {batchJudgeMutation.isPending ? 'Judging...' : 'Bulk LLM Judge'}
              </button>
              <button type="button" onClick={exportCsv} className="btn-secondary btn-sm">Export CSV</button>
              <button
                type="button"
                onClick={() => {
                  if (confirm('Delete all stored speaking audio backups for this exam to free Neon storage? Transcripts and scores are kept.')) {
                    deleteAudioMutation.mutate();
                  }
                }}
                disabled={deleteAudioMutation.isPending}
                className="btn-danger btn-sm"
              >
                {deleteAudioMutation.isPending ? 'Deleting...' : 'Clean Audio'}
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

      {/* Search + Filter Tabs + Bulk Actions (scales to 100+ students) */}
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap gap-2">
            {([
              { id: 'all', label: `All (${reviews.length})` },
              { id: 'flagged', label: `Flagged (${reviews.filter(r => (r.pointResults?.flags?.length || 0) > 0).length})` },
              { id: 'review', label: `Needs Review (${counts.review})` },
              { id: 'final', label: `Final (${counts.final})` },
              { id: 'failed', label: `Failed (${counts.failed})` }
            ] as const).map(tab => (
              <button
                key={tab.id}
                type="button"
                onClick={() => { setStatusFilter(tab.id); setVisibleLimit(20); }}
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

          <div className="flex flex-wrap items-center gap-2">
            {cleanReviewables.length > 0 && (
              <button
                type="button"
                onClick={handleBulkApproveClean}
                disabled={bulkApproving}
                className="btn-soft btn-sm"
              >
                {bulkApproving ? 'Approving...' : `Approve Clean (${cleanReviewables.length})`}
              </button>
            )}
            {counts.failed > 0 && (
              <button
                type="button"
                onClick={() => retryFailedMutation.mutate()}
                disabled={retryFailedMutation.isPending}
                className="btn-secondary btn-sm"
              >
                {retryFailedMutation.isPending ? 'Retrying...' : `Retry Failed (${counts.failed})`}
              </button>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <input
            type="text"
            value={searchQuery}
            onChange={e => { setSearchQuery(e.target.value); setVisibleLimit(20); }}
            placeholder="Search by roll number, student name, topic, or question..."
            className="w-full max-w-md px-3.5 py-2 border border-red-200 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-brand-500"
          />
          <button
            type="button"
            onClick={() => setGroupByQuestion(g => !g)}
            className={groupByQuestion ? 'btn-soft btn-sm border-brand-500' : 'btn-secondary btn-sm'}
          >
            {groupByQuestion ? 'Grouped by Question' : 'Group by Question'}
          </button>
          <div className="flex items-center space-x-1 text-xs">
            <span className="text-neutral-500">Speed:</span>
            {[1, 1.25, 1.5, 2].map(rate => (
              <button
                key={rate}
                type="button"
                onClick={() => setPlaybackRate(rate)}
                className={`px-2 py-1 rounded border font-mono ${playbackRate === rate ? 'bg-brand-600 text-white border-brand-600' : 'bg-white text-[#2a2424] border-red-100'}`}
              >
                {rate}x
              </button>
            ))}
          </div>
        </div>
      </div>

      {isLoading ? (
        <div className="text-sm text-neutral-500">Loading spoken answers...</div>
      ) : displayedReviews.length === 0 ? (
        <div className="bg-white border border-red-100 rounded-xl p-8 text-center text-neutral-500 text-sm">
          No spoken answers match this filter.
        </div>
      ) : (
        <div className="space-y-4">
          {displayedReviews.map(item => {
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
              <div key={item.id} className="bg-white border border-red-100 rounded-xl p-5 space-y-4 shadow-sm">
                <div className="flex flex-wrap items-start justify-between gap-2 border-b border-red-50 pb-3">
                  <div>
                    <div className="font-semibold text-[#2a2424]">
                      {item.studentName} <span className="font-mono text-xs text-neutral-500">({item.rollNo})</span>
                    </div>
                    <div className="text-xs text-neutral-500 mt-0.5">{item.topic} &bull; {item.questionType}</div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={`text-[11px] font-semibold px-2.5 py-0.5 rounded-full border uppercase ${
                      item.status === 'final'
                        ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                        : item.status === 'failed'
                          ? 'bg-red-50 border-red-200 text-red-700'
                          : 'bg-brand-50 border-red-100 text-brand-700'
                    }`}>
                      {item.status}
                    </span>
                    {flags.map(f => (
                      <span key={f} className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-amber-50 border border-amber-200 text-amber-800">
                        {f.replace(/_/g, ' ')}
                      </span>
                    ))}
                    {item.sttError && (
                      <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-amber-50 border border-amber-200 text-amber-900">
                        STT: {item.sttError}
                      </span>
                    )}
                  </div>
                </div>

                <div className="text-sm font-medium text-[#2a2424]">{item.questionBody}</div>

                {/* Transcript (with original vs edited notice if changed) */}
                <div className="bg-[#fcfafa] border border-red-100 rounded-lg p-3 text-sm text-[#2a2424] whitespace-pre-wrap space-y-2">
                  <div>
                    {item.transcript?.trim() ? item.transcript : <span className="italic text-neutral-400">Empty transcript — review audio manually</span>}
                  </div>
                  {item.originalTranscript && item.editedTranscript && item.originalTranscript !== item.editedTranscript && (
                    <div className="pt-2 border-t border-red-100 text-xs text-neutral-500">
                      <strong className="text-amber-800">Original STT:</strong> {item.originalTranscript}
                    </div>
                  )}
                </div>

                {/* Audio Player with Playback Speed */}
                {item.audioKey && (
                  <div>
                    <audio
                      controls
                      src={apiUrl(`/admin/speaking/${item.id}/audio`)}
                      onPlay={e => { e.currentTarget.playbackRate = playbackRate; }}
                      onLoadedMetadata={e => { e.currentTarget.playbackRate = playbackRate; }}
                      className="w-full max-w-md h-9"
                    />
                  </div>
                )}

                {/* Key Points Breakdown */}
                {Array.isArray(item.keyPoints) && item.keyPoints.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-semibold uppercase tracking-wide text-neutral-500">Key Points</div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                      {item.keyPoints.map((kp, idx) => {
                        const match = item.pointResults?.points?.[idx];
                        return (
                          <div key={idx} className="bg-white border border-red-100 rounded-lg p-2.5 text-xs space-y-1">
                            <div className="flex justify-between gap-2">
                              <span className="font-medium text-[#2a2424]">{kp.text}</span>
                              <span className="font-mono text-neutral-600 shrink-0">
                                {match ? `${match.awardedMarks}/${kp.marks}` : `—/${kp.marks}`}
                              </span>
                            </div>
                            {match && (
                              <div className="text-[11px] text-neutral-500">
                                Status: <strong>{match.status}</strong> &bull; Similarity: {match.similarity}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Score Editor */}
                <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-red-50">
                  <div className="text-xs text-neutral-600">
                    Suggested Score:{' '}
                    <strong className="font-mono text-[#2a2424]">
                      {item.suggestedScore != null ? `${item.suggestedScore} / ${item.maxMarks}` : 'Manual review required'}
                    </strong>
                    {item.reviewedBy && (
                      <span className="ml-3 text-emerald-700">Confirmed by {item.reviewedBy}</span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {[
                      { label: '0', val: 0 },
                      { label: 'Half', val: Math.round((item.maxMarks / 2) * 100) / 100 },
                      { label: 'Full', val: item.maxMarks }
                    ].map(preset => (
                      <button
                        key={preset.label}
                        type="button"
                        onClick={() => setDraftScores(prev => ({ ...prev, [item.id]: String(preset.val) }))}
                        className="px-2 py-1 text-xs rounded border border-red-200 bg-white hover:bg-red-50 font-medium"
                      >
                        {preset.label}
                      </button>
                    ))}
                    <input
                      type="text"
                      value={draftNotes[item.id] ?? item.teacherNote ?? ''}
                      onChange={e => setDraftNotes(prev => ({ ...prev, [item.id]: e.target.value }))}
                      placeholder="Note (optional)"
                      className="w-36 border border-red-200 rounded-lg px-2 py-1 text-xs"
                    />
                    <input
                      type="number"
                      step="0.5"
                      min="0"
                      max={item.maxMarks}
                      value={draftVal}
                      onChange={(e) => setDraftScores(prev => ({ ...prev, [item.id]: e.target.value }))}
                      className="w-20 border border-red-200 rounded-lg px-2 py-1 text-sm font-mono text-center"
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
                      Confirm Score
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
          {filteredReviews.length > visibleLimit && (
            <div className="text-center pt-2">
              <button
                type="button"
                onClick={() => setVisibleLimit(l => l + 20)}
                className="btn-secondary btn-md"
              >
                Show More ({filteredReviews.length - visibleLimit} remaining)
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
