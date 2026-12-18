import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, CheckCheck, Copy, Download, KeyRound, ShieldCheck } from 'lucide-react';
import { usePaySplitAuth } from '../lib/authContext.tsx';
import { apiFetch, downloadWithAuth } from '../lib/api.ts';
import { formatDateOnly, formatDateTime, formatNgn } from '../lib/format.ts';
import { AppShell, LoadingRows, StatusText } from '../components/AppShell.tsx';
import {
  alertErrorCls,
  alertSuccessCls,
  btnNavySmCls,
  btnPrimarySmCls,
  btnSecondarySmCls,
  cardCls,
  cardClsSm,
  fieldCls,
  labelCls,
  labelXsCls,
} from '../components/ui.ts';

interface NotificationDto {
  id: string;
  category: string;
  title: string;
  message: string;
  readAt: string | null;
  emailStatus: string;
  createdAt: string;
}

interface NotificationPrefs {
  monthlySplitSummaryEmail: boolean;
  upcomingSalaryAlerts: boolean;
  allocationFailureAlerts: boolean;
  walletGoalReminders: boolean;
  inAppActivityUpdates: boolean;
}

const PREF_LABELS: Array<{ key: keyof NotificationPrefs; label: string; desc: string }> = [
  {
    key: 'monthlySplitSummaryEmail',
    label: 'Monthly Split Summary Emails',
    desc: 'Receive itemized allocation reports after each completed payroll split.',
  },
  {
    key: 'upcomingSalaryAlerts',
    label: 'Upcoming Salary Reminders',
    desc: 'Get notified ahead of your expected monthly payday.',
  },
  {
    key: 'allocationFailureAlerts',
    label: 'Allocation & Transfer Alerts',
    desc: 'Immediate alert when an automated split or beneficiary payout fails or is skipped.',
  },
  {
    key: 'walletGoalReminders',
    label: 'Wallet Target Updates',
    desc: 'Receive progress alerts when an internal savings or obligation wallet hits its target.',
  },
  {
    key: 'inAppActivityUpdates',
    label: 'In-App Activity Feed',
    desc: 'Show non-critical split and account notifications in the dashboard banner.',
  },
];

