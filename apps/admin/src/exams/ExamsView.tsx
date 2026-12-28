import { useState, ChangeEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { api } from '../lib/api.js';
import ExamPreviewModal from './ExamPreviewModal.js';
import EditExamModal from './EditExamModal.js';

export default function ExamsView() {
  const navigate = useNavigate();
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [showExtendModal, setShowExtendModal] = useState<string | null>(null);
  const [extendMinutes, setExtendMinutes] = useState(10);
  const [restartModalExam, setRestartModalExam] = useState<any | null>(null);
  const [previewModalExam, setPreviewModalExam] = useState<any | null>(null);
  const [editModalExam, setEditModalExam] = useState<any | null>(null);
  const [examSearch, setExamSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'draft' | 'live' | 'ended'>('all');
  const [restartMode, setRestartMode] = useState<'separate' | 'merge'>('separate');
  const [restartTitle, setRestartTitle] = useState('');
  const [isRestarting, setIsRestarting] = useState(false);
  const [uploadingExamId, setUploadingExamId] = useState<string | null>(null);

  // Form fields
  const [title, setTitle] = useState('');
  const [subject, setSubject] = useState('');
  const [examType, setExamType] = useState<'mcq' | 'speak' | 'choose_explain' | 'typing' | 'mixed'>('mcq');
  const [excelFile, setExcelFile] = useState<File | null>(null);
  const [excelStatus, setExcelStatus] = useState<string | null>(null);
  const [excelError, setExcelError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [durationMinutes, setDurationMinutes] = useState(40);
  const [questionsPerStudent, setQuestionsPerStudent] = useState<string>(''); // blank = all uploaded MCQs
  const [joinPolicy, setJoinPolicy] = useState<'FIXED_END' | 'FULL_DURATION'>('FULL_DURATION');
  const [lateJoinCutoff, setLateJoinCutoff] = useState<number | ''>('');
  const [batchFilter, setBatchFilter] = useState('');
  const [requireSafeBrowser, setRequireSafeBrowser] = useState(false);

  const { data: exams = [], refetch: refetchExams, isLoading } = useQuery({
    queryKey: ['adminExams'],
    queryFn: () => api.get('/admin/exams')
  });

  const handleDownloadTemplate = async (typeOverride?: string) => {
    const t = typeOverride || examType;
    try {
      const blob = await api.get(`/admin/questions/template.xlsx?type=${encodeURIComponent(t)}`);
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `Elite_Template_${t}.xlsx`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.URL.revokeObjectURL(url);
    } catch (err: any) {
      alert('Failed to download template: ' + (err.message || ''));
    }
  };

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0] || null;
    setExcelFile(file);
    setExcelStatus(null);
    setExcelError(null);
    if (file) {
      setExcelStatus(`Selected file: ${file.name} (${Math.round(file.size / 1024)} KB)`);
    }
  };

  const handleUploadExamExcel = async (examId: string, file: File) => {
    setUploadingExamId(examId);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const res = await api.post(`/admin/exams/${examId}/questions/import`, fd);
      alert(`Imported ${res.importedCount} MCQ questions from ${res.filename}.`);
      refetchExams();
    } catch (err: any) {
      alert(err.message || 'Failed to import Excel questions');
    } finally {
      setUploadingExamId(null);
    }
  };

  const handleCreateExam = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSubmitting(true);
    setExcelError(null);

    try {
      if (!excelFile) {
        throw new Error('Please upload the MCQ Excel spreadsheet (.xlsx) for this exam.');
      }

      const parsedPerStudent = questionsPerStudent.trim() ? Number(questionsPerStudent) : 0;

      // 1. Create the draft exam
      setExcelStatus('Creating exam...');
      const created = await api.post('/admin/exams', {
        title: title.trim(),
        subject: subject.trim() || null,
        durationMinutes,
        questionsPerStudent: parsedPerStudent,
        joinPolicy,
        lateJoinCutoffMinutes: lateJoinCutoff !== '' ? Number(lateJoinCutoff) : null,
        assignmentMarks: 0,
        assignmentMax: 0,
        examMax: 100,
        passAssignmentMin: 0,
        passExamMin: 40,
        passTotal: 40,
        batchFilter: batchFilter.trim() || null,
        requireSafeBrowser
      });

      // 2. Upload Excel MCQ questions directly to this exam
      try {
        setExcelStatus('Uploading and validating MCQ spreadsheet...');
        const fd = new FormData();
        fd.append('file', excelFile);
        await api.post(`/admin/exams/${created.id}/questions/import`, fd);
      } catch (uploadErr: any) {
        // Roll back the empty draft exam so we don't leave broken records behind
        await api.delete(`/admin/exams/${created.id}`).catch(() => {});
        throw uploadErr;
      }

      setShowCreateModal(false);
      setTitle('');
      setSubject('');
      setExcelFile(null);
      setExcelStatus(null);
      setQuestionsPerStudent('');
      refetchExams();
    } catch (err: any) {
      setExcelError(err.message || 'Failed to create exam');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleStartExam = async (id: string, questionCount: number) => {
    if (!questionCount || questionCount === 0) {
      alert('Upload an MCQ Excel sheet before starting this exam.');
      return;
    }
    if (!confirm('Start this exam now? Students will immediately see the Enter button.')) return;
    try {
      await api.post(`/admin/exams/${id}/start`);
      refetchExams();
    } catch (err: any) {
      alert(err.message || 'Failed to start exam');
    }
  };

  const handleDeleteExam = async (id: string, examTitle: string) => {
    if (!confirm(`Delete draft exam "${examTitle}" and all its uploaded MCQ questions?`)) return;
    try {
      await api.delete(`/admin/exams/${id}`);
      refetchExams();
    } catch (err: any) {
      alert(err.message || 'Failed to delete exam');
    }
  };

  const handleStopExam = async (id: string) => {
    if (!confirm('Stop this exam? All in-progress student attempts will be auto-submitted immediately.')) return;
    try {
      await api.post(`/admin/exams/${id}/stop`);
      refetchExams();
    } catch (err: any) {
      alert(err.message || 'Failed to stop exam');
    }
  };

  const handleExtendExam = async (id: string) => {
    try {
      await api.post(`/admin/exams/${id}/extend`, { minutes: extendMinutes });
      setShowExtendModal(null);
      refetchExams();
    } catch (err: any) {
      alert(err.message || 'Failed to extend exam');
    }
  };

  const handleRestartExam = async () => {
    if (!restartModalExam) return;
    setIsRestarting(true);
    try {
      await api.post(`/admin/exams/${restartModalExam.id}/restart`, {
        mode: restartMode,
        title: restartTitle.trim() || undefined
      });
      setRestartModalExam(null);
      refetchExams();
    } catch (err: any) {
      alert(err.message || 'Failed to restart exam');
    } finally {
      setIsRestarting(false);
    }
  };

  return (
    <div className="space-y-6 text-[#2a2424]">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-red-100 pb-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#2a2424]">Exams & Question Sheets</h1>
          <p className="text-neutral-500 text-sm">Each exam owns its own uploaded MCQ Excel sheet and isolated analytics</p>
        </div>

        <button
          onClick={() => {
            setShowCreateModal(true);
            setExcelError(null);
            setExcelStatus(null);
          }}
          className="btn-primary btn-md"
        >
          New Exam
        </button>
      </div>

      {/* Search & Status Filter */}
      <div className="bg-white p-4 rounded-xl border border-red-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <input
          type="text"
          value={examSearch}
          onChange={e => setExamSearch(e.target.value)}
          placeholder="Search exams by title or subject..."
          className="w-full sm:max-w-sm px-3.5 py-2 border border-red-200 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-red-100 focus:border-brand-500"
        />
        <div className="flex flex-wrap items-center gap-1.5">
          {(['all', 'draft', 'live', 'ended'] as const).map(st => {
            const count = st === 'all' ? exams.length : exams.filter((e: any) => e.status === st).length;
            return (
              <button
                key={st}
                type="button"
                onClick={() => setStatusFilter(st)}
                className={`px-3 py-1.5 rounded-full text-xs font-semibold border capitalize transition-colors ${
                  statusFilter === st
                    ? 'bg-brand-600 text-white border-brand-600'
                    : 'bg-white text-neutral-700 border-red-200 hover:bg-red-50'
                }`}
              >
                {st} ({count})
              </button>
            );
          })}
        </div>
      </div>

      {/* Exam List Cards */}
      <div className="space-y-4">
        {isLoading ? (
          <div className="bg-white p-8 text-center text-neutral-500 rounded-xl border border-red-100">Loading exams...</div>
        ) : exams.length === 0 ? (
          <div className="bg-white p-8 text-center text-neutral-500 rounded-xl border border-red-100">
            No exams created yet. Click "New Exam" and upload an MCQ Excel sheet to begin.
          </div>
        ) : (
          exams
            .filter((exam: any) => {
              if (statusFilter !== 'all' && exam.status !== statusFilter) return false;
              const q = examSearch.trim().toLowerCase();
              if (!q) return true;
              return (
                String(exam.title || '').toLowerCase().includes(q) ||
                String(exam.subject || '').toLowerCase().includes(q)
              );
            })
            .map((exam: any) => {
            const isLive = exam.status === 'live';
            const isDraft = exam.status === 'draft';
            const isEnded = exam.status === 'ended';
            const qCount = exam.questionCount || 0;

            let badgeClass = 'bg-brand-50 text-brand-700 border-red-100';
            if (isLive) badgeClass = 'bg-brand-600 text-white border-brand-600 font-semibold';
            if (isEnded) badgeClass = 'bg-neutral-100 text-neutral-600 border-neutral-200';

            return (
              <div key={exam.id} className="bg-white rounded-xl border border-red-100 p-6 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-red-50 pb-4">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-lg font-bold text-[#2a2424]">{exam.title}</h3>
                      {exam.instanceNumber && exam.instanceNumber > 1 && (
                        <span className="text-[11px] font-semibold uppercase tracking-wider px-2 py-0.5 rounded-full bg-brand-50 text-brand-700 border border-red-200">
                          Run {exam.instanceNumber}
                        </span>
                      )}
                      <span className={`text-[11px] font-semibold uppercase tracking-wider px-2.5 py-0.5 rounded-full border ${badgeClass}`}>
                        {isLive ? '● Live' : exam.status}
                      </span>
                    </div>
                    <p className="text-xs text-neutral-500">
                      {exam.subject ? <><span className="font-semibold text-[#2a2424]">{exam.subject}</span> • </> : null}
                      Duration: {exam.durationMinutes}m {exam.extraMinutes > 0 ? `(+${exam.extraMinutes}m extra)` : ''} • Policy: <span className="font-medium text-[#2a2424]">{exam.joinPolicy}</span> • Questions: <span className="font-medium text-[#2a2424]">{qCount}</span>
                      {exam.sourceFilename ? ` (${exam.sourceFilename})` : ''}
                    </p>
                  </div>

                  {/* Actions */}
                  <div className="flex flex-wrap items-center gap-2">
                    {isDraft && (
                      <>
                        <label className="btn-soft btn-sm">
                          {uploadingExamId === exam.id ? 'Uploading...' : (qCount > 0 ? 'Replace Sheet' : 'Upload Questions')}
                          <input
                            type="file"
                            accept=".xlsx"
                            className="hidden"
                            disabled={uploadingExamId === exam.id}
                            onChange={(e) => {
                              const f = e.target.files?.[0];
                              e.target.value = '';
                              if (f) handleUploadExamExcel(exam.id, f);
                            }}
                          />
                        </label>
                        <button
                          onClick={() => handleStartExam(exam.id, qCount)}
                          className="btn-primary btn-sm"
                        >
                          Launch Exam
                        </button>
                        <button
                          onClick={() => handleDeleteExam(exam.id, exam.title)}
                          className="btn-danger btn-sm"
                        >
                          Delete
                        </button>
                      </>
                    )}

                    {isLive && (
                      <>
                        <button
                          onClick={() => setShowExtendModal(exam.id)}
                          className="btn-secondary btn-sm"
                        >
                          Extend Time
                        </button>
                        <button
                          onClick={() => handleStopExam(exam.id)}
                          className="btn-danger-solid btn-sm"
                        >
                          End Exam
                        </button>
                      </>
                    )}

                    {(isLive || isEnded) && (
                      <button
                        onClick={() => {
                          setRestartModalExam(exam);
                          setRestartMode('separate');
                          setRestartTitle('');
                        }}
                        className="btn-soft btn-sm"
                      >
                        New Run
                      </button>
                    )}

                    <button
                      onClick={() => setPreviewModalExam(exam)}
                      className="btn-soft btn-sm"
                    >
                      Preview Questions
                    </button>

                    <button
                      onClick={() => setEditModalExam(exam)}
                      className="btn-secondary btn-sm"
                    >
                      Edit
                    </button>

                    <button
                      onClick={() => navigate(`/admin/monitor?examId=${exam.id}`)}
                      className="btn-secondary btn-sm"
                    >
                      Proctor
                    </button>

                    <button
                      onClick={() => navigate(`/admin/speaking?examId=${exam.id}`)}
                      className="btn-secondary btn-sm"
                    >
                      Speaking Review
                    </button>

                    <button
                      onClick={() => navigate(`/admin/results?examId=${exam.id}`)}
                      className="btn-soft btn-sm"
                    >
                      Results
                    </button>

                    {isEnded && (
                      <button
                        onClick={() => navigate(`/admin/mail?examId=${exam.id}`)}
                        className="btn-secondary btn-sm"
                      >
                        Mail
                      </button>
                    )}
                  </div>
                </div>

                {/* Details Footer */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-xs text-neutral-600">
                  <div>Scoring: <span className="font-semibold text-black">{Number(exam.assignmentMax) > 0 ? `${exam.assignmentMarks}/${exam.assignmentMax} Assign + ${exam.examMax} Exam` : `0–${exam.examMax || 100}% Normalised`}</span></div>
                  <div>Batch Filter: <span className="font-semibold text-black">{exam.batchFilter || 'All Students'}</span></div>
                  <div>Pass Threshold: <span className="font-semibold text-black">{exam.passTotal} Marks</span></div>
                  <div>Per Student: <span className="font-semibold text-black">{exam.questionsPerStudent > 0 ? `${exam.questionsPerStudent} / ${qCount}` : `All (${qCount})`}</span></div>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Preview Questions & Answers Modal */}
      {previewModalExam && (
        <ExamPreviewModal
          exam={previewModalExam}
          onClose={() => setPreviewModalExam(null)}
        />
      )}

      {/* Edit Exam Settings Modal */}
      {editModalExam && (
        <EditExamModal
          exam={editModalExam}
          onClose={() => setEditModalExam(null)}
          onSaved={() => refetchExams()}
        />
      )}

      {/* Extend Modal */}
      {showExtendModal && (
        <div className="fixed inset-0 bg-neutral-900/45 backdrop-blur-[2px] z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl max-w-sm w-full p-6 space-y-4 border border-red-100 shadow-xl">
            <h3 className="text-lg font-bold text-black uppercase">Extend Active Exam Time</h3>
            <p className="text-xs text-neutral-600">
              Minutes will be added to the duration and all active in-progress students' deadlines will immediately be extended.
            </p>
            <div className="flex space-x-2">
              {[5, 10, 15, 30].map(m => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setExtendMinutes(m)}
                  className={`flex-1 py-2 text-sm font-semibold rounded-lg border transition-colors ${extendMinutes === m ? 'bg-brand-600 text-white border-brand-600' : 'bg-white text-[#2a2424] border-red-200 hover:bg-red-50'}`}
                >
                  +{m}m
                </button>
              ))}
            </div>
            <div className="flex justify-end space-x-2 pt-2">
              <button onClick={() => setShowExtendModal(null)} className="btn-secondary btn-sm">Cancel</button>
              <button onClick={() => handleExtendExam(showExtendModal)} className="btn-primary btn-sm">
                Extend Time
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Restart Exam Modal */}
      {restartModalExam && (
        <div className="fixed inset-0 bg-neutral-900/45 backdrop-blur-[2px] z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl max-w-lg w-full p-6 space-y-5 border border-red-100 shadow-xl">
            <div className="border-b border-black pb-3">
              <h3 className="text-lg font-bold text-black uppercase">Restart Exam: {restartModalExam.title}</h3>
              <p className="text-xs text-neutral-600 mt-1">
                Choose how new exam attempts and results should be handled.
              </p>
            </div>

            <div className="space-y-3">
              <label
                onClick={() => setRestartMode('separate')}
                className={`block p-4 rounded border-2 cursor-pointer transition-all ${
                  restartMode === 'separate' ? 'border-black bg-neutral-100' : 'border-neutral-300 hover:border-black'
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
                    <p className="font-bold text-sm text-black uppercase">Option 1: Create Separate Instance (New Run)</p>
                    <p className="text-xs text-neutral-600 mt-1">
                      <strong>Clean isolation:</strong> Creates an independent instance (Run {(restartModalExam.instanceNumber || 1) + 1}) with a fresh copy of this exam's MCQ sheet.
                    </p>
                  </div>
                </div>
              </label>

              <label
                onClick={() => setRestartMode('merge')}
                className={`block p-4 rounded border-2 cursor-pointer transition-all ${
                  restartMode === 'merge' ? 'border-black bg-neutral-100' : 'border-neutral-300 hover:border-black'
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
                    <p className="font-bold text-sm text-black uppercase">Option 2: Merge with Existing Instance</p>
                    <p className="text-xs text-neutral-600 mt-1">
                      <strong>Shared instance:</strong> Reopens this exam so new students can take it alongside existing submissions.
                    </p>
                  </div>
                </div>
              </label>
            </div>

            {restartMode === 'separate' && (
              <div>
                <label className="block text-xs font-bold uppercase text-black mb-1">
                  New Instance Title (Optional):
                </label>
                <input
                  type="text"
                  value={restartTitle}
                  onChange={e => setRestartTitle(e.target.value)}
                  placeholder={`${restartModalExam.title.replace(/\s*\(Run\s+\d+\)$/i, '')} (Run ${(restartModalExam.instanceNumber || 1) + 1})`}
                  className="w-full px-3 py-2 border border-black rounded text-sm text-black"
                />
              </div>
            )}

            <div className="flex justify-end space-x-2 pt-3 border-t border-red-100">
              <button
                type="button"
                onClick={() => setRestartModalExam(null)}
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

      {/* Create Exam Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 bg-neutral-900/45 backdrop-blur-[2px] z-50 flex items-center justify-center p-4">
          <form onSubmit={handleCreateExam} className="bg-white rounded-xl max-w-2xl w-full max-h-[90vh] flex flex-col border border-red-100 shadow-xl overflow-hidden text-[#2a2424]">
            {/* Sticky Header */}
            <div className="flex items-center justify-between px-6 py-4 border-b border-red-100 shrink-0 bg-white">
              <div>
                <h3 className="text-lg font-bold text-[#2a2424]">Create New Exam</h3>
                <p className="text-xs text-neutral-500">Upload an MCQ sheet and configure exam settings</p>
              </div>
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="btn-ghost btn-sm text-lg px-2"
              >
                ✕
              </button>
            </div>

            {/* Scrollable Body */}
            <div className="flex-1 overflow-y-auto px-6 py-5 space-y-5">
              {excelError && (
                <div className="p-3 bg-red-50 border border-red-200 text-red-800 rounded-lg text-xs font-medium">
                  {excelError}
                </div>
              )}

              {excelStatus && (
                <div className="p-3 bg-brand-50 border border-red-100 text-brand-700 rounded-lg text-xs font-medium">
                  {excelStatus}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-[#2a2424] mb-1.5">Exam Title *</label>
                  <input
                    required
                    value={title}
                    onChange={e => setTitle(e.target.value)}
                    placeholder="e.g. Elite Mock Test - Python Midterm"
                    className="w-full px-3.5 py-2.5 border border-red-200 rounded-lg text-sm text-[#2a2424] bg-white focus:outline-none focus:ring-2 focus:ring-red-100 focus:border-brand-500"
                  />
                </div>

                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-[#2a2424] mb-1.5">Subject / Label <span className="text-neutral-400 font-normal">(Optional)</span></label>
                  <input
                    value={subject}
                    onChange={e => setSubject(e.target.value)}
                    placeholder="e.g. Programming in Python"
                    className="w-full px-3.5 py-2.5 border border-red-200 rounded-lg text-sm text-[#2a2424] bg-white focus:outline-none focus:ring-2 focus:ring-red-100 focus:border-brand-500"
                  />
                </div>

                {/* Exam Type Picker + Ready-Made Template */}
                <div className="sm:col-span-2 p-4 border border-red-100 rounded-xl bg-[#fcfafa] space-y-3">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div>
                      <label className="block text-xs font-semibold text-[#2a2424]">Exam Type &amp; Ready-Made Template *</label>
                      <p className="text-xs text-neutral-500 mt-0.5">
                        {examType === 'mcq' || examType === 'typing'
                          ? 'Instant server grading — results & emails can go out immediately after the exam ends.'
                          : 'Uses Service 2 (MiniLM) scoring + teacher review before publishing & emailing results.'}
                      </p>
                    </div>

                    <button
                      type="button"
                      onClick={() => handleDownloadTemplate(examType)}
                      className="btn-soft btn-sm self-start"
                    >
                      Download {examType.toUpperCase()} Template
                    </button>
                  </div>

                  <div className="flex flex-wrap gap-2">
                    {([
                      { id: 'mcq', label: 'MCQ Only (Instant)' },
                      { id: 'speak', label: 'Speaking (Review)' },
                      { id: 'choose_explain', label: 'Choose & Explain (Review)' },
                      { id: 'typing', label: 'Typing Test (Instant)' },
                      { id: 'mixed', label: 'Mixed (Review)' }
                    ] as const).map(opt => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setExamType(opt.id)}
                        className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors ${
                          examType === opt.id
                            ? 'bg-brand-600 text-white border-brand-600'
                            : 'bg-white text-[#2a2424] border-red-200 hover:bg-red-50'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>

                  <div>
                    <input
                      type="file"
                      accept=".xlsx"
                      onChange={handleFileChange}
                      className="w-full text-xs text-neutral-600 file:mr-4 file:py-2 file:px-4 file:rounded-lg file:border-0 file:text-xs file:font-semibold file:bg-brand-600 file:text-white hover:file:bg-brand-700 file:transition-colors file:cursor-pointer cursor-pointer"
                    />
                    <p className="text-[11px] text-neutral-400 mt-2">
                      Optional: leave blank to create an empty draft and upload questions later. Columns: topic, subtopic, question, code, code_lang, option_a..d, correct (A/B/C/D), marks, negative, explanation.
                    </p>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-[#2a2424] mb-1.5">Duration (minutes) *</label>
                  <input
                    type="number"
                    min={5}
                    required
                    value={durationMinutes}
                    onChange={e => setDurationMinutes(Number(e.target.value))}
                    className="w-full px-3.5 py-2.5 border border-red-200 rounded-lg text-sm text-[#2a2424] bg-white focus:outline-none focus:ring-2 focus:ring-red-100 focus:border-brand-500"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-[#2a2424] mb-1.5">Questions per Student <span className="text-neutral-400 font-normal">(Blank = All)</span></label>
                  <input
                    type="number"
                    min={1}
                    value={questionsPerStudent}
                    onChange={e => setQuestionsPerStudent(e.target.value)}
                    placeholder="All uploaded MCQs"
                    className="w-full px-3.5 py-2.5 border border-red-200 rounded-lg text-sm text-[#2a2424] bg-white focus:outline-none focus:ring-2 focus:ring-red-100 focus:border-brand-500"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-[#2a2424] mb-1.5">Batch Filter <span className="text-neutral-400 font-normal">(Optional)</span></label>
                  <input
                    value={batchFilter}
                    onChange={e => setBatchFilter(e.target.value)}
                    placeholder="e.g. 2026 (blank = all students)"
                    className="w-full px-3.5 py-2.5 border border-red-200 rounded-lg text-sm text-[#2a2424] bg-white focus:outline-none focus:ring-2 focus:ring-red-100 focus:border-brand-500"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-[#2a2424] mb-1.5">Late Join Cutoff <span className="text-neutral-400 font-normal">(Minutes, optional)</span></label>
                  <input
                    type="number"
                    min={0}
                    value={lateJoinCutoff}
                    onChange={e => setLateJoinCutoff(e.target.value ? Number(e.target.value) : '')}
                    placeholder="e.g. 15 (blank = no limit)"
                    className="w-full px-3.5 py-2.5 border border-red-200 rounded-lg text-sm text-[#2a2424] bg-white focus:outline-none focus:ring-2 focus:ring-red-100 focus:border-brand-500"
                  />
                </div>

                {/* Join Policy Selector Cards */}
                <div className="sm:col-span-2 space-y-2.5">
                  <label className="block text-xs font-semibold text-[#2a2424]">Join Policy</label>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <label
                      className={`p-4 rounded-xl border cursor-pointer transition-all flex items-start space-x-3 ${
                        joinPolicy === 'FIXED_END'
                          ? 'border-brand-600 bg-brand-50/70 shadow-sm'
                          : 'border-red-100 bg-white hover:border-red-300'
                      }`}
                    >
                      <input
                        type="radio"
                        name="joinPolicy"
                        value="FIXED_END"
                        checked={joinPolicy === 'FIXED_END'}
                        onChange={() => setJoinPolicy('FIXED_END')}
                        className="mt-1 accent-brand-600"
                      />
                      <div>
                        <span className="block font-semibold text-sm text-[#2a2424]">Synchronous (Fixed End)</span>
                        <p className="text-xs text-neutral-500 mt-0.5 leading-relaxed">
                          Everyone finishes at the exact same stop time. Late joiners receive less time.
                        </p>
                      </div>
                    </label>

                    <label
                      className={`p-4 rounded-xl border cursor-pointer transition-all flex items-start space-x-3 ${
                        joinPolicy === 'FULL_DURATION'
                          ? 'border-brand-600 bg-brand-50/70 shadow-sm'
                          : 'border-red-100 bg-white hover:border-red-300'
                      }`}
                    >
                      <input
                        type="radio"
                        name="joinPolicy"
                        value="FULL_DURATION"
                        checked={joinPolicy === 'FULL_DURATION'}
                        onChange={() => setJoinPolicy('FULL_DURATION')}
                        className="mt-1 accent-brand-600"
                      />
                      <div>
                        <span className="block font-semibold text-sm text-[#2a2424]">Rolling (Full Duration)</span>
                        <p className="text-xs text-neutral-500 mt-0.5 leading-relaxed">
                          Every student gets the full exam duration starting from when they enter.
                        </p>
                      </div>
                    </label>
                  </div>
                </div>

                {/* Safe Browser Enforcement */}
                <div className="sm:col-span-2">
                  <label className={`flex items-start space-x-3 p-4 rounded-xl border cursor-pointer transition-all ${
                    requireSafeBrowser
                      ? 'border-brand-200 bg-brand-50/50'
                      : 'border-red-100 bg-white hover:border-red-200'
                  }`}>
                    <input
                      type="checkbox"
                      checked={requireSafeBrowser}
                      onChange={e => setRequireSafeBrowser(e.target.checked)}
                      className="accent-brand-600 w-4 h-4 mt-0.5 rounded"
                    />
                    <div>
                      <span className="text-sm font-semibold text-[#2a2424]">Enforce Safe Exam Browser Mode</span>
                      <p className="text-xs text-neutral-500 mt-0.5">
                        Activates full-screen lockdown, window blur detection, clipboard/shortcut blocks, and audit logging.
                      </p>
                    </div>
                  </label>
                </div>
              </div>
            </div>

            {/* Sticky Footer */}
            <div className="flex items-center justify-end space-x-2.5 px-6 py-4 border-t border-red-100 bg-[#fcfafa] shrink-0">
              <button
                type="button"
                disabled={isSubmitting}
                onClick={() => setShowCreateModal(false)}
                className="btn-secondary btn-md"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isSubmitting}
                className="btn-primary btn-md"
              >
                {isSubmitting ? 'Creating...' : 'Create & Upload Questions'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
