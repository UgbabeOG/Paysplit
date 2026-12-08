import React, { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AppShell, LoadingRows, StatusText } from '../components/AppShell.tsx';
import { usePaySplitAuth } from '../lib/authContext.tsx';
import { apiFetch } from '../lib/api.ts';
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
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const meQuery = useQuery({
    queryKey: ['me'],
    queryFn: async () => {
      const token = await getAccessToken();
      return apiFetch<{
        email: string;
        firstName: string;
        lastName: string;
        phone: string;
        kycStatus: string;
        createdAt: string;
      }>('/api/v1/me', { token });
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
        body: { firstName, lastName, phone },
      });
      await queryClient.invalidateQueries({ queryKey: ['me'] });
      setMsg('Profile updated.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <AppShell title="Profile & Security" breadcrumb="Settings / Identity & Audit Trail">
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-6 bg-white border border-slate-200 rounded-xl p-6">
          <h2 className="text-base font-semibold text-slate-900">Account Profile</h2>
          {msg && (
            <div className="mt-4 p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-900">
              {msg}
            </div>
          )}
          <form onSubmit={handleSave} className="mt-4 space-y-4">
            <div>
              <label className="block text-xs text-slate-500">Email</label>
              <div className="mt-1 text-sm font-medium text-slate-900">{meQuery.data?.email || '—'}</div>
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
            <button
              type="submit"
              disabled={saving}
              className="px-5 py-2 text-sm font-semibold text-white bg-[#0D7A5F] hover:bg-[#095C47] rounded-lg"
            >
              {saving ? 'Saving...' : 'Save Profile'}
            </button>
          </form>
        </div>

        <div className="lg:col-span-6 space-y-6">
          <div className="bg-white border border-slate-200 rounded-xl p-6">
            <h2 className="text-base font-semibold text-slate-900 mb-3">Provider & Environment Configuration</h2>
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
            <h2 className="text-base font-semibold text-slate-900 mb-3">Security Audit Trail</h2>
            {auditQuery.isLoading && <LoadingRows count={3} />}
            {auditQuery.data && auditQuery.data.logs.length === 0 && (
              <p className="text-sm text-slate-500">No audit events recorded yet.</p>
            )}
            {auditQuery.data && auditQuery.data.logs.length > 0 && (
              <div className="divide-y divide-slate-100 text-xs">
                {auditQuery.data.logs.map((log) => (
                  <div key={log.id} className="py-2.5 flex justify-between gap-2">
                    <span className="font-mono text-slate-800">{log.action}</span>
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