export function NotificationsPage() {
  const { getAccessToken } = usePaySplitAuth();
  const queryClient = useQueryClient();
  const [filter, setFilter] = useState<'all' | 'unread'>('all');

  const query = useQuery({
    queryKey: ['notifications'],
    queryFn: async () => {
      const token = await getAccessToken();
      return apiFetch<{ notifications: NotificationDto[] }>('/api/v1/notifications', { token });
    },
  });

  const markRead = async (id: string) => {
    const token = await getAccessToken();
    await apiFetch(`/api/v1/notifications/${id}/read`, { method: 'POST', token });
    await queryClient.invalidateQueries({ queryKey: ['notifications'] });
    await queryClient.invalidateQueries({ queryKey: ['dashboard'] });
    await queryClient.invalidateQueries({ queryKey: ['nav-unread'] });
  };

  const markAllRead = async () => {
    const token = await getAccessToken();
    await apiFetch('/api/v1/notifications/read-all', { method: 'POST', token });
    await queryClient.invalidateQueries({ queryKey: ['notifications'] });
    await queryClient.invalidateQueries({ queryKey: ['dashboard'] });
    await queryClient.invalidateQueries({ queryKey: ['nav-unread'] });
  };

  const list = (query.data?.notifications ?? []).filter((n) => (filter === 'unread' ? !n.readAt : true));
  const unreadCount = (query.data?.notifications ?? []).filter((n) => !n.readAt).length;

  return (
    <AppShell
      title="Notifications"
      breadcrumb="Activity & Sandbox Inbox"
      action={
        <div className="flex items-center gap-2">
          <div className="inline-flex rounded-lg border border-line bg-surface p-1">
            {(['all', 'unread'] as const).map((k) => (
              <button
                key={k}
                type="button"
                onClick={() => setFilter(k)}
                className={`px-3 py-1 rounded-md text-xs font-semibold capitalize ${
                  filter === k ? 'bg-brand-solid text-on-brand' : 'text-ink-2'
                }`}
              >
                {k}
              </button>
            ))}
          </div>
          {unreadCount > 0 && (
            <button type="button" onClick={() => void markAllRead()} className={btnSecondarySmCls}>
              <CheckCheck className="w-3.5 h-3.5" />
              Mark all read
            </button>
          )}
        </div>
      }
    >
      <div className={cardCls}>
        {query.isLoading && <LoadingRows count={4} />}
        {query.data && list.length === 0 && (
          <p className="py-10 text-center text-sm text-ink-3">
            {filter === 'unread' ? 'No unread notifications.' : 'No notifications recorded yet.'}
          </p>
        )}
        {list.length > 0 && (
          <div className="divide-y divide-line">
            {list.map((n) => (
              <div
                key={n.id}
                className={`py-4 flex flex-col sm:flex-row sm:items-start justify-between gap-3 ${
                  !n.readAt ? 'bg-brand-soft/45 -mx-4 px-4 rounded-xl' : ''
                }`}
              >
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-semibold text-ink">{n.title}</span>
                    <span className="text-[11px] uppercase text-ink-3">{n.category.replaceAll('_', ' ')}</span>
                  </div>
                  <p className="mt-1 text-sm text-ink-2">{n.message}</p>
                  <div className="mt-1 text-xs text-ink-3">{formatDateTime(n.createdAt)}</div>
                </div>
                {!n.readAt && (
                  <button
                    type="button"
                    onClick={() => void markRead(n.id)}
                    className="text-xs font-semibold text-brand-text hover:underline whitespace-nowrap"
                  >
                    Mark read
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </AppShell>
  );
}

export function ProfileSettingsPage() {
  const { getAccessToken, setSessionToken, updateSessionUser } = usePaySplitAuth();
  const queryClient = useQueryClient();

  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [phone, setPhone] = useState('');
  const [country, setCountry] = useState('NG');
  const [otpCode, setOtpCode] = useState('');
  const [profileMsg, setProfileMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [copiedNuban, setCopiedNuban] = useState(false);
  const [dateOfBirth, setDateOfBirth] = useState('');
  const [dobError, setDobError] = useState<string | null>(null);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [pwdMsg, setPwdMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [prefsMsg, setPrefsMsg] = useState<string | null>(null);

  const meQuery = useQuery({
    queryKey: ['me'],
    queryFn: async () => {
      const token = await getAccessToken();
      return apiFetch<{
        id: string;
        email: string;
        firstName: string;
        lastName: string;
        phone: string;
        country: string;
        emailVerified: boolean;
        kycStatus: string;
        createdAt: string;
        dateOfBirth: string;
      }>('/api/v1/me', { token });
    },
  });

  const dashQuery = useQuery({
    queryKey: ['dashboard'],
    queryFn: async () => {
      const token = await getAccessToken();
      return apiFetch<{
        collectionAccount: {
          account_number: string;
          account_name: string;
          bank_name: string;
        } | null;
        wallets: Array<{ id: string; name: string; category: string; balanceKobo: number }>;
      }>('/api/v1/dashboard', { token });
    },
  });

  const prefsQuery = useQuery({
    queryKey: ['notification-preferences'],
    queryFn: async () => {
      const token = await getAccessToken();
      return apiFetch<{
        preferences: NotificationPrefs;
        mandatoryCategories: string[];
      }>('/api/v1/me/notification-preferences', { token });
    },
  });

  const auditQuery = useQuery({
    queryKey: ['audit-logs'],
    queryFn: async () => {
      const token = await getAccessToken();
      return apiFetch<{
        logs: Array<{ id: string; action: string; resource_type: string; created_at: string }>;
      }>('/api/v1/audit-logs', { token });
    },
  });

  useEffect(() => {
    if (meQuery.data) {
      setFirstName(meQuery.data.firstName);
      setLastName(meQuery.data.lastName);
      setPhone(meQuery.data.phone);
      setCountry(meQuery.data.country);
      setDateOfBirth(meQuery.data.dateOfBirth ?? '');
    }
  }, [meQuery.data]);

  const DATE_OF_BIRTH_AGE_MIN = 13;
  const DATE_OF_BIRTH_AGE_MAX = 120;

  function validateDateOfBirth(value: string): string | null {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      return 'Date of birth must use YYYY-MM-DD';
    }
    const [y, m, d] = value.split('-').map(Number);
    const date = new Date(y, m - 1, d);
    if (
      !Number.isFinite(date.getTime()) ||
      date.getFullYear() !== y ||
      date.getMonth() + 1 !== m ||
      date.getDate() !== d
    ) {
      return 'Invalid date of birth';
    }
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    if (date > today) {
      return 'Date of birth cannot be in the future';
    }
    let age = today.getFullYear() - date.getFullYear();
    const monthDiff = today.getMonth() - date.getMonth();
    if (monthDiff < 0 || (monthDiff === 0 && today.getDate() < date.getDate())) {
      age--;
    }
    if (age < DATE_OF_BIRTH_AGE_MIN) {
      return `You must be at least ${DATE_OF_BIRTH_AGE_MIN} years old`;
    }
    if (age > DATE_OF_BIRTH_AGE_MAX) {
      return 'Date of birth implies an impossible age';
    }
    return null;
  }

  const saveProfileMutation = useMutation({
    mutationFn: async () => {
      const token = await getAccessToken();
      return apiFetch<{ firstName: string; lastName: string; phone: string; country: string; dateOfBirth: string }>('/api/v1/me', {
        method: 'PUT',
        token,
        body: { firstName: firstName.trim(), lastName: lastName.trim(), phone: phone.trim(), country, dateOfBirth: dateOfBirth.trim() },
      });
    },
    onSuccess: (u) => {
      updateSessionUser({ firstName: u.firstName, lastName: u.lastName, phone: u.phone, country: u.country, dateOfBirth: u.dateOfBirth });
      void queryClient.invalidateQueries({ queryKey: ['me'] });
      setProfileMsg({ type: 'success', text: 'Personal details updated.' });
    },
    onError: (err) => {
      setProfileMsg({ type: 'error', text: err instanceof Error ? err.message : 'Unable to save details.' });
    },
  });

  const verifyOtpMutation = useMutation({
    mutationFn: async () => {
      const token = await getAccessToken();
      return apiFetch('/api/v1/auth/verify-email', { method: 'POST', token, body: { code: otpCode.trim() } });
    },
    onSuccess: () => {
      updateSessionUser({ emailVerified: true });
      setOtpCode('');
      void queryClient.invalidateQueries({ queryKey: ['me'] });
      setProfileMsg({ type: 'success', text: 'Email verified successfully.' });
    },
    onError: (err) => {
      setProfileMsg({ type: 'error', text: err instanceof Error ? err.message : 'Invalid verification code.' });
    },
  });

  const resendOtp = async () => {
    const token = await getAccessToken();
    await apiFetch('/api/v1/auth/resend-verification', { method: 'POST', token });
    setProfileMsg({ type: 'success', text: 'Verification code sent to your email / sandbox notifications.' });
  };

  const changePasswordMutation = useMutation({
    mutationFn: async () => {
      const token = await getAccessToken();
      return apiFetch<{ updated: boolean; token: string }>('/api/v1/me/password', {
        method: 'PUT',
        token,
        body: { currentPassword, newPassword, confirmPassword },
      });
    },
    onSuccess: (res) => {
      if (res.token) setSessionToken(res.token);
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setPwdMsg({ type: 'success', text: 'Password updated and other sessions invalidated.' });
      void queryClient.invalidateQueries({ queryKey: ['audit-logs'] });
    },
    onError: (err) => {
      setPwdMsg({ type: 'error', text: err instanceof Error ? err.message : 'Unable to change password.' });
    },
  });

  const togglePrefMutation = useMutation({
    mutationFn: async (patch: Partial<NotificationPrefs>) => {
      const token = await getAccessToken();
      return apiFetch<{ preferences: NotificationPrefs }>('/api/v1/me/notification-preferences', {
        method: 'PUT',
        token,
        body: patch,
      });
    },
    onSuccess: () => {
      setPrefsMsg('Notification preferences updated.');
      void queryClient.invalidateQueries({ queryKey: ['notification-preferences'] });
    },
  });

  const handleExport = async () => {
    const token = await getAccessToken();
    await downloadWithAuth('/api/v1/me/export', 'paysplit-data-export.json', token);
  };

  const me = meQuery.data;
  const collection = dashQuery.data?.collectionAccount;
  const wallets = dashQuery.data?.wallets ?? [];

  return (
    <AppShell
      title="Profile & Settings"
      breadcrumb="Account / Security, Preferences & Data Control"
      action={
        <button type="button" onClick={() => void handleExport()} className={btnSecondarySmCls}>
          <Download className="w-3.5 h-3.5" />
          Export My Data (JSON)
        </button>
      }
    >
      {meQuery.isLoading ? (
        <LoadingRows count={5} />
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Left Column matching 23.18.46.png */}
          <div className="lg:col-span-4 space-y-5">
            <div className={cardClsSm}>
              <div className="flex items-center gap-3">
                <span className="h-12 w-12 rounded-full bg-brand-soft text-brand-text flex items-center justify-center font-bold text-base">
                  {(me?.firstName?.charAt(0) ?? 'P') + (me?.lastName?.charAt(0) ?? 'S')}
                </span>
                <div className="min-w-0">
                  <div className="text-base font-bold text-ink truncate">
                    {me?.firstName} {me?.lastName}
                  </div>
                  <div className="text-xs text-ink-3 truncate">{me?.email}</div>
                </div>
              </div>
              <div className="mt-4 pt-4 border-t border-line flex items-center justify-between text-xs">
                <span className="text-ink-3">KYC Compliance</span>
                <div className="flex items-center gap-2">
                  <StatusText status={me?.kycStatus ?? 'unverified'} />
                  <Link to="/kyc" className="font-semibold text-brand-text hover:underline">
                    Manage
                  </Link>
                </div>
              </div>
              <div className="mt-2 flex items-center justify-between text-xs">
                <span className="text-ink-3">Member Since</span>
                <span className="text-ink-2">{formatDateOnly(me?.createdAt)}</span>
              </div>
            </div>

            <div className={cardClsSm}>
              <div className="flex items-center justify-between gap-2 mb-2">
                <h2 className="text-sm font-bold text-ink">Salary Collection Account</h2>
                <Link to="/settings/salary" className="text-xs font-semibold text-brand-text hover:underline">
                  Manage
                </Link>
              </div>
              {collection ? (
                <div className="rounded-xl border border-line bg-subtle/60 p-3.5 space-y-1.5 text-xs">
                  <div className="text-ink-3">{collection.bank_name}</div>
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-base font-bold text-ink">{collection.account_number}</span>
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard.writeText(collection.account_number);
                        setCopiedNuban(true);
                        setTimeout(() => setCopiedNuban(false), 1800);
                      }}
                      className="p-1 text-ink-3 hover:text-ink"
                      aria-label="Copy salary NUBAN"
                    >
                      {copiedNuban ? <Check className="w-4 h-4 text-success-text" /> : <Copy className="w-4 h-4" />}
                    </button>
                  </div>
                  <div className="text-ink-2">{collection.account_name}</div>
                </div>
              ) : (
                <p className="text-xs text-ink-3">
                  Provisioned after KYC approval. <Link to="/settings/salary" className="text-brand-text hover:underline">Open Salary Settings →</Link>
                </p>
              )}
            </div>

            <div className={cardClsSm}>
              <div className="flex items-center justify-between mb-3">
                <h2 className="text-sm font-bold text-ink">Wallets Quick Links</h2>
                <Link to="/savings" className="text-xs font-semibold text-brand-text hover:underline">
                  All ({wallets.length})
                </Link>
              </div>
              <div className="space-y-2">
                {wallets.slice(0, 4).map((w) => (
                  <Link
                    key={w.id}
                    to={`/savings/${w.id}`}
                    className="flex items-center justify-between text-xs py-1.5 px-2.5 rounded-lg hover:bg-hover"
                  >
                    <span className="font-medium text-ink truncate">{w.name}</span>
                    <span className="font-semibold text-ink tabular-nums">{formatNgn(w.balanceKobo)}</span>
                  </Link>
                ))}
              </div>
            </div>
          </div>

          {/* Right Column */}
          <div className="lg:col-span-8 space-y-6">
            {/* Personal Details */}
            <div className={cardCls}>
              <h2 className="text-base font-bold text-ink mb-4">Personal Details</h2>
              {profileMsg && (
                <div className={`mb-4 ${profileMsg.type === 'success' ? alertSuccessCls : alertErrorCls}`}>
                  {profileMsg.text}
                </div>
              )}

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const error = dateOfBirth ? validateDateOfBirth(dateOfBirth) : null;
                  if (error) {
                    setDobError(error);
                    return;
                  }
                  setDobError(null);
                  saveProfileMutation.mutate();
                }}
                className="space-y-4"
              >
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className={labelXsCls}>First Name</label>
                    <input value={firstName} onChange={(e) => setFirstName(e.target.value)} className={fieldCls} />
                  </div>
                  <div>
                    <label className={labelXsCls}>Last Name</label>
                    <input value={lastName} onChange={(e) => setLastName(e.target.value)} className={fieldCls} />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className={labelXsCls}>Country</label>
                    <select value={country} onChange={(e) => setCountry(e.target.value)} className={fieldCls}>
                      <option value="NG">Nigeria (NG)</option>
                      <option value="GB">United Kingdom (GB)</option>
                      <option value="US">United States (US)</option>
                      <option value="CA">Canada (CA)</option>
                    </select>
                  </div>
                  <div>
                    <label className={labelXsCls}>Phone Number</label>
                    <input value={phone} onChange={(e) => setPhone(e.target.value)} className={fieldCls} />
                  </div>
                </div>

                <div>
                  <label className={labelXsCls}>Date of Birth</label>
                  <input
                    id="date-of-birth"
                    type="date"
                    value={dateOfBirth}
                    onChange={(e) => setDateOfBirth(e.target.value)}
                    className={fieldCls}
                    aria-describedby={dobError ? 'date-of-birth-error' : undefined}
                    aria-invalid={dobError ? 'true' : undefined}
                  />
                  {dobError && (
                    <p id="date-of-birth-error" className="mt-1 text-xs text-danger-text" role="alert">
                      {dobError}
                    </p>
                  )}
                  <p className="mt-1 text-[11px] text-ink-3">
                    Stored as YYYY-MM-DD. You must be at least 13 years old.
                  </p>
                </div>

                {!me?.emailVerified && (
                  <div className="rounded-xl border border-warning-line bg-warning-soft p-4 space-y-2.5">
                    <div className="flex items-center justify-between gap-2 text-xs text-warning-text font-semibold">
                      <span>Email Verification Required ({me?.email})</span>
                      <button type="button" onClick={() => void resendOtp()} className="underline">
                        Resend OTP
                      </button>
                    </div>
                    <div className="flex gap-2">
                      <input
                        maxLength={6}
                        value={otpCode}
                        onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                        placeholder="Enter 6-digit OTP"
                        className="flex-1 rounded-lg border border-line-strong bg-surface px-3 py-2 text-sm font-mono text-ink"
                      />
                      <button
                        type="button"
                        disabled={otpCode.length !== 6 || verifyOtpMutation.isPending}
                        onClick={() => verifyOtpMutation.mutate()}
                        className={btnPrimarySmCls}
                      >
                        Verify Email
                      </button>
                    </div>
                  </div>
                )}

                <div className="flex justify-end">
                  <button type="submit" disabled={saveProfileMutation.isPending} className={btnPrimarySmCls}>
                    {saveProfileMutation.isPending ? 'Saving...' : 'Save Personal Details'}
                  </button>
                </div>
              </form>
            </div>

            {/* Notification Preferences */}
            <div className={cardCls}>
              <h2 className="text-base font-bold text-ink">Notification Preferences</h2>
              <p className="mt-1 text-xs text-ink-3">Control optional activity alerts and digest emails.</p>

              {prefsMsg && <div className={`mt-3 ${alertSuccessCls}`}>{prefsMsg}</div>}

              {prefsQuery.data && (
                <div className="mt-4 space-y-3">
                  {PREF_LABELS.map((item) => {
                    const checked = prefsQuery.data.preferences[item.key];
                    return (
                      <label
                        key={item.key}
                        className="flex items-start justify-between gap-4 rounded-xl border border-line bg-subtle/40 p-3.5 cursor-pointer hover:bg-hover/40"
                      >
                        <div>
                          <div className="text-xs font-semibold text-ink">{item.label}</div>
                          <div className="text-[11px] text-ink-3">{item.desc}</div>
                        </div>
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) => togglePrefMutation.mutate({ [item.key]: e.target.checked })}
                          className="mt-1 h-4 w-4 accent-brand rounded"
                        />
                      </label>
                    );
                  })}

                  <div className="rounded-xl border border-line bg-subtle p-3.5 text-xs text-ink-2 flex items-start gap-2.5">
                    <ShieldCheck className="w-4 h-4 text-brand-text shrink-0 mt-0.5" />
                    <div>
                      <span className="font-semibold text-ink">Mandatory Security &amp; Compliance Alerts:</span>{' '}
                      {(prefsQuery.data.mandatoryCategories ?? []).join(' • ')} remain permanently active to protect
                      your account.
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* Security: Change Password */}
            <div className={cardCls}>
              <div className="flex items-center gap-2 mb-3">
                <KeyRound className="w-4 h-4 text-brand-text" />
                <h2 className="text-base font-bold text-ink">Security &amp; Password</h2>
              </div>
              {pwdMsg && (
                <div className={`mb-4 ${pwdMsg.type === 'success' ? alertSuccessCls : alertErrorCls}`}>
                  {pwdMsg.text}
                </div>
              )}
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  setPwdMsg(null);
                  changePasswordMutation.mutate();
                }}
                className="space-y-4"
              >
                <div>
                  <label className={labelCls}>Current Password</label>
                  <input
                    type="password"
                    required
                    value={currentPassword}
                    onChange={(e) => setCurrentPassword(e.target.value)}
                    className={fieldCls}
                  />
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className={labelCls}>New Password</label>
                    <input
                      type="password"
                      required
                      minLength={8}
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      className={fieldCls}
                    />
                  </div>
                  <div>
                    <label className={labelCls}>Confirm New Password</label>
                    <input
                      type="password"
                      required
                      minLength={8}
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      className={fieldCls}
                    />
                  </div>
                </div>
                <div className="flex justify-end">
                  <button type="submit" disabled={changePasswordMutation.isPending} className={btnNavySmCls}>
                    {changePasswordMutation.isPending ? 'Updating...' : 'Change Password'}
                  </button>
                </div>
              </form>
            </div>

            {/* Audit Log */}
            <div className={cardCls}>
              <h2 className="text-base font-bold text-ink mb-4">Recent Security &amp; Audit Events</h2>
              {auditQuery.isLoading ? (
                <LoadingRows count={3} />
              ) : (auditQuery.data?.logs ?? []).length === 0 ? (
                <p className="text-xs text-ink-3">No audit logs recorded yet.</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-line text-left text-xs text-ink-3">
                        <th className="pb-2 pr-3 font-medium">Timestamp</th>
                        <th className="pb-2 pr-3 font-medium">Event</th>
                        <th className="pb-2 font-medium">Target</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line">
                      {(auditQuery.data?.logs ?? []).slice(0, 12).map((l) => (
                        <tr key={l.id}>
                          <td className="py-2 pr-3 text-xs text-ink-3 whitespace-nowrap">
                            {formatDateTime(l.created_at)}
                          </td>
                          <td className="py-2 pr-3 font-mono text-xs text-ink">{l.action}</td>
                          <td className="py-2 text-xs text-ink-2">{l.resource_type}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </AppShell>
  );
}
