import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api.js';
import { useFeedback } from '../components/Feedback.js';

interface ExamKeyPoint {
  text: string;
  marks: number;
  alternatives?: string[];
}

interface PreviewQuestion {
  id: string;
  topic: string;
  subtopic?: string | null;
  concept?: string | null;
  setName?: string | null;
  bodyMd: string;
  codeSnippet?: string | null;
  codeLang?: string | null;
  type: 'mcq' | 'speak' | 'choose_explain' | 'typing' | string;
  explainOn?: string | null;
  prepSeconds?: number | null;
  speakSeconds?: number | null;
  keyPoints?: ExamKeyPoint[] | null;
  optionA?: string | null;
  optionB?: string | null;
  optionC?: string | null;
  optionD?: string | null;
  correct?: string | null;
  marks?: string | number | null;
  negative?: string | number | null;
  explanationMd?: string | null;
}

interface ExamPreviewResponse {
  examId: string;
  sourceFilename?: string | null;
  total: number;
  topics: Array<{ topic: string; count: number }>;
  questions: PreviewQuestion[];
}

interface ExamPreviewModalProps {
  exam: any;
  onClose: () => void;
}

const TYPE_LABEL: Record<string, string> = {
  mcq: 'MCQ',
  speak: 'SPEAKING',
  choose_explain: 'CHOOSE & EXPLAIN',
  typing: 'TYPING'
};

const TYPE_BADGE: Record<string, string> = {
  mcq: 'bg-blue-50 text-blue-700 border-blue-200',
  speak: 'bg-purple-50 text-purple-700 border-purple-200',
  choose_explain: 'bg-amber-50 text-amber-800 border-amber-200',
  typing: 'bg-teal-50 text-teal-700 border-teal-200'
};

