import React, { useEffect, useRef, useState } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  Bell,
  ChevronDown,
  FileSpreadsheet,
  Landmark,
  LogOut,
  Menu,
  Search,
  Settings,
  ShieldCheck,
  Split,
  CalendarClock,
  X,
} from 'lucide-react';
import { usePaySplitAuth } from '../lib/authContext.tsx';
import { apiFetch } from '../lib/api.ts';
import { ThemeToggle } from './ThemeToggle.tsx';
import { Footer } from './Footer.tsx';
import { btnPrimarySmCls, btnSecondarySmCls, fieldBaseCls } from './ui.ts';

const PRIMARY_NAV = [
  { to: '/dashboard', label: 'Dashboard', match: (p: string) => p.startsWith('/dashboard') },
  {
    to: '/transactions',
    label: 'Transactions',
    match: (p: string) => p.startsWith('/transactions') || p.startsWith('/statements'),
  },
  {
    to: '/savings',
    label: 'Destination',
    match: (p: string) =>
      p.startsWith('/savings') || p.startsWith('/beneficiaries') || p.startsWith('/destinations'),
  },
  {
    to: '/rules',
    label: 'Split Rules',
    match: (p: string) => p.startsWith('/rules') || p.startsWith('/cycles'),
  },
];

const QUICK_ROUTES = [
  { label: 'Dashboard Overview', to: '/dashboard', category: 'Workspace' },
  { label: 'Wallets & Vaults', to: '/savings', category: 'Destination' },
  { label: 'Beneficiaries', to: '/beneficiaries', category: 'Destination' },
  { label: 'Split Rules & Simulator', to: '/rules', category: 'Automation' },
  { label: 'Transaction History', to: '/transactions', category: 'Ledger' },
  { label: 'Salary Cycles', to: '/cycles', category: 'Payroll' },
  { label: 'Statements & Exports (CSV/PDF)', to: '/statements', category: 'Ledger' },
  { label: 'Salary Collection Account', to: '/settings/salary', category: 'Settings' },
  { label: 'KYC Identity Verification', to: '/kyc', category: 'Compliance' },
  { label: 'Profile, Notifications & Security', to: '/settings/profile', category: 'Settings' },
];

export function BrandMark({ lightText = false }: { lightText?: boolean }) {
  return (
    <span className="flex items-center gap-2.5 whitespace-nowrap shrink-0">
      <span
        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-brand-solid text-on-brand"
        aria-hidden="true"
      >
        <Split className="h-4 w-4" />
      </span>
      <span
        className={`font-display text-lg font-bold tracking-tight ${
          lightText ? 'text-white' : 'text-ink'
        }`}
      >
        Paysplit
      </span>
    </span>
  );
}

