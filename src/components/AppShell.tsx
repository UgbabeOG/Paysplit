import React, { useState } from 'react';
import { Link, NavLink, useNavigate } from 'react-router-dom';
import {
  LayoutDashboard,
  Split,
  Users,
  Wallet,
  CalendarClock,
  ArrowLeftRight,
  FileSpreadsheet,
  ShieldCheck,
  Bell,
  Settings,
  LogOut,
  Menu,
  X,
  Landmark,
} from 'lucide-react';
import { usePaySplitAuth } from '../lib/authContext.tsx';
import { ThemeToggle } from './ThemeToggle.tsx';

const NAV_ITEMS = [
  { to: '/dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { to: '/rules', label: 'Allocation Rules', icon: Split },
  { to: '/beneficiaries', label: 'Beneficiaries', icon: Users },
  { to: '/savings', label: 'Wallets', icon: Wallet },
  { to: '/cycles', label: 'Salary Cycles', icon: CalendarClock },
  { to: '/transactions', label: 'Transactions', icon: ArrowLeftRight },
  { to: '/statements', label: 'Statements', icon: FileSpreadsheet },
  { to: '/kyc', label: 'KYC Verification', icon: ShieldCheck },
  { to: '/settings/salary', label: 'Salary & Account', icon: Landmark },
  { to: '/notifications', label: 'Notifications', icon: Bell },
  { to: '/settings/profile', label: 'Profile & Security', icon: Settings },
];

export function AppShell({
  title,
  breadcrumb,
  action,
  children,
}: {
  title: string;
  breadcrumb?: string;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  const { user, logout } = usePaySplitAuth();
  const navigate = useNavigate();
  const [mobileOpen, setMobileOpen] = useState(false);

  const handleLogout = async () => {
    await logout();
    navigate('/');
  };

  return (
    <div className="min-h-screen bg-[var(--bg-app)] text-[var(--text-primary)] flex">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:w-64 lg:flex-col lg:fixed lg:inset-y-0 bg-white border-r border-slate-200 no-print">
        <div className="h-16 px-6 flex items-center border-b border-slate-200">
          <Link to="/dashboard" className="text-xl font-bold tracking-tight text-[#0F172A] whitespace-nowrap">
            PaySplit
          </Link>
        </div>

        <nav className="flex-1 px-3 py-4 space-y-1 overflow-y-auto" aria-label="Primary navigation">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            return (
              <NavLink
                key={item.to}
                to={item.to}
                className={({ isActive }) =>
                  `flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors whitespace-nowrap ${
                    isActive
                      ? 'bg-[#ECFDF5] text-[#0D7A5F]'
                      : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                  }`
                }
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span className="truncate">{item.label}</span>
              </NavLink>
            );
          })}
        </nav>

        <div className="p-4 border-t border-slate-200">
          <div className="text-xs font-medium text-slate-900 truncate">
            {user?.firstName || user?.lastName
              ? `${user?.firstName ?? ''} ${user?.lastName ?? ''}`.trim()
              : 'PaySplit Account'}
          </div>
          <div className="text-xs text-slate-500 truncate">{user?.email}</div>
          <button
            type="button"
            onClick={handleLogout}
            className="mt-3 w-full flex items-center justify-center gap-2 px-3 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors whitespace-nowrap"
          >
            <LogOut className="w-3.5 h-3.5" />
            Sign Out
          </button>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="fixed inset-0 bg-slate-900/40" onClick={() => setMobileOpen(false)} />
          <aside className="relative w-72 max-w-full bg-white h-full flex flex-col border-r border-slate-200 z-10">
            <div className="h-16 px-5 flex items-center justify-between border-b border-slate-200">
              <span className="text-lg font-bold tracking-tight text-slate-900">PaySplit</span>
              <button
                type="button"
                onClick={() => setMobileOpen(false)}
                className="p-2 text-slate-500 hover:text-slate-900 rounded-lg"
                aria-label="Close navigation"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <nav className="flex-1 px-3 py-4 space-y-1 overflow-y-auto">
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                return (
                  <NavLink
                    key={item.to}
                    to={item.to}
                    onClick={() => setMobileOpen(false)}
                    className={({ isActive }) =>
                      `flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors ${
                        isActive
                          ? 'bg-[#ECFDF5] text-[#0D7A5F]'
                          : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                      }`
                    }
                  >
                    <Icon className="w-4 h-4 shrink-0" />
                    <span>{item.label}</span>
                  </NavLink>
                );
              })}
            </nav>
            <div className="p-4 border-t border-slate-200">
              <button
                type="button"
                onClick={handleLogout}
                className="w-full flex items-center justify-center gap-2 px-3 py-2.5 text-sm font-medium text-slate-700 bg-slate-100 rounded-lg"
              >
                <LogOut className="w-4 h-4" />
                Sign Out
              </button>
            </div>
          </aside>
        </div>
      )}

      {/* Main Content */}
      <div className="flex-1 lg:pl-64 flex flex-col min-w-0">
        <header className="h-16 bg-white border-b border-slate-200 px-4 sm:px-8 flex items-center justify-between gap-4 no-print">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              className="lg:hidden p-2 -ml-2 text-slate-600 hover:text-slate-900 rounded-lg"
              aria-label="Open navigation"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="min-w-0">
              {breadcrumb && (
                <div className="text-xs text-slate-500 truncate">{breadcrumb}</div>
              )}
              <h1 className="text-lg font-semibold text-slate-900 truncate">{title}</h1>
            </div>
          </div>
          <div className="shrink-0 flex items-center gap-2.5">
            <ThemeToggle compact />
            {action}
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-8 max-w-7xl w-full mx-auto">{children}</main>
      </div>
    </div>
  );
}

export function StatusText({ status }: { status: string }) {
  const normalized = status.toLowerCase();
  let color = 'text-slate-600';
  let label = status.replaceAll('_', ' ');
  if (normalized === 'unverified') {
    label = 'Not Started';
  } else if (normalized === 'requires_review') {
    label = 'Action Required';
  } else if (normalized === 'reverification_required') {
    label = 'Re-verification Required';
  } else if (normalized === 'pending') {
    label = 'Pending Review';
  }

  if (
    normalized === 'verified' ||
    normalized === 'completed' ||
    normalized === 'successful' ||
    normalized === 'active' ||
    normalized === 'passed'
  ) {
    color = 'text-[#16A34A]';
  } else if (
    normalized === 'pending' ||
    normalized === 'in_progress' ||
    normalized === 'processing' ||
    normalized === 'partially_completed' ||
    normalized === 'requires_review' ||
    normalized === 'submitted' ||
    normalized === 'skipped_insufficient_funds'
  ) {
    color = 'text-[#D97706]';
  } else if (
    normalized === 'failed' ||
    normalized === 'rejected' ||
    normalized === 'reversed' ||
    normalized === 'reverification_required'
  ) {
    color = 'text-[#DC2626]';
  }

  return (
    <span className={`text-xs font-medium capitalize whitespace-nowrap ${color}`}>
      {label}
    </span>
  );
}

export function LoadingRows({ count = 4 }: { count?: number }) {
  return (
    <div className="space-y-3" aria-busy="true" aria-label="Loading">
      {Array.from({ length: count }).map((_, idx) => (
        <div key={idx} className="h-11 bg-slate-100 rounded-lg animate-pulse" />
      ))}
    </div>
  );
}