export default function ExamPreviewModal({ exam, onClose }: ExamPreviewModalProps) {
  const { notify, confirm } = useFeedback();
  const [search, setSearch] = useState('');
  const [selectedTopic, setSelectedTopic] = useState<string>('ALL');
  const [showAnswers, setShowAnswers] = useState(true);
  const [editingQ, setEditingQ] = useState<PreviewQuestion | null>(null);
  const [editBody, setEditBody] = useState('');
  const [editMarks, setEditMarks] = useState('');
  const [editPrep, setEditPrep] = useState('');
  const [editSpeak, setEditSpeak] = useState('');
  const [editExplanation, setEditExplanation] = useState('');
  const [isSavingQ, setIsSavingQ] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !editingQ) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [editingQ, onClose]);

  const { data, isLoading, error, refetch } = useQuery<ExamPreviewResponse>({
    queryKey: ['adminExamQuestionsPreview', exam.id],
    queryFn: () => api.get(`/admin/exams/${exam.id}/questions`)
  });

  const handleOpenEditQ = (q: PreviewQuestion) => {
    setEditingQ(q);
    setEditBody(q.bodyMd || '');
    setEditMarks(String(q.marks ?? 1));
    setEditPrep(String(q.prepSeconds ?? 30));
    setEditSpeak(String(q.speakSeconds ?? 120));
    setEditExplanation(q.explanationMd || '');
  };

  const handleSaveQ = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingQ) return;
    setIsSavingQ(true);
    try {
      await api.put(`/admin/exams/${exam.id}/questions/${editingQ.id}`, {
        bodyMd: editBody.trim(),
        marks: Number(editMarks || 1),
        prepSeconds: Number(editPrep || 0),
        speakSeconds: Number(editSpeak || 60),
        explanationMd: editExplanation.trim() || null
      });
      setEditingQ(null);
      await refetch();
    } catch (err: any) {
      notify(err?.message || 'Could not update question', 'error');
    } finally {
      setIsSavingQ(false);
    }
  };

  const handleDeleteQ = async (q: PreviewQuestion, displayNum: number) => {
    const ok = await confirm(`Delete Q${displayNum} from "${exam.title}"?`, { title: 'Delete question', confirmLabel: 'Delete', danger: true });
    if (!ok) return;
    try {
      await api.delete(`/admin/exams/${exam.id}/questions/${q.id}`);
      await refetch();
      notify(`Deleted Q${displayNum}.`, 'success');
    } catch (err: any) {
      notify(err?.message || 'Could not delete question', 'error');
    }
  };

  const questions = data?.questions || [];

  const totalMarks = useMemo(
    () => questions.reduce((sum, q) => sum + Number(q.marks || 0), 0),
    [questions]
  );

  const typeCounts = useMemo(() => {
    const map: Record<string, number> = {};
    for (const q of questions) {
      map[q.type] = (map[q.type] || 0) + 1;
    }
    return map;
  }, [questions]);

  const filteredQuestions = useMemo(() => {
    const term = search.trim().toLowerCase();
    return questions.filter(q => {
      if (selectedTopic !== 'ALL' && q.topic !== selectedTopic) return false;
      if (!term) return true;
      const kpText = Array.isArray(q.keyPoints)
        ? q.keyPoints.map(k => `${k.text} ${(k.alternatives || []).join(' ')}`).join(' ')
        : '';
      const haystack = [
        q.topic,
        q.subtopic || '',
        q.bodyMd,
        q.optionA || '',
        q.optionB || '',
        q.optionC || '',
        q.optionD || '',
        q.explanationMd || '',
        kpText
      ].join(' ').toLowerCase();
      return haystack.includes(term);
    });
  }, [questions, search, selectedTopic]);

  return (
    <div
      className="fixed inset-0 bg-neutral-900/55 backdrop-blur-[2px] z-50 flex items-center justify-center p-3 sm:p-6"
      onClick={onClose}
    >
      <div
        className="bg-white rounded-2xl w-full max-w-5xl max-h-[92vh] flex flex-col border border-red-100 shadow-2xl overflow-hidden text-[#2a2424]"
        onClick={e => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-6 py-4 border-b border-red-100 bg-white shrink-0 flex items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-lg font-bold text-[#2a2424] truncate">{exam.title}</h3>
              <span className="px-2 py-0.5 text-xs font-semibold uppercase rounded-full bg-neutral-100 text-neutral-700 border border-neutral-200">
                {exam.status}
              </span>
            </div>
            <p className="text-xs text-neutral-500 mt-1">
              {questions.length} questions • {Number(totalMarks.toFixed(2))} total marks • Time: {exam.durationMinutes}m ({exam.joinPolicy === 'FIXED_END' ? 'Same End Time' : 'Full Time'})
              {Object.entries(typeCounts).map(([t, c]) => (
                <span key={t} className="ml-2 font-semibold text-[#2a2424]">
                  • {c} {TYPE_LABEL[t] || t.toUpperCase()}
                </span>
              ))}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="btn-ghost btn-sm text-lg px-2.5 shrink-0"
            aria-label="Close preview"
          >
            ✕
          </button>
        </div>

        {/* Toolbar */}
        <div className="px-6 py-3 border-b border-red-100 bg-[#fcfafa] shrink-0 space-y-2.5">
          <div className="flex flex-col sm:flex-row gap-2.5 sm:items-center justify-between">
            <input
              type="text"
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder="Search questions, options, key points, or alternatives..."
              className="w-full sm:max-w-md px-3.5 py-2 border border-red-200 rounded-lg text-xs bg-white focus:outline-none focus:ring-2 focus:ring-red-100 focus:border-brand-500"
            />
            <div className="flex items-center gap-3 shrink-0">
              <span className="text-xs text-neutral-500">
                Showing <strong className="text-[#2a2424]">{filteredQuestions.length}</strong> / {questions.length}
              </span>
              <button
                type="button"
                onClick={() => setShowAnswers(v => !v)}
                className={showAnswers ? 'btn-soft btn-sm' : 'btn-secondary btn-sm'}
              >
                {showAnswers ? 'Hide Answers & Rubrics' : 'Show Answers & Rubrics'}
              </button>
            </div>
          </div>

          {(data?.topics?.length || 0) > 1 && (
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() => setSelectedTopic('ALL')}
                className={`px-2.5 py-1 rounded-full text-xs font-semibold border transition-colors ${
                  selectedTopic === 'ALL'
                    ? 'bg-brand-600 text-white border-brand-600'
                    : 'bg-white text-neutral-700 border-red-200 hover:bg-red-50'
                }`}
              >
                All ({questions.length})
              </button>
              {data!.topics.map(t => (
                <button
                  key={t.topic}
                  type="button"
                  onClick={() => setSelectedTopic(t.topic)}
                  className={`px-2.5 py-1 rounded-full text-xs font-semibold border transition-colors ${
                    selectedTopic === t.topic
                      ? 'bg-brand-600 text-white border-brand-600'
                      : 'bg-white text-neutral-700 border-red-200 hover:bg-red-50'
                  }`}
                >
                  {t.topic} ({t.count})
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Questions List */}
        <div className="flex-1 overflow-y-auto px-6 py-4 space-y-4 bg-neutral-50/60">
          {isLoading ? (
            <div className="p-10 text-center text-sm text-neutral-500">Loading test questions...</div>
          ) : error ? (
            <div className="p-6 bg-red-50 border border-red-200 rounded-xl text-sm text-red-700">
              Failed to load questions: {(error as Error).message}
            </div>
          ) : filteredQuestions.length === 0 ? (
            <div className="p-10 text-center text-sm text-neutral-500">
              {questions.length === 0 ? 'No questions added to this test yet.' : 'No questions match your search.'}
            </div>
          ) : (
            filteredQuestions.map((q, idx) => {
              const correctKey = (q.correct || '').toLowerCase();
              const hasOptions = Boolean(q.optionA || q.optionB || q.optionC || q.optionD);
              const kps = Array.isArray(q.keyPoints) ? q.keyPoints : [];

              return (
                <div
                  key={q.id}
                  className="bg-white rounded-xl border border-red-100 shadow-sm p-5 space-y-3"
                >
                  {/* Card Meta */}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="px-2 py-0.5 rounded-md bg-neutral-900 text-white text-xs font-bold">
                        Q{idx + 1}
                      </span>
                      <span className={`px-2 py-0.5 rounded-full border text-xs font-bold uppercase ${TYPE_BADGE[q.type] || 'bg-neutral-100 text-neutral-700 border-neutral-200'}`}>
                        {TYPE_LABEL[q.type] || q.type}
                      </span>
                      {q.concept === 'IMPORTANT' && (
                        <span className="px-2 py-0.5 rounded-full border bg-red-50 text-red-700 border-red-200 text-xs font-bold uppercase">
                          ★ Important
                        </span>
                      )}
                      <span className="text-xs text-neutral-500">
                        {q.topic}{q.subtopic ? ` • ${q.subtopic}` : ''}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      {(q.type === 'speak' || q.type === 'choose_explain') && (
                        <span className="px-2 py-0.5 rounded bg-neutral-100 text-neutral-700 font-medium">
                          Prep {q.prepSeconds ?? 30}s • Speak {q.speakSeconds ?? 120}s
                        </span>
                      )}
                      <span className="px-2 py-0.5 rounded bg-brand-50 text-brand-700 font-bold border border-red-100">
                        {Number(q.marks || 0)} marks
                      </span>
                      {Number(q.negative || 0) > 0 && (
                        <span className="text-red-600 font-medium">-{Number(q.negative)} neg</span>
                      )}
                      <button
                        type="button"
                        onClick={() => handleOpenEditQ(q)}
                        className="px-2.5 py-1.5 rounded-lg border border-red-200 bg-white hover:bg-red-50 text-xs font-semibold text-[#2a2424]"
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteQ(q, idx + 1)}
                        className="px-2.5 py-1.5 rounded-lg border border-red-200 bg-white hover:bg-red-50 text-xs font-semibold text-red-700"
                      >
                        Delete
                      </button>
                    </div>
                  </div>

                  {/* Question Body */}
                  <div className="text-sm font-medium text-[#2a2424] whitespace-pre-wrap leading-relaxed">
                    {q.bodyMd}
                  </div>

                  {q.codeSnippet && (
                    <pre className="p-3 rounded-lg bg-neutral-900 text-neutral-100 text-xs overflow-x-auto font-mono">
                      {q.codeSnippet}
                    </pre>
                  )}

                  {/* Options for MCQ / Choose & Explain */}
                  {hasOptions && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                      {([
                        ['a', q.optionA],
                        ['b', q.optionB],
                        ['c', q.optionC],
                        ['d', q.optionD]
                      ] as const).map(([key, val]) => {
                        if (!val) return null;
                        const isCorrect = showAnswers && correctKey === key;
                        return (
                          <div
                            key={key}
                            className={`px-3 py-2 rounded-lg border text-xs flex items-start justify-between gap-2 ${
                              isCorrect
                                ? 'bg-emerald-50 border-emerald-300 text-emerald-900 font-semibold'
                                : 'bg-[#fcfafa] border-neutral-200 text-neutral-700'
                            }`}
                          >
                            <span>
                              <strong className="uppercase mr-1.5">{key}.</strong>
                              {val}
                            </span>
                            {isCorrect && (
                              <span className="text-xs font-bold uppercase text-emerald-700 shrink-0">
                                ✓ Answer
                              </span>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {/* Speaking Key Points & Multi-Approach Alternatives */}
                  {showAnswers && kps.length > 0 && (
                    <div className="p-3.5 rounded-xl bg-purple-50/50 border border-purple-100 space-y-2">
                      <p className="text-xs font-bold uppercase tracking-wide text-purple-800">
                        Speaking Grading Points ({kps.length})
                      </p>
                      <ul className="space-y-2">
                        {kps.map((kp, ki) => (
                          <li key={ki} className="text-xs text-[#2a2424] bg-white rounded-lg border border-purple-100 px-3 py-2">
                            <div className="flex items-start justify-between gap-2">
                              <span className="font-medium leading-relaxed">
                                {ki + 1}. {kp.text}
                              </span>
                              <span className="px-1.5 py-0.5 rounded bg-purple-100 text-purple-800 text-xs font-bold shrink-0">
                                {Number(kp.marks)}m
                              </span>
                            </div>
                            {Array.isArray(kp.alternatives) && kp.alternatives.length > 0 && (
                              <div className="mt-1.5 pl-3 border-l-2 border-purple-200 space-y-1">
                                <span className="block text-xs font-semibold uppercase text-purple-700">
                                  Accepted Alternatives:
                                </span>
                                {kp.alternatives.map((alt, ai) => (
                                  <p key={ai} className="text-xs text-neutral-600 leading-snug">
                                    • {alt}
                                  </p>
                                ))}
                              </div>
                            )}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {/* Model Answer / Explanation */}
                  {showAnswers && q.explanationMd && (
                    <div className="p-3.5 rounded-xl bg-emerald-50/40 border border-emerald-200/70">
                      <p className="text-xs font-bold uppercase tracking-wide text-emerald-800 mb-1">
                        {q.type === 'speak' ? 'Model Answer & Notes' : 'Explanation'}
                      </p>
                      <p className="text-xs text-neutral-700 whitespace-pre-wrap leading-relaxed">
                        {q.explanationMd}
                      </p>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>

        {/* Footer */}
        <div className="px-6 py-3 border-t border-red-100 bg-white shrink-0 flex items-center justify-between">
          <p className="text-xs text-neutral-500">
            {data?.sourceFilename ? `Uploaded from: ${data.sourceFilename}` : 'Questions for this test'}
          </p>
          <button type="button" onClick={onClose} className="btn-secondary btn-sm">
            Close Preview
          </button>
        </div>
      </div>

      {/* Inline Edit Question Modal */}
      {editingQ && (
        <div
          className="fixed inset-0 bg-neutral-900/60 z-[60] flex items-center justify-center p-4"
          onClick={() => setEditingQ(null)}
        >
          <form
            onSubmit={handleSaveQ}
            onClick={e => e.stopPropagation()}
            className="bg-white rounded-xl max-w-xl w-full p-6 space-y-4 border border-red-100 shadow-2xl"
          >
            <h4 className="text-base font-bold text-[#2a2424]">Edit Question</h4>
            <div>
              <label className="block text-xs font-semibold mb-1">Question Prompt *</label>
              <textarea
                required
                rows={3}
                value={editBody}
                onChange={e => setEditBody(e.target.value)}
                className="w-full px-3 py-2 border border-red-200 rounded-lg text-xs"
              />
            </div>
            <div className="grid grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-semibold mb-1">Marks</label>
                <input
                  type="number"
                  step="0.5"
                  min="0.5"
                  value={editMarks}
                  onChange={e => setEditMarks(e.target.value)}
                  className="w-full px-3 py-2 border border-red-200 rounded-lg text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold mb-1">Prep (s)</label>
                <input
                  type="number"
                  min="0"
                  value={editPrep}
                  onChange={e => setEditPrep(e.target.value)}
                  className="w-full px-3 py-2 border border-red-200 rounded-lg text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold mb-1">Speak (s)</label>
                <input
                  type="number"
                  min="10"
                  value={editSpeak}
                  onChange={e => setEditSpeak(e.target.value)}
                  className="w-full px-3 py-2 border border-red-200 rounded-lg text-xs"
                />
              </div>
            </div>
            <div>
              <label className="block text-xs font-semibold mb-1">Model Answer / Explanation</label>
              <textarea
                rows={4}
                value={editExplanation}
                onChange={e => setEditExplanation(e.target.value)}
                className="w-full px-3 py-2 border border-red-200 rounded-lg text-xs"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2 border-t border-red-100">
              <button type="button" onClick={() => setEditingQ(null)} className="btn-secondary btn-sm">
                Cancel
              </button>
              <button type="submit" disabled={isSavingQ} className="btn-primary btn-sm">
                {isSavingQ ? 'Saving...' : 'Save Question'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