export function AppShell({
  title,
  breadcrumb,
  action,
  hideHeaderBar = false,
  children,
}: {
  title: string;
  breadcrumb?: string;
  action?: React.ReactNode;
  hideHeaderBar?: boolean;
  children: React.ReactNode;
}) {
  const { user, logout, getAccessToken, isAuthenticated, profileError } = usePaySplitAuth();
  const navigate = useNavigate();
  const location = useLocation();

  const [mobileOpen, setMobileOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [confirmSignOut, setConfirmSignOut] = useState(false);
  const [signingOut, setSigningOut] = useState(false);

  const accountRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const unreadQuery = useQuery({
    queryKey: ['nav-unread'],
    enabled: isAuthenticated,
    staleTime: 30_000,
    queryFn: async () => {
      const token = await getAccessToken();
      const res = await apiFetch<{ notifications: Array<{ readAt: string | null }> }>(
        '/api/v1/notifications',
        { token },
      );
      return res.notifications.filter((n) => !n.readAt).length;
    },
  });

  const firstName = user?.firstName?.trim() || 'Account';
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
    setMobileOpen(false);
    setAccountOpen(false);
    setSearchOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    const onOutside = (e: MouseEvent) => {
      if (accountRef.current && !accountRef.current.contains(e.target as Node)) {
        setAccountOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setAccountOpen(false);
        setSearchOpen(false);
        setMobileOpen(false);
        setConfirmSignOut(false);
      }
    };
    document.addEventListener('mousedown', onOutside);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onOutside);
      document.removeEventListener('keydown', onKey);
    };
  }, []);

  useEffect(() => {
    if (searchOpen) {
      setTimeout(() => searchInputRef.current?.focus(), 20);
    }
  }, [searchOpen]);

  const handleConfirmLogout = async () => {
    setSigningOut(true);
    try {
      await logout();
      setConfirmSignOut(false);
      navigate('/');
    } finally {
      setSigningOut(false);
    }
  };

  const filteredQuickRoutes = QUICK_ROUTES.filter(
    (r) =>
      !searchQuery.trim() ||
      r.label.toLowerCase().includes(searchQuery.trim().toLowerCase()) ||
      r.category.toLowerCase().includes(searchQuery.trim().toLowerCase()),
  );

  const unreadCount = unreadQuery.data ?? 0;

  return (
    <div className="min-h-screen bg-app text-ink flex flex-col">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-[60] focus:rounded-lg focus:bg-surface focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:text-brand-text focus:shadow-md focus:outline-none focus:ring-2 focus:ring-brand"
      >
        Skip to main content
      </a>

      {/* Top Horizontal Header — 3-Zone Layout matching docs/design/ */}
      <header className="sticky top-0 z-40 h-16 bg-surface border-b border-line no-print">
        <div className="max-w-7xl mx-auto h-full px-4 sm:px-6 flex items-center justify-between gap-4">
          {/* Zone 1: Brand + Mobile toggle */}
          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              className="md:hidden p-2 -ml-2 text-ink-2 hover:text-ink rounded-lg"
              aria-label="Open menu"
            >
              <Menu className="w-5 h-5" />
            </button>
            <Link to="/?from=logo" aria-label="PaySplit home">
              <BrandMark />
            </Link>
          </div>

          {/* Zone 2: Center 4-item Top Navigation */}
          <nav className="hidden md:flex items-center gap-7 h-full" aria-label="Primary navigation">
            {PRIMARY_NAV.map((item) => {
              const active = item.match(location.pathname);
              return (
                <Link
                  key={item.to}
                  to={item.to}
                  className={`relative h-full inline-flex items-center text-sm font-medium whitespace-nowrap transition-colors ${
                    active ? 'text-ink font-semibold' : 'text-ink-2 hover:text-ink'
                  }`}
                >
                  {item.label}
                  {active && (
                    <span
                      className="absolute inset-x-0 bottom-0 h-0.5 bg-brand rounded-full"
                      aria-hidden="true"
                    />
                  )}
                </Link>
              );
            })}
          </nav>

          {/* Zone 3: Search, Notification Bell, Theme Toggle, Profile Chip */}
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setSearchOpen(true)}
              className="flex h-9 w-9 items-center justify-center rounded-lg border border-line bg-surface text-ink-2 hover:bg-hover hover:text-ink transition-colors"
              aria-label="Quick search"
            >
              <Search className="w-4 h-4" />
            </button>

            <Link
              to="/notifications"
              className="relative flex h-9 w-9 items-center justify-center rounded-lg border border-line bg-surface text-ink-2 hover:bg-hover hover:text-ink transition-colors"
              aria-label="Notifications"
            >
              <Bell className="w-4 h-4" />
              {unreadCount > 0 && (
                <span
                  className="absolute -top-1 -right-1 min-w-[17px] h-[17px] px-1 rounded-full bg-brand-solid text-[10px] font-bold text-on-brand flex items-center justify-center tabular-nums"
                  aria-label={`${unreadCount} unread notifications`}
                >
                  {unreadCount > 9 ? '9+' : unreadCount}
                </span>
              )}
            </Link>

            <ThemeToggle compact />

            <div className="relative" ref={accountRef}>
              <button
                type="button"
                onClick={() => setAccountOpen((v) => !v)}
                aria-expanded={accountOpen}
                aria-haspopup="menu"
                className="flex items-center gap-2 h-9 pl-1.5 pr-2.5 rounded-lg border border-line bg-surface hover:bg-hover transition-colors whitespace-nowrap"
              >
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-brand-soft text-[11px] font-bold text-brand-text">
                  {initials}
                </span>
                <span className="hidden sm:inline text-xs font-medium text-ink">{firstName}</span>
                <ChevronDown className="w-3.5 h-3.5 text-ink-3" />
              </button>

              {accountOpen && (
                <div
                  role="menu"
                  className="absolute right-0 mt-2 w-60 rounded-xl border border-line bg-surface shadow-lg py-1.5 z-50"
                >
                  <div className="px-3.5 py-2.5 border-b border-line">
                    <div className="text-xs font-semibold text-ink truncate">{displayName}</div>
                    <div className="text-[11px] text-ink-3 truncate">{user?.email}</div>
                  </div>
                  <div className="py-1">
                    <Link
                      to="/settings/profile"
                      role="menuitem"
                      className="flex items-center gap-2.5 px-3.5 py-2 text-xs font-medium text-ink-2 hover:bg-hover hover:text-ink"
                    >
                      <Settings className="w-3.5 h-3.5 text-ink-3" />
                      Profile & Security
                    </Link>
                    <Link
                      to="/settings/salary"
                      role="menuitem"
                      className="flex items-center gap-2.5 px-3.5 py-2 text-xs font-medium text-ink-2 hover:bg-hover hover:text-ink"
                    >
                      <Landmark className="w-3.5 h-3.5 text-ink-3" />
                      Salary & Account
                    </Link>
                    <Link
                      to="/cycles"
                      role="menuitem"
                      className="flex items-center gap-2.5 px-3.5 py-2 text-xs font-medium text-ink-2 hover:bg-hover hover:text-ink"
                    >
                      <CalendarClock className="w-3.5 h-3.5 text-ink-3" />
                      Salary Cycles
                    </Link>
                    <Link
                      to="/kyc"
                      role="menuitem"
                      className="flex items-center gap-2.5 px-3.5 py-2 text-xs font-medium text-ink-2 hover:bg-hover hover:text-ink"
                    >
                      <ShieldCheck className="w-3.5 h-3.5 text-ink-3" />
                      KYC Verification
                    </Link>
                    <Link
                      to="/statements"
                      role="menuitem"
                      className="flex items-center gap-2.5 px-3.5 py-2 text-xs font-medium text-ink-2 hover:bg-hover hover:text-ink"
                    >
                      <FileSpreadsheet className="w-3.5 h-3.5 text-ink-3" />
                      Statements & Exports
                    </Link>
                  </div>
                  <div className="border-t border-line pt-1">
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setAccountOpen(false);
                        setConfirmSignOut(true);
                      }}
                      className="w-full flex items-center gap-2.5 px-3.5 py-2 text-xs font-medium text-danger-text hover:bg-danger-soft text-left"
                    >
                      <LogOut className="w-3.5 h-3.5" />
                      Sign Out
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      </header>

      {/* Mobile Navigation Drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 md:hidden flex">
          <div className="fixed inset-0 bg-black/50" onClick={() => setMobileOpen(false)} aria-hidden="true" />
          <aside
            className="relative w-72 max-w-full bg-surface h-full flex flex-col border-r border-line z-10"
            role="dialog"
            aria-modal="true"
            aria-label="Mobile navigation"
          >
            <div className="h-16 px-5 flex items-center justify-between border-b border-line">
              <Link to="/?from=logo" aria-label="PaySplit home" onClick={() => setMobileOpen(false)}>
                <BrandMark />
              </Link>
              <button
                type="button"
                onClick={() => setMobileOpen(false)}
                className="p-2 text-ink-3 hover:text-ink rounded-lg"
                aria-label="Close menu"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <nav className="flex-1 p-3 space-y-1 overflow-y-auto">
              {[
                { to: '/dashboard', label: 'Dashboard' },
                { to: '/transactions', label: 'Transactions' },
                { to: '/savings', label: 'Wallets' },
                { to: '/beneficiaries', label: 'Beneficiaries' },
                { to: '/rules', label: 'Split Rules' },
                { to: '/cycles', label: 'Salary Cycles' },
                { to: '/statements', label: 'Statements' },
                { to: '/kyc', label: 'KYC Verification' },
                { to: '/settings/salary', label: 'Salary & Account' },
                { to: '/notifications', label: 'Notifications' },
                { to: '/settings/profile', label: 'Profile & Security' },
              ].map((item) => (
                <NavLink
                  key={item.to}
                  to={item.to}
                  className={({ isActive }) =>
                    `block rounded-lg px-3.5 py-2.5 text-sm font-medium ${
                      isActive ? 'bg-brand-soft text-brand-text' : 'text-ink-2 hover:bg-hover hover:text-ink'
                    }`
                  }
                >
                  {item.label}
                </NavLink>
              ))}
            </nav>
            <div className="p-4 border-t border-line">
              <button
                type="button"
                onClick={() => {
                  setMobileOpen(false);
                  setConfirmSignOut(true);
                }}
                className={`${btnSecondarySmCls} w-full`}
              >
                <LogOut className="w-4 h-4" />
                Sign Out
              </button>
            </div>
          </aside>
        </div>
      )}

      {/* Quick Search Modal */}
      {searchOpen && (
        <div
          className="fixed inset-0 z-50 flex items-start justify-center pt-20 px-4 bg-black/45"
          role="dialog"
          aria-modal="true"
          aria-label="Quick navigation search"
          onClick={() => setSearchOpen(false)}
        >
          <div
            className="w-full max-w-lg rounded-2xl border border-line bg-surface shadow-xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-3 px-4 py-3 border-b border-line">
              <Search className="w-4 h-4 text-ink-3 shrink-0" />
              <input
                ref={searchInputRef}
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && searchQuery.trim()) {
                    setSearchOpen(false);
                    navigate(`/transactions?q=${encodeURIComponent(searchQuery.trim())}`);
                  }
                }}
                placeholder="Jump to page or press Enter to search transactions..."
                className="flex-1 bg-transparent text-sm text-ink placeholder:text-ink-3 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setSearchOpen(false)}
                className="p-1 text-ink-3 hover:text-ink rounded"
                aria-label="Close search"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="max-h-72 overflow-y-auto p-2 space-y-1">
              {searchQuery.trim() && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchOpen(false);
                    navigate(`/transactions?q=${encodeURIComponent(searchQuery.trim())}`);
                  }}
                  className="w-full text-left px-3 py-2.5 rounded-lg text-xs font-medium text-brand-text bg-brand-soft hover:bg-hover"
                >
                  Search ledger transactions for &ldquo;{searchQuery.trim()}&rdquo; →
                </button>
              )}
              {filteredQuickRoutes.map((route) => (
                <Link
                  key={route.to}
                  to={route.to}
                  onClick={() => setSearchOpen(false)}
                  className="flex items-center justify-between px-3 py-2.5 rounded-lg text-sm text-ink-2 hover:bg-hover hover:text-ink"
                >
                  <span>{route.label}</span>
                  <span className="text-xs text-ink-3">{route.category}</span>
                </Link>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Sign Out Confirmation Modal matching design 23.01.01.png */}
      {confirmSignOut && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50"
          role="dialog"
          aria-modal="true"
          aria-labelledby="signout-title"
          onClick={() => setConfirmSignOut(false)}
        >
          <div
            className="w-full max-w-sm rounded-2xl border border-line bg-surface p-6 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <h2 id="signout-title" className="text-base font-bold text-ink">
              Sign out of Paysplit?
            </h2>
            <p className="mt-1.5 text-sm text-ink-2">
              If you sign out, you will need to sign in again to access your account.
            </p>
            <div className="mt-5 grid grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => setConfirmSignOut(false)}
                className={btnSecondarySmCls}
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={signingOut}
                onClick={() => void handleConfirmLogout()}
                className={btnPrimarySmCls}
              >
                {signingOut ? 'Signing out...' : 'Sign out'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Page Subheader + Content */}
      <main id="main-content" tabIndex={-1} className="flex-1 w-full outline-none">
        {!hideHeaderBar && (
          <div className="max-w-7xl mx-auto px-4 sm:px-6 pt-6 pb-2 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h1 className="text-xl sm:text-2xl font-bold text-ink">{title}</h1>
              {breadcrumb && <div className="mt-0.5 text-xs text-ink-3">{breadcrumb}</div>}
            </div>
            {action && <div className="shrink-0 flex items-center gap-2">{action}</div>}
          </div>
        )}
        <div className="max-w-7xl mx-auto px-4 sm:px-6 py-4 pb-10">{children}</div>
      </main>
      {profileError && (
        <div className="mx-auto w-full max-w-7xl px-4 sm:px-6 pb-4 text-sm text-warning-text" role="status">
          Profile sync issue: {profileError}
        </div>
      )}
      <Footer />
    </div>
  );
}

export function StatusText({ status }: { status: string }) {
  const normalized = (status || '').toLowerCase();
  let color = 'text-ink-2';
  let label = (status || '').replaceAll('_', ' ');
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
    normalized === 'success' ||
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
    normalized === 'paused' ||
    normalized === 'draft' ||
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

export function ModalFrame({
  title,
  subtitle,
  onClose,
  maxWidth = 'max-w-lg',
  children,
}: {
  title: string;
  subtitle?: string;
  onClose: () => void;
  maxWidth?: string;
  children: React.ReactNode;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={onClose}
    >
      <div
        className={`w-full ${maxWidth} rounded-2xl border border-line bg-surface shadow-xl overflow-hidden`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="relative px-6 pt-6 pb-4 border-b border-line bg-gradient-to-b from-subtle/70 to-surface flex items-start justify-between gap-4">
          <div className="text-center flex-1 pl-6">
            <h2 className="text-lg font-bold text-ink">{title}</h2>
            {subtitle && <p className="mt-1 text-xs text-ink-3">{subtitle}</p>}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-ink-3 hover:text-ink rounded-lg hover:bg-hover shrink-0"
            aria-label={`Close ${title}`}
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="p-6 max-h-[82vh] overflow-y-auto">{children}</div>
      </div>
    </div>
  );
}

export function SearchField({
  value,
  onChange,
  placeholder = 'Search...',
  className = '',
}: {
  value: string;
  onChange: (val: string) => void;
  placeholder?: string;
  className?: string;
}) {
  return (
    <div className={`relative ${className}`}>
      <Search className="w-4 h-4 text-ink-3 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
      <input
        type="text"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className={`${fieldBaseCls} pl-9 py-2 w-full`}
      />
    </div>
  );
}
