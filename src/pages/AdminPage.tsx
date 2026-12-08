import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ShieldCheck,
  ShieldAlert,
  Users,
  CheckCircle2,
  Play,
  LogOut,
  RefreshCw,
  Settings,
} from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import { formatBpsAsPercent, formatDateTime, formatNgn, nairaStringToKobo } from '../lib/format.ts';
import { StatusText } from '../components/AppShell.tsx';
import { ThemeToggle } from '../components/ThemeToggle.tsx';

interface AdminStatus {
  passcodeEnvConfigured: boolean;
  bootstrapped: boolean;
}

interface AdminOverview {
  totalUsers: number;
  verifiedUsers: number;
  unverifiedUsers: number;
  pendingReviewUsers: number;
  totalSalaryPaidKobo: number;
  totalCycles: number;
}

interface AdminUserSummary {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  phone: string;
  country: string;
  emailVerified: boolean;
  onboardingCompleted: boolean;
  createdAt: string;
  kycStatus: string;
  kycRegion: string;
  ngIdType?: string;
  ninMasked: string;
  bvnMasked: string;
  documentType: string;
  documentMasked: string;
  livenessStatus: string;
  rejectionReason: string;
  collectionAccountNumber: string | null;
  collectionBankName: string | null;
  collectionStatus: string | null;
  isEligibleForTestPayin: boolean;
  walletCount: number;
  beneficiaryCount: number;
  ruleCount: number;
  cycleCount: number;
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
    onboardingCompleted: boolean;
    createdAt: string;
  };
  kyc: {
    status: string;
    kycRegion: string;
    ngIdType?: string;
    providerCode?: string;
    ninMasked: string;
    bvnMasked: string;
    documentType: string;
    documentMasked: string;
    dob: string;
    livenessStatus: string;
    livenessConfidence: number | null;
    provider: string;
    rejectionReason: string;
    verifiedAt: string | null;
  } | null;
  collectionAccount: {
    account_number: string;
    account_name: string;
    bank_name: string;
    status: string;
  } | null;
  reconciliation: {
    collectionKobo: number;
    savingsKobo: number;
    allocationClearingKobo: number;
    externalDisbursementKobo: number;
    externalFundingKobo: number;
    equationBalanced: boolean;
    entriesBalanced: boolean;
  };
  wallets: Array<{
    id: string;
    name: string;
    category?: string;
    targetKobo: number;
    balanceKobo: number;
    status: string;
  }>;
  beneficiaries: Array<{
    id: string;
    name: string;
    category?: string;
    bankName: string;
    accountNumberMasked: string;
    accountName: string;
    isVerified?: boolean;
    isActive: boolean;
  }>;
  rules: Array<{
    id: string;
    name: string;
    destinationLabel: string;
    ruleType: 'fixed' | 'percentage';
    fixedAmountKobo: number | null;
    percentageBps: number | null;
    priority: number;
    isActive: boolean;
  }>;
  cycles: Array<{
    id: string;
    providerReference: string;
    senderName: string;
    grossAmountKobo: number;
    allocatedAmountKobo: number;
    remainingAmountKobo: number;
    status: string;
    receivedAt: string;
    allocations: Array<{
      id: string;
      ruleName: string;
      destinationType: string;
      amountKobo: number;
      priority: number;
      status: string;
      skipReason?: string;
      transferStatus: string | null;
      failureReason: string | null;
    }>;
  }>;
}

const ALL_KYC_DECISIONS = [
  { value: 'verified', label: 'Approved (Verified)' },
  { value: 'requires_review', label: 'Action Required (Requires Review)' },
  { value: 'pending', label: 'Pending Review' },
  { value: 'in_progress', label: 'In Progress' },
  { value: 'reverification_required', label: 'Re-verification Required' },
  { value: 'rejected', label: 'Rejected' },
  { value: 'unverified', label: 'Not Started (Unverified)' },
] as const;

