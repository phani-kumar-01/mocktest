import { lazy, Suspense } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Routes, Route, Navigate } from 'react-router-dom';
import { api } from './lib/api.js';
import AdminLogin from './shell/AdminLogin.js';
import AdminShell from './shell/AdminShell.js';
import { AuthMeResponse } from '@elite/shared';

const DashboardView = lazy(() => import('./dashboard/DashboardView.js'));
const ExamsView = lazy(() => import('./exams/ExamsView.js'));
const MonitorView = lazy(() => import('./monitor/MonitorView.js'));
const ResultsView = lazy(() => import('./results/ResultsView.js'));
const SpeakingReviewView = lazy(() => import('./speaking/SpeakingReviewView.js'));
const MailDispatchView = lazy(() => import('./mail/MailDispatchView.js'));
const StudentsView = lazy(() => import('./students/StudentsView.js'));

export default function AdminApp() {
  const { data: auth, refetch, isLoading } = useQuery<AuthMeResponse>({
    queryKey: ['adminAuthMe'],
    queryFn: () => api.get('/auth/me?role=admin'),
    retry: false
  });

  const isAuthenticated = auth?.role === 'admin' && auth.user;

  if (isLoading) {
    return (
      <div className="min-h-screen bg-slate-900 flex items-center justify-center">
        <div className="text-slate-400 text-sm animate-pulse">Loading Teacher Portal...</div>
      </div>
    );
  }

  if (!isAuthenticated) {
    return <AdminLogin onSuccess={() => refetch()} />;
  }

  return (
    <AdminShell user={auth.user}>
      <Suspense fallback={<div className="p-8 text-sm text-neutral-600">Loading page...</div>}>
        <Routes>
          <Route path="dashboard" element={<DashboardView />} />
          <Route path="exams" element={<ExamsView />} />
          <Route path="monitor" element={<MonitorView />} />
          <Route path="results" element={<ResultsView />} />
          <Route path="speaking" element={<SpeakingReviewView />} />
          <Route path="mail" element={<MailDispatchView />} />
          <Route path="students" element={<StudentsView />} />
          <Route path="*" element={<Navigate to="dashboard" replace />} />
        </Routes>
      </Suspense>
    </AdminShell>
  );
}
