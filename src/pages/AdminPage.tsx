import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Eye,
  EyeOff,
  LogOut,
  Play,
  ShieldCheck,
} from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import { formatBpsAsPercent, formatDateOnly, formatDateTime, formatNgn, nairaStringToKobo } from '../lib/format.ts';
import { BrandMark, LoadingRows, ModalFrame, SearchField, StatusText } from '../components/AppShell.tsx';
import { ThemeToggle } from '../components/ThemeToggle.tsx';
import {
  alertErrorCls,
  alertSuccessCls,
  alertWarningCls,
  btnNavySmCls,
  btnPrimaryCls,
  btnPrimarySmCls,
  btnSecondarySmCls,
  cardCls,
  cardClsSm,
  fieldBaseCls,
  fieldCls,
  labelCls,
  labelXsCls,
  linkCls,
} from '../components/ui.ts';

interface AdminSessionInfo {
  id: string;
  email: string;
  displayName: string;
  firstName?: string;
  lastName?: string;
  phone?: string;
  createdAt?: string;
  managedByEnv?: boolean;
}

interface OverviewDto {
  totalUsers: number;
  verifiedUsers: number;
  unverifiedUsers: number;
  pendingReviewUsers: number;
  totalSalaryPaidKobo: number;
  totalCycles: number;
  recentUsers: Array<{
    id: string;
    email: string;
    firstName: string;
    lastName: string;
    kycStatus: string;
    createdAt: string;
  }>;
  recentSalaryPayments: Array<{
    id: string;
    userId: string;
    userName: string;
    userEmail: string;
    providerReference: string;
    grossAmountKobo: number;
    status: string;
    receivedAt: string;
  }>;
}

interface AdminUserSummary {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  country: string;
  kycStatus: string;
  collectionAccountNumber: string | null;
  collectionBankName: string | null;
  isEligibleForTestPayin: boolean;
  ruleCount: number;
  cycleCount: number;
  createdAt: string;
}

interface AdminUserDetail {
  user: {
    id: string;
    email: string;
    firstName: string;
    lastName: string;
    phone: string;
    country: string;
    emailVerified: boolean;
    createdAt: string;
  };
  kyc: {
    status: string;
    kycRegion: string;
    ngIdType: string;
    providerCode: string;
    ninMasked: string;
    bvnMasked: string;
    documentType: string;
    documentMasked: string;
    livenessStatus: string;
    rejectionReason: string;
    verifiedAt: string | null;
  } | null;
  collectionAccount: {
    account_number: string;
    account_name: string;
    bank_name: string;
    status: string;
  } | null;
  salaryProfile: {
    employer_name: string;
    expected_salary_kobo: number;
    pay_day_of_month: number;
    auto_split_enabled: boolean;
  } | null;
  reconciliation: {
    collectionKobo: number;
    savingsKobo: number;
    externalDisbursementKobo: number;
    externalFundingKobo: number;
    equationBalanced: boolean;
  };
  wallets: Array<{ id: string; name: string; category: string; targetKobo: number; balanceKobo: number; status: string }>;
  beneficiaries: Array<{
    id: string;
    name: string;
    category: string;
    bankName: string;
    accountNumberMasked: string;
    accountName: string;
    isActive: boolean;
  }>;
  rules: Array<{
    id: string;
    name: string;
    destinationType: string;
    destinationLabel: string;
    ruleType: 'fixed' | 'percentage';
    fixedAmountKobo: number | null;
    percentageBps: number | null;
    priority: number;
    status: string;
  }>;
  cycles: Array<{
    id: string;
    providerReference: string;
    grossAmountKobo: number;
    allocatedAmountKobo: number;
    remainingAmountKobo: number;
    status: string;
    receivedAt: string;
  }>;
}

interface AdminTx {
  id: string;
  userId: string;
  userName: string;
  userEmail: string;
  txType: string;
  destinationLabel: string;
  amountKobo: number;
  status: string;
  providerReference: string;
  createdAt: string;
}

interface TestRunRecord {
  id: string;
  userId: string;
  targetUserName: string;
  targetUserEmail: string;
  adminEmail: string;
  salaryCycleId: string;
  reference: string;
  amountKobo: number;
  cycleStatus: string;
  allocatedAmountKobo: number;
  remainingAmountKobo: number;
  createdAt: string;
}

type AdminTab = 'overview' | 'users' | 'transactions' | 'test-runs' | 'settings';

