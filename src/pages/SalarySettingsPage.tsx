import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AppShell, LoadingRows, StatusText } from '../components/AppShell.tsx';
import { usePaySplitAuth } from '../lib/authContext.tsx';
import { ApiError, apiFetch } from '../lib/api.ts';
import { formatDateOnly, koboToNairaInput, nairaStringToKobo } from '../lib/format.ts';
import {
  alertWarningCls,
  btnNavySmCls,
  btnPrimarySmCls,
  btnSecondarySmCls,
  cardCls,
  fieldBaseCls,
  fieldCls,
  labelCls,
} from '../components/ui.ts';

interface SalaryProfileDto {
  employerName: string;
  expectedSalaryKobo: number;
  payDayOfMonth: number;
  autoSplitEnabled: boolean;
  nextExpectedDate: string;
  isExpectedDateAwaited?: boolean;
}

interface CollectionAccountDto {
  collectionAccount: {
    id: string;
    provider: string;
    accountNumber: string;
    accountName: string;
    bankName: string;
    bankSlug: string;
    currency: string;
    status: string;
  } | null;
  providerConfigured: boolean;
}

export function SalarySettingsPage() {
  const { getAccessToken } = usePaySplitAuth();
  const queryClient = useQueryClient();

  const [employerName, setEmployerName] = useState('');
  const [salaryNaira, setSalaryNaira] = useState('600000.00');
  const [payDay, setPayDay] = useState('25');
  const [autoSplitEnabled, setAutoSplitEnabled] = useState(true);
  const [verifyRef, setVerifyRef] = useState('');
  const [saving, setSaving] = useState(false);
  const [dvaLoading, setDvaLoading] = useState(false);
  const [requeryLoading, setRequeryLoading] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error' | 'warning'; text: string } | null>(null);

  const profileQuery = useQuery({
    queryKey: ['salary-profile'],
    queryFn: async () => {
      const token = await getAccessToken();
      return apiFetch<SalaryProfileDto>('/api/v1/salary-profile', { token });
    },
  });

  const collectionQuery = useQuery({
    queryKey: ['collection-account'],
    queryFn: async () => {
      const token = await getAccessToken();
      return apiFetch<CollectionAccountDto>('/api/v1/collection-accounts', { token });
    },
  });

  const kycQuery = useQuery({
    queryKey: ['kyc-status'],
    queryFn: async () => {
      const token = await getAccessToken();
      return apiFetch<{ status: string }>('/api/v1/kyc/status', { token });
    },
  });

  useEffect(() => {
    if (profileQuery.data) {
      setEmployerName(profileQuery.data.employerName);
      setSalaryNaira(koboToNairaInput(profileQuery.data.expectedSalaryKobo || 60000000));
      setPayDay(String(profileQuery.data.payDayOfMonth || 25));
      setAutoSplitEnabled(profileQuery.data.autoSplitEnabled);
    }
  }, [profileQuery.data]);

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    const kobo = nairaStringToKobo(salaryNaira);
    if (kobo === null) {
      setFeedback({ type: 'error', text: 'Enter a valid expected monthly salary in NGN.' });
      return;
    }
    setSaving(true);
    try {
      const token = await getAccessToken();
      await apiFetch('/api/v1/salary-profile', {
        method: 'PUT',
        token,
        body: {
          employerName: employerName.trim(),
          expectedSalaryKobo: kobo,
          payDayOfMonth: Number(payDay) || 25,
          autoSplitEnabled,
        },
      });
      await queryClient.invalidateQueries({ queryKey: ['salary-profile'] });
      await queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      setFeedback({ type: 'success', text: 'Salary schedule saved.' });
    } catch (err) {
      setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'Unable to save salary profile' });
    } finally {
      setSaving(false);
    }
  };

  const handleProvisionDva = async () => {
    setFeedback(null);
    setDvaLoading(true);
    try {
      const token = await getAccessToken();
      await apiFetch('/api/v1/collection-accounts', { method: 'POST', token });
      await queryClient.invalidateQueries({ queryKey: ['collection-account'] });
      await queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      setFeedback({ type: 'success', text: 'Dedicated Paystack virtual collection account created.' });
    } catch (err) {
      if (err instanceof ApiError && err.code === 'PROVIDER_CREDENTIALS_MISSING') {
        setFeedback({ type: 'warning', text: err.message });
      } else {
        setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'DVA assignment failed' });
      }
    } finally {
      setDvaLoading(false);
    }
  };

  const handleVerifyIncomingRef = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    setRequeryLoading(true);
    try {
      const token = await getAccessToken();
      const res = await apiFetch<{ verified?: boolean; requeried?: boolean; message?: string }>(
        '/api/v1/collection-accounts/requery',
        {
          method: 'POST',
          token,
          body: verifyRef.trim() ? { providerReference: verifyRef.trim() } : {},
        },
      );
      await queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      await queryClient.invalidateQueries({ queryKey: ['salary-cycles'] });
      setVerifyRef('');
      setFeedback({
        type: 'success',
        text: res.verified
          ? 'Incoming Paystack salary payment verified and recorded in your ledger.'
          : res.message || 'Collection account requeried.',
      });
    } catch (err) {
      setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'Verification failed' });
    } finally {
      setRequeryLoading(false);
    }
  };

  return (
    <AppShell title="Salary & Collection Account" breadcrumb="Settings / Salary Schedule & Payroll NUBAN">
      {(profileQuery.isLoading || collectionQuery.isLoading) && <LoadingRows count={4} />}

      {feedback && (
        <div
          className={`mb-6 p-3.5 rounded-lg border text-sm ${
            feedback.type === 'success'
              ? 'bg-success-soft border-success-line text-success-text'
              : feedback.type === 'warning'
                ? 'bg-warning-soft border-warning-line text-warning-text'
                : 'bg-danger-soft border-danger-line text-danger-text'
          }`}
          role="alert"
        >
          {feedback.text}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className={`${cardCls} lg:col-span-6`}>
          <h2 className="text-base font-bold text-ink">Salary Schedule</h2>
          <p className="mt-1 text-xs text-ink-3">
            Configure expected pay dates (1–31 with automatic month-end fallback) and automated splits.
          </p>

          <form onSubmit={handleSaveProfile} className="mt-5 space-y-4">
            <div>
              <label htmlFor="sp-employer" className={labelCls}>
                Employer / Payroll Source
              </label>
              <input
                id="sp-employer"
                type="text"
                value={employerName}
                onChange={(e) => setEmployerName(e.target.value)}
                className={fieldCls}
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor="sp-amount" className={labelCls}>
                  Expected Monthly Salary (₦)
                </label>
                <input
                  id="sp-amount"
                  type="text"
                  value={salaryNaira}
                  onChange={(e) => setSalaryNaira(e.target.value)}
                  className={`${fieldCls} font-mono tabular-nums`}
                />
              </div>
              <div>
                <label htmlFor="sp-day" className={labelCls}>
                  Pay Day of Month (1–31)
                </label>
                <input
                  id="sp-day"
                  type="number"
                  min={1}
                  max={31}
                  value={payDay}
                  onChange={(e) => setPayDay(e.target.value)}
                  className={`${fieldCls} font-mono tabular-nums`}
                />
              </div>
            </div>

            <label className="flex items-center gap-3 pt-1 cursor-pointer">
              <input
                type="checkbox"
                checked={autoSplitEnabled}
                onChange={(e) => setAutoSplitEnabled(e.target.checked)}
                className="w-4 h-4 accent-brand"
              />
              <span className="text-sm text-ink-2">
                Automatically split incoming salary credits when KYC is verified
              </span>
            </label>

            {profileQuery.data?.nextExpectedDate && (
              <div className="rounded-xl border border-line bg-subtle/60 p-3.5 text-xs text-ink-2 space-y-1">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-ink">
                    Next Projected Payday: {formatDateOnly(profileQuery.data.nextExpectedDate)}
                  </span>
                  {profileQuery.data.isExpectedDateAwaited && (
                    <span className="font-semibold text-warning-text">Expected — awaiting deposit</span>
                  )}
                </div>
                <p className="text-ink-3">
                  Expected dates are strictly informational and never trigger splits automatically — only verified
                  salary deposits reaching your collection account trigger allocation.
                </p>
              </div>
            )}

            <button type="submit" disabled={saving} className={btnPrimarySmCls}>
              {saving ? 'Saving...' : 'Save Salary Settings'}
            </button>
          </form>
        </div>

        <div className={`${cardCls} lg:col-span-6 space-y-6`}>
          <div>
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-base font-bold text-ink">Dedicated Salary Collection Account</h2>
              <span className="inline-flex items-center gap-1.5 text-xs text-ink-3">
                <span className="rounded bg-warning-soft px-1.5 py-0.5 text-[10px] font-bold tracking-wide text-warning-text">
                  TEST
                </span>
                {collectionQuery.data?.providerConfigured
                  ? 'Paystack Test Mode'
                  : 'Awaiting PAYSTACK_SECRET_KEY'}
              </span>
            </div>

            {collectionQuery.data?.collectionAccount ? (
              <div className="mt-4 space-y-3">
                <div className="p-4 bg-app border border-line rounded-lg space-y-2">
                  <div className="flex justify-between text-sm">
                    <span className="text-ink-3">Bank</span>
                    <span className="font-medium text-ink">{collectionQuery.data.collectionAccount.bankName}</span>
                  </div>
                  <div className="flex justify-between text-sm">
                    <span className="text-ink-3">NUBAN Account</span>
                    <span className="font-mono font-bold text-ink">
                      {collectionQuery.data.collectionAccount.accountNumber}
                    </span>
                  </div>
                  <div className="flex justify-between text-sm">
                    <span className="text-ink-3">Account Name</span>
                    <span className="text-ink">{collectionQuery.data.collectionAccount.accountName}</span>
                  </div>
                  <div className="flex justify-between text-sm">
                    <span className="text-ink-3">Status</span>
                    <span className="inline-flex items-center gap-2">
                      <span className="rounded bg-warning-soft px-1.5 py-0.5 text-[10px] font-bold tracking-wide text-warning-text">
                        TEST ACCOUNT
                      </span>
                      <StatusText status={collectionQuery.data.collectionAccount.status} />
                    </span>
                  </div>
                </div>
                <div className="p-3.5 rounded-lg border border-success-line bg-success-soft flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <p className="text-xs text-success-text">
                    Share these virtual account details with your employer payroll team so salary deposits route directly
                    to PaySplit.
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      const ca = collectionQuery.data?.collectionAccount;
                      if (!ca) return;
                      void navigator.clipboard?.writeText(
                        `Bank: ${ca.bankName}\nAccount Number: ${ca.accountNumber}\nAccount Name: ${ca.accountName}`,
                      );
                      setFeedback({ type: 'success', text: 'Employer payroll account details copied to clipboard.' });
                    }}
                    className={btnSecondarySmCls}
                  >
                    Copy Payroll Details
                  </button>
                </div>
              </div>
            ) : (
              <div className="mt-4 space-y-3">
                <p className="text-sm text-ink-2">
                  Provision a dedicated NUBAN via Paystack Test Mode (`preferred_bank: test-bank`) as the source account
                  for your salary splits.
                </p>
                {kycQuery.data && kycQuery.data.status !== 'verified' ? (
                  <div className={`${alertWarningCls} space-y-2`}>
                    <p>
                      Identity verification (KYC) must be approved before activating your dedicated collection account.
                    </p>
                    <Link to="/kyc" className={btnNavySmCls}>
                      Complete KYC Verification
                    </Link>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={handleProvisionDva}
                    disabled={dvaLoading}
                    className={btnNavySmCls}
                  >
                    {dvaLoading ? 'Creating Account...' : 'Create Paystack Collection Account'}
                  </button>
                )}
              </div>
            )}
          </div>

          {collectionQuery.data?.collectionAccount && (
            <form onSubmit={handleVerifyIncomingRef} className="pt-5 border-t border-line space-y-3">
              <h3 className="text-sm font-semibold text-ink">Verify or Requery Sandbox Transfer</h3>
              <p className="text-xs text-ink-3">
                Enter a Paystack transaction reference to verify directly against Paystack API, or leave blank to
                trigger a DVA requery.
              </p>
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="text"
                  value={verifyRef}
                  onChange={(e) => setVerifyRef(e.target.value)}
                  placeholder="Optional Paystack reference (e.g. T123456789)"
                  className={`${fieldBaseCls} flex-1 font-mono`}
                />
                <button type="submit" disabled={requeryLoading} className={btnPrimarySmCls}>
                  {requeryLoading ? 'Checking...' : 'Verify / Requery'}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </AppShell>
  );
}
