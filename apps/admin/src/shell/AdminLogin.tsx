import { useState } from 'react';
import { api, ApiError } from '../lib/api.js';

interface LoginProps {
  onSuccess: () => void;
}

export default function AdminLogin({ onSuccess }: LoginProps) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);

    try {
      await api.post('/auth/admin/login', { username, password });
      onSuccess();
    } catch (err: any) {
      if (err instanceof ApiError) {
        setError(err.message || 'Login failed');
      } else {
        setError('Network error connecting to API');
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#fcfafa] flex flex-col justify-center items-center px-6 text-[#2a2424]">
      <div className="max-w-sm w-full bg-white rounded-xl border border-red-100 p-8 space-y-8">
        <div className="text-center space-y-2.5">
          <div className="inline-flex items-center justify-center w-10 h-10 rounded-lg bg-brand-50 text-brand-700 border border-red-100 font-bold text-sm">
            E
          </div>
          <p className="text-[11px] font-medium uppercase tracking-[0.18em] text-brand-700">
            Administration Console
          </p>
          <h1 className="text-2xl font-semibold tracking-tight text-[#2a2424]">
            Elite Mock Test
          </h1>
          <p className="text-sm text-neutral-500">
            Sign in to manage exams, proctoring, and reports.
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          {error && (
            <div className="border-l-2 border-red-400 bg-red-50 text-red-800 px-3.5 py-2.5 text-sm rounded-r">
              {error}
            </div>
          )}

          <div className="space-y-1.5">
            <label className="block text-[11px] font-medium uppercase tracking-[0.14em] text-neutral-600">
              Username
            </label>
            <input
              type="text"
              required
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="e.g. admin"
              className="w-full px-3.5 py-2.5 bg-white border border-red-100 rounded-lg focus:outline-none focus:ring-2 focus:ring-red-50 focus:border-red-300 text-[#2a2424] font-mono text-sm"
            />
          </div>

          <div className="space-y-1.5">
            <label className="block text-[11px] font-medium uppercase tracking-[0.14em] text-neutral-600">
              Password
            </label>
            <input
              type="password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
              className="w-full px-3.5 py-2.5 bg-white border border-red-100 rounded-lg focus:outline-none focus:ring-2 focus:ring-red-50 focus:border-red-300 text-[#2a2424] text-sm"
            />
          </div>

          <button
            type="submit"
            disabled={loading}
            className="btn-primary btn-md w-full py-2.5"
          >
            {loading ? 'Signing in...' : 'Sign In'}
          </button>
        </form>
      </div>
    </div>
  );
}
