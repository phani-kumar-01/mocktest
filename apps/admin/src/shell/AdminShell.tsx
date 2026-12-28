import React, { useState, useEffect } from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import { api } from '../lib/api.js';

interface ShellProps {
  user: { username?: string; name: string };
  children: React.ReactNode;
}

const navItems = [
  {
    to: '/admin/dashboard',
    label: 'Overview',
    icon: (
      <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <rect x="3" y="3" width="7" height="7" rx="1.5" />
        <rect x="14" y="3" width="7" height="7" rx="1.5" />
        <rect x="3" y="14" width="7" height="7" rx="1.5" />
        <rect x="14" y="14" width="7" height="7" rx="1.5" />
      </svg>
    )
  },
  {
    to: '/admin/exams',
    label: 'Tests',
    icon: (
      <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d="M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2" />
        <rect x="9" y="3" width="6" height="4" rx="1" />
        <path d="M9 12h6M9 16h4" />
      </svg>
    )
  },
  {
    to: '/admin/monitor',
    label: 'Live Watch',
    icon: (
      <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="12" cy="12" r="2.5" />
        <path d="M16.24 7.76a6 6 0 0 1 0 8.49M7.76 16.24a6 6 0 0 1 0-8.49M19.07 4.93a10 10 0 0 1 0 14.14M4.93 19.07a10 10 0 0 1 0-14.14" />
      </svg>
    )
  },
  {
    to: '/admin/results',
    label: 'Results',
    icon: (
      <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d="M3 3v18h18" />
        <path d="M7 15l4-4 3 3 5-6" />
      </svg>
    )
  },
  {
    to: '/admin/speaking',
    label: 'Speaking Review',
    icon: (
      <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
        <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
        <line x1="12" y1="19" x2="12" y2="22" />
      </svg>
    )
  },
  {
    to: '/admin/mail',
    label: 'Email Reports',
    icon: (
      <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <rect x="3" y="5" width="18" height="14" rx="2" />
        <path d="m3 7 9 6 9-6" />
      </svg>
    )
  },
  {
    to: '/admin/students',
    label: 'Students',
    icon: (
      <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
        <circle cx="9" cy="7" r="4" />
        <path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75" />
      </svg>
    )
  }
];

export default function AdminShell({ user, children }: ShellProps) {
  const navigate = useNavigate();
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  useEffect(() => {
    if (!mobileNavOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMobileNavOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mobileNavOpen]);

  const handleLogout = async () => {
    await api.post('/auth/logout?role=admin');
    navigate('/admin/login');
    window.location.reload();
  };

  return (
    <div className="min-h-screen bg-[#fcfafa] text-[#2a2424] flex flex-col">
      {/* Top Header */}
      <header className="bg-white text-[#2a2424] px-4 sm:px-6 py-3.5 flex items-center justify-between gap-3 border-b border-red-100 z-20">
        <div className="flex items-center space-x-2.5 sm:space-x-3 min-w-0">
          <button
            type="button"
            onClick={() => setMobileNavOpen(true)}
            aria-label="Open navigation menu"
            className="md:hidden btn-secondary btn-sm px-2.5"
          >
            <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <path d="M4 6h16M4 12h16M4 18h16" />
            </svg>
          </button>
          <span className="w-8 h-8 rounded-lg bg-brand-50 text-brand-700 border border-red-100 flex items-center justify-center font-bold text-sm shrink-0">
            E
          </span>
          <span className="font-bold text-sm sm:text-base tracking-tight text-[#2a2424] truncate">Elite Mock Test</span>
          <span className="hidden sm:inline-flex text-xs font-medium px-2 py-0.5 rounded-full bg-brand-50 text-brand-700 border border-red-100">Teacher</span>
        </div>

        <div className="flex items-center space-x-3 sm:space-x-4 text-sm shrink-0">
          <div className="hidden sm:block text-right">
            <span className="block font-semibold text-[#2a2424] leading-tight">{user.name}</span>
            <span className="block text-xs text-neutral-600">@{user.username || 'teacher'}</span>
          </div>
          <button
            onClick={handleLogout}
            className="btn-secondary btn-sm"
          >
            Sign Out
          </button>
        </div>
      </header>

      <div className="flex-1 flex overflow-hidden">
        {/* Desktop Sidebar */}
        <aside className="hidden md:flex w-60 bg-white border-r border-red-100 flex-col py-4 px-3 space-y-1 shrink-0">
          {navItems.map(item => (
            <NavLink
              key={item.to}
              to={item.to}
              className={({ isActive }) =>
                `flex items-center space-x-3 px-3 py-2.5 rounded-lg text-sm transition-colors border ${
                  isActive
                    ? 'bg-brand-50 text-brand-700 font-semibold border-red-100 shadow-sm'
                    : 'text-neutral-600 hover:bg-red-50/60 hover:text-brand-700 font-medium border-transparent'
                }`
              }
            >
              {item.icon}
              <span>{item.label}</span>
            </NavLink>
          ))}
        </aside>

        {/* Mobile Sidebar Drawer */}
        {mobileNavOpen && (
          <div
            className="fixed inset-0 z-50 md:hidden bg-neutral-900/45 flex"
            onClick={() => setMobileNavOpen(false)}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-label="Navigation menu"
              className="w-64 max-w-[82vw] bg-white h-full border-r border-red-100 shadow-xl flex flex-col"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between px-4 py-3.5 border-b border-red-100">
                <span className="font-bold text-sm text-[#2a2424]">Menu</span>
                <button
                  type="button"
                  onClick={() => setMobileNavOpen(false)}
                  aria-label="Close navigation menu"
                  className="btn-ghost btn-sm text-base px-2.5"
                >
                  ✕
                </button>
              </div>
              <nav className="flex-1 overflow-y-auto py-3 px-3 space-y-1">
                {navItems.map(item => (
                  <NavLink
                    key={item.to}
                    to={item.to}
                    onClick={() => setMobileNavOpen(false)}
                    className={({ isActive }) =>
                      `flex items-center space-x-3 px-3 py-2.5 rounded-lg text-sm transition-colors border ${
                        isActive
                          ? 'bg-brand-50 text-brand-700 font-semibold border-red-100 shadow-sm'
                          : 'text-neutral-600 hover:bg-red-50/60 hover:text-brand-700 font-medium border-transparent'
                      }`
                    }
                  >
                    {item.icon}
                    <span>{item.label}</span>
                  </NavLink>
                ))}
              </nav>
            </div>
          </div>
        )}

        {/* Content Body */}
        <main className="flex-1 overflow-y-auto p-4 sm:p-8 bg-[#fcfafa]">
          {children}
        </main>
      </div>
    </div>
  );
}
