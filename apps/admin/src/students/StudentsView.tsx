import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api.js';
import { useFeedback } from '../components/Feedback.js';

export default function StudentsView() {
  const { notify, confirm } = useFeedback();
  const [search, setSearch] = useState('');
  const [batchFilter, setBatchFilter] = useState('ALL');
  const [activeFilter, setActiveFilter] = useState<'ALL' | 'ACTIVE' | 'INACTIVE'>('ALL');
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [showImportModal, setShowImportModal] = useState(false);
  const [editingStudent, setEditingStudent] = useState<any | null>(null);
  const [editName, setEditName] = useState('');
  const [editEmail, setEditEmail] = useState('');
  const [editBatch, setEditBatch] = useState('');
  const [editActive, setEditActive] = useState(true);
  const [rollNo, setRollNo] = useState('');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [batch, setBatch] = useState('');
  const [importFile, setImportFile] = useState<File | null>(null);
  const [importResult, setImportResult] = useState<any | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const { data: students = [], refetch, isLoading } = useQuery({
    queryKey: ['adminStudents', search],
    queryFn: () => api.get(`/admin/students${search ? `?search=${encodeURIComponent(search)}` : ''}`)
  });

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api.post('/admin/students', { rollNo, name, email, batch });
      setShowCreateModal(false);
      setRollNo('');
      setName('');
      setEmail('');
      setStatusMsg(`Student ${rollNo} created successfully`);
      refetch();
    } catch (err: any) {
      notify(err.message || 'Could not add student', 'error');
    }
  };

  const handleResetPassword = async (id: string, roll: string) => {
    const ok = await confirm(`Reset password for ${roll} to their roll number?`, { title: 'Reset password', confirmLabel: 'Reset' });
    if (!ok) return;
    try {
      await api.post(`/admin/students/${id}/reset-password`);
      setStatusMsg(`Password for ${roll} reset to default`);
    } catch (err: any) {
      notify(err.message || 'Could not reset password', 'error');
    }
  };

  const handleDeactivate = async (id: string, roll: string) => {
    const ok = await confirm(`Deactivate student ${roll}? They will no longer be able to sign in.`, { title: 'Deactivate student', confirmLabel: 'Deactivate', danger: true });
    if (!ok) return;
    try {
      await api.delete(`/admin/students/${id}`);
      setStatusMsg(`Student ${roll} deactivated successfully`);
      refetch();
    } catch (err: any) {
      notify(err.message || 'Could not deactivate student', 'error');
    }
  };

  const handleOpenEdit = (s: any) => {
    setEditingStudent(s);
    setEditName(s.name || '');
    setEditEmail(s.email || '');
    setEditBatch(s.batch || '');
    setEditActive(s.active !== false);
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingStudent) return;
    try {
      await api.put(`/admin/students/${editingStudent.id}`, {
        name: editName.trim(),
        email: editEmail.trim() || null,
        batch: editBatch.trim() || 'default',
        active: editActive
      });
      setStatusMsg(`Updated student ${editingStudent.rollNo}`);
      setEditingStudent(null);
      refetch();
    } catch (err: any) {
      notify(err.message || 'Could not update student', 'error');
    }
  };

  const batches: string[] = Array.from(
    new Set<string>(students.map((s: any) => String(s.batch || 'default')))
  ).sort();

  const filteredStudents = students.filter((s: any) => {
    if (batchFilter !== 'ALL' && String(s.batch || 'default') !== batchFilter) return false;
    const isAct = s.active !== false;
    if (activeFilter === 'ACTIVE' && !isAct) return false;
    if (activeFilter === 'INACTIVE' && isAct) return false;
    return true;
  });

  const handleExportCsv = () => {
    const header = ['roll_no', 'name', 'email', 'batch', 'active'];
    const escape = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const rows = filteredStudents.map((s: any) => [
      escape(s.rollNo),
      escape(s.name),
      escape(s.email || ''),
      escape(s.batch || 'default'),
      escape(s.active !== false ? 'true' : 'false')
    ].join(','));
    const csv = [header.join(','), ...rows].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `students_roster_${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.URL.revokeObjectURL(url);
  };

  const handleImport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!importFile) return;

    const fd = new FormData();
    fd.append('file', importFile);

    try {
      const res = await api.post('/admin/students/import', fd);
      setImportResult(res);
      refetch();
    } catch (err: any) {
      notify(err.message || 'Could not upload the student list', 'error');
    }
  };

  return (
    <div className="space-y-6 text-[#2a2424]">
      {/* Header & Controls */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-red-100 pb-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#2a2424]">Students</h1>
          <p className="text-neutral-500 text-sm">Manage your student list and sign-in details</p>
        </div>

        <div className="flex items-center space-x-2.5">
          <button
            onClick={handleExportCsv}
            disabled={filteredStudents.length === 0}
            className="btn-secondary btn-md"
          >
            Download List
          </button>
          <button
            onClick={() => { setImportResult(null); setImportFile(null); setShowImportModal(true); }}
            className="btn-secondary btn-md"
          >
            Upload List
          </button>
          <button
            onClick={() => setShowCreateModal(true)}
            className="btn-primary btn-md"
          >
            Add Student
          </button>
        </div>
      </div>

      {statusMsg && (
        <div className="bg-brand-50 text-brand-700 p-3 rounded-lg border border-red-100 text-sm flex items-center justify-between font-medium">
          <span>{statusMsg}</span>
          <button onClick={() => setStatusMsg(null)} aria-label="Dismiss message" className="btn-ghost btn-sm px-2.5">✕</button>
        </div>
      )}

      {/* Search & Filters */}
      <div className="bg-white p-4 rounded-xl border border-red-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5 flex-1">
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by roll number or name..."
            className="w-full sm:max-w-xs px-3.5 py-2 border border-red-200 rounded-lg text-sm text-[#2a2424] bg-white focus:outline-none focus:ring-2 focus:ring-red-100 focus:border-brand-500"
          />
          <select
            value={batchFilter}
            onChange={e => setBatchFilter(e.target.value)}
            className="px-3 py-2 border border-red-200 rounded-lg text-xs font-semibold bg-white text-[#2a2424]"
          >
            <option value="ALL">All Batches</option>
            {batches.map(b => (
              <option key={b} value={b}>{b}</option>
            ))}
          </select>
          <select
            value={activeFilter}
            onChange={e => setActiveFilter(e.target.value as 'ALL' | 'ACTIVE' | 'INACTIVE')}
            className="px-3 py-2 border border-red-200 rounded-lg text-xs font-semibold bg-white text-[#2a2424]"
          >
            <option value="ALL">All Status</option>
            <option value="ACTIVE">Active</option>
            <option value="INACTIVE">Inactive</option>
          </select>
        </div>
        <span className="text-xs text-neutral-600 font-bold uppercase shrink-0">
          Showing: {filteredStudents.length} / {students.length}
        </span>
      </div>

      {/* Students Table */}
      <div className="bg-white rounded border border-red-100 overflow-hidden">
        <table className="w-full text-left text-sm text-ink">
          <thead className="bg-neutral-100 border-b border-red-100 text-xs font-bold text-ink uppercase">
            <tr>
              <th className="py-3 px-4">Roll Number</th>
              <th className="py-3 px-4">Student Name</th>
              <th className="py-3 px-4">Email</th>
              <th className="py-3 px-4">Batch</th>
              <th className="py-3 px-4 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y border-b border-red-100">
            {isLoading ? (
              <tr><td colSpan={5} className="py-8 text-center text-neutral-500">Loading student list...</td></tr>
            ) : filteredStudents.length === 0 ? (
              <tr><td colSpan={5} className="py-8 text-center text-neutral-500">No students found.</td></tr>
            ) : (
              filteredStudents.map((s: any) => (
                <tr key={s.id} className="hover:bg-neutral-50 transition-colors">
                  <td className="py-3 px-4 font-mono font-bold text-ink">{s.rollNo}</td>
                  <td className="py-3 px-4 font-medium text-ink">{s.name}</td>
                  <td className="py-3 px-4 text-neutral-600">{s.email || '—'}</td>
                  <td className="py-3 px-4">
                    <span className="px-2 py-0.5 bg-neutral-100 border border-neutral-400 rounded text-xs text-ink font-mono">
                      {s.batch}
                    </span>
                  </td>
                  <td className="py-3 px-4 text-right whitespace-nowrap">
                    <div className="inline-flex items-center gap-1.5">
                      <button
                        onClick={() => handleOpenEdit(s)}
                        className="btn-soft btn-sm"
                      >
                        Edit
                      </button>
                      <button
                        onClick={() => handleResetPassword(s.id, s.rollNo)}
                        className="btn-secondary btn-sm"
                      >
                        Reset Password
                      </button>
                      <button
                        onClick={() => handleDeactivate(s.id, s.rollNo)}
                        className="btn-danger btn-sm"
                      >
                        Deactivate
                      </button>
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {/* Edit Student Modal */}
      {editingStudent && (
        <div className="fixed inset-0 bg-neutral-900/45 backdrop-blur-[2px] z-50 flex items-center justify-center p-4">
          <form onSubmit={handleSaveEdit} className="bg-white rounded-xl max-w-md w-full border border-red-100 shadow-xl p-6 space-y-4">
            <h3 className="text-lg font-bold text-[#2a2424]">Edit Student: {editingStudent.rollNo}</h3>
            <div>
              <label className="block text-xs font-semibold mb-1">Full Name</label>
              <input required value={editName} onChange={e => setEditName(e.target.value)} className="w-full px-3 py-2 border border-red-200 rounded-lg text-sm" />
            </div>
            <div>
              <label className="block text-xs font-semibold mb-1">Email</label>
              <input type="email" value={editEmail} onChange={e => setEditEmail(e.target.value)} className="w-full px-3 py-2 border border-red-200 rounded-lg text-sm" />
            </div>
            <div>
              <label className="block text-xs font-semibold mb-1">Batch / Section</label>
              <input value={editBatch} onChange={e => setEditBatch(e.target.value)} className="w-full px-3 py-2 border border-red-200 rounded-lg text-sm" />
            </div>
            <label className="inline-flex items-center gap-2 text-xs font-semibold cursor-pointer">
              <input
                type="checkbox"
                checked={editActive}
                onChange={e => setEditActive(e.target.checked)}
                className="accent-brand-600 w-4 h-4 rounded"
              />
              Account Active (can sign in)
            </label>
            <div className="flex justify-end space-x-2 pt-3 border-t border-red-100">
              <button type="button" onClick={() => setEditingStudent(null)} className="btn-secondary btn-md">Cancel</button>
              <button type="submit" className="btn-primary btn-md">Save Changes</button>
            </div>
          </form>
        </div>
      )}

      {/* Create Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 bg-neutral-900/45 backdrop-blur-[2px] z-50 flex items-center justify-center p-4">
          <form onSubmit={handleCreate} className="bg-white rounded max-w-md w-full border-2 border-red-100 p-6 space-y-4">
            <h3 className="text-lg font-bold text-ink uppercase">Add New Student</h3>
            <div>
              <label className="block text-xs font-bold uppercase text-ink mb-1">Roll Number</label>
              <input required value={rollNo} onChange={e => setRollNo(e.target.value)} placeholder="Enter Roll Number" className="w-full px-3 py-2 border border-red-100 rounded text-sm text-ink" />
            </div>
            <div>
              <label className="block text-xs font-bold uppercase text-ink mb-1">Name</label>
              <input required value={name} onChange={e => setName(e.target.value)} placeholder="Full Name" className="w-full px-3 py-2 border border-red-100 rounded text-sm text-ink" />
            </div>
            <div>
              <label className="block text-xs font-bold uppercase text-ink mb-1">Email</label>
              <input type="email" value={email} onChange={e => setEmail(e.target.value)} placeholder="student@college.edu" className="w-full px-3 py-2 border border-red-100 rounded text-sm text-ink" />
            </div>
            <div>
              <label className="block text-xs font-bold uppercase text-ink mb-1">Batch / Section</label>
              <input value={batch} onChange={e => setBatch(e.target.value)} placeholder="2026" className="w-full px-3 py-2 border border-red-100 rounded text-sm text-ink" />
            </div>
            <div className="flex justify-end space-x-2 pt-3 border-t border-red-100">
              <button type="button" onClick={() => setShowCreateModal(false)} className="btn-secondary btn-md">Cancel</button>
              <button type="submit" className="btn-primary btn-md">Add Student</button>
            </div>
          </form>
        </div>
      )}

      {/* Import Modal */}
      {showImportModal && (
        <div className="fixed inset-0 bg-neutral-900/45 backdrop-blur-[2px] z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded max-w-lg w-full border-2 border-red-100 p-6 space-y-4">
            <h3 className="text-lg font-bold text-ink uppercase">Upload Student List (CSV / Excel)</h3>
            <p className="text-xs text-neutral-600">
              Your file should have these columns: <code className="font-bold">roll_no, name, email, batch</code>. Put them in the first row.
            </p>

            <form onSubmit={handleImport} className="space-y-4">
              <input
                type="file"
                accept=".csv, .xlsx"
                required
                onChange={e => setImportFile(e.target.files?.[0] || null)}
                className="w-full text-xs text-ink file:mr-4 file:py-2 file:px-4 file:rounded file:border file:border-red-100 file:text-xs file:font-bold file:bg-neutral-100 file:text-ink hover:file:bg-neutral-200 cursor-pointer"
              />

              <div className="flex justify-end space-x-2 pt-3 border-t border-red-100">
                <button type="button" onClick={() => setShowImportModal(false)} className="btn-secondary btn-md">Close</button>
                <button type="submit" className="btn-primary btn-md">Upload File</button>
              </div>
            </form>

            {importResult && (
              <div className="bg-neutral-50 p-4 rounded border border-red-100 space-y-2 text-sm">
                <p className="font-bold text-ink uppercase">Upload Summary:</p>
                <p className="text-ink font-semibold">Added: {importResult.created} students</p>
                <p className="text-ink font-semibold">Updated: {importResult.updated} students</p>
                {importResult.errors?.length > 0 && (
                  <p className="text-ink font-bold">Skipped rows: {importResult.errors.length}</p>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
