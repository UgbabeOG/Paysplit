import React, { useEffect, useRef, useState } from 'react';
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
import { btnSecondaryCls, btnSecondarySmCls } from './ui.ts';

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

function BrandMark() {
  return (
    <span className="flex items-center gap-2.5">
      <span
        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-brand-solid text-on-brand"
        aria-hidden="true"
      >
        <Split className="h-4 w-4" />
      </span>
      <span className="font-display text-xl font-bold tracking-tight text-ink whitespace-nowrap">
        PaySplit
      </span>
    </span>
  );
}

function NavList({ onNavigate }: { onNavigate?: () => void }) {
  return (
    <>
      {NAV_ITEMS.map((item) => {
        const Icon = item.icon;
        return (
          <NavLink
            key={item.to}
            to={item.to}
            onClick={onNavigate}
            className={({ isActive }) =>
              `flex min-h-10 items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors whitespace-nowrap ${
                isActive
                  ? 'bg-brand-soft text-brand-text'
                  : 'text-ink-2 hover:bg-hover hover:text-ink'
              }`
            }
          >
            <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span className="truncate">{item.label}</span>
          </NavLink>
        );
      })}
    </>
  );
}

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
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const menuButtonRef = useRef<HTMLButtonElement | null>(null);

  const displayName =
    user?.firstName || user?.lastName
      ? `${user?.firstName ?? ''} ${user?.lastName ?? ''}`.trim()
      : 'PaySplit Account';
  const initials =
    displayName
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part.charAt(0).toUpperCase())
      .join('') || 'PS';

  useEffect(() => {
    if (!mobileOpen) return;
    closeButtonRef.current?.focus();
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMobileOpen(false);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener('keydown', onKeyDown);
      menuButtonRef.current?.focus();
    };
  }, [mobileOpen]);

  const handleLogout = async () => {
    await logout();
    navigate('/');
  };

  return (
    <div className="min-h-screen bg-app text-ink flex">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-[60] focus:rounded-lg focus:bg-surface focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:text-brand-text focus:shadow-md focus:outline-none focus:ring-2 focus:ring-brand"
      >
        Skip to main content
      </a>

      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:w-64 lg:flex-col lg:fixed lg:inset-y-0 bg-surface border-r border-line no-print">
        <div className="h-16 px-6 flex items-center border-b border-line">
          <Link to="/dashboard" aria-label="PaySplit dashboard">
            <BrandMark />
          </Link>
        </div>

        <nav className="flex-1 px-3 py-4 space-y-1 overflow-y-auto" aria-label="Primary navigation">
          <NavList />
        </nav>

        <div className="p-4 border-t border-line">
          <div className="flex min-w-0 items-center gap-3">
            <span
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-brand-soft text-xs font-bold text-brand-text"
              aria-hidden="true"
            >
              {initials}
            </span>
            <span className="min-w-0">
              <span className="block truncate text-xs font-semibold text-ink">{displayName}</span>
              <span className="block truncate text-xs text-ink-3">{user?.email}</span>
            </span>
          </div>
          <button type="button" onClick={handleLogout} className={`${btnSecondarySmCls} mt-3 w-full`}>
            <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
            Sign Out
          </button>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="fixed inset-0 bg-ink/50" onClick={() => setMobileOpen(false)} aria-hidden="true" />
          <aside
            className="relative w-72 max-w-full bg-surface h-full flex flex-col border-r border-line z-10"
            role="dialog"
            aria-modal="true"
            aria-label="Navigation"
          >
            <div className="h-16 px-5 flex items-center justify-between border-b border-line">
              <BrandMark />
              <button
                type="button"
                ref={closeButtonRef}
                onClick={() => setMobileOpen(false)}
                className="p-2 text-ink-3 hover:text-ink rounded-lg"
                aria-label="Close navigation"
              >
                <X className="w-5 h-5" aria-hidden="true" />
              </button>
            </div>
            <nav className="flex-1 px-3 py-4 space-y-1 overflow-y-auto" aria-label="Primary navigation">
              <NavList onNavigate={() => setMobileOpen(false)} />
            </nav>
            <div className="p-4 border-t border-line">
              <button type="button" onClick={handleLogout} className={`${btnSecondaryCls} w-full`}>
                <LogOut className="h-4 w-4" aria-hidden="true" />
                Sign Out
              </button>
            </div>
          </aside>
        </div>
      )}

      {/* Main Content */}
      <div className="flex-1 lg:pl-64 flex flex-col min-w-0">
        <header className="h-16 sticky top-0 z-30 bg-surface border-b border-line px-4 sm:px-8 flex items-center justify-between gap-4 no-print">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              ref={menuButtonRef}
              onClick={() => setMobileOpen(true)}
              className="lg:hidden p-2 -ml-2 text-ink-2 hover:text-ink rounded-lg"
              aria-label="Open navigation"
              aria-expanded={mobileOpen}
            >
              <Menu className="w-5 h-5" aria-hidden="true" />
            </button>
            <div className="min-w-0">
              {breadcrumb && <div className="text-xs text-ink-3 truncate">{breadcrumb}</div>}
              <h1 className="text-lg font-semibold text-ink truncate">{title}</h1>
            </div>
          </div>
          <div className="shrink-0 flex items-center gap-2.5">
            <ThemeToggle compact />
            {action}
          </div>
        </header>

        <main id="main-content" tabIndex={-1} className="flex-1 p-4 sm:p-8 max-w-7xl w-full mx-auto outline-none">
          {children}
        </main>
      </div>
    </div>
  );
}

export function StatusText({ status }: { status: string }) {
  const normalized = status.toLowerCase();
  let color = 'text-ink-2';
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
    color = 'text-success-text';
  } else if (
    normalized === 'pending' ||
    normalized === 'in_progress' ||
    normalized === 'processing' ||
    normalized === 'partially_completed' ||
    normalized === 'requires_review' ||
    normalized === 'submitted' ||
    normalized === 'skipped_insufficient_funds'
  ) {
    color = 'text-warning-text';
  } else if (
    normalized === 'failed' ||
    normalized === 'rejected' ||
    normalized === 'reversed' ||
    normalized === 'reverification_required'
  ) {
    color = 'text-danger-text';
  }

  return (
    <span className={`inline-flex items-center gap-1.5 text-xs font-medium capitalize whitespace-nowrap ${color}`}>
      <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-current" aria-hidden="true" />
      {label}
    </span>
  );
}

export function LoadingRows({ count = 4 }: { count?: number }) {
  return (
    <div className="space-y-3" aria-busy="true" aria-label="Loading">
      <span className="sr-only" role="status">
        Loading…
      </span>
      {Array.from({ length: count }).map((_, idx) => (
        <div key={idx} className="h-11 bg-subtle rounded-lg animate-pulse" aria-hidden="true" />
      ))}
    </div>
  );
}
