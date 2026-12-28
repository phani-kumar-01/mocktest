import { useState } from 'react';
import { api, ApiError } from './lib/api.js';

interface LoginProps {
  onSuccess: () => void;
}

export default function StudentLogin({ onSuccess }: LoginProps) {
  const [rollNo, setRollNo] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);

    try {
      await api.post('/auth/student/login', { rollNo: rollNo.trim(), password: password.trim() });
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
    <div className="min-h-screen bg-[#fcfafa] text-[#2a2424] flex flex-col justify-center items-center px-6">
      <div className="max-w-sm w-full bg-white border border-red-100 rounded-xl p-8 space-y-8">
        {/* Headline */}
        <div className="text-center space-y-2">
          <div className="inline-flex items-center justify-center w-10 h-10 rounded-lg bg-red-50 text-red-700 border border-red-100 font-bold text-sm">
            E
          </div>
          <h1 className="text-2xl font-semibold tracking-tight text-[#2a2424]">
            Elite Mock Test
          </h1>
          <p className="text-sm text-neutral-600 leading-relaxed">
            Student sign-in — enter your roll number to start your test.
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          {error && (
            <div role="alert" className="border border-red-200 bg-red-50 text-red-800 px-3.5 py-2.5 text-sm rounded-lg">
              {error}
            </div>
          )}

          <div className="space-y-1.5">
            <label htmlFor="student-roll-no" className="block text-xs font-medium uppercase tracking-[0.08em] text-neutral-700">
              Roll Number
            </label>
            <input
              id="student-roll-no"
              type="text"
              required
              autoComplete="username"
              value={rollNo}
              onChange={(e) => setRollNo(e.target.value)}
              placeholder="e.g. 22CS101"
              className="w-full px-3.5 py-2.5 border border-red-100 focus:border-red-300 focus:ring-2 focus:ring-red-100 rounded-lg text-sm font-mono text-[#2a2424] bg-white transition-colors focus:outline-none"
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="student-password" className="block text-xs font-medium uppercase tracking-[0.08em] text-neutral-700">
              Password
            </label>
            <input
              id="student-password"
              type="password"
              required
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Same as your roll number by default"
              className="w-full px-3.5 py-2.5 border border-red-100 focus:border-red-300 focus:ring-2 focus:ring-red-100 rounded-lg text-sm text-[#2a2424] bg-white transition-colors focus:outline-none"
            />
          </div>

          <button
            type="submit"
            disabled={loading}
            className="btn-primary btn-md w-full py-2.5"
          >
            {loading ? 'Signing in...' : 'Sign In'}
          </button>

          <p className="text-xs text-center text-neutral-600 pt-1">
            Unless your teacher changed it, your password is your roll number.
          </p>
        </form>
      </div>
    </div>
  );
}
