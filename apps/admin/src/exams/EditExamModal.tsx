import { useEffect, useState } from 'react';
import { api } from '../lib/api.js';

interface EditExamModalProps {
  exam: any;
  onClose: () => void;
  onSaved: () => void;
}

export default function EditExamModal({ exam, onClose, onSaved }: EditExamModalProps) {
  const isLive = exam.status === 'live';

  const [title, setTitle] = useState(exam.title || '');
  const [subject, setSubject] = useState(exam.subject || '');
  const [durationMinutes, setDurationMinutes] = useState(Number(exam.durationMinutes || 45));
  const [joinPolicy, setJoinPolicy] = useState<'FIXED_END' | 'FULL_DURATION'>(
    exam.joinPolicy === 'FIXED_END' ? 'FIXED_END' : 'FULL_DURATION'
  );
  const [lateJoinCutoffMinutes, setLateJoinCutoffMinutes] = useState<string>(
    exam.lateJoinCutoffMinutes != null ? String(exam.lateJoinCutoffMinutes) : ''
  );
  const [batchFilter, setBatchFilter] = useState(exam.batchFilter || '');
  const [questionsPerStudent, setQuestionsPerStudent] = useState<string>(
    exam.questionsPerStudent > 0 ? String(exam.questionsPerStudent) : ''
  );
  const [examMax, setExamMax] = useState<string>(String(exam.examMax ?? 100));
  const [passTotal, setPassTotal] = useState<string>(String(exam.passTotal ?? 40));
  const [shuffleQuestions, setShuffleQuestions] = useState(Boolean(exam.shuffleQuestions));
  const [shuffleOptions, setShuffleOptions] = useState(Boolean(exam.shuffleOptions));
  const [negativeMarking, setNegativeMarking] = useState(Boolean(exam.negativeMarking));
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isSaving) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isSaving, onClose]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setIsSaving(true);
    try {
      const payload: Record<string, any> = {
        title: title.trim(),
        subject: subject.trim() || null,
        joinPolicy,
        lateJoinCutoffMinutes: lateJoinCutoffMinutes.trim() ? Number(lateJoinCutoffMinutes) : null,
        batchFilter: batchFilter.trim() || null,
        questionsPerStudent: questionsPerStudent.trim() ? Number(questionsPerStudent) : 0,
        examMax: Number(examMax || 100),
        passTotal: Number(passTotal || 40),
        shuffleQuestions,
        shuffleOptions,
        negativeMarking
      };
      // Backend forbids changing durationMinutes while exam is live (use Extend instead)
      if (!isLive) {
        payload.durationMinutes = Number(durationMinutes);
      }
      await api.put(`/admin/exams/${exam.id}`, payload);
      onSaved();
      onClose();
    } catch (err: any) {
      setError(err?.message || 'Failed to update exam settings');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 bg-neutral-900/50 backdrop-blur-[2px] z-50 flex items-center justify-center p-4"
      onClick={onClose}
    >
      <form
        onSubmit={handleSave}
        onClick={e => e.stopPropagation()}
        className="bg-white rounded-xl max-w-2xl w-full max-h-[90vh] flex flex-col border border-red-100 shadow-xl overflow-hidden text-[#2a2424]"
      >
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-red-100 shrink-0 bg-white">
          <div>
            <h3 className="text-lg font-bold text-[#2a2424]">Edit Test Settings</h3>
            <p className="text-xs text-neutral-500">
              Status: <span className="uppercase font-semibold">{exam.status}</span>
              {isLive ? ' • Time limit is locked while live (use Add Time instead)' : ''}
            </p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close modal" className="btn-ghost btn-sm text-lg px-2.5">
            ✕
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-4">
          {error && (
            <div className="p-3 bg-red-50 border border-red-200 text-red-800 rounded-lg text-xs font-medium">
              {error}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold mb-1.5">Test Title *</label>
              <input
                required
                value={title}
                onChange={e => setTitle(e.target.value)}
                className="w-full px-3.5 py-2 border border-red-200 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-red-100 focus:border-brand-500"
              />
            </div>

            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold mb-1.5">Subject / Label</label>
              <input
                value={subject}
                onChange={e => setSubject(e.target.value)}
                className="w-full px-3.5 py-2 border border-red-200 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-red-100 focus:border-brand-500"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold mb-1.5">Duration (minutes)</label>
              <input
                type="number"
                min={5}
                disabled={isLive}
                value={durationMinutes}
                onChange={e => setDurationMinutes(Number(e.target.value))}
                className="w-full px-3.5 py-2 border border-red-200 rounded-lg text-sm bg-white disabled:bg-neutral-100 disabled:text-neutral-500 focus:outline-none focus:ring-2 focus:ring-red-100 focus:border-brand-500"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold mb-1.5">Timing Rule</label>
              <select
                value={joinPolicy}
                onChange={e => setJoinPolicy(e.target.value as 'FIXED_END' | 'FULL_DURATION')}
                className="w-full px-3.5 py-2 border border-red-200 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-red-100 focus:border-brand-500"
              >
                <option value="FULL_DURATION">Full Time for Everyone</option>
                <option value="FIXED_END">Same End Time</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold mb-1.5">Total Marks</label>
              <input
                type="number"
                min={1}
                value={examMax}
                onChange={e => setExamMax(e.target.value)}
                className="w-full px-3.5 py-2 border border-red-200 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-red-100 focus:border-brand-500"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold mb-1.5">Pass Marks</label>
              <input
                type="number"
                min={0}
                value={passTotal}
                onChange={e => setPassTotal(e.target.value)}
                className="w-full px-3.5 py-2 border border-red-200 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-red-100 focus:border-brand-500"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold mb-1.5">Batch Filter (blank = all)</label>
              <input
                value={batchFilter}
                onChange={e => setBatchFilter(e.target.value)}
                placeholder="e.g. 2026"
                className="w-full px-3.5 py-2 border border-red-200 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-red-100 focus:border-brand-500"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold mb-1.5">Late Join Cutoff (mins)</label>
              <input
                type="number"
                min={0}
                value={lateJoinCutoffMinutes}
                onChange={e => setLateJoinCutoffMinutes(e.target.value)}
                placeholder="No limit"
                className="w-full px-3.5 py-2 border border-red-200 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-red-100 focus:border-brand-500"
              />
            </div>

            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold mb-1.5">Questions per Student (blank = all)</label>
              <input
                type="number"
                min={1}
                value={questionsPerStudent}
                onChange={e => setQuestionsPerStudent(e.target.value)}
                placeholder="Show all questions in this test"
                className="w-full px-3.5 py-2 border border-red-200 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-red-100 focus:border-brand-500"
              />
            </div>

            <div className="sm:col-span-2 flex flex-wrap gap-4 pt-2 border-t border-red-100">
              <label className="inline-flex items-center gap-2 text-xs font-medium cursor-pointer">
                <input
                  type="checkbox"
                  checked={shuffleQuestions}
                  onChange={e => setShuffleQuestions(e.target.checked)}
                  className="accent-brand-600 w-4 h-4 rounded"
                />
                Shuffle Questions
              </label>
              <label className="inline-flex items-center gap-2 text-xs font-medium cursor-pointer">
                <input
                  type="checkbox"
                  checked={shuffleOptions}
                  onChange={e => setShuffleOptions(e.target.checked)}
                  className="accent-brand-600 w-4 h-4 rounded"
                />
                Shuffle Options
              </label>
              <label className="inline-flex items-center gap-2 text-xs font-medium cursor-pointer">
                <input
                  type="checkbox"
                  checked={negativeMarking}
                  onChange={e => setNegativeMarking(e.target.checked)}
                  className="accent-brand-600 w-4 h-4 rounded"
                />
                Negative Marking
              </label>
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2.5 px-6 py-4 border-t border-red-100 bg-[#fcfafa] shrink-0">
          <button type="button" onClick={onClose} className="btn-secondary btn-md">
            Cancel
          </button>
          <button type="submit" disabled={isSaving} className="btn-primary btn-md">
            {isSaving ? 'Saving...' : 'Save Changes'}
          </button>
        </div>
      </form>
    </div>
  );
}
