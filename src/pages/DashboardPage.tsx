import React from 'react';
import { btnPrimarySmCls, cardClsSm } from '../components/ui.ts';
import { useTheme } from '../lib/themeContext.tsx';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
} from 'recharts';
import { ShieldAlert, ArrowUpRight, Plus, Copy, Check, MailWarning } from 'lucide-react';
import { AppShell, LoadingRows, StatusText } from '../components/AppShell.tsx';
import { usePaySplitAuth } from '../lib/authContext.tsx';
import { apiFetch } from '../lib/api.ts';
import { formatBpsAsPercent, formatDateOnly, formatDateTime, formatNgn } from '../lib/format.ts';

interface DashboardResponse {
  userFlags?: {
    country: string;
    emailVerified: boolean;
  };
  balances: {
    totalIncomingSalaryKobo: number;
    periodSalaryReceivedKobo?: number;
    collectionAccountBalanceKobo: number;
    savingsBalanceKobo: number;
    allocationInProgressKobo: number;
    totalDistributedKobo: number;
    ledgerBalanced: boolean;
  };
  salaryProfile: {
    employerName: string;
    expectedSalaryKobo: number;
    payDayOfMonth: number;
    autoSplitEnabled: boolean;
    nextExpectedDate: string;
  } | null;
  kyc: {
    status: string;
    kycRegion?: 'NG' | 'INTL';
    ninMasked?: string;
    bvnMasked?: string;
    documentType?: string;
    documentMasked?: string;
    livenessStatus: string;
    rejectionReason?: string;
  };
  collectionAccount: {
    id: string;
    account_number: string;
    account_name: string;
    bank_name: string;
    status: string;
  } | null;
  wallets?: Array<{
    id: string;
    name: string;
    category?: string;
    targetKobo: number;
    balanceKobo: number;
    status: string;
  }>;
  activeRules: Array<{
    id: string;
    name: string;
    destinationType: string;
    destinationLabel: string;
    ruleType: string;
    fixedAmountKobo: number | null;
    percentageBps: number | null;
    priority: number;
  }>;
  recentCycles: Array<{
    id: string;
    providerReference: string;
    senderName: string;
    grossAmountKobo: number;
    allocatedAmountKobo: number;
    remainingAmountKobo: number;
    status: string;
    receivedAt: string;
  }>;
  recentTransactions: Array<{
    id: string;
    txType: string;
    destinationLabel: string;
    amountKobo: number;
    status: string;
    providerReference: string;
    createdAt: string;
  }>;
  unreadNotifications: number;
}

