import React from 'react';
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
  const { getAccessToken } = usePaySplitAuth();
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
          className="px-4 py-2 text-xs font-semibold text-white bg-[#0D7A5F] hover:bg-[#095C47] rounded-lg transition-colors whitespace-nowrap inline-flex items-center gap-1.5"
        >
          <Plus className="w-3.5 h-3.5" />
          Configure Rules
        </Link>
      }
    >
      {isLoading && <LoadingRows count={6} />}

      {error && (
        <div className="p-6 bg-white border border-red-200 rounded-xl">
          <p className="text-sm font-medium text-[#DC2626]">
            {error instanceof Error ? error.message : 'Failed to load dashboard'}
          </p>
          <button
            type="button"
            onClick={() => refetch()}
            className="mt-3 px-4 py-2 text-xs font-semibold text-white bg-[#0D7A5F] rounded-lg"
          >
            Retry
          </button>
        </div>
      )}

      {data && (
        <div className="space-y-6">
          {/* Email Verification Banner */}
          {data.userFlags && !data.userFlags.emailVerified && (
            <div className="p-4 bg-white border border-slate-200 rounded-xl flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
              <div className="flex items-start gap-3">
                <MailWarning className="w-5 h-5 text-[#0D7A5F] shrink-0 mt-0.5" />
                <div>
                  <h2 className="text-sm font-semibold text-slate-900">
                    Confirm your email address
                  </h2>
                  <p className="text-xs text-slate-600 mt-0.5">
                    Enter your 6-digit verification code (also delivered to Notification Centre in sandbox mode) to complete email verification.
                  </p>
                </div>
              </div>
              <Link
                to="/settings/profile"
                className="px-4 py-2 text-xs font-semibold text-[#0F172A] bg-slate-100 hover:bg-slate-200 rounded-lg whitespace-nowrap shrink-0 self-start sm:self-center"
              >
                Verify Email
              </Link>
            </div>
          )}

          {/* KYC Disbursement Gate Notice */}
          {data.kyc.status !== 'verified' && (
            <div className="p-4 bg-white border border-amber-300 rounded-xl flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
              <div className="flex items-start gap-3">
                <ShieldAlert className="w-5 h-5 text-[#D97706] shrink-0 mt-0.5" />
                <div>
                  <h2 className="text-sm font-semibold text-slate-900">
                    Disbursements locked until identity verification (KYC) is approved
                  </h2>
                  <p className="text-xs text-slate-600 mt-0.5">
                    Current verification status: <StatusText status={data.kyc.status} />. Configure wallets, beneficiaries, and allocation rules now; payouts activate once Nigeria (NIN/BVN + liveness) or International (ID/passport + liveness) KYC is verified.
                  </p>
                </div>
              </div>
              <Link
                to="/kyc"
                className="px-4 py-2 text-xs font-semibold text-white bg-[#0F172A] hover:bg-slate-800 rounded-lg whitespace-nowrap shrink-0 self-start sm:self-center"
              >
                Complete KYC
              </Link>
            </div>
          )}

          {/* 4-Metric KPI Strip */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <div className="text-xs text-slate-500">Total Incoming Salary</div>
              <div className="mt-2 text-2xl font-bold font-mono tabular-nums text-slate-900">
                {formatNgn(data.balances.totalIncomingSalaryKobo)}
              </div>
              <div className="mt-2 text-xs text-slate-500">
                This month: {formatNgn(data.balances.periodSalaryReceivedKobo ?? 0)} · Next:{' '}
                {data.salaryProfile ? formatDateOnly(data.salaryProfile.nextExpectedDate) : 'Not set'}
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <div className="text-xs text-slate-500">Collection Balance</div>
              <div className="mt-2 text-2xl font-bold font-mono tabular-nums text-[#0D7A5F]">
                {formatNgn(data.balances.collectionAccountBalanceKobo)}
              </div>
              <div className="mt-2 text-xs text-slate-500">
                Available after splits
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <div className="text-xs text-slate-500">
                Wallets Balance ({data.wallets?.length ?? 1})
              </div>
              <div className="mt-2 text-2xl font-bold font-mono tabular-nums text-slate-900">
                {formatNgn(data.balances.savingsBalanceKobo)}
              </div>
              <div className="mt-2 text-xs text-slate-500">
                <Link to="/savings" className="text-[#0D7A5F] hover:underline">Manage wallets</Link>
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <div className="text-xs text-slate-500">Total Distributed</div>
              <div className="mt-2 text-2xl font-bold font-mono tabular-nums text-slate-900">
                {formatNgn(data.balances.totalDistributedKobo)}
              </div>
              <div className="mt-2 text-xs text-slate-500">
                {data.balances.ledgerBalanced ? 'Double-entry ledger reconciled' : 'Pending reconciliation'}
              </div>
            </div>
          </div>

          {/* Collection Account & Chart */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-6 flex flex-col justify-between">
              <div>
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-base font-semibold text-slate-900">Dedicated Collection Account</h2>
                  <Link to="/settings/salary" className="text-xs font-medium text-[#0D7A5F] hover:underline">
                    Manage
                  </Link>
                </div>

                {data.collectionAccount ? (
                  <div className="mt-4 space-y-3">
                    <div className="p-4 bg-[#F8FAFC] border border-slate-200 rounded-lg">
                      <div className="text-xs text-slate-500">{data.collectionAccount.bank_name}</div>
                      <div className="mt-1 flex items-center justify-between gap-2">
                        <span className="text-2xl font-bold font-mono tabular-nums text-slate-900">
                          {data.collectionAccount.account_number}
                        </span>
                        <button
                          type="button"
                          onClick={() => handleCopyAccount(data.collectionAccount!.account_number)}
                          className="p-2 text-slate-600 hover:text-slate-900 rounded-lg border border-slate-200 bg-white"
                          aria-label="Copy account number"
                        >
                          {copied ? <Check className="w-4 h-4 text-[#16A34A]" /> : <Copy className="w-4 h-4" />}
                        </button>
                      </div>
                      <div className="mt-1 text-xs text-slate-600">{data.collectionAccount.account_name}</div>
                    </div>
                  </div>
                ) : (
                  <div className="mt-4 p-4 bg-[#F8FAFC] border border-slate-200 rounded-lg">
                    <p className="text-sm text-slate-600">
                      {data.kyc.status === 'verified'
                        ? 'No dedicated collection NUBAN assigned yet. Create one via Paystack Test Mode to receive incoming salary deposits.'
                        : 'Virtual salary collection accounts unlock automatically once your KYC verification is approved.'}
                    </p>
                    <Link
                      to={data.kyc.status === 'verified' ? '/settings/salary' : '/kyc'}
                      className="mt-3 inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-white bg-[#0D7A5F] rounded-lg"
                    >
                      {data.kyc.status === 'verified' ? 'Provision Collection Account' : 'Complete KYC First'}
                      <ArrowUpRight className="w-3.5 h-3.5" />
                    </Link>
                  </div>
                )}
              </div>

              <div className="mt-6 pt-4 border-t border-slate-200 grid grid-cols-2 gap-3 text-xs">
                <Link to="/beneficiaries" className="p-3 rounded-lg border border-slate-200 hover:bg-slate-50 font-medium text-slate-700">
                  Manage Beneficiaries
                </Link>
                <Link to="/rules/preview" className="p-3 rounded-lg border border-slate-200 hover:bg-slate-50 font-medium text-slate-700">
                  Preview Next Split
                </Link>
              </div>
            </div>

            <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-6">
              <div className="flex items-center justify-between gap-2 mb-4">
                <div>
                  <h2 className="text-base font-semibold text-slate-900">Salary Cycle Distribution</h2>
                  <p className="text-xs text-slate-500">Distributed allocations vs retained balance (NGN)</p>
                </div>
                <Link to="/cycles" className="text-xs font-medium text-[#0D7A5F] hover:underline">
                  All Cycles
                </Link>
              </div>

              {chartData.length === 0 ? (
                <div className="h-56 flex items-center justify-center text-sm text-slate-500 border border-dashed border-slate-200 rounded-lg">
                  No salary cycles recorded yet. Incoming payments to your collection account will appear here.
                </div>
              ) : (
                <div className="h-56 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={chartData}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
                      <XAxis dataKey="name" tick={{ fontSize: 12, fill: '#64748B' }} />
                      <YAxis tick={{ fontSize: 12, fill: '#64748B' }} />
                      <Tooltip />
                      <Bar dataKey="Distributed" stackId="a" fill="#0D7A5F" radius={[0, 0, 0, 0]} />
                      <Bar dataKey="Retained" stackId="a" fill="#94A3B8" radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}
            </div>
          </div>

          {/* Active Rules & Recent Transactions */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-6">
              <div className="flex items-center justify-between mb-4">
                <h2 className="text-base font-semibold text-slate-900">Active Allocation Rules</h2>
                <Link to="/rules" className="text-xs font-medium text-[#0D7A5F] hover:underline">
                  Edit Rules
                </Link>
              </div>
              {data.activeRules.length === 0 ? (
                <div className="py-8 text-center">
                  <p className="text-sm text-slate-500">No active allocation rules configured.</p>
                  <Link
                    to="/rules"
                    className="mt-3 inline-block px-4 py-2 text-xs font-semibold text-white bg-[#0D7A5F] rounded-lg"
                  >
                    Create First Rule
                  </Link>
                </div>
              ) : (
                <div className="divide-y divide-slate-100">
                  {data.activeRules.map((rule) => (
                    <div key={rule.id} className="py-3 flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="text-sm font-medium text-slate-900 truncate">{rule.name}</div>
                        <div className="text-xs text-slate-500 truncate">
                          P{rule.priority} · {rule.destinationLabel}
                        </div>
                      </div>
                      <div className="text-sm font-mono tabular-nums font-semibold text-slate-900 shrink-0">
                        {rule.ruleType === 'fixed'
                          ? formatNgn(rule.fixedAmountKobo ?? 0)
                          : formatBpsAsPercent(rule.percentageBps)}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-6">
              <div className="flex items-center justify-between mb-4">
                <h2 className="text-base font-semibold text-slate-900">Recent Transactions</h2>
                <Link to="/transactions" className="text-xs font-medium text-[#0D7A5F] hover:underline">
                  View All
                </Link>
              </div>
              {data.recentTransactions.length === 0 ? (
                <div className="py-8 text-center text-sm text-slate-500">
                  No ledger movements yet.
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-slate-200 text-left text-xs text-slate-500">
                        <th className="pb-2 font-medium">Destination</th>
                        <th className="pb-2 font-medium">Date</th>
                        <th className="pb-2 font-medium">Status</th>
                        <th className="pb-2 font-medium text-right">Amount</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {data.recentTransactions.map((tx) => (
                        <tr key={tx.id} className="hover:bg-slate-50">
                          <td className="py-2.5 pr-3">
                            <Link to={`/transactions/${tx.id}`} className="font-medium text-slate-900 hover:text-[#0D7A5F]">
                              {tx.destinationLabel}
                            </Link>
                          </td>
                          <td className="py-2.5 pr-3 text-xs text-slate-500 whitespace-nowrap">
                            {formatDateTime(tx.createdAt)}
                          </td>
                          <td className="py-2.5 pr-3">
                            <StatusText status={tx.status} />
                          </td>
                          <td className="py-2.5 text-right font-mono tabular-nums font-medium text-slate-900">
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
