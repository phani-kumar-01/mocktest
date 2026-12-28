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
}

export default function SpeakingReviewView() {
  const queryClient = useQueryClient();
  const [selectedExamId, setSelectedExamId] = useState<string>('');
  const [draftScores, setDraftScores] = useState<Record<string, string>>({});
  const [statusFilter, setStatusFilter] = useState<'all' | 'flagged' | 'review' | 'final' | 'failed'>('all');
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; msg: string } | null>(null);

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
    mutationFn: ({ id, finalScore }: { id: string; finalScore: number }) =>
      api.put(`/admin/speaking/${id}/review`, { finalScore }),
    onSuccess: () => {
      setFeedback({ type: 'ok', msg: 'Score saved and student result recalculated.' });
      queryClient.invalidateQueries({ queryKey: ['speakingReviews', activeExamId] });
      queryClient.invalidateQueries({ queryKey: ['speakingScoringStatus', activeExamId] });
    },
    onError: (err: any) => {
      setFeedback({ type: 'err', msg: err?.message || 'Failed to save score.' });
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
  const filteredReviews = reviews.filter(item => {
    if (statusFilter === 'all') return true;
    if (statusFilter === 'flagged') return (item.pointResults?.flags?.length || 0) > 0;
    return item.status === statusFilter;
  });
  const counts = statusData?.counts || { pending: 0, processing: 0, review: 0, final: 0, failed: 0, total: 0 };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-[#2a2424]">Speaking Review</h1>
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

      {/* Filter Tabs + Retry Failed */}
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

      {isLoading ? (
        <div className="text-sm text-neutral-500">Loading spoken answers...</div>
      ) : filteredReviews.length === 0 ? (
        <div className="bg-white border border-red-100 rounded-xl p-8 text-center text-neutral-500 text-sm">
          No spoken answers match this filter.
        </div>
      ) : (
        <div className="space-y-4">
          {filteredReviews.map(item => {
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

                {/* Audio Player */}
                {item.audioKey && (
                  <div>
                    <audio controls src={apiUrl(`/admin/speaking/${item.id}/audio`)} className="w-full max-w-md h-9" />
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

                  <div className="flex items-center space-x-2">
                    <label className="text-xs font-medium text-neutral-600">Final Score (0–{item.maxMarks}):</label>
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
                        confirmScore.mutate({ id: item.id, finalScore: val });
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
        </div>
      )}
    </div>
  );
}
