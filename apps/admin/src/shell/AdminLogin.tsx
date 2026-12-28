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
        setError(err.message || 'Could not sign in. Please check your details.');
      } else {
        setError('Could not connect. Please check your internet and try again.');
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#fcfafa] flex flex-col justify-center items-center px-6 text-[#2a2424]">
      <div className="max-w-sm w-full bg-white rounded-xl border border-red-100 p-8 space-y-8">
        <div className="text-center space-y-2">
          <div className="inline-flex items-center justify-center w-10 h-10 rounded-lg bg-brand-50 text-brand-700 border border-red-100 font-bold text-sm">
            E
          </div>
          <h1 className="text-2xl font-semibold tracking-tight text-[#2a2424]">
            Elite Mock Test
          </h1>
          <p className="text-sm text-neutral-600">
            Teacher sign-in — create tests, watch live sessions, and share results.
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          {error && (
            <div role="alert" className="border border-red-200 bg-red-50 text-red-800 px-3.5 py-2.5 text-sm rounded-lg">
              {error}
            </div>
          )}

          <div className="space-y-1.5">
            <label htmlFor="teacher-username" className="block text-xs font-medium uppercase tracking-[0.08em] text-neutral-700">
              Username
            </label>
            <input
              id="teacher-username"
              type="text"
              required
              autoComplete="username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="Your username"
              className="w-full px-3.5 py-2.5 bg-white border border-red-100 rounded-lg focus:outline-none focus:ring-2 focus:ring-red-100 focus:border-red-300 text-[#2a2424] font-mono text-sm"
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="teacher-password" className="block text-xs font-medium uppercase tracking-[0.08em] text-neutral-700">
              Password
            </label>
            <input
              id="teacher-password"
              type="password"
              required
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
              className="w-full px-3.5 py-2.5 bg-white border border-red-100 rounded-lg focus:outline-none focus:ring-2 focus:ring-red-100 focus:border-red-300 text-[#2a2424] text-sm"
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