export function AdminPage() {
  const [adminToken, setAdminToken] = useState<string | null>(null);
  const [adminInfo, setAdminInfo] = useState<{ email: string; displayName: string; managedByEnv?: boolean } | null>(
    null,
  );
  const [status, setStatus] = useState<AdminStatus | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);

  // Auth / Password reset form states
  const [authView, setAuthView] = useState<'login' | 'forgot' | 'reset'>('login');
  const [email, setEmail] = useState('');
  const [displayName, setDisplayName] = useState('PaySplit Compliance Admin');
  const [passcode, setPasscode] = useState('');
  const [resetTokenInput, setResetTokenInput] = useState('');
  const [newAdminPassword, setNewAdminPassword] = useState('');
  const [sandboxAdminResetToken, setSandboxAdminResetToken] = useState<string | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [authMsg, setAuthMsg] = useState<string | null>(null);
  const [authBusy, setAuthBusy] = useState(false);

  // Dashboard states
  const [overview, setOverview] = useState<AdminOverview | null>(null);
  const [users, setUsers] = useState<AdminUserSummary[]>([]);
  const [selectedUserId, setSelectedUserId] = useState<string | null>(null);
  const [detail, setDetail] = useState<AdminUserDetail | null>(null);
  const [kycFilter, setKycFilter] = useState<string>('all');
  const [searchTerm, setSearchTerm] = useState('');
  const [loadingUsers, setLoadingUsers] = useState(false);
  const [loadingDetail, setLoadingDetail] = useState(false);

  // Admin Profile Modal/Drawer state
  const [showProfilePanel, setShowProfilePanel] = useState(false);
  const [profileDisplayName, setProfileDisplayName] = useState('');
  const [profileNewPassword, setProfileNewPassword] = useState('');

  // Action states
  const [selectedKycDecision, setSelectedKycDecision] = useState<string>('verified');
  const [rejectionReason, setRejectionReason] = useState('');
  const [payinNaira, setPayinNaira] = useState('600000');
  const [payinSender, setPayinSender] = useState('Talent Nation Sandbox Payroll');
  const [autoSplit, setAutoSplit] = useState(true);
  const [actionMessage, setActionMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [actionBusy, setActionBusy] = useState(false);

  useEffect(() => {
    void apiFetch<AdminStatus>('/api/v1/admin/status')
      .then((res) => setStatus(res))
      .catch((err) => setStatusError(err instanceof Error ? err.message : 'Unable to check admin status'));
  }, []);

  const loadAdminMe = async (token: string) => {
    try {
      const res = await apiFetch<{
        admin: { email: string; displayName: string; managedByEnv?: boolean };
      }>('/api/v1/admin/me', { token });
      setAdminInfo(res.admin);
      setProfileDisplayName(res.admin.displayName);
    } catch {
      // Ignore secondary profile fetch errors
    }
  };

  const loadUsers = async (token: string) => {
    setLoadingUsers(true);
    try {
      const params = new URLSearchParams();
      if (searchTerm.trim()) params.set('q', searchTerm.trim());
      if (kycFilter !== 'all') params.set('kycStatus', kycFilter);
      const res = await apiFetch<{ overview?: AdminOverview; users: AdminUserSummary[] }>(
        `/api/v1/admin/users?${params.toString()}`,
        { token },
      );
      setUsers(res.users);
      if (res.overview) setOverview(res.overview);
      if (!selectedUserId && res.users.length > 0) {
        setSelectedUserId(res.users[0].id);
      }
    } catch (err) {
      setActionMessage({ type: 'error', text: err instanceof Error ? err.message : 'Unable to load users' });
    } finally {
      setLoadingUsers(false);
    }
  };

  const loadUserDetail = async (token: string, userId: string) => {
    setLoadingDetail(true);
    try {
      const res = await apiFetch<AdminUserDetail>(`/api/v1/admin/users/${userId}`, { token });
      setDetail(res);
    } catch (err) {
      setActionMessage({ type: 'error', text: err instanceof Error ? err.message : 'Unable to load user details' });
    } finally {
      setLoadingDetail(false);
    }
  };

  useEffect(() => {
    if (adminToken) {
      void loadAdminMe(adminToken);
    }
  }, [adminToken]);

  useEffect(() => {
    if (adminToken) {
      void loadUsers(adminToken);
    }
  }, [adminToken, kycFilter, searchTerm]);

  useEffect(() => {
    if (adminToken && selectedUserId) {
      void loadUserDetail(adminToken, selectedUserId);
    }
  }, [adminToken, selectedUserId]);

  const handleBootstrap = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    setAuthBusy(true);
    try {
      const res = await apiFetch<{
        token: string;
        admin: { email: string; displayName: string };
      }>('/api/v1/admin/bootstrap', {
        method: 'POST',
        body: { email: email.trim(), password: passcode, displayName: displayName.trim() },
      });
      setAdminToken(res.token);
      setAdminInfo(res.admin);
      setProfileDisplayName(res.admin.displayName);
      setPasscode('');
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Unable to initialize admin account');
    } finally {
      setAuthBusy(false);
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    setAuthBusy(true);
    try {
      const res = await apiFetch<{
        token: string;
        admin: { email: string; displayName: string };
      }>('/api/v1/admin/login', {
        method: 'POST',
        body: {
          ...(email.trim() ? { email: email.trim() } : {}),
          passcode,
        },
      });
      setAdminToken(res.token);
      setAdminInfo(res.admin);
      setProfileDisplayName(res.admin.displayName);
      setPasscode('');
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Invalid admin credentials');
    } finally {
      setAuthBusy(false);
    }
  };

  const handleAdminForgot = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    setAuthMsg(null);
    setSandboxAdminResetToken(null);
    setAuthBusy(true);
    try {
      const res = await apiFetch<{ message: string; sandboxResetToken?: string }>(
        '/api/v1/admin/forgot-password',
        { method: 'POST', body: { email: email.trim() } },
      );
      setAuthMsg(res.message);
      if (res.sandboxResetToken) {
        setSandboxAdminResetToken(res.sandboxResetToken);
        setResetTokenInput(res.sandboxResetToken);
      }
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Unable to request admin reset');
    } finally {
      setAuthBusy(false);
    }
  };

  const handleAdminReset = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    setAuthMsg(null);
    setAuthBusy(true);
    try {
      await apiFetch('/api/v1/admin/reset-password', {
        method: 'POST',
        body: {
          email: email.trim(),
          resetToken: resetTokenInput.trim(),
          newPassword: newAdminPassword,
        },
      });
      setAuthView('login');
      setAuthMsg('Admin password updated. Sign in with your new password.');
      setNewAdminPassword('');
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Unable to reset admin password');
    } finally {
      setAuthBusy(false);
    }
  };

  const handleSaveAdminProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adminToken) return;
    setActionMessage(null);
    setActionBusy(true);
    try {
      const res = await apiFetch<{ admin: { email: string; displayName: string } }>('/api/v1/admin/me', {
        method: 'PUT',
        token: adminToken,
        body: {
          displayName: profileDisplayName.trim(),
          ...(profileNewPassword ? { newPassword: profileNewPassword } : {}),
        },
      });
      setAdminInfo((prev) => ({ ...(prev ?? {}), ...res.admin }));
      setProfileNewPassword('');
      setActionMessage({ type: 'success', text: 'Admin profile updated.' });
      setShowProfilePanel(false);
    } catch (err) {
      setActionMessage({ type: 'error', text: err instanceof Error ? err.message : 'Unable to update admin profile' });
    } finally {
      setActionBusy(false);
    }
  };

  const handleKycDecision = async (decision: string) => {
    if (!adminToken || !selectedUserId) return;
    if ((decision === 'rejected' || decision === 'reverification_required') && !rejectionReason.trim()) {
      setActionMessage({
        type: 'error',
        text: 'Enter a review note before rejecting or requesting re-verification.',
      });
      return;
    }
    setActionBusy(true);
    setActionMessage(null);
    try {
      await apiFetch(`/api/v1/admin/users/${selectedUserId}/kyc`, {
        method: 'POST',
        token: adminToken,
        body: { status: decision, rejectionReason: rejectionReason.trim() },
      });
      setRejectionReason('');
      setActionMessage({ type: 'success', text: `User KYC updated to ${decision.replaceAll('_', ' ')}.` });
      await Promise.all([loadUsers(adminToken), loadUserDetail(adminToken, selectedUserId)]);
    } catch (err) {
      setActionMessage({ type: 'error', text: err instanceof Error ? err.message : 'Unable to update KYC' });
    } finally {
      setActionBusy(false);
    }
  };

  const handleTestPayin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adminToken || !selectedUserId) return;
    const amountKobo = nairaStringToKobo(payinNaira);
    if (!amountKobo || amountKobo <= 0) {
      setActionMessage({ type: 'error', text: 'Enter a positive NGN salary amount.' });
      return;
    }
    setActionBusy(true);
    setActionMessage(null);
    try {
      const res = await apiFetch<{ reference: string; salaryCycleId: string; status?: string }>(
        `/api/v1/admin/users/${selectedUserId}/test-payin`,
        {
          method: 'POST',
          token: adminToken,
          body: {
            amountKobo,
            senderName: payinSender.trim() || 'Sandbox Employer Payroll',
            triggerAutoSplit: autoSplit,
          },
        },
      );
      setActionMessage({
        type: 'success',
        text: `Sandbox salary pay-in posted (${res.reference}). Cycle & ledger reconciled.`,
      });
      await Promise.all([loadUsers(adminToken), loadUserDetail(adminToken, selectedUserId)]);
    } catch (err) {
      setActionMessage({ type: 'error', text: err instanceof Error ? err.message : 'Test pay-in rejected' });
    } finally {
      setActionBusy(false);
    }
  };

  const handleSignOut = async () => {
    if (adminToken) {
      await apiFetch('/api/v1/admin/logout', { method: 'POST', token: adminToken }).catch(() => undefined);
    }
    setAdminToken(null);
    setAdminInfo(null);
    setDetail(null);
    setShowProfilePanel(false);
  };

  if (!adminToken) {
    return (
      <div className="min-h-screen bg-[var(--bg-app)] text-[var(--text-primary)] flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-white border border-slate-200 rounded-xl p-8">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xl font-bold text-[#0F172A]">PaySplit Admin</span>
            <div className="flex items-center gap-2.5">
              <ThemeToggle compact />
              <Link to="/" className="text-xs text-slate-500 hover:text-slate-900">
                Back to App
              </Link>
            </div>
          </div>

          {statusError && (
            <div className="mt-4 p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-[#DC2626]">
              {statusError}
            </div>
          )}

          {status && !status.bootstrapped ? (
            <>
              <h1 className="mt-4 text-xl font-bold text-slate-900">Claim First-Run Admin Account</h1>
              <p className="mt-1 text-xs text-slate-600">
                No admin account exists yet. Create the isolated compliance operator account to review KYC submissions and run sandbox salary pay-ins.
              </p>
              {authError && (
                <div className="mt-4 p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-[#DC2626]">
                  {authError}
                </div>
              )}
              <form onSubmit={handleBootstrap} className="mt-5 space-y-4">
                <div>
                  <label htmlFor="adm-name" className="block text-sm font-medium text-slate-700">Operator Name</label>
                  <input
                    id="adm-name"
                    type="text"
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label htmlFor="adm-email" className="block text-sm font-medium text-slate-700">Admin Email</label>
                  <input
                    id="adm-email"
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="compliance@paysplit.local"
                    className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label htmlFor="adm-pass" className="block text-sm font-medium text-slate-700">
                    Admin Password (min 10 characters)
                  </label>
                  <input
                    id="adm-pass"
                    type="password"
                    required
                    value={passcode}
                    onChange={(e) => setPasscode(e.target.value)}
                    className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
                <button
                  type="submit"
                  disabled={authBusy}
                  className="w-full py-2.5 text-sm font-semibold text-white bg-[#0D7A5F] hover:bg-[#095C47] disabled:opacity-50 rounded-lg"
                >
                  {authBusy ? 'Creating Admin...' : 'Initialize Admin Portal'}
                </button>
              </form>
            </>
          ) : authView === 'forgot' ? (
            <>
              <h1 className="mt-4 text-xl font-bold text-slate-900">Admin Password Reset</h1>
              <p className="mt-1 text-xs text-slate-600">Request a single-use reset token for your admin operator email.</p>
              {authError && (
                <div className="mt-4 p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-[#DC2626]">
                  {authError}
                </div>
              )}
              {authMsg && (
                <div className="mt-4 p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-900 space-y-2">
                  <p>{authMsg}</p>
                  {sandboxAdminResetToken && (
                    <div className="font-mono bg-white p-2 rounded border border-emerald-200 break-all">
                      Sandbox Reset Code: {sandboxAdminResetToken}
                    </div>
                  )}
                  <button
                    type="button"
                    onClick={() => setAuthView('reset')}
                    className="font-semibold text-[#0D7A5F] hover:underline"
                  >
                    Enter Reset Code →
                  </button>
                </div>
              )}
              <form onSubmit={handleAdminForgot} className="mt-5 space-y-4">
                <div>
                  <label htmlFor="adm-fp-email" className="block text-sm font-medium text-slate-700">Admin Email</label>
                  <input
                    id="adm-fp-email"
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
                <button
                  type="submit"
                  disabled={authBusy}
                  className="w-full py-2.5 text-sm font-semibold text-white bg-[#0D7A5F] rounded-lg"
                >
                  {authBusy ? 'Sending...' : 'Request Admin Reset Code'}
                </button>
                <button
                  type="button"
                  onClick={() => setAuthView('login')}
                  className="w-full text-xs text-slate-500 hover:text-slate-900"
                >
                  Back to Admin Sign In
                </button>
              </form>
            </>
          ) : authView === 'reset' ? (
            <>
              <h1 className="mt-4 text-xl font-bold text-slate-900">Set New Admin Password</h1>
              {authError && (
                <div className="mt-4 p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-[#DC2626]">
                  {authError}
                </div>
              )}
              <form onSubmit={handleAdminReset} className="mt-5 space-y-4">
                <div>
                  <label className="block text-sm font-medium text-slate-700">Admin Email</label>
                  <input
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-slate-700">Reset Code</label>
                  <input
                    type="text"
                    required
                    value={resetTokenInput}
                    onChange={(e) => setResetTokenInput(e.target.value)}
                    className="mt-1 w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-slate-700">New Password (min 10 characters)</label>
                  <input
                    type="password"
                    required
                    value={newAdminPassword}
                    onChange={(e) => setNewAdminPassword(e.target.value)}
                    className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
                <button
                  type="submit"
                  disabled={authBusy}
                  className="w-full py-2.5 text-sm font-semibold text-white bg-[#0D7A5F] rounded-lg"
                >
                  {authBusy ? 'Updating...' : 'Update Admin Password'}
                </button>
                <button
                  type="button"
                  onClick={() => setAuthView('login')}
                  className="w-full text-xs text-slate-500 hover:text-slate-900"
                >
                  Back to Sign In
                </button>
              </form>
            </>
          ) : (
            <>
              <h1 className="mt-4 text-xl font-bold text-slate-900">Compliance & Operations Sign In</h1>
              <p className="mt-1 text-xs text-slate-600">
                Admin authentication is strictly isolated from end-user sessions and held in memory only.
              </p>
              {authError && (
                <div className="mt-4 p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-[#DC2626]">
                  {authError}
                </div>
              )}
              {authMsg && (
                <div className="mt-4 p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-900">
                  {authMsg}
                </div>
              )}
              <form onSubmit={handleLogin} className="mt-5 space-y-4">
                <div>
                  <label htmlFor="adm-login-email" className="block text-sm font-medium text-slate-700">
                    Admin Email {status?.passcodeEnvConfigured ? '(Optional)' : ''}
                  </label>
                  <input
                    id="adm-login-email"
                    type="email"
                    required={!status?.passcodeEnvConfigured}
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="compliance@paysplit.local"
                    className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label htmlFor="adm-login-pass" className="block text-sm font-medium text-slate-700">
                    {status?.passcodeEnvConfigured ? 'Admin Passcode' : 'Password'}
                  </label>
                  <input
                    id="adm-login-pass"
                    type="password"
                    required
                    value={passcode}
                    onChange={(e) => setPasscode(e.target.value)}
                    className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                  {!status?.passcodeEnvConfigured && (
                    <div className="mt-1.5 text-right">
                      <button
                        type="button"
                        onClick={() => {
                          setAuthView('forgot');
                          setAuthError(null);
                          setAuthMsg(null);
                        }}
                        className="text-xs font-medium text-[#0D7A5F] hover:underline"
                      >
                        Forgot admin password?
                      </button>
                    </div>
                  )}
                </div>
                <button
                  type="submit"
                  disabled={authBusy}
                  className="w-full py-2.5 text-sm font-semibold text-white bg-[#0F172A] hover:bg-slate-800 disabled:opacity-50 rounded-lg"
                >
                  {authBusy ? 'Signing in...' : 'Sign In to Admin Portal'}
                </button>
              </form>
            </>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[var(--bg-app)] text-[var(--text-primary)]">
      <header className="bg-white border-b border-slate-200 px-6 h-16 flex items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <ShieldCheck className="w-5 h-5 text-[#0D7A5F]" />
          <span className="font-bold text-slate-900">PaySplit Compliance & Ops</span>
          <span className="text-xs text-slate-500 hidden sm:inline">
            · {adminInfo?.displayName || 'Admin'} ({adminInfo?.email})
          </span>
        </div>
        <div className="flex items-center gap-3">
          <ThemeToggle compact />
          <button
            type="button"
            onClick={() => setShowProfilePanel((v) => !v)}
            className="px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-200 rounded-lg inline-flex items-center gap-1.5"
          >
            <Settings className="w-3.5 h-3.5" />
            Admin Profile
          </button>
          <button
            type="button"
            onClick={() => {
              void loadUsers(adminToken);
              if (selectedUserId) void loadUserDetail(adminToken, selectedUserId);
            }}
            className="px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-200 rounded-lg inline-flex items-center gap-1.5"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh
          </button>
          <Link to="/dashboard" className="text-xs text-slate-600 hover:text-slate-900">
            User App
          </Link>
          <button
            type="button"
            onClick={() => void handleSignOut()}
            className="px-3 py-1.5 text-xs font-medium text-[#DC2626] border border-red-200 rounded-lg inline-flex items-center gap-1.5"
          >
            <LogOut className="w-3.5 h-3.5" />
            Sign Out
          </button>
        </div>
      </header>

      <main className="max-w-7xl mx-auto p-6 space-y-6">
        {overview && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <div className="text-xs text-slate-500">Total Registered Users</div>
              <div className="mt-1.5 text-2xl font-bold font-mono tabular-nums text-slate-900">
                {overview.totalUsers}
              </div>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <div className="text-xs text-slate-500">KYC Verified Users</div>
              <div className="mt-1.5 text-2xl font-bold font-mono tabular-nums text-[#16A34A]">
                {overview.verifiedUsers}
              </div>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <div className="text-xs text-slate-500">Unverified / Pending Users</div>
              <div className="mt-1.5 text-2xl font-bold font-mono tabular-nums text-[#D97706]">
                {overview.unverifiedUsers}
              </div>
              <div className="text-xs text-slate-500 mt-1">
                {overview.pendingReviewUsers} awaiting review
              </div>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <div className="text-xs text-slate-500">Total Platform Salary Paid</div>
              <div className="mt-1.5 text-2xl font-bold font-mono tabular-nums text-[#0D7A5F]">
                {formatNgn(overview.totalSalaryPaidKobo)}
              </div>
              <div className="text-xs text-slate-500 mt-1">{overview.totalCycles} cycles</div>
            </div>
          </div>
        )}

        {showProfilePanel && (
          <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
            <h2 className="text-base font-semibold text-slate-900">Admin Operator Profile</h2>
            {adminInfo?.managedByEnv ? (
              <p className="text-xs text-slate-600">
                This admin session is managed via the `ADMIN_PASSCODE` environment variable.
              </p>
            ) : (
              <form onSubmit={handleSaveAdminProfile} className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
                <div>
                  <label className="block text-xs font-medium text-slate-700">Display Name</label>
                  <input
                    type="text"
                    value={profileDisplayName}
                    onChange={(e) => setProfileDisplayName(e.target.value)}
                    className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700">New Password (Optional, min 10)</label>
                  <input
                    type="password"
                    value={profileNewPassword}
                    onChange={(e) => setProfileNewPassword(e.target.value)}
                    placeholder="Leave blank to keep current"
                    className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
                <div className="flex gap-2">
                  <button
                    type="submit"
                    disabled={actionBusy}
                    className="px-4 py-2 text-xs font-semibold text-white bg-[#0D7A5F] rounded-lg"
                  >
                    Save Admin Profile
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowProfilePanel(false)}
                    className="px-3 py-2 text-xs text-slate-600"
                  >
                    Close
                  </button>
                </div>
              </form>
            )}
          </div>
        )}

        {actionMessage && (
          <div
            className={`p-3.5 rounded-lg border text-sm ${
              actionMessage.type === 'success'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                : 'bg-red-50 border-red-200 text-[#DC2626]'
            }`}
            role="alert"
          >
            {actionMessage.text}
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Users Queue */}
          <div className="lg:col-span-4 bg-white border border-slate-200 rounded-xl p-5 self-start space-y-4">
            <div className="flex items-center justify-between">
              <h1 className="text-base font-semibold text-slate-900 inline-flex items-center gap-2">
                <Users className="w-4 h-4 text-[#0D7A5F]" />
                Accounts ({users.length})
              </h1>
            </div>

            <div className="space-y-2">
              <input
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Search user name or email..."
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
              />
              <select
                value={kycFilter}
                onChange={(e) => setKycFilter(e.target.value)}
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white"
              >
                <option value="all">All KYC Statuses</option>
                <option value="unverified">Not Started (Unverified)</option>
                <option value="in_progress">In Progress</option>
                <option value="pending">Pending Review</option>
                <option value="requires_review">Action Required</option>
                <option value="verified">Approved (Verified)</option>
                <option value="rejected">Rejected</option>
                <option value="reverification_required">Re-verification Required</option>
              </select>
            </div>

            {loadingUsers ? (
              <div className="text-xs text-slate-500 py-6 text-center">Loading users...</div>
            ) : users.length === 0 ? (
              <div className="text-xs text-slate-500 py-6 text-center">No matching accounts.</div>
            ) : (
              <div className="divide-y divide-slate-100 max-h-[600px] overflow-y-auto">
                {users.map((u) => (
                  <button
                    key={u.id}
                    type="button"
                    onClick={() => setSelectedUserId(u.id)}
                    className={`w-full text-left py-3 px-2 rounded-lg transition-colors ${
                      selectedUserId === u.id ? 'bg-emerald-50/70' : 'hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-semibold text-slate-900 truncate">
                        {u.firstName} {u.lastName}
                      </span>
                      <StatusText status={u.kycStatus} />
                    </div>
                    <div className="text-xs text-slate-500 truncate mt-0.5">{u.email}</div>
                    <div className="text-xs font-mono text-slate-500 mt-1">
                      {u.country} · {u.kycRegion} · {u.cycleCount} cycles
                      {u.isEligibleForTestPayin ? ' · Pay-in Ready' : ''}
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Selected User Inspection Workspace */}
          <div className="lg:col-span-8 space-y-6">
            {loadingDetail && (
              <div className="bg-white border border-slate-200 rounded-xl p-8 text-sm text-slate-500">
                Loading account ledger and compliance inspection...
              </div>
            )}

            {!loadingDetail && !detail && (
              <div className="bg-white border border-slate-200 rounded-xl p-8 text-sm text-slate-500">
                Select a user account on the left to inspect KYC documents, destinations, split outcomes, and execute sandbox pay-ins.
              </div>
            )}

            {detail && (
              <>
                {/* User Identity & KYC Decision Card */}
                <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-200">
                    <div>
                      <h2 className="text-lg font-bold text-slate-900">
                        {detail.user.firstName} {detail.user.lastName}
                      </h2>
                      <div className="text-xs text-slate-500 mt-0.5">
                        {detail.user.email} · Country: {detail.user.country} · Email Verified:{' '}
                        {detail.user.emailVerified ? 'Yes' : 'No'}
                      </div>
                    </div>
                    <StatusText status={detail.kyc?.status ?? 'unverified'} />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 text-xs">
                    <div>
                      <div className="text-slate-500">KYC Track</div>
                      <div className="mt-1 font-semibold text-slate-900">
                        {detail.kyc?.kycRegion === 'INTL'
                          ? 'International'
                          : `Nigeria (${(detail.kyc?.ngIdType || 'both').toUpperCase()})`}
                      </div>
                    </div>
                    <div>
                      <div className="text-slate-500">Submitted ID</div>
                      <div className="mt-1 font-mono text-slate-900">
                        {detail.kyc?.kycRegion === 'INTL'
                          ? `${detail.kyc.documentType || '—'} · ${detail.kyc.documentMasked || '—'}`
                          : `NIN ${detail.kyc?.ninMasked || '—'} / BVN ${detail.kyc?.bvnMasked || '—'}`}
                      </div>
                    </div>
                    <div>
                      <div className="text-slate-500">Liveness Check</div>
                      <div className="mt-1">
                        <StatusText status={detail.kyc?.livenessStatus ?? 'not_started'} />
                      </div>
                    </div>
                    <div>
                      <div className="text-slate-500">Collection NUBAN</div>
                      <div className="mt-1 font-mono text-slate-900">
                        {detail.collectionAccount
                          ? `${detail.collectionAccount.account_number} (${detail.collectionAccount.bank_name})`
                          : 'Not provisioned'}
                      </div>
                    </div>
                  </div>

                  <div className="pt-4 border-t border-slate-200 space-y-3">
                    <div className="text-xs font-semibold text-slate-700">Compliance KYC Decision</div>
                    <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-center">
                      <select
                        value={selectedKycDecision}
                        onChange={(e) => setSelectedKycDecision(e.target.value)}
                        className="sm:col-span-4 px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white"
                      >
                        {ALL_KYC_DECISIONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                      <input
                        type="text"
                        value={rejectionReason}
                        onChange={(e) => setRejectionReason(e.target.value)}
                        placeholder="Review note (required for reject / re-verify)"
                        className="sm:col-span-5 px-3 py-2 text-xs border border-slate-300 rounded-lg"
                      />
                      <button
                        type="button"
                        disabled={actionBusy}
                        onClick={() => void handleKycDecision(selectedKycDecision)}
                        className="sm:col-span-3 px-3.5 py-2 text-xs font-semibold text-white bg-[#0F172A] hover:bg-slate-800 rounded-lg inline-flex items-center justify-center gap-1"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        Apply Decision
                      </button>
                    </div>
                  </div>
                </div>

                {/* Sandbox Test Salary Pay-In Card */}
                <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <h3 className="text-base font-semibold text-slate-900">Execute Sandbox Salary Pay-In</h3>
                      <p className="text-xs text-slate-500">
                        Credits the user&apos;s dedicated collection account in sandbox mode. Backend blocks non-verified users with 403 KYC_NOT_VERIFIED.
                      </p>
                    </div>
                    {detail.kyc?.status !== 'verified' && (
                      <span className="text-xs font-medium text-[#D97706] inline-flex items-center gap-1">
                        <ShieldAlert className="w-4 h-4" />
                        KYC Required
                      </span>
                    )}
                  </div>

                  <form onSubmit={handleTestPayin} className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
                    <div className="sm:col-span-4">
                      <label className="block text-xs font-medium text-slate-700">Gross Salary (₦)</label>
                      <input
                        type="text"
                        value={payinNaira}
                        onChange={(e) => setPayinNaira(e.target.value)}
                        className="mt-1 w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
                      />
                    </div>
                    <div className="sm:col-span-4">
                      <label className="block text-xs font-medium text-slate-700">Employer / Sender</label>
                      <input
                        type="text"
                        value={payinSender}
                        onChange={(e) => setPayinSender(e.target.value)}
                        className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                      />
                    </div>
                    <div className="sm:col-span-4 flex items-center gap-3">
                      <label className="flex items-center gap-1.5 text-xs text-slate-700">
                        <input
                          type="checkbox"
                          checked={autoSplit}
                          onChange={(e) => setAutoSplit(e.target.checked)}
                          className="rounded border-slate-300"
                        />
                        Auto-Split
                      </label>
                      <button
                        type="submit"
                        disabled={actionBusy || detail.kyc?.status !== 'verified' || !detail.collectionAccount}
                        className="flex-1 py-2 px-3 text-xs font-semibold text-white bg-[#0D7A5F] hover:bg-[#095C47] disabled:opacity-40 rounded-lg inline-flex items-center justify-center gap-1.5"
                      >
                        <Play className="w-3.5 h-3.5" />
                        Pay In
                      </button>
                    </div>
                  </form>
                </div>

                {/* Ledger Reconciliation & Destinations */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                  <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
                    <h3 className="text-sm font-semibold text-slate-900">Ledger Balances</h3>
                    <dl className="space-y-2 text-xs">
                      <div className="flex justify-between">
                        <dt className="text-slate-500">Total Funding</dt>
                        <dd className="font-mono font-semibold">{formatNgn(detail.reconciliation.externalFundingKobo)}</dd>
                      </div>
                      <div className="flex justify-between">
                        <dt className="text-slate-500">Collection Balance</dt>
                        <dd className="font-mono font-semibold text-[#0D7A5F]">{formatNgn(detail.reconciliation.collectionKobo)}</dd>
                      </div>
                      <div className="flex justify-between">
                        <dt className="text-slate-500">Wallets Total</dt>
                        <dd className="font-mono font-semibold">{formatNgn(detail.reconciliation.savingsKobo)}</dd>
                      </div>
                      <div className="flex justify-between">
                        <dt className="text-slate-500">External Disbursed</dt>
                        <dd className="font-mono font-semibold">{formatNgn(detail.reconciliation.externalDisbursementKobo)}</dd>
                      </div>
                      <div className="flex justify-between pt-2 border-t border-slate-100">
                        <dt className="text-slate-500">Double-Entry Balanced</dt>
                        <dd className="font-semibold text-[#16A34A]">
                          {detail.reconciliation.equationBalanced && detail.reconciliation.entriesBalanced ? 'Yes' : 'Check Needed'}
                        </dd>
                      </div>
                    </dl>
                  </div>

                  <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
                    <h3 className="text-sm font-semibold text-slate-900">
                      Destinations ({detail.wallets.length} Wallets · {detail.beneficiaries.length} Beneficiaries)
                    </h3>
                    <div className="space-y-2 text-xs">
                      {detail.wallets.map((w) => (
                        <div key={w.id} className="flex justify-between text-slate-700">
                          <span>Wallet: {w.name} ({w.category || 'Savings'})</span>
                          <span className="font-mono">{formatNgn(w.balanceKobo)}</span>
                        </div>
                      ))}
                      {detail.beneficiaries.map((b) => (
                        <div key={b.id} className="flex justify-between text-slate-600">
                          <span>{b.name} ({b.bankName})</span>
                          <span className="font-mono">{b.accountNumberMasked}</span>
                        </div>
                      ))}
                      {detail.rules.length > 0 && (
                        <div className="pt-2 border-t border-slate-100 space-y-1">
                          <div className="font-semibold text-slate-700">Rules</div>
                          {detail.rules.map((r) => (
                            <div key={r.id} className="flex justify-between text-slate-600">
                              <span>P{r.priority} · {r.name}</span>
                              <span className="font-mono">
                                {r.ruleType === 'fixed'
                                  ? formatNgn(r.fixedAmountKobo ?? 0)
                                  : formatBpsAsPercent(r.percentageBps)}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                </div>

                {/* Split Execution Outcomes */}
                <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
                  <h3 className="text-base font-semibold text-slate-900">Split Execution Outcomes</h3>
                  {detail.cycles.length === 0 ? (
                    <p className="text-xs text-slate-500">No salary cycles executed yet for this user.</p>
                  ) : (
                    <div className="space-y-4">
                      {detail.cycles.map((c) => (
                        <div key={c.id} className="p-4 rounded-lg border border-slate-200 bg-[#F8FAFC] space-y-3">
                          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                            <div>
                              <span className="font-semibold text-slate-900">{c.senderName}</span>
                              <span className="text-slate-500 ml-2 font-mono">{c.providerReference}</span>
                            </div>
                            <div className="flex items-center gap-3">
                              <span className="font-mono">Gross: {formatNgn(c.grossAmountKobo)}</span>
                              <span className="font-mono text-[#0D7A5F]">Allocated: {formatNgn(c.allocatedAmountKobo)}</span>
                              <span className="font-mono text-slate-600">Retained: {formatNgn(c.remainingAmountKobo)}</span>
                              <StatusText status={c.status} />
                            </div>
                          </div>
                          {c.allocations.length > 0 && (
                            <div className="divide-y divide-slate-200/70 bg-white rounded-md border border-slate-200 px-3 text-xs">
                              {c.allocations.map((a) => (
                                <div key={a.id} className="py-2 flex items-center justify-between gap-2">
                                  <div>
                                    <span className="font-medium text-slate-800">P{a.priority} · {a.ruleName}</span>
                                    {a.skipReason && (
                                      <span className="ml-2 text-[#D97706]">{a.skipReason}</span>
                                    )}
                                    {a.failureReason && (
                                      <span className="ml-2 text-[#DC2626]">{a.failureReason}</span>
                                    )}
                                  </div>
                                  <div className="flex items-center gap-3">
                                    <StatusText status={a.transferStatus || a.status} />
                                    <span className="font-mono font-semibold">{formatNgn(a.amountKobo)}</span>
                                  </div>
                                </div>
                              ))}
                            </div>
                          )}
                          <div className="text-[11px] text-slate-400">{formatDateTime(c.receivedAt)}</div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      </main>
    </div>
  );
}
