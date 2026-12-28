import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { api, apiUrl } from '../lib/api.js';
import { useFeedback } from '../components/Feedback.js';

export default function MailDispatchView() {
  const { confirm } = useFeedback();
  const [searchParams, setSearchParams] = useSearchParams();
  const examIdParam = searchParams.get('examId') || '';

  const [selectedStudentIds, setSelectedStudentIds] = useState<string[]>([]);
  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');

  // Test mail states
  const [testEmailTo, setTestEmailTo] = useState('');
  const [isSendingTest, setIsSendingTest] = useState(false);
  const [testResult, setTestResult] = useState<{ success: boolean; message: string } | null>(null);

  // Action states
  const [isPublishing, setIsPublishing] = useState(false);
  const [isSendingSelected, setIsSendingSelected] = useState(false);
  const [isRetryingFailed, setIsRetryingFailed] = useState(false);
  const [sendingNowId, setSendingNowId] = useState<string | null>(null);
  const [actionMessage, setActionMessage] = useState<string | null>(null);

  // 1. Exams list
  const { data: exams = [] } = useQuery({
    queryKey: ['adminExamsListForMail'],
    queryFn: async () => {
      const list = await api.get('/admin/exams');
      if (list.length > 0 && !examIdParam) {
        setSearchParams({ examId: list[0].id });
      }
      return list;
    }
  });

  const selectedExamId = examIdParam || (exams[0]?.id || '');

  // 2. Mail Status query (polls every 4 seconds)
  const { data: mailStatus, refetch: refetchMail, isLoading } = useQuery({
    queryKey: ['adminMailStatus', selectedExamId],
    queryFn: () => api.get(`/admin/exams/${selectedExamId}/mail-status`),
    enabled: !!selectedExamId,
    refetchInterval: 4000,
    refetchIntervalInBackground: false
  });

  // Live Service 2 (Scorer, Analytics & Mail Worker) status
  const { data: scorerHealth, refetch: refetchScorerHealth, isFetching: checkingScorer } = useQuery({
    queryKey: ['adminScorerHealth'],
    queryFn: () => api.get('/admin/scorer/health'),
    refetchInterval: 10000,
    refetchIntervalInBackground: false
  });

  const students = mailStatus?.students || [];

  // Filtering
  const filteredStudents = students.filter((s: any) => {
    if (searchTerm) {
      const q = searchTerm.toLowerCase();
      const matchRoll = s.rollNo?.toLowerCase().includes(q);
      const matchName = s.name?.toLowerCase().includes(q);
      const matchEmail = s.email?.toLowerCase().includes(q);
      if (!matchRoll && !matchName && !matchEmail) return false;
    }

    if (statusFilter !== 'all') {
      if (statusFilter === 'pending' && s.status !== 'pending' && s.status !== 'sending') return false;
      if (statusFilter === 'sent' && s.status !== 'sent') return false;
      if (statusFilter === 'failed' && s.status !== 'failed') return false;
      if (statusFilter === 'skipped' && s.status !== 'skipped') return false;
    }

    return true;
  });

  // Select All logic
  const allFilteredSelected =
    filteredStudents.length > 0 &&
    filteredStudents.every((s: any) => selectedStudentIds.includes(s.studentId));

  const handleToggleSelectAll = () => {
    if (allFilteredSelected) {
      const filteredIds = new Set(filteredStudents.map((s: any) => s.studentId));
      setSelectedStudentIds(prev => prev.filter(id => !filteredIds.has(id)));
    } else {
      const newSelected = new Set([...selectedStudentIds, ...filteredStudents.map((s: any) => s.studentId)]);
      setSelectedStudentIds(Array.from(newSelected));
    }
  };

  const handleToggleSelectStudent = (id: string) => {
    setSelectedStudentIds(prev =>
      prev.includes(id) ? prev.filter(item => item !== id) : [...prev, id]
    );
  };

  // Actions
  const handlePublishAll = async () => {
    const ok = await confirm('Share results and send emails to all students?', { title: 'Send all reports', confirmLabel: 'Send All' });
    if (!ok) return;
    setIsPublishing(true);
    setActionMessage(null);
    try {
      const res: any = await api.post(`/admin/exams/${selectedExamId}/publish`);
      setActionMessage(`Scheduled ${res.enqueuedCount || 0} email(s) to send.`);
      refetchMail();
    } catch (err: any) {
      setActionMessage(`Error: ${err.message || 'Could not send results'}`);
    } finally {
      setIsPublishing(false);
    }
  };

  const handleSendSelected = async () => {
    if (selectedStudentIds.length === 0) return;
    setIsSendingSelected(true);
    setActionMessage(null);
    try {
      const res: any = await api.post(`/admin/exams/${selectedExamId}/mail/send-selected`, {
        studentIds: selectedStudentIds
      });
      setActionMessage(`Scheduled ${res.enqueuedCount || 0} selected student email(s) to send.`);
      setSelectedStudentIds([]);
      refetchMail();
    } catch (err: any) {
      setActionMessage(`Error: ${err.message || 'Could not schedule selected students'}`);
    } finally {
      setIsSendingSelected(false);
    }
  };

  const handleRetryFailed = async () => {
    setIsRetryingFailed(true);
    setActionMessage(null);
    try {
      const res: any = await api.post(`/admin/exams/${selectedExamId}/mail/retry-failed`);
      setActionMessage(`Scheduled ${res.retriedCount || 0} failed email(s) to try again.`);
      refetchMail();
    } catch (err: any) {
      setActionMessage(`Error: ${err.message || 'Failed to retry'}`);
    } finally {
      setIsRetryingFailed(false);
    }
  };

  const handleSendNow = async (studentId: string, rollNo: string) => {
    setSendingNowId(studentId);
    setActionMessage(null);
    try {
      const res: any = await api.post(`/admin/exams/${selectedExamId}/students/${studentId}/mail/send-now`);
      setActionMessage(`Success: ${res.message || `Delivered to ${rollNo}`}`);
      refetchMail();
    } catch (err: any) {
      setActionMessage(`Error: ${err.message || `Failed to send email to ${rollNo}`}`);
    } finally {
      setSendingNowId(null);
    }
  };

  const handleSendTestMail = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!testEmailTo) return;
    setIsSendingTest(true);
    setTestResult(null);
    try {
      const res: any = await api.post('/admin/mail/test', { to: testEmailTo });
      setTestResult({ success: true, message: res.message || 'Test mail delivered successfully!' });
    } catch (err: any) {
      setTestResult({ success: false, message: err.message || 'Test mail failed to send.' });
    } finally {
      setIsSendingTest(false);
    }
  };

  return (
    <div className="space-y-6 text-[#2a2424]">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-red-100 pb-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#2a2424]">Email Reports</h1>
          <p className="text-neutral-500 text-sm">Send scorecards and PDF progress reports to students</p>
        </div>

        {/* Exam Picker */}
        <div className="flex items-center space-x-3">
          <label className="text-xs font-medium text-neutral-600">Select Test</label>
          <select
            value={selectedExamId}
            onChange={e => setSearchParams({ examId: e.target.value })}
            className="px-3.5 py-2 border border-red-200 rounded-lg text-sm bg-white font-medium text-[#2a2424] focus:outline-none focus:ring-2 focus:ring-red-100 focus:border-brand-500"
          >
            {exams.map((e: any) => (
              <option key={e.id} value={e.id}>
                {e.title}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Auto-Grading Status */}
      <div className="p-4 bg-white rounded-xl border border-red-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center space-x-3">
          <span className={`w-2.5 h-2.5 rounded-full ${
            scorerHealth?.status === 'online'
              ? 'bg-emerald-500'
              : scorerHealth?.status === 'sleeping'
              ? 'bg-red-500'
              : 'bg-neutral-300'
          }`} title={scorerHealth?.status === 'online' ? 'Auto-grading is ready' : 'Auto-grading is on standby'}></span>
          <div>
            <div className="text-xs font-bold uppercase tracking-wide text-[#2a2424]">
              Emails &amp; Auto-Grading
            </div>
            <div className="text-xs text-neutral-500">
              {scorerHealth?.status === 'online' ? (
                <>
                  Auto-grading is ready · {scorerHealth.isDraining ? 'Checking speaking answers now' : 'Waiting for the next batch'}
                </>
              ) : scorerHealth?.status === 'sleeping' ? (
                'Auto-grading is on standby (wakes up automatically when you grade speaking answers)'
              ) : (
                'Auto-grading is currently turned off'
              )}
            </div>
          </div>
        </div>
        <button
          type="button"
          onClick={() => refetchScorerHealth()}
          disabled={checkingScorer}
          className="btn-secondary btn-sm self-start sm:self-auto"
        >
          {checkingScorer ? 'Checking...' : 'Check Status'}
        </button>
      </div>

      {/* Top Section: Quick Test Email Tool */}
      <div className="p-4 bg-neutral-50 rounded border border-red-100 space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-black uppercase tracking-wider text-ink flex items-center">
            <span className="w-2 h-2 rounded-full bg-brand-600 mr-2"></span>
            Send a Test Email
          </h3>
          <span className="text-xs text-neutral-600">Make sure emails arrive before sending to students</span>
        </div>

        <form onSubmit={handleSendTestMail} className="flex flex-col sm:flex-row items-center gap-3">
          <input
            type="email"
            value={testEmailTo}
            onChange={e => setTestEmailTo(e.target.value)}
            placeholder="Enter test recipient email (e.g. phanikumar.koppisetti24@sasi.ac.in)..."
            required
            className="flex-1 px-3 py-2 border border-red-100 rounded text-sm bg-white font-mono text-ink w-full"
          />
          <button
            type="submit"
            disabled={isSendingTest}
            className="btn-primary btn-md w-full sm:w-auto"
          >
            {isSendingTest ? 'Sending...' : 'Send Test'}
          </button>
        </form>

        {testResult && (
          <div
            className={`p-2.5 rounded text-xs font-medium border ${
              testResult.success
                ? 'bg-neutral-100 text-ink border-red-100'
                : 'bg-neutral-200 text-ink border-red-100'
            }`}
          >
            {testResult.success ? '✓' : '✕'} {testResult.message}
          </div>
        )}
      </div>

      {/* Action Notification Banner */}
      {actionMessage && (
        <div className={`p-3 border rounded-lg text-xs font-medium flex items-center justify-between ${
          actionMessage.startsWith('Error:')
            ? 'bg-red-50 border-red-200 text-red-800'
            : 'bg-brand-50 border-red-100 text-brand-700'
        }`}>
          <span>{actionMessage}</span>
          <button onClick={() => setActionMessage(null)} aria-label="Dismiss message" className="btn-ghost btn-sm px-2.5">✕</button>
        </div>
      )}

      {/* Live Stats Counters */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 text-center">
        <div className="p-3 rounded bg-white border border-red-100">
          <span className="text-2xl font-black">{mailStatus?.total || 0}</span>
          <p className="text-xs text-neutral-500 uppercase font-bold mt-1">Total Students</p>
        </div>
        <div className="p-3 rounded bg-neutral-100 border border-red-100">
          <span className="text-2xl font-black text-ink">
            {(mailStatus?.pending || 0) + (mailStatus?.sending || 0)}
          </span>
          <p className="text-xs text-ink uppercase font-bold mt-1">Pending / Sending</p>
        </div>
        <div className="p-3 rounded bg-brand-600 text-white border border-red-100">
          <span className="text-2xl font-black text-white">{mailStatus?.sent || 0}</span>
          <p className="text-xs text-neutral-300 uppercase font-bold mt-1">Delivered (Sent)</p>
        </div>
        <div className="p-3 rounded bg-neutral-200 border border-red-100">
          <span className="text-2xl font-black text-ink">{mailStatus?.failed || 0}</span>
          <p className="text-xs text-ink uppercase font-bold mt-1">Failed</p>
        </div>
        <div className="p-3 rounded bg-white border border-red-100">
          <span className="text-2xl font-black text-neutral-600">{mailStatus?.skipped || 0}</span>
          <p className="text-xs text-neutral-500 uppercase font-bold mt-1">Skipped (No Email)</p>
        </div>
      </div>

      {/* Toolbar: Actions + Select Controls */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 p-4 bg-neutral-50 rounded border border-red-100">
        {/* Bulk Action Buttons */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={handlePublishAll}
            disabled={isPublishing}
            className="btn-primary btn-sm"
          >
            {isPublishing ? 'Publishing...' : 'Publish & Send All'}
          </button>

          <button
            onClick={handleSendSelected}
            disabled={isSendingSelected || selectedStudentIds.length === 0}
            className="btn-soft btn-sm"
          >
            {isSendingSelected ? 'Scheduling...' : `Send Selected (${selectedStudentIds.length})`}
          </button>

          <button
            onClick={handleRetryFailed}
            disabled={isRetryingFailed || (mailStatus?.failed || 0) === 0}
            className="btn-secondary btn-sm"
          >
            {isRetryingFailed ? 'Retrying...' : 'Retry Failed'}
          </button>

          <button
            onClick={() => refetchMail()}
            className="btn-ghost btn-sm"
            title="Refresh Status"
          >
            Refresh
          </button>
        </div>

        {/* Search & Status Filters */}
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="text"
            value={searchTerm}
            onChange={e => setSearchTerm(e.target.value)}
            placeholder="Search Roll No or Name..."
            className="px-3 py-1.5 border border-red-100 rounded text-xs bg-white text-ink font-mono w-48"
          />

          <select
            value={statusFilter}
            onChange={e => setStatusFilter(e.target.value)}
            className="px-3 py-1.5 border border-red-100 rounded text-xs bg-white text-ink font-bold"
          >
            <option value="all">All Statuses ({students.length})</option>
            <option value="sent">Delivered ({mailStatus?.sent || 0})</option>
            <option value="pending">Pending / Sending ({(mailStatus?.pending || 0) + (mailStatus?.sending || 0)})</option>
            <option value="failed">Failed ({mailStatus?.failed || 0})</option>
            <option value="skipped">Skipped ({mailStatus?.skipped || 0})</option>
          </select>
        </div>
      </div>

      {/* Main Student Mail Table */}
      <div className="bg-white rounded border border-red-100 overflow-hidden">
        <div className="overflow-x-auto max-h-[600px] overflow-y-auto">
          <table className="w-full text-left text-xs text-ink border-collapse">
            <thead className="bg-neutral-100 sticky top-0 z-10 border-b border-red-100 uppercase font-bold">
              <tr>
                <th className="p-3 w-10 text-center border-r border-red-100">
                  <input
                    type="checkbox"
                    checked={allFilteredSelected}
                    onChange={handleToggleSelectAll}
                    className="w-4 h-4 cursor-pointer accent-brand-600"
                  />
                </th>
                <th className="p-3 border-r border-red-100">Roll No</th>
                <th className="p-3 border-r border-red-100">Student Name</th>
                <th className="p-3 border-r border-red-100">Email Address</th>
                <th className="p-3 border-r border-red-100 text-center">Status</th>
                <th className="p-3 border-r border-red-100">Delivery Details / Error</th>
                <th className="p-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y border-b border-red-100">
              {isLoading ? (
                <tr>
                  <td colSpan={7} className="p-8 text-center text-neutral-500 font-bold">
                    Loading email list...
                  </td>
                </tr>
              ) : filteredStudents.length === 0 ? (
                <tr>
                  <td colSpan={7} className="p-8 text-center text-neutral-500">
                    No students matching the current filter.
                  </td>
                </tr>
              ) : (
                filteredStudents.map((s: any) => {
                  const isSelected = selectedStudentIds.includes(s.studentId);
                  const isSendingThis = sendingNowId === s.studentId;

                  return (
                    <tr
                      key={s.studentId}
                      className={`hover:bg-neutral-50 transition-colors ${
                        isSelected ? 'bg-neutral-100' : ''
                      }`}
                    >
                      <td className="p-3 text-center border-r border-red-100">
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={() => handleToggleSelectStudent(s.studentId)}
                          className="w-4 h-4 cursor-pointer accent-brand-600"
                        />
                      </td>

                      <td className="p-3 font-mono font-bold border-r border-red-100">
                        {s.rollNo}
                      </td>

                      <td className="p-3 font-semibold border-r border-red-100">
                        {s.name}
                      </td>

                      <td className="p-3 font-mono text-neutral-700 border-r border-red-100">
                        {s.email || <span className="text-neutral-600 italic">No email</span>}
                      </td>

                      <td className="p-3 text-center border-r border-red-100">
                        <span
                          className={`px-2 py-0.5 rounded text-xs font-black uppercase border border-red-100 ${
                            s.status === 'sent'
                              ? 'bg-brand-600 text-white'
                              : s.status === 'failed'
                              ? 'bg-neutral-200 text-ink'
                              : s.status === 'sending' || s.status === 'pending'
                              ? 'bg-neutral-100 text-ink'
                              : 'bg-white text-neutral-600'
                          }`}
                        >
                          {s.status}
                        </span>
                      </td>

                      <td className="p-3 text-neutral-600 truncate max-w-xs border-r border-red-100">
                        {s.lastError ? (
                          <span className="text-ink font-mono text-xs">{s.lastError}</span>
                        ) : s.status === 'sent' ? (
                          <span className="text-neutral-500 font-mono text-xs">Delivered with PDF report</span>
                        ) : (
                          '—'
                        )}
                      </td>

                      <td className="p-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            onClick={() => handleSendNow(s.studentId, s.rollNo)}
                            disabled={isSendingThis || !s.email}
                            className="btn-primary btn-sm"
                            title="Generate report and dispatch immediately"
                          >
                            {isSendingThis ? 'Sending...' : 'Send'}
                          </button>

                          <a
                            href={apiUrl(`/admin/exams/${selectedExamId}/students/${s.studentId}/report.pdf`)}
                            target="_blank"
                            rel="noreferrer"
                            className="btn-secondary btn-sm"
                          >
                            PDF
                          </a>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Table Footer */}
        <div className="p-3 bg-neutral-100 border-t border-red-100 text-xs text-neutral-600 flex items-center justify-between font-medium">
          <span>
            Showing {filteredStudents.length} of {students.length} students | Selected: {selectedStudentIds.length}
          </span>
          <span className="font-mono text-xs">Updates automatically</span>
        </div>
      </div>
    </div>
  );
}