export function AdminPage() {
  const queryClient = useQueryClient();

  const [adminToken, setAdminToken] = useState<string | null>(null);
  const [adminInfo, setAdminInfo] = useState<AdminSessionInfo | null>(null);
  const [authView, setAuthView] = useState<'login' | 'bootstrap' | 'forgot' | 'reset'>('login');
  const [email, setEmail] = useState('');
  const [passcode, setPasscode] = useState('');
  const [showPasscode, setShowPasscode] = useState(false);
  const [firstName, setFirstName] = useState('Compliance');
  const [lastName, setLastName] = useState('Admin');
  const [resetTokenInput, setResetTokenInput] = useState('');
  const [newPasswordInput, setNewPasswordInput] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [authMsg, setAuthMsg] = useState<string | null>(null);

  const [tab, setTab] = useState<AdminTab>('overview');
  const [selectedUserId, setSelectedUserId] = useState<string | null>(null);
  const [userDetailTab, setUserDetailTab] = useState<
    'transactions' | 'split' | 'wallets' | 'beneficiaries' | 'profile'
  >('transactions');

  const [userSearch, setUserSearch] = useState('');
  const [kycFilter, setKycFilter] = useState<'all' | 'verified' | 'pending' | 'unverified'>('all');
  const [confirmSignOut, setConfirmSignOut] = useState(false);

  // Test pay-in pre-execution modal
  const [payinModalUser, setPayinModalUser] = useState<AdminUserSummary | null>(null);
  const [payinAmountNaira, setPayinAmountNaira] = useState('600000');
  const [payinSender, setPayinSender] = useState('Talent Nation Payroll Sandbox');
  const [payinFeedback, setPayinFeedback] = useState<string | null>(null);
  const [payinError, setPayinError] = useState<string | null>(null);

  // KYC review state
  const [kycDecisionNote, setKycDecisionNote] = useState('');
  const [kycActionFeedback, setKycActionFeedback] = useState<string | null>(null);

  // Admin transactions tab state
  const [adminTxSearch, setAdminTxSearch] = useState('');
  const [adminTxStatus, setAdminTxStatus] = useState('');
  const [adminTxOffset, setAdminTxOffset] = useState(0);

  // Admin settings form state
  const [admFirst, setAdmFirst] = useState('');
  const [admLast, setAdmLast] = useState('');
  const [admPhone, setAdmPhone] = useState('');
  const [admCurPwd, setAdmCurPwd] = useState('');
  const [admNewPwd, setAdmNewPwd] = useState('');
  const [admConfirmPwd, setAdmConfirmPwd] = useState('');
  const [admSaveMsg, setAdmSaveMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const statusQuery = useQuery({
    queryKey: ['admin-status'],
    queryFn: () => apiFetch<{ bootstrapped: boolean }>('/api/v1/admin/status'),
  });

  useEffect(() => {
    if (statusQuery.data && !statusQuery.data.bootstrapped) {
      setAuthView('bootstrap');
    }
  }, [statusQuery.data]);

  const overviewQuery = useQuery({
    queryKey: ['admin-overview'],
    enabled: Boolean(adminToken),
    queryFn: () => apiFetch<{ overview: OverviewDto }>('/api/v1/admin/overview', { token: adminToken }),
  });

  const usersQuery = useQuery({
    queryKey: ['admin-users', userSearch, kycFilter],
    enabled: Boolean(adminToken),
    queryFn: async () => {
      const p = new URLSearchParams();
      if (userSearch.trim()) p.set('q', userSearch.trim());
      if (kycFilter !== 'all') p.set('kycStatus', kycFilter);
      return apiFetch<{ overview: OverviewDto; users: AdminUserSummary[] }>(`/api/v1/admin/users?${p.toString()}`, {
        token: adminToken,
      });
    },
  });

  const userDetailQuery = useQuery({
    queryKey: ['admin-user-detail', selectedUserId],
    enabled: Boolean(adminToken && selectedUserId),
    queryFn: () => apiFetch<AdminUserDetail>(`/api/v1/admin/users/${selectedUserId}`, { token: adminToken }),
  });

  const userTxQuery = useQuery({
    queryKey: ['admin-user-tx', selectedUserId],
    enabled: Boolean(adminToken && selectedUserId),
    queryFn: () =>
      apiFetch<{ transactions: AdminTx[] }>(`/api/v1/admin/transactions?userId=${selectedUserId}&limit=50`, {
        token: adminToken,
      }),
  });

  const payinUserRulesQuery = useQuery({
    queryKey: ['admin-payin-preview-user', payinModalUser?.id],
    enabled: Boolean(adminToken && payinModalUser),
    queryFn: () => apiFetch<AdminUserDetail>(`/api/v1/admin/users/${payinModalUser!.id}`, { token: adminToken }),
  });

  const adminTxQuery = useQuery({
    queryKey: ['admin-transactions', adminTxSearch, adminTxStatus, adminTxOffset],
    enabled: Boolean(adminToken && tab === 'transactions'),
    queryFn: async () => {
      const p = new URLSearchParams();
      if (adminTxSearch.trim()) p.set('q', adminTxSearch.trim());
      if (adminTxStatus) p.set('status', adminTxStatus);
      p.set('limit', '20');
      p.set('offset', String(adminTxOffset));
      return apiFetch<{ total: number; transactions: AdminTx[] }>(`/api/v1/admin/transactions?${p.toString()}`, {
        token: adminToken,
      });
    },
  });

  const testRunsQuery = useQuery({
    queryKey: ['admin-test-runs'],
    enabled: Boolean(adminToken && tab === 'test-runs'),
    queryFn: () => apiFetch<{ testRuns: TestRunRecord[] }>('/api/v1/admin/test-runs', { token: adminToken }),
  });

  const adminMeQuery = useQuery({
    queryKey: ['admin-me'],
    enabled: Boolean(adminToken),
    queryFn: () => apiFetch<{ admin: AdminSessionInfo }>('/api/v1/admin/me', { token: adminToken }),
  });

  useEffect(() => {
    if (adminMeQuery.data?.admin) {
      const a = adminMeQuery.data.admin;
      setAdminInfo(a);
      setAdmFirst(a.firstName || '');
      setAdmLast(a.lastName || '');
      setAdmPhone(a.phone || '');
    }
  }, [adminMeQuery.data]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    try {
      const res = await apiFetch<{ token: string; admin: AdminSessionInfo }>('/api/v1/admin/login', {
        method: 'POST',
        body: { email: email.trim() || undefined, passcode },
      });
      setAdminToken(res.token);
      setAdminInfo(res.admin);
      setPasscode('');
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Invalid admin credentials.');
    }
  };

  const handleBootstrap = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    try {
      const res = await apiFetch<{ token: string; admin: AdminSessionInfo }>('/api/v1/admin/bootstrap', {
        method: 'POST',
        body: {
          email: email.trim(),
          password: passcode,
          firstName: firstName.trim(),
          lastName: lastName.trim(),
          displayName: `${firstName.trim()} ${lastName.trim()}`.trim(),
        },
      });
      setAdminToken(res.token);
      setAdminInfo(res.admin);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Unable to claim admin account.');
    }
  };

  const handleForgot = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    try {
      const res = await apiFetch<{ message: string; sandboxResetToken?: string }>('/api/v1/admin/forgot-password', {
        method: 'POST',
        body: { email: email.trim() },
      });
      setAuthMsg(
        res.sandboxResetToken
          ? `${res.message} Sandbox token: ${res.sandboxResetToken}`
          : res.message,
      );
      if (res.sandboxResetToken) setResetTokenInput(res.sandboxResetToken);
      setAuthView('reset');
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Unable to request reset.');
    }
  };

  const handleReset = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    try {
      await apiFetch('/api/v1/admin/reset-password', {
        method: 'POST',
        body: { email: email.trim(), resetToken: resetTokenInput.trim(), newPassword: newPasswordInput },
      });
      setAuthMsg('Admin password updated. Sign in now.');
      setAuthView('login');
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Reset failed.');
    }
  };

  const handleSignOut = async () => {
    if (adminToken) {
      await apiFetch('/api/v1/admin/logout', { method: 'POST', token: adminToken }).catch(() => undefined);
    }
    setAdminToken(null);
    setAdminInfo(null);
    setConfirmSignOut(false);
    setSelectedUserId(null);
  };

  const payinMutation = useMutation({
    mutationFn: async () => {
      if (!payinModalUser) throw new Error('No employee selected');
      const kobo = nairaStringToKobo(payinAmountNaira);
      if (!kobo || kobo <= 0) throw new Error('Enter a valid positive salary amount in NGN.');
      return apiFetch<{ reference: string; allocatedAmountKobo?: number; cycleStatus?: string }>(
        `/api/v1/admin/users/${payinModalUser.id}/test-payin`,
        {
          method: 'POST',
          token: adminToken,
          body: { amountKobo: kobo, senderName: payinSender.trim(), triggerAutoSplit: true },
        },
      );
    },
    onSuccess: (res) => {
      setPayinError(null);
      setPayinFeedback(`Test salary pay-in posted (Ref: ${res.reference}). Auto-split processed.`);
      void queryClient.invalidateQueries({ queryKey: ['admin-overview'] });
      void queryClient.invalidateQueries({ queryKey: ['admin-users'] });
      void queryClient.invalidateQueries({ queryKey: ['admin-test-runs'] });
      if (selectedUserId) {
        void queryClient.invalidateQueries({ queryKey: ['admin-user-detail', selectedUserId] });
        void queryClient.invalidateQueries({ queryKey: ['admin-user-tx', selectedUserId] });
      }
    },
    onError: (err) => setPayinError(err instanceof Error ? err.message : 'Test pay-in failed.'),
  });

  const kycDecisionMutation = useMutation({
    mutationFn: async ({ userId, status }: { userId: string; status: string }) => {
      return apiFetch(`/api/v1/admin/users/${userId}/kyc`, {
        method: 'POST',
        token: adminToken,
        body: { status, rejectionReason: kycDecisionNote.trim() },
      });
    },
    onSuccess: (_res, vars) => {
      setKycActionFeedback(`KYC updated to ${vars.status.replaceAll('_', ' ')}.`);
      setKycDecisionNote('');
      void queryClient.invalidateQueries({ queryKey: ['admin-user-detail', vars.userId] });
      void queryClient.invalidateQueries({ queryKey: ['admin-users'] });
      void queryClient.invalidateQueries({ queryKey: ['admin-overview'] });
    },
    onError: (err) => setKycActionFeedback(err instanceof Error ? err.message : 'Unable to update KYC status.'),
  });

  const saveAdminSettingsMutation = useMutation({
    mutationFn: async () => {
      return apiFetch<{ admin: AdminSessionInfo }>('/api/v1/admin/me', {
        method: 'PUT',
        token: adminToken,
        body: {
          firstName: admFirst.trim(),
          lastName: admLast.trim(),
          phone: admPhone.trim(),
          ...(admNewPwd ? { currentPassword: admCurPwd, newPassword: admNewPwd, confirmPassword: admConfirmPwd } : {}),
        },
      });
    },
    onSuccess: (res) => {
      setAdminInfo((prev) => ({ ...prev, ...res.admin }));
      setAdmCurPwd('');
      setAdmNewPwd('');
      setAdmConfirmPwd('');
      setAdmSaveMsg({ type: 'success', text: 'Admin profile & credentials saved.' });
      void queryClient.invalidateQueries({ queryKey: ['admin-me'] });
    },
    onError: (err) => setAdmSaveMsg({ type: 'error', text: err instanceof Error ? err.message : 'Update failed.' }),
  });

  // Unauthenticated Admin Login Screen matching 23.20.14.png
  if (!adminToken) {
    return (
      <div className="min-h-screen bg-app text-ink flex flex-col">
        <header className="h-16 px-6 flex items-center justify-between border-b border-line bg-surface">
          <Link to="/" aria-label="Back to PaySplit">
            <BrandMark />
          </Link>
          <div className="flex items-center gap-3">
            <ThemeToggle compact />
            <Link to="/login" className="text-xs font-medium text-ink-2 hover:text-ink">
              Employee Sign In →
            </Link>
          </div>
        </header>

        <main className="flex-1 flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl border border-line bg-surface p-8 shadow-sm">
            <div className="text-center mb-6">
              <div className="inline-flex h-11 w-11 items-center justify-center rounded-xl bg-brand-soft text-brand-text mb-3">
                <ShieldCheck className="w-5 h-5" />
              </div>
              <h1 className="text-2xl font-bold text-ink">
                {authView === 'bootstrap'
                  ? 'Initialize Admin Account'
                  : authView === 'forgot'
                    ? 'Reset Admin Password'
                    : authView === 'reset'
                      ? 'Confirm Admin Reset'
                      : 'Compliance & Admin Sign In'}
              </h1>
              <p className="mt-1 text-xs text-ink-3">
                Dedicated governance console for KYC adjudication and sandbox pay-in simulation
              </p>
            </div>

            {authError && <div className={`${alertErrorCls} mb-4`}>{authError}</div>}
            {authMsg && <div className={`${alertSuccessCls} mb-4`}>{authMsg}</div>}

            {authView === 'login' && (
              <form onSubmit={handleLogin} className="space-y-4">
                <div>
                  <label className={labelCls}>Admin Email</label>
                  <input
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="admin@paysplit.local"
                    className={fieldCls}
                  />
                </div>
                <div>
                  <label className={labelCls}>Password / Admin Passcode</label>
                  <div className="relative">
                    <input
                      type={showPasscode ? 'text' : 'password'}
                      required
                      value={passcode}
                      onChange={(e) => setPasscode(e.target.value)}
                      className={`${fieldCls} pr-10`}
                    />
                    <button
                      type="button"
                      onClick={() => setShowPasscode((v) => !v)}
                      className="absolute right-3 top-1/2 -translate-y-1/2 mt-0.5 text-ink-3 hover:text-ink"
                      aria-label={showPasscode ? 'Hide password' : 'Show password'}
                    >
                      {showPasscode ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>
                <div className="flex justify-end">
                  <button type="button" onClick={() => setAuthView('forgot')} className={`text-xs ${linkCls}`}>
                    Forgot password?
                  </button>
                </div>
                <button type="submit" className={`${btnPrimaryCls} w-full`}>
                  Sign in to Admin Console
                </button>
              </form>
            )}

            {authView === 'bootstrap' && (
              <form onSubmit={handleBootstrap} className="space-y-4">
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className={labelXsCls}>First Name</label>
                    <input value={firstName} onChange={(e) => setFirstName(e.target.value)} className={fieldCls} />
                  </div>
                  <div>
                    <label className={labelXsCls}>Last Name</label>
                    <input value={lastName} onChange={(e) => setLastName(e.target.value)} className={fieldCls} />
                  </div>
                </div>
                <div>
                  <label className={labelXsCls}>Admin Email</label>
                  <input
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className={fieldCls}
                  />
                </div>
                <div>
                  <label className={labelXsCls}>Password (10+ characters)</label>
                  <input
                    type="password"
                    required
                    minLength={10}
                    value={passcode}
                    onChange={(e) => setPasscode(e.target.value)}
                    className={fieldCls}
                  />
                </div>
                <button type="submit" className={`${btnPrimaryCls} w-full`}>
                  Claim Admin Account
                </button>
              </form>
            )}

            {authView === 'forgot' && (
              <form onSubmit={handleForgot} className="space-y-4">
                <div>
                  <label className={labelCls}>Admin Email</label>
                  <input
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className={fieldCls}
                  />
                </div>
                <button type="submit" className={`${btnPrimaryCls} w-full`}>
                  Request Reset Token
                </button>
                <button type="button" onClick={() => setAuthView('login')} className="text-xs text-ink-3 hover:text-ink">
                  ← Back to Admin Sign In
                </button>
              </form>
            )}

            {authView === 'reset' && (
              <form onSubmit={handleReset} className="space-y-4">
                <div>
                  <label className={labelCls}>Reset Token</label>
                  <input
                    required
                    value={resetTokenInput}
                    onChange={(e) => setResetTokenInput(e.target.value)}
                    className={`${fieldCls} font-mono`}
                  />
                </div>
                <div>
                  <label className={labelCls}>New Admin Password (10+ chars)</label>
                  <input
                    type="password"
                    required
                    minLength={10}
                    value={newPasswordInput}
                    onChange={(e) => setNewPasswordInput(e.target.value)}
                    className={fieldCls}
                  />
                </div>
                <button type="submit" className={`${btnPrimaryCls} w-full`}>
                  Reset Password
                </button>
              </form>
            )}
          </div>
        </main>
      </div>
    );
  }

  const overview = overviewQuery.data?.overview;
  const usersList = usersQuery.data?.users ?? [];
  const detail = userDetailQuery.data;

  const ADMIN_NAV: Array<{ id: AdminTab; label: string }> = [
    { id: 'overview', label: 'Overview' },
    { id: 'users', label: 'Manage Users' },
    { id: 'transactions', label: 'Transactions' },
    { id: 'test-runs', label: 'Test Runs' },
    { id: 'settings', label: 'Settings' },
  ];

  return (
    <div className="min-h-screen bg-app text-ink flex flex-col">
      {/* Admin 3-Zone Top Bar matching 23.21.06.png & 07.05.20.jpeg */}
      <header className="sticky top-0 z-40 h-16 bg-surface border-b border-line">
        <div className="max-w-7xl mx-auto h-full px-4 sm:px-6 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2 shrink-0">
            <BrandMark />
            <span className="hidden sm:inline text-xs font-semibold text-ink-3 pl-1">Admin</span>
          </div>

          <nav className="flex items-center gap-5 sm:gap-7 h-full overflow-x-auto" aria-label="Admin navigation">
            {ADMIN_NAV.map((item) => {
              const active = tab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setTab(item.id);
                    setSelectedUserId(null);
                  }}
                  className={`relative h-full inline-flex items-center text-xs sm:text-sm font-medium whitespace-nowrap transition-colors ${
                    active ? 'text-ink font-semibold' : 'text-ink-2 hover:text-ink'
                  }`}
                >
                  {item.label}
                  {active && <span className="absolute inset-x-0 bottom-0 h-0.5 bg-brand rounded-full" />}
                </button>
              );
            })}
          </nav>

          <div className="flex items-center gap-2 shrink-0">
            <ThemeToggle compact />
            <span className="hidden md:inline text-xs font-medium text-ink-2">
              {adminInfo?.displayName || adminInfo?.email}
            </span>
            <button
              type="button"
              onClick={() => setConfirmSignOut(true)}
              className="flex h-9 w-9 items-center justify-center rounded-lg border border-line text-danger-text hover:bg-danger-soft"
              aria-label="Sign out of Admin Console"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 py-6 space-y-6">
        {/* OVERVIEW TAB */}
        {tab === 'overview' && (
          <div className="space-y-6">
            <div>
              <h1 className="text-2xl font-bold text-ink">
                Welcome back, {adminInfo?.firstName || adminInfo?.displayName || 'Admin'}
              </h1>
              <p className="text-xs text-ink-3">Platform compliance, KYC readiness, and recent payroll simulations</p>
            </div>

            {overviewQuery.isLoading || !overview ? (
              <LoadingRows count={4} />
            ) : (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                  <div className={cardClsSm}>
                    <div className="text-xs text-ink-3">Total Employees</div>
                    <div className="mt-1 text-2xl font-bold text-ink tabular-nums">{overview.totalUsers}</div>
                  </div>
                  <div className={cardClsSm}>
                    <div className="text-xs text-ink-3">Verified KYC</div>
                    <div className="mt-1 text-2xl font-bold text-success-text tabular-nums">{overview.verifiedUsers}</div>
                  </div>
                  <div className={cardClsSm}>
                    <div className="text-xs text-ink-3">Pending Compliance Review</div>
                    <div className="mt-1 text-2xl font-bold text-warning-text tabular-nums">
                      {overview.pendingReviewUsers}
                    </div>
                  </div>
                  <div className={cardClsSm}>
                    <div className="text-xs text-ink-3">Total Gross Salary Processed</div>
                    <div className="mt-1 text-2xl font-bold text-ink tabular-nums">
                      {formatNgn(overview.totalSalaryPaidKobo)}
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                  <div className={cardCls}>
                    <div className="flex items-center justify-between mb-4">
                      <h2 className="text-base font-bold text-ink">Recent Employees</h2>
                      <button
                        type="button"
                        onClick={() => setTab('users')}
                        className="text-xs font-semibold text-brand-text hover:underline"
                      >
                        Manage Users &gt;
                      </button>
                    </div>
                    <div className="divide-y divide-line">
                      {overview.recentUsers.map((u) => (
                        <div key={u.id} className="py-3 flex items-center justify-between gap-2 text-xs">
                          <div>
                            <div className="font-semibold text-ink">
                              {u.firstName} {u.lastName}
                            </div>
                            <div className="text-ink-3">{u.email}</div>
                          </div>
                          <div className="flex items-center gap-3">
                            <StatusText status={u.kycStatus} />
                            <button
                              type="button"
                              onClick={() => {
                                setTab('users');
                                setSelectedUserId(u.id);
                              }}
                              className="font-semibold text-brand-text hover:underline"
                            >
                              Inspect
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className={cardCls}>
                    <div className="flex items-center justify-between mb-4">
                      <h2 className="text-base font-bold text-ink">Recent Salary Pay-Ins</h2>
                      <button
                        type="button"
                        onClick={() => setTab('test-runs')}
                        className="text-xs font-semibold text-brand-text hover:underline"
                      >
                        Test Runs &gt;
                      </button>
                    </div>
                    {overview.recentSalaryPayments.length === 0 ? (
                      <p className="text-xs text-ink-3 py-8 text-center">No salary payments settled yet.</p>
                    ) : (
                      <div className="divide-y divide-line">
                        {overview.recentSalaryPayments.map((p) => (
                          <div key={p.id} className="py-3 flex items-center justify-between gap-2 text-xs">
                            <div>
                              <div className="font-semibold text-ink">{p.userName}</div>
                              <div className="font-mono text-ink-3">{p.providerReference}</div>
                            </div>
                            <div className="text-right">
                              <div className="font-bold text-ink tabular-nums">{formatNgn(p.grossAmountKobo)}</div>
                              <StatusText status={p.status} />
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </>
            )}
          </div>
        )}

        {/* MANAGE USERS TAB — LIST VIEW (23.21.06.png) */}
        {tab === 'users' && !selectedUserId && (
          <div className="space-y-6">
            {overview && (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div className={cardClsSm}>
                  <div className="text-xs text-ink-3">Total Employees</div>
                  <div className="mt-1 text-2xl font-bold text-ink tabular-nums">{overview.totalUsers}</div>
                </div>
                <div className={cardClsSm}>
                  <div className="text-xs text-ink-3">Verified Employees</div>
                  <div className="mt-1 text-2xl font-bold text-success-text tabular-nums">{overview.verifiedUsers}</div>
                </div>
                <div className={cardClsSm}>
                  <div className="text-xs text-ink-3">Pending / Unverified</div>
                  <div className="mt-1 text-2xl font-bold text-warning-text tabular-nums">{overview.unverifiedUsers}</div>
                </div>
              </div>
            )}

            <div className={cardCls}>
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
                <div className="inline-flex rounded-lg border border-line bg-subtle p-1 self-start">
                  {(
                    [
                      ['all', 'All Employees'],
                      ['verified', 'Verified'],
                      ['pending', 'Pending'],
                      ['unverified', 'Unverified'],
                    ] as const
                  ).map(([k, label]) => (
                    <button
                      key={k}
                      type="button"
                      onClick={() => setKycFilter(k)}
                      className={`px-3 py-1 rounded-md text-xs font-semibold ${
                        kycFilter === k ? 'bg-surface text-ink shadow-xs' : 'text-ink-3 hover:text-ink'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <SearchField
                  value={userSearch}
                  onChange={setUserSearch}
                  placeholder="Search employees..."
                  className="w-full sm:w-64"
                />
              </div>

              {usersQuery.isLoading ? (
                <LoadingRows count={4} />
              ) : usersList.length === 0 ? (
                <div className="py-10 text-center text-xs text-ink-3">No matching employee accounts found.</div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-line text-left text-xs text-ink-3">
                        <th className="py-2.5 pr-3 font-medium">Employee</th>
                        <th className="py-2.5 pr-3 font-medium">Collection NUBAN</th>
                        <th className="py-2.5 pr-3 font-medium">KYC Status</th>
                        <th className="py-2.5 pr-3 font-medium">Rules / Cycles</th>
                        <th className="py-2.5 text-right font-medium">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line">
                      {usersList.map((u) => (
                        <tr key={u.id} className="hover:bg-hover/35">
                          <td className="py-3 pr-3">
                            <div className="font-semibold text-ink">
                              {u.firstName} {u.lastName}
                            </div>
                            <div className="text-xs text-ink-3">{u.email}</div>
                          </td>
                          <td className="py-3 pr-3 text-xs">
                            {u.collectionAccountNumber ? (
                              <span className="font-mono text-ink">
                                *****{(u.collectionAccountNumber || '').slice(-4)} ({u.collectionBankName})
                              </span>
                            ) : (
                              <span className="text-ink-3">Not provisioned</span>
                            )}
                          </td>
                          <td className="py-3 pr-3">
                            <StatusText status={u.kycStatus} />
                          </td>
                          <td className="py-3 pr-3 text-xs text-ink-2 tabular-nums">
                            {u.ruleCount} rules • {u.cycleCount} cycles
                          </td>
                          <td className="py-3 text-right">
                            <div className="inline-flex items-center gap-2">
                              <button
                                type="button"
                                disabled={!u.isEligibleForTestPayin}
                                onClick={() => {
                                  setPayinFeedback(null);
                                  setPayinError(null);
                                  setPayinModalUser(u);
                                }}
                                title={
                                  u.isEligibleForTestPayin
                                    ? 'Simulate incoming salary pay-in'
                                    : 'Requires Verified KYC + Active Collection Account'
                                }
                                className={btnPrimarySmCls}
                              >
                                <Play className="w-3 h-3" />
                                Pay salary
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setKycActionFeedback(null);
                                  setSelectedUserId(u.id);
                                }}
                                className={btnSecondarySmCls}
                                aria-label={`Inspect ${u.email}`}
                              >
                                <Eye className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        )}

        {/* MANAGE USERS — USER DETAIL VIEW (23.21.34.png - 23.22.29.png) */}
        {tab === 'users' && selectedUserId && (
          <div className="space-y-6">
            <button type="button" onClick={() => setSelectedUserId(null)} className={btnSecondarySmCls}>
              <ArrowLeft className="w-3.5 h-3.5" />
              Back to Manage Users
            </button>

            {userDetailQuery.isLoading || !detail ? (
              <LoadingRows count={5} />
            ) : (
              <>
                <div className={cardCls}>
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                    <div>
                      <div className="flex items-center gap-3">
                        <h1 className="text-xl font-bold text-ink">
                          {detail.user.firstName} {detail.user.lastName}
                        </h1>
                        <StatusText status={detail.kyc?.status ?? 'unverified'} />
                      </div>
                      <p className="text-xs text-ink-3 mt-1">
                        {detail.user.email} • {detail.user.country} • Joined {formatDateOnly(detail.user.createdAt)}
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={detail.kyc?.status !== 'verified' || detail.collectionAccount?.status !== 'active'}
                      onClick={() => {
                        setPayinFeedback(null);
                        setPayinError(null);
                        setPayinModalUser({
                          id: detail.user.id,
                          email: detail.user.email,
                          firstName: detail.user.firstName,
                          lastName: detail.user.lastName,
                          country: detail.user.country,
                          kycStatus: detail.kyc?.status ?? 'unverified',
                          collectionAccountNumber: detail.collectionAccount?.account_number ?? null,
                          collectionBankName: detail.collectionAccount?.bank_name ?? null,
                          isEligibleForTestPayin:
                            detail.kyc?.status === 'verified' && detail.collectionAccount?.status === 'active',
                          ruleCount: detail.rules.length,
                          cycleCount: detail.cycles.length,
                          createdAt: detail.user.createdAt,
                        });
                      }}
                      className={btnPrimarySmCls}
                    >
                      <Play className="w-3.5 h-3.5" />
                      Run Test Salary Pay-In
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                  <div className={cardClsSm}>
                    <div className="text-xs text-ink-3">Collection Balance</div>
                    <div className="mt-1 text-xl font-bold text-ink tabular-nums">
                      {formatNgn(detail.reconciliation.collectionKobo)}
                    </div>
                  </div>
                  <div className={cardClsSm}>
                    <div className="text-xs text-ink-3">Wallets Total</div>
                    <div className="mt-1 text-xl font-bold text-ink tabular-nums">
                      {formatNgn(detail.reconciliation.savingsKobo)}
                    </div>
                  </div>
                  <div className={cardClsSm}>
                    <div className="text-xs text-ink-3">External Disbursed</div>
                    <div className="mt-1 text-xl font-bold text-ink tabular-nums">
                      {formatNgn(detail.reconciliation.externalDisbursementKobo)}
                    </div>
                  </div>
                  <div className={cardClsSm}>
                    <div className="text-xs text-ink-3">Ledger Equation</div>
                    <div className="mt-1 text-sm font-bold text-success-text">
                      {detail.reconciliation.equationBalanced ? 'Balanced (0 drift)' : 'Attention Needed'}
                    </div>
                  </div>
                </div>

                <div className={cardCls}>
                  <div className="flex flex-wrap gap-2 border-b border-line pb-3 mb-5">
                    {(
                      [
                        ['transactions', 'Transactions'],
                        ['split', 'Split Rules & Cycles'],
                        ['wallets', 'Wallets'],
                        ['beneficiaries', 'Beneficiaries'],
                        ['profile', 'Profile & Verification'],
                      ] as const
                    ).map(([k, label]) => (
                      <button
                        key={k}
                        type="button"
                        onClick={() => setUserDetailTab(k)}
                        className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold ${
                          userDetailTab === k
                            ? 'bg-brand-solid text-on-brand'
                            : 'bg-subtle text-ink-2 hover:text-ink'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>

                  {userDetailTab === 'transactions' && (
                    <div className="overflow-x-auto">
                      <table className="w-full text-sm">
                        <thead>
                          <tr className="border-b border-line text-left text-xs text-ink-3">
                            <th className="pb-2 pr-3 font-medium">Date</th>
                            <th className="pb-2 pr-3 font-medium">Destination</th>
                            <th className="pb-2 pr-3 font-medium">Type</th>
                            <th className="pb-2 pr-3 font-medium">Amount</th>
                            <th className="pb-2 font-medium">Status</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-line">
                          {(userTxQuery.data?.transactions ?? []).map((tx) => (
                            <tr key={tx.id}>
                              <td className="py-2.5 pr-3 text-xs text-ink-3">{formatDateTime(tx.createdAt)}</td>
                              <td className="py-2.5 pr-3 font-medium text-ink">{tx.destinationLabel}</td>
                              <td className="py-2.5 pr-3 text-xs text-ink-2">{tx.txType}</td>
                              <td className="py-2.5 pr-3 font-mono font-semibold tabular-nums">
                                {formatNgn(tx.amountKobo)}
                              </td>
                              <td className="py-2.5">
                                <StatusText status={tx.status} />
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}

                  {userDetailTab === 'split' && (
                    <div className="space-y-6">
                      <div>
                        <h3 className="text-sm font-bold text-ink mb-2">Configured Split Rules</h3>
                        <div className="divide-y divide-line border border-line rounded-xl">
                          {detail.rules.map((r) => (
                            <div key={r.id} className="px-4 py-2.5 flex items-center justify-between text-xs">
                              <span>
                                <strong>P{r.priority}</strong> • {r.name} → {r.destinationLabel}
                              </span>
                              <span className="font-semibold tabular-nums">
                                {r.ruleType === 'fixed'
                                  ? formatNgn(r.fixedAmountKobo ?? 0)
                                  : formatBpsAsPercent(r.percentageBps)}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                      <div>
                        <h3 className="text-sm font-bold text-ink mb-2">Salary Cycles</h3>
                        <div className="divide-y divide-line border border-line rounded-xl">
                          {detail.cycles.map((c) => (
                            <div key={c.id} className="px-4 py-2.5 flex items-center justify-between text-xs">
                              <div>
                                <div className="font-mono font-semibold text-ink">{c.providerReference}</div>
                                <div className="text-ink-3">{formatDateTime(c.receivedAt)}</div>
                              </div>
                              <div className="text-right">
                                <div className="font-bold tabular-nums">{formatNgn(c.grossAmountKobo)}</div>
                                <StatusText status={c.status} />
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    </div>
                  )}

                  {userDetailTab === 'wallets' && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                      {detail.wallets.map((w) => (
                        <div key={w.id} className="rounded-xl border border-line bg-subtle/40 p-4">
                          <div className="flex items-center justify-between">
                            <span className="font-bold text-ink text-sm">{w.name}</span>
                            <StatusText status={w.status} />
                          </div>
                          <div className="text-xs text-ink-3 mt-0.5">{w.category}</div>
                          <div className="mt-3 text-xl font-bold tabular-nums">{formatNgn(w.balanceKobo)}</div>
                        </div>
                      ))}
                    </div>
                  )}

                  {userDetailTab === 'beneficiaries' && (
                    <div className="overflow-x-auto">
                      <table className="w-full text-sm">
                        <thead>
                          <tr className="border-b border-line text-left text-xs text-ink-3">
                            <th className="pb-2 pr-3 font-medium">Name</th>
                            <th className="pb-2 pr-3 font-medium">Bank</th>
                            <th className="pb-2 pr-3 font-medium">Masked NUBAN</th>
                            <th className="pb-2 pr-3 font-medium">Category</th>
                            <th className="pb-2 font-medium">Status</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-line">
                          {detail.beneficiaries.map((b) => (
                            <tr key={b.id}>
                              <td className="py-2.5 pr-3 font-medium text-ink">{b.name}</td>
                              <td className="py-2.5 pr-3 text-xs text-ink-2">{b.bankName}</td>
                              <td className="py-2.5 pr-3 font-mono text-xs">{b.accountNumberMasked}</td>
                              <td className="py-2.5 pr-3 text-xs">{b.category}</td>
                              <td className="py-2.5">
                                <StatusText status={b.isActive ? 'active' : 'paused'} />
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}

                  {userDetailTab === 'profile' && (
                    <div className="space-y-6">
                      {kycActionFeedback && <div className={alertSuccessCls}>{kycActionFeedback}</div>}

                      <div className="grid grid-cols-1 md:grid-cols-2 gap-6 text-xs">
                        <div className="rounded-xl border border-line bg-subtle/40 p-4 space-y-2">
                          <h3 className="text-sm font-bold text-ink">Identity &amp; Liveness Record</h3>
                          <div>Region: {detail.kyc?.kycRegion || 'NG'}</div>
                          <div>BVN: {detail.kyc?.bvnMasked || '—'}</div>
                          <div>NIN: {detail.kyc?.ninMasked || '—'}</div>
                          <div>Intl Document: {detail.kyc?.documentMasked || '—'}</div>
                          <div>
                            Liveness:{' '}
                            {detail.kyc?.kycRegion === 'NG'
                              ? 'Not required'
                              : detail.kyc?.livenessStatus || 'not_started'}
                          </div>
                          {detail.kyc?.rejectionReason && (
                            <div className="text-danger-text">Note: {detail.kyc.rejectionReason}</div>
                          )}
                        </div>

                        <div className="rounded-xl border border-line bg-subtle/40 p-4 space-y-3">
                          <h3 className="text-sm font-bold text-ink">Compliance KYC Decision</h3>
                          <div>
                            <label className={labelXsCls}>Decision Note / Rejection Reason</label>
                            <input
                              value={kycDecisionNote}
                              onChange={(e) => setKycDecisionNote(e.target.value)}
                              placeholder="Required when rejecting or requesting re-verification"
                              className={fieldCls}
                            />
                          </div>
                          <div className="flex flex-wrap gap-2">
                            <button
                              type="button"
                              disabled={kycDecisionMutation.isPending}
                              onClick={() =>
                                kycDecisionMutation.mutate({ userId: detail.user.id, status: 'verified' })
                              }
                              className={btnPrimarySmCls}
                            >
                              Approve KYC
                            </button>
                            <button
                              type="button"
                              disabled={kycDecisionMutation.isPending}
                              onClick={() =>
                                kycDecisionMutation.mutate({ userId: detail.user.id, status: 'requires_review' })
                              }
                              className={btnSecondarySmCls}
                            >
                              Action Required
                            </button>
                            <button
                              type="button"
                              disabled={kycDecisionMutation.isPending}
                              onClick={() =>
                                kycDecisionMutation.mutate({ userId: detail.user.id, status: 'reverification_required' })
                              }
                              className={btnSecondarySmCls}
                            >
                              Re-verify
                            </button>
                            <button
                              type="button"
                              disabled={kycDecisionMutation.isPending}
                              onClick={() =>
                                kycDecisionMutation.mutate({ userId: detail.user.id, status: 'rejected' })
                              }
                              className="px-3 py-2 rounded-lg text-xs font-semibold bg-danger-solid text-white"
                            >
                              Reject
                            </button>
                          </div>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        )}

        {/* PLATFORM TRANSACTIONS TAB */}
        {tab === 'transactions' && (
          <div className={cardCls + ' space-y-4'}>
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <h1 className="text-lg font-bold text-ink">Platform-Wide Ledger Activity</h1>
              <div className="flex items-center gap-2">
                <SearchField
                  value={adminTxSearch}
                  onChange={(v) => {
                    setAdminTxSearch(v);
                    setAdminTxOffset(0);
                  }}
                  placeholder="Search user, destination, ref..."
                  className="w-60"
                />
                <select
                  value={adminTxStatus}
                  onChange={(e) => {
                    setAdminTxStatus(e.target.value);
                    setAdminTxOffset(0);
                  }}
                  className={fieldBaseCls}
                >
                  <option value="">All Statuses</option>
                  <option value="successful">Successful</option>
                  <option value="pending">Pending</option>
                  <option value="failed">Failed</option>
                  <option value="reversed">Reversed</option>
                </select>
              </div>
            </div>

            {adminTxQuery.isLoading ? (
              <LoadingRows count={5} />
            ) : (
              <>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-line text-left text-xs text-ink-3">
                        <th className="py-2 pr-3 font-medium">Employee</th>
                        <th className="py-2 pr-3 font-medium">Destination</th>
                        <th className="py-2 pr-3 font-medium">Type</th>
                        <th className="py-2 pr-3 font-medium">Amount</th>
                        <th className="py-2 pr-3 font-medium">Status</th>
                        <th className="py-2 font-medium">Timestamp</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line">
                      {(adminTxQuery.data?.transactions ?? []).map((tx) => (
                        <tr key={tx.id}>
                          <td className="py-2.5 pr-3 text-xs">
                            <div className="font-semibold text-ink">{tx.userName}</div>
                            <div className="text-ink-3">{tx.userEmail}</div>
                          </td>
                          <td className="py-2.5 pr-3 text-xs font-medium text-ink">{tx.destinationLabel}</td>
                          <td className="py-2.5 pr-3 text-xs text-ink-2">{tx.txType}</td>
                          <td className="py-2.5 pr-3 font-mono font-semibold tabular-nums">
                            {formatNgn(tx.amountKobo)}
                          </td>
                          <td className="py-2.5 pr-3">
                            <StatusText status={tx.status} />
                          </td>
                          <td className="py-2.5 text-xs text-ink-3">{formatDateTime(tx.createdAt)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className="pt-3 border-t border-line flex items-center justify-between text-xs text-ink-2">
                  <span>Total: {adminTxQuery.data?.total ?? 0}</span>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      disabled={adminTxOffset === 0}
                      onClick={() => setAdminTxOffset(Math.max(0, adminTxOffset - 20))}
                      className="px-3 py-1.5 rounded-lg border border-line disabled:opacity-40"
                    >
                      <ChevronLeft className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={adminTxOffset + 20 >= (adminTxQuery.data?.total ?? 0)}
                      onClick={() => setAdminTxOffset(adminTxOffset + 20)}
                      className="px-3 py-1.5 rounded-lg border border-line disabled:opacity-40"
                    >
                      <ChevronRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>
        )}

        {/* TEST RUNS TAB */}
        {tab === 'test-runs' && (
          <div className={cardCls}>
            <h1 className="text-lg font-bold text-ink mb-4">Sandbox Salary Test Runs</h1>
            {testRunsQuery.isLoading ? (
              <LoadingRows count={4} />
            ) : (testRunsQuery.data?.testRuns ?? []).length === 0 ? (
              <div className="py-10 text-center text-xs text-ink-3 border border-dashed border-line rounded-xl">
                No admin-triggered test salary pay-ins recorded yet. Open &ldquo;Manage Users&rdquo; to trigger one.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-line text-left text-xs text-ink-3">
                      <th className="py-2 pr-3 font-medium">Employee</th>
                      <th className="py-2 pr-3 font-medium">Reference</th>
                      <th className="py-2 pr-3 font-medium">Gross Pay-In</th>
                      <th className="py-2 pr-3 font-medium">Allocated</th>
                      <th className="py-2 pr-3 font-medium">Status</th>
                      <th className="py-2 font-medium">Date</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {(testRunsQuery.data?.testRuns ?? []).map((tr) => (
                      <tr key={tr.id}>
                        <td className="py-2.5 pr-3 text-xs">
                          <div className="font-semibold text-ink">{tr.targetUserName}</div>
                          <div className="text-ink-3">{tr.targetUserEmail}</div>
                        </td>
                        <td className="py-2.5 pr-3 font-mono text-xs text-ink-2">{tr.reference}</td>
                        <td className="py-2.5 pr-3 font-semibold tabular-nums">{formatNgn(tr.amountKobo)}</td>
                        <td className="py-2.5 pr-3 font-semibold text-brand-text tabular-nums">
                          {formatNgn(tr.allocatedAmountKobo)}
                        </td>
                        <td className="py-2.5 pr-3">
                          <StatusText status={tr.cycleStatus} />
                        </td>
                        <td className="py-2.5 text-xs text-ink-3">{formatDateTime(tr.createdAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* SETTINGS TAB matching 07.05.20.jpeg */}
        {tab === 'settings' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className={`${cardClsSm} lg:col-span-4 space-y-4 self-start`}>
              <div>
                <h2 className="text-lg font-bold text-ink">
                  {adminInfo?.firstName || adminInfo?.displayName || 'Admin'} {adminInfo?.lastName ?? ''}
                </h2>
                <p className="text-xs text-ink-3">{adminInfo?.email}</p>
              </div>
              {adminInfo?.createdAt && (
                <div className="text-xs text-ink-3 border-t border-line pt-3">
                  Account created {formatDateOnly(adminInfo.createdAt)}
                </div>
              )}
              <button
                type="button"
                onClick={() => setConfirmSignOut(true)}
                className="w-full rounded-lg border border-danger-line bg-danger-soft py-2.5 text-xs font-semibold text-danger-text hover:bg-danger-line/35"
              >
                Sign Out
              </button>
            </div>

            <div className={`${cardCls} lg:col-span-8`}>
              <h2 className="text-base font-bold text-ink mb-4">Admin Personal Details &amp; Security</h2>
              {admSaveMsg && (
                <div className={`mb-4 ${admSaveMsg.type === 'success' ? alertSuccessCls : alertErrorCls}`}>
                  {admSaveMsg.text}
                </div>
              )}
              {adminInfo?.managedByEnv ? (
                <div className={alertWarningCls}>
                  Admin session is authenticated via `ADMIN_PASSCODE` environment variable. Update it in deployment
                  environment settings.
                </div>
              ) : (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    setAdmSaveMsg(null);
                    saveAdminSettingsMutation.mutate();
                  }}
                  className="space-y-4"
                >
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className={labelXsCls}>First Name</label>
                      <input value={admFirst} onChange={(e) => setAdmFirst(e.target.value)} className={fieldCls} />
                    </div>
                    <div>
                      <label className={labelXsCls}>Last Name</label>
                      <input value={admLast} onChange={(e) => setAdmLast(e.target.value)} className={fieldCls} />
                    </div>
                  </div>
                  <div>
                    <label className={labelXsCls}>Phone Number</label>
                    <input value={admPhone} onChange={(e) => setAdmPhone(e.target.value)} className={fieldCls} />
                  </div>
                  <div className="pt-4 border-t border-line space-y-4">
                    <h3 className="text-sm font-bold text-ink">Update Admin Password (Optional)</h3>
                    <div>
                      <label className={labelXsCls}>Current Password</label>
                      <input
                        type="password"
                        value={admCurPwd}
                        onChange={(e) => setAdmCurPwd(e.target.value)}
                        className={fieldCls}
                      />
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div>
                        <label className={labelXsCls}>New Password (10+ chars)</label>
                        <input
                          type="password"
                          value={admNewPwd}
                          onChange={(e) => setAdmNewPwd(e.target.value)}
                          className={fieldCls}
                        />
                      </div>
                      <div>
                        <label className={labelXsCls}>Confirm New Password</label>
                        <input
                          type="password"
                          value={admConfirmPwd}
                          onChange={(e) => setAdmConfirmPwd(e.target.value)}
                          className={fieldCls}
                        />
                      </div>
                    </div>
                  </div>
                  <div className="flex justify-end">
                    <button type="submit" disabled={saveAdminSettingsMutation.isPending} className={btnPrimarySmCls}>
                      {saveAdminSettingsMutation.isPending ? 'Saving...' : 'Save Admin Settings'}
                    </button>
                  </div>
                </form>
              )}
            </div>
          </div>
        )}
      </main>

      {/* Pre-Execution Test Pay-In Modal */}
      {payinModalUser && (
        <ModalFrame
          title="Simulate Sandbox Salary Pay-In"
          subtitle={`Credit dedicated collection account for ${payinModalUser.firstName} ${payinModalUser.lastName}`}
          onClose={() => setPayinModalUser(null)}
        >
          {payinFeedback && <div className={`${alertSuccessCls} mb-4`}>{payinFeedback}</div>}
          {payinError && <div className={`${alertErrorCls} mb-4`}>{payinError}</div>}

          <div className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className={labelXsCls}>Gross Salary (NGN)</label>
                <input
                  value={payinAmountNaira}
                  onChange={(e) => setPayinAmountNaira(e.target.value)}
                  className={fieldCls}
                />
              </div>
              <div>
                <label className={labelXsCls}>Employer Sender Name</label>
                <input
                  value={payinSender}
                  onChange={(e) => setPayinSender(e.target.value)}
                  className={fieldCls}
                />
              </div>
            </div>

            {payinUserRulesQuery.data && (
              <div className="rounded-xl border border-line bg-subtle/50 p-3.5 space-y-2 text-xs">
                <div className="font-semibold text-ink">Active Split Rules That Will Trigger:</div>
                {payinUserRulesQuery.data.rules.filter((r) => r.status === 'active').length === 0 ? (
                  <p className="text-ink-3">No active split rules configured; gross salary will remain in collection account.</p>
                ) : (
                  payinUserRulesQuery.data.rules
                    .filter((r) => r.status === 'active')
                    .map((r) => (
                      <div key={r.id} className="flex justify-between">
                        <span>
                          P{r.priority} • {r.name} ({r.destinationLabel})
                        </span>
                        <span className="font-semibold tabular-nums">
                          {r.ruleType === 'fixed'
                            ? formatNgn(r.fixedAmountKobo ?? 0)
                            : formatBpsAsPercent(r.percentageBps)}
                        </span>
                      </div>
                    ))
                )}
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setPayinModalUser(null)} className={btnSecondarySmCls}>
                Close
              </button>
              <button
                type="button"
                disabled={payinMutation.isPending}
                onClick={() => payinMutation.mutate()}
                className={btnNavySmCls}
              >
                <Play className="w-3.5 h-3.5" />
                {payinMutation.isPending ? 'Posting Pay-In...' : 'Post Test Salary & Execute Split'}
              </button>
            </div>
          </div>
        </ModalFrame>
      )}

      {/* Admin Sign Out Modal */}
      {confirmSignOut && (
        <ModalFrame title="Sign out of Admin Console?" onClose={() => setConfirmSignOut(false)} maxWidth="max-w-sm">
          <p className="text-sm text-ink-2">You will need to sign in again with your admin credentials.</p>
          <div className="mt-5 grid grid-cols-2 gap-3">
            <button type="button" onClick={() => setConfirmSignOut(false)} className={btnSecondarySmCls}>
              Cancel
            </button>
            <button type="button" onClick={() => void handleSignOut()} className={btnPrimarySmCls}>
              Sign out
            </button>
          </div>
        </ModalFrame>
      )}
    </div>
  );
}