export function DashboardPage() {
  const { getAccessToken, user } = usePaySplitAuth();
  const { theme } = useTheme();
  const [copied, setCopied] = React.useState(false);

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['dashboard'],
    queryFn: async () => {
      const token = await getAccessToken();
      return apiFetch<DashboardResponse>('/api/v1/dashboard', { token });
    },
  });

  const handleCopyAccount = (acct: string) => {
    navigator.clipboard?.writeText(acct);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const hour = new Date().getHours();
  const greeting = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  const firstName = user?.firstName?.trim();
  const todayLabel = new Intl.DateTimeFormat('en-NG', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(new Date());

  const chartColors =
    theme === 'dark'
      ? { grid: '#243a4c', tick: '#93aec4', distributed: '#55a4ee', retained: '#557089', cursor: 'rgba(85, 164, 238, 0.12)' }
      : { grid: '#d8e5f0', tick: '#546e82', distributed: '#55a4ee', retained: '#b7cbdc', cursor: 'rgba(85, 164, 238, 0.08)' };

  const chartData = (data?.recentCycles ?? [])
    .slice()
    .reverse()
    .map((c) => ({
      name: formatDateOnly(c.receivedAt),
      Distributed: Math.round(c.allocatedAmountKobo / 100),
      Retained: Math.round(c.remainingAmountKobo / 100),
    }));

  return (
    <AppShell
      title="Financial Overview"
      breadcrumb="Workspace / Dashboard"
      action={
        <Link
          to="/rules"
          className={btnPrimarySmCls}
        >
          <Plus className="w-3.5 h-3.5" />
          Configure Rules
        </Link>
      }
    >
      {isLoading && <LoadingRows count={6} />}

      {error && (
        <div className="p-6 bg-surface border border-danger-line rounded-xl">
          <p className="text-sm font-medium text-danger-text">
            {error instanceof Error ? error.message : 'Failed to load dashboard'}
          </p>
          <button
            type="button"
            onClick={() => refetch()}
            className="mt-3 px-4 py-2 text-xs font-semibold text-on-brand bg-brand-solid rounded-lg"
          >
            Retry
          </button>
        </div>
      )}

      {data && (
        <div className="space-y-6">
          <div>
            <h2 className="text-2xl font-bold text-ink">
              {greeting}
              {firstName ? `, ${firstName}` : ''}!
            </h2>
            <p className="mt-1 text-sm text-ink-3">
              {todayLabel} · Summary of your salary collection account, wallets, and upcoming split run.
            </p>
          </div>

          {/* Email Verification Banner */}
          {data.userFlags && !data.userFlags.emailVerified && (
            <div className="p-4 bg-surface border border-line rounded-xl flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
              <div className="flex items-start gap-3">
                <MailWarning className="w-5 h-5 text-brand-text shrink-0 mt-0.5" />
                <div>
                  <h2 className="text-sm font-semibold text-ink">
                    Confirm your email address
                  </h2>
                  <p className="text-xs text-ink-2 mt-0.5">
                    Enter your 6-digit verification code (also delivered to Notification Centre in sandbox mode) to complete email verification.
                  </p>
                </div>
              </div>
              <Link
                to="/settings/profile"
                className="px-4 py-2 text-xs font-semibold text-ink bg-subtle hover:bg-hover rounded-lg whitespace-nowrap shrink-0 self-start sm:self-center"
              >
                Verify Email
              </Link>
            </div>
          )}

          {/* KYC Disbursement Gate Notice */}
          {data.kyc.status !== 'verified' && (
            <div className="p-4 bg-surface border border-warning-line rounded-xl flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
              <div className="flex items-start gap-3">
                <ShieldAlert className="w-5 h-5 text-warning-text shrink-0 mt-0.5" />
                <div>
                  <h2 className="text-sm font-semibold text-ink">
                    Disbursements locked until identity verification (KYC) is approved
                  </h2>
                  <p className="text-xs text-ink-2 mt-0.5">
                    Current verification status: <StatusText status={data.kyc.status} />. Configure wallets, beneficiaries, and allocation rules now; payouts activate once Nigeria (NIN/BVN + liveness) or International (ID/passport + liveness) KYC is verified.
                  </p>
                </div>
              </div>
              <Link
                to="/kyc"
                className="px-4 py-2 text-xs font-semibold text-white bg-navy hover:bg-navy-hover rounded-lg whitespace-nowrap shrink-0 self-start sm:self-center"
              >
                Complete KYC
              </Link>
            </div>
          )}

          {/* 4-Metric KPI Strip */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className={cardClsSm}>
              <div className="text-xs text-ink-3">Total Incoming Salary</div>
              <div className="mt-2 text-2xl font-bold font-mono tabular-nums text-ink">
                {formatNgn(data.balances.totalIncomingSalaryKobo)}
              </div>
              <div className="mt-2 text-xs text-ink-3">
                This month: {formatNgn(data.balances.periodSalaryReceivedKobo ?? 0)} · Next:{' '}
                {data.salaryProfile ? formatDateOnly(data.salaryProfile.nextExpectedDate) : 'Not set'}
              </div>
            </div>

            <div className={cardClsSm}>
              <div className="text-xs text-ink-3">Collection Balance</div>
              <div className="mt-2 text-2xl font-bold font-mono tabular-nums text-brand-text">
                {formatNgn(data.balances.collectionAccountBalanceKobo)}
              </div>
              <div className="mt-2 text-xs text-ink-3">
                Available after splits
              </div>
            </div>

            <div className={cardClsSm}>
              <div className="text-xs text-ink-3">
                Wallets Balance ({data.wallets?.length ?? 1})
              </div>
              <div className="mt-2 text-2xl font-bold font-mono tabular-nums text-ink">
                {formatNgn(data.balances.savingsBalanceKobo)}
              </div>
              <div className="mt-2 text-xs text-ink-3">
                <Link to="/savings" className="text-brand-text hover:underline">Manage wallets</Link>
              </div>
            </div>

            <div className={cardClsSm}>
              <div className="text-xs text-ink-3">Total Distributed</div>
              <div className="mt-2 text-2xl font-bold font-mono tabular-nums text-ink">
                {formatNgn(data.balances.totalDistributedKobo)}
              </div>
              <div className="mt-2 text-xs text-ink-3">
                {data.balances.ledgerBalanced ? 'Double-entry ledger reconciled' : 'Pending reconciliation'}
              </div>
            </div>
          </div>

          {/* Collection Account & Chart */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-5 bg-surface border border-line rounded-xl p-6 flex flex-col justify-between">
              <div>
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-base font-semibold text-ink">Dedicated Collection Account</h2>
                  <Link to="/settings/salary" className="text-xs font-medium text-brand-text hover:underline">
                    Manage
                  </Link>
                </div>

                {data.collectionAccount ? (
                  <div className="mt-4 space-y-3">
                    <div className="p-4 bg-app border border-line rounded-lg">
                      <div className="text-xs text-ink-3">{data.collectionAccount.bank_name}</div>
                      <div className="mt-1 flex items-center justify-between gap-2">
                        <span className="text-2xl font-bold font-mono tabular-nums text-ink">
                          {data.collectionAccount.account_number}
                        </span>
                        <button
                          type="button"
                          onClick={() => handleCopyAccount(data.collectionAccount!.account_number)}
                          className="p-2 text-ink-2 hover:text-ink rounded-lg border border-line bg-surface"
                          aria-label="Copy account number"
                        >
                          {copied ? <Check className="w-4 h-4 text-success-text" /> : <Copy className="w-4 h-4" />}
                        </button>
                      </div>
                      <div className="mt-1 text-xs text-ink-2">{data.collectionAccount.account_name}</div>
                    </div>
                  </div>
                ) : (
                  <div className="mt-4 p-4 bg-app border border-line rounded-lg">
                    <p className="text-sm text-ink-2">
                      {data.kyc.status === 'verified'
                        ? 'No dedicated collection NUBAN assigned yet. Create one via Paystack Test Mode to receive incoming salary deposits.'
                        : 'Virtual salary collection accounts unlock automatically once your KYC verification is approved.'}
                    </p>
                    <Link
                      to={data.kyc.status === 'verified' ? '/settings/salary' : '/kyc'}
                      className="mt-3 inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-on-brand bg-brand-solid rounded-lg"
                    >
                      {data.kyc.status === 'verified' ? 'Provision Collection Account' : 'Complete KYC First'}
                      <ArrowUpRight className="w-3.5 h-3.5" />
                    </Link>
                  </div>
                )}
              </div>

              <div className="mt-6 pt-4 border-t border-line grid grid-cols-2 gap-3 text-xs">
                <Link to="/beneficiaries" className="p-3 rounded-lg border border-line hover:bg-hover font-medium text-ink-2">
                  Manage Beneficiaries
                </Link>
                <Link to="/rules/preview" className="p-3 rounded-lg border border-line hover:bg-hover font-medium text-ink-2">
                  Preview Next Split
                </Link>
              </div>
            </div>

            <div className="lg:col-span-7 bg-surface border border-line rounded-xl p-6">
              <div className="flex items-center justify-between gap-2 mb-4">
                <div>
                  <h2 className="text-base font-semibold text-ink">Salary Cycle Distribution</h2>
                  <p className="text-xs text-ink-3">Distributed allocations vs retained balance (NGN)</p>
                </div>
                <Link to="/cycles" className="text-xs font-medium text-brand-text hover:underline">
                  All Cycles
                </Link>
              </div>

              {chartData.length === 0 ? (
                <div className="h-56 flex items-center justify-center text-sm text-ink-3 border border-dashed border-line rounded-lg">
                  No salary cycles recorded yet. Incoming payments to your collection account will appear here.
                </div>
              ) : (
                <div className="h-56 w-full" role="img" aria-label="Bar chart of distributed versus retained salary by cycle">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={chartData}>
                      <CartesianGrid strokeDasharray="3 3" stroke={chartColors.grid} vertical={false} />
                      <XAxis dataKey="name" tick={{ fontSize: 12, fill: chartColors.tick }} />
                      <YAxis tick={{ fontSize: 12, fill: chartColors.tick }} />
                      <Tooltip cursor={{ fill: chartColors.cursor }} />
                      <Bar dataKey="Distributed" stackId="a" fill={chartColors.distributed} radius={[0, 0, 0, 0]} />
                      <Bar dataKey="Retained" stackId="a" fill={chartColors.retained} radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}
            </div>
          </div>

          {/* Active Rules & Recent Transactions */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-5 bg-surface border border-line rounded-xl p-6">
              <div className="flex items-center justify-between mb-4">
                <h2 className="text-base font-semibold text-ink">Active Allocation Rules</h2>
                <Link to="/rules" className="text-xs font-medium text-brand-text hover:underline">
                  Edit Rules
                </Link>
              </div>
              {data.activeRules.length === 0 ? (
                <div className="py-8 text-center">
                  <p className="text-sm text-ink-3">No active allocation rules configured.</p>
                  <Link
                    to="/rules"
                    className="mt-3 inline-block px-4 py-2 text-xs font-semibold text-on-brand bg-brand-solid rounded-lg"
                  >
                    Create First Rule
                  </Link>
                </div>
              ) : (
                <div className="divide-y divide-line">
                  {data.activeRules.map((rule) => (
                    <div key={rule.id} className="py-3 flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="text-sm font-medium text-ink truncate">{rule.name}</div>
                        <div className="text-xs text-ink-3 truncate">
                          P{rule.priority} · {rule.destinationLabel}
                        </div>
                      </div>
                      <div className="text-sm font-mono tabular-nums font-semibold text-ink shrink-0">
                        {rule.ruleType === 'fixed'
                          ? formatNgn(rule.fixedAmountKobo ?? 0)
                          : formatBpsAsPercent(rule.percentageBps)}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="lg:col-span-7 bg-surface border border-line rounded-xl p-6">
              <div className="flex items-center justify-between mb-4">
                <h2 className="text-base font-semibold text-ink">Recent Transactions</h2>
                <Link to="/transactions" className="text-xs font-medium text-brand-text hover:underline">
                  View All
                </Link>
              </div>
              {data.recentTransactions.length === 0 ? (
                <div className="py-8 text-center text-sm text-ink-3">
                  No ledger movements yet.
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-line text-left text-xs text-ink-3">
                        <th scope="col" className="pb-2 font-medium">Destination</th>
                        <th scope="col" className="pb-2 font-medium">Date</th>
                        <th scope="col" className="pb-2 font-medium">Status</th>
                        <th scope="col" className="pb-2 font-medium text-right">Amount</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line">
                      {data.recentTransactions.map((tx) => (
                        <tr key={tx.id} className="hover:bg-hover">
                          <td className="py-2.5 pr-3">
                            <Link to={`/transactions/${tx.id}`} className="font-medium text-ink hover:text-brand-text">
                              {tx.destinationLabel}
                            </Link>
                          </td>
                          <td className="py-2.5 pr-3 text-xs text-ink-3 whitespace-nowrap">
                            {formatDateTime(tx.createdAt)}
                          </td>
                          <td className="py-2.5 pr-3">
                            <StatusText status={tx.status} />
                          </td>
                          <td className="py-2.5 text-right font-mono tabular-nums font-medium text-ink">
                            {formatNgn(tx.amountKobo)}
                          </td>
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
