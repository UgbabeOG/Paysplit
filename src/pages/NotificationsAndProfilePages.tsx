import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Download } from 'lucide-react';
import { AppShell, LoadingRows, StatusText } from '../components/AppShell.tsx';
import { usePaySplitAuth } from '../lib/authContext.tsx';
import { apiFetch, downloadWithAuth } from '../lib/api.ts';
import { formatDateTime } from '../lib/format.ts';

export function NotificationsPage() {
  const { getAccessToken } = usePaySplitAuth();
  const queryClient = useQueryClient();

  const query = useQuery({
    queryKey: ['notifications'],
    queryFn: async () => {
      const token = await getAccessToken();
      return apiFetch<{
        notifications: Array<{
          id: string;
          category: string;
          title: string;
          message: string;
          readAt: string | null;
          emailStatus: string;
          createdAt: string;
        }>;
      }>('/api/v1/notifications', { token });
    },
  });

  const handleMarkAllRead = async () => {
    const token = await getAccessToken();
    await apiFetch('/api/v1/notifications/read-all', { method: 'POST', token });
    await queryClient.invalidateQueries({ queryKey: ['notifications'] });
    await queryClient.invalidateQueries({ queryKey: ['dashboard'] });
  };

  const handleMarkRead = async (id: string) => {
    const token = await getAccessToken();
    await apiFetch(`/api/v1/notifications/${id}/read`, { method: 'POST', token });
    await queryClient.invalidateQueries({ queryKey: ['notifications'] });
  };

  return (
    <AppShell
      title="Notification Centre"
      breadcrumb="Alerts / In-App & Resend Email"
      action={
        <button
          type="button"
          onClick={handleMarkAllRead}
          className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg whitespace-nowrap"
        >
          Mark All Read
        </button>
      }
    >
      <div className="bg-white border border-slate-200 rounded-xl p-6">
        {query.isLoading && <LoadingRows count={4} />}
        {query.data && query.data.notifications.length === 0 && (
          <p className="py-12 text-center text-sm text-slate-500">No notifications recorded yet.</p>
        )}
        {query.data && query.data.notifications.length > 0 && (
          <div className="divide-y divide-slate-100">
            {query.data.notifications.map((n) => (
              <div key={n.id} className="py-4 flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-semibold text-slate-900">{n.title}</span>
                    {!n.readAt && (
                      <span className="text-xs font-medium text-[#0D7A5F]">· Unread</span>
                    )}
                  </div>
                  <p className="mt-1 text-sm text-slate-600">{n.message}</p>
                  <div className="mt-1.5 text-xs text-slate-400">
                    {formatDateTime(n.createdAt)} · Email delivery: {n.emailStatus.replaceAll('_', ' ')}
                  </div>
                </div>
                {!n.readAt && (
                  <button
                    type="button"
                    onClick={() => handleMarkRead(n.id)}
                    className="px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-200 rounded-lg self-start whitespace-nowrap"
                  >
                    Mark Read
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
  const { config, getAccessToken } = usePaySplitAuth();
  const queryClient = useQueryClient();

  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [phone, setPhone] = useState('');
  const [country, setCountry] = useState('NG');
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const [verifyCode, setVerifyCode] = useState('');
  const [verifyMsg, setVerifyMsg] = useState<string | null>(null);
  const [verifyErr, setVerifyErr] = useState<string | null>(null);

  const meQuery = useQuery({
    queryKey: ['me'],
    queryFn: async () => {
      const token = await getAccessToken();
      return apiFetch<{
        email: string;
        firstName: string;
        lastName: string;
        phone: string;
        country: string;
        emailVerified: boolean;
        kycStatus: string;
        kycRegion: string;
        createdAt: string;
      }>('/api/v1/me', { token });
    },
  });

  const [exporting, setExporting] = useState(false);

  const auditQuery = useQuery({
    queryKey: ['audit-logs'],
    queryFn: async () => {
      const token = await getAccessToken();
      return apiFetch<{
        logs: Array<{
          id: string;
          actor_type?: string;
          actor_email?: string;
          ip_address?: string;
          action: string;
          resource_type: string;
          created_at: string;
        }>;
      }>('/api/v1/audit-logs', { token });
    },
  });

  useEffect(() => {
    if (meQuery.data) {
      setFirstName(meQuery.data.firstName);
      setLastName(meQuery.data.lastName);
      setPhone(meQuery.data.phone);
      setCountry(meQuery.data.country || 'NG');
    }
  }, [meQuery.data]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setMsg(null);
    try {
      const token = await getAccessToken();
      await apiFetch('/api/v1/me', {
        method: 'PUT',
        token,
        body: { firstName, lastName, phone, country },
      });
      await queryClient.invalidateQueries({ queryKey: ['me'] });
      await queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      setMsg('Profile updated.');
    } finally {
      setSaving(false);
    }
  };

  const handleVerifyEmail = async (e: React.FormEvent) => {
    e.preventDefault();
    setVerifyErr(null);
    setVerifyMsg(null);
    try {
      const token = await getAccessToken();
      await apiFetch('/api/v1/auth/verify-email', {
        method: 'POST',
        token,
        body: { code: verifyCode.trim() },
      });
      setVerifyCode('');
      setVerifyMsg('Email address verified successfully.');
      await queryClient.invalidateQueries({ queryKey: ['me'] });
      await queryClient.invalidateQueries({ queryKey: ['dashboard'] });
    } catch (err) {
      setVerifyErr(err instanceof Error ? err.message : 'Invalid verification code');
    }
  };

  const handleResendCode = async () => {
    setVerifyErr(null);
    setVerifyMsg(null);
    try {
      const token = await getAccessToken();
      const res = await apiFetch<{ emailDeliveryMode?: string }>('/api/v1/auth/resend-verification', {
        method: 'POST',
        token,
      });
      setVerifyMsg(
        res.emailDeliveryMode === 'in_app_sandbox'
          ? 'A new 6-digit verification code was posted to your Notification Centre.'
          : 'A new 6-digit verification code was sent to your email.',
      );
    } catch (err) {
      setVerifyErr(err instanceof Error ? err.message : 'Unable to resend code');
    }
  };

  return (
    <AppShell title="Profile & Security" breadcrumb="Settings / Identity & Audit Trail">
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-6 space-y-6">
          <div className="bg-white border border-slate-200 rounded-xl p-6">
            <h2 className="text-base font-semibold text-slate-900">Account Profile</h2>
            {msg && (
              <div className="mt-4 p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-900">
                {msg}
              </div>
            )}
            <form onSubmit={handleSave} className="mt-4 space-y-4">
              <div>
                <label className="block text-xs text-slate-500">Email</label>
                <div className="mt-1 flex items-center justify-between gap-2">
                  <span className="text-sm font-medium text-slate-900">{meQuery.data?.email || '—'}</span>
                  <StatusText status={meQuery.data?.emailVerified ? 'verified' : 'pending'} />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="prof-first" className="block text-sm font-medium text-slate-700">First Name</label>
                  <input
                    id="prof-first"
                    type="text"
                    value={firstName}
                    onChange={(e) => setFirstName(e.target.value)}
                    className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label htmlFor="prof-last" className="block text-sm font-medium text-slate-700">Last Name</label>
                  <input
                    id="prof-last"
                    type="text"
                    value={lastName}
                    onChange={(e) => setLastName(e.target.value)}
                    className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="prof-country" className="block text-sm font-medium text-slate-700">Country</label>
                  <select
                    id="prof-country"
                    value={country}
                    onChange={(e) => setCountry(e.target.value)}
                    className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="NG">Nigeria (NG)</option>
                    <option value="GH">Ghana (GH)</option>
                    <option value="KE">Kenya (KE)</option>
                    <option value="GB">United Kingdom (GB)</option>
                    <option value="US">United States (US)</option>
                    <option value="CA">Canada (CA)</option>
                    <option value="DE">Germany (DE)</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="prof-phone" className="block text-sm font-medium text-slate-700">Phone</label>
                  <input
                    id="prof-phone"
                    type="tel"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
              </div>
              <button
                type="submit"
                disabled={saving}
                className="px-5 py-2 text-sm font-semibold text-white bg-[#0D7A5F] hover:bg-[#095C47] rounded-lg"
              >
                {saving ? 'Saving...' : 'Save Profile'}
              </button>
            </form>
          </div>

          {meQuery.data && !meQuery.data.emailVerified && (
            <div className="bg-white border border-slate-200 rounded-xl p-6">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-base font-semibold text-slate-900">Verify Email Address</h2>
                <button
                  type="button"
                  onClick={handleResendCode}
                  className="text-xs font-medium text-[#0D7A5F] hover:underline"
                >
                  Resend 6-digit Code
                </button>
              </div>
              <p className="mt-1 text-xs text-slate-500">
                Enter the 6-digit code sent to your email (or Notification Centre in sandbox mode).
              </p>
              {verifyErr && (
                <div className="mt-3 p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-[#DC2626]">
                  {verifyErr}
                </div>
              )}
              {verifyMsg && (
                <div className="mt-3 p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-900">
                  {verifyMsg}
                </div>
              )}
              <form onSubmit={handleVerifyEmail} className="mt-4 flex gap-2">
                <input
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  value={verifyCode}
                  onChange={(e) => setVerifyCode(e.target.value.replace(/\D/g, ''))}
                  placeholder="123456"
                  className="w-36 px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
                />
                <button
                  type="submit"
                  className="px-4 py-2 text-xs font-semibold text-white bg-[#0F172A] rounded-lg"
                >
                  Confirm Code
                </button>
              </form>
            </div>
          )}
        </div>

        <div className="lg:col-span-6 space-y-6">
          <div className="bg-white border border-slate-200 rounded-xl p-6">
            <div className="flex items-center justify-between mb-3">
              <h2 className="text-base font-semibold text-slate-900">Provider & Environment Configuration</h2>
              <Link to="/admin" className="text-xs font-medium text-[#0D7A5F] hover:underline">
                Compliance Admin Portal
              </Link>
            </div>
            <dl className="space-y-2.5 text-sm">
              <div className="flex justify-between">
                <dt className="text-slate-500">Authentication</dt>
                <dd className="font-medium text-slate-900">
                  {config?.authMode === 'clerk' ? 'Clerk JWT' : 'Local Cryptographic Session'}
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-500">PostgreSQL Storage</dt>
                <dd className="font-mono text-xs text-slate-900">{config?.providers.databaseMode}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-500">Paystack Sandbox</dt>
                <dd><StatusText status={config?.providers.paystackConfigured ? 'active' : 'pending'} /></dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-500">Dojah KYC Sandbox</dt>
                <dd><StatusText status={config?.providers.dojahConfigured ? 'active' : 'pending'} /></dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-500">Resend Email</dt>
                <dd><StatusText status={config?.providers.resendConfigured ? 'active' : 'pending'} /></dd>
              </div>
            </dl>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-slate-900">Personal Data & Compliance Export</h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Download a portable JSON archive of your profile, masked KYC summary, wallets, beneficiaries, rules, and ledger cycles.
                </p>
              </div>
              <button
                type="button"
                disabled={exporting}
                onClick={async () => {
                  setExporting(true);
                  try {
                    const token = await getAccessToken();
                    await downloadWithAuth('/api/v1/me/export', 'paysplit-data-export.json', token);
                    await queryClient.invalidateQueries({ queryKey: ['audit-logs'] });
                  } finally {
                    setExporting(false);
                  }
                }}
                className="px-4 py-2 text-xs font-semibold text-white bg-[#0F172A] hover:bg-slate-800 disabled:opacity-50 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <Download className="w-3.5 h-3.5" />
                {exporting ? 'Exporting...' : 'Download JSON Export'}
              </button>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-6">
            <h2 className="text-base font-semibold text-slate-900 mb-3">Security Audit Trail</h2>
            {auditQuery.isLoading && <LoadingRows count={3} />}
            {auditQuery.data && auditQuery.data.logs.length === 0 && (
              <p className="text-sm text-slate-500">No audit events recorded yet.</p>
            )}
            {auditQuery.data && auditQuery.data.logs.length > 0 && (
              <div className="divide-y divide-slate-100 text-xs">
                {auditQuery.data.logs.map((log) => (
                  <div key={log.id} className="py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-1">
                    <div>
                      <span className="font-mono text-slate-800">{log.action}</span>
                      {log.actor_email && (
                        <span className="ml-2 text-slate-500">
                          by {log.actor_type || 'user'} ({log.actor_email})
                          {log.ip_address ? ` · ${log.ip_address}` : ''}
                        </span>
                      )}
                    </div>
                    <span className="text-slate-500">{formatDateTime(log.created_at)}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </AppShell>
  );
}
