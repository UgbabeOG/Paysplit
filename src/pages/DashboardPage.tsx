import React, { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  ArrowUpRight,
  ChevronLeft,
  ChevronRight,
  Eye,
  EyeOff,
  FileDown,
  Play,
  Plus,
  ShieldAlert,
  Wallet,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { usePaySplitAuth } from '../lib/authContext.tsx';
import { apiFetch } from '../lib/api.ts';
import { formatBpsAsPercent, formatDateOnly, formatDateTime, formatNgn } from '../lib/format.ts';
import { AppShell, LoadingRows, ModalFrame, SearchField, StatusText } from '../components/AppShell.tsx';
import {
  alertErrorCls,
  alertSuccessCls,
  alertWarningCls,
  btnNavySmCls,
  btnPrimarySmCls,
  btnSecondarySmCls,
  cardCls,
  cardClsSm,
  linkCls,
} from '../components/ui.ts';

interface DashboardWallet {
  id: string;
  name: string;
  category: string;
  description: string;
  accentColor: 'green' | 'coral' | 'purple' | 'blue';
  targetKobo: number;
  balanceKobo: number;
  status: string;
}

interface DashboardRule {
  id: string;
  name: string;
  destinationType: 'beneficiary' | 'savings';
  beneficiaryId: string | null;
  savingsWalletId: string | null;
  destinationLabel: string;
  ruleType: 'fixed' | 'percentage';
  fixedAmountKobo: number | null;
  percentageBps: number | null;
  priority: number;
  status?: 'active' | 'paused' | 'draft';
}

interface DashboardCycle {
  id: string;
  providerReference: string;
  senderName: string;
  grossAmountKobo: number;
  allocatedAmountKobo: number;
  remainingAmountKobo: number;
  status: string;
  receivedAt: string;
}

interface DashboardTx {
  id: string;
  txType: string;
  destinationLabel: string;
  amountKobo: number;
  status: string;
  createdAt: string;
}

interface DashboardNotification {
  id: string;
  category: string;
  title: string;
  message: string;
  readAt: string | null;
  createdAt: string;
}

interface DashboardData {
  userFlags: {
    country: string;
    emailVerified: boolean;
  };
  balances: {
    totalIncomingSalaryKobo: number;
    periodSalaryReceivedKobo: number;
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
    expectedSplitDate: string;
    isExpectedDateAwaited: boolean;
  } | null;
  kyc: {
    status: string;
    kycRegion?: string;
    ngIdType?: string;
    rejectionReason?: string | null;
  };
  collectionAccount: {
    id: string;
    account_number: string;
    account_name: string;
    bank_name: string;
    status: string;
  } | null;
  wallets: DashboardWallet[];
  activeRules: DashboardRule[];
  recentCycles: DashboardCycle[];
  recentTransactions: DashboardTx[];
  recentNotifications: DashboardNotification[];
  unreadNotifications: number;
  eligibleManualSplit: {
    count: number;
    totalAmountKobo: number;
    nextCycleId: string | null;
  };
}

interface EligibleSplitResponse {
  eligibleCycles: Array<{
    id: string;
    providerReference: string;
    grossAmountKobo: number;
    status: string;
    receivedAt: string;
  }>;
  collectionBalanceKobo: number;
  nextCyclePreview: {
    grossSalaryKobo: number;
    totalAllocatedKobo: number;
    remainingBalanceKobo: number;
    items: Array<{
      ruleId: string;
      ruleName: string;
      destinationLabel: string;
      destinationType: 'beneficiary' | 'savings';
      amountKobo: number;
      priority: number;
    }>;
    skippedItems: Array<{
      ruleId: string;
      ruleName: string;
      destinationLabel: string;
      amountKobo: number;
      skipReason?: string;
    }>;
  } | null;
}

const ACCENT_DOT: Record<string, string> = {
  green: 'bg-emerald-500',
  coral: 'bg-rose-500',
  purple: 'bg-violet-500',
  blue: 'bg-sky-500',
};

function getGreeting(): string {
  const hour = new Date().getHours();
  if (hour < 12) return 'Good morning';
  if (hour < 17) return 'Good afternoon';
  return 'Good evening';
}

function maskNuban(num?: string | null): string {
  if (!num) return 'Provisioning...';
  if (num.length <= 4) return num;
  return `*****${num.slice(-4)}`;
}

export function DashboardPage() {
  const { user, getAccessToken } = usePaySplitAuth();
  const queryClient = useQueryClient();

  const [showBalance, setShowBalance] = useState(true);
  const [notifIndex, setNotifIndex] = useState(0);
  const [txScope, setTxScope] = useState<'all' | 'wallet' | 'beneficiary'>('all');
  const [txSearch, setTxSearch] = useState('');
  const [runModalOpen, setRunModalOpen] = useState(false);
  const [runFeedback, setRunFeedback] = useState<string | null>(null);
  const [runError, setRunError] = useState<string | null>(null);

  const dashQuery = useQuery({
    queryKey: ['dashboard'],
    queryFn: async () => {
      const token = await getAccessToken();
      return apiFetch<DashboardData>('/api/v1/dashboard', { token });
    },
  });

  const eligibleQuery = useQuery({
    queryKey: ['eligible-splits'],
    enabled: runModalOpen,
    queryFn: async () => {
      const token = await getAccessToken();
      return apiFetch<EligibleSplitResponse>('/api/v1/allocations/eligible', { token });
    },
  });

  const runMutation = useMutation({
    mutationFn: async (salaryCycleId?: string | null) => {
      const token = await getAccessToken();
      return apiFetch<{ status: string; executedCount: number; skippedCount: number }>('/api/v1/allocations/run-now', {
        method: 'POST',
        token,
        body: salaryCycleId ? { salaryCycleId } : {},
      });
    },
    onSuccess: (res) => {
      setRunError(null);
      setRunFeedback(
        `Split run ${res.status.replaceAll('_', ' ')}: ${res.executedCount} rules executed${
          res.skippedCount > 0 ? `, ${res.skippedCount} skipped due to insufficient funds` : ''
        }.`,
      );
      void queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      void queryClient.invalidateQueries({ queryKey: ['eligible-splits'] });
    },
    onError: (err) => {
      setRunFeedback(null);
      setRunError(err instanceof Error ? err.message : 'Unable to execute split run.');
    },
  });

  const data = dashQuery.data;

  const filteredTransactions = useMemo(() => {
    const txs = data?.recentTransactions ?? [];
    return txs.filter((tx) => {
      if (txScope === 'wallet' && tx.txType !== 'savings_transfer' && tx.txType !== 'wallet_withdrawal') {
        return false;
      }
      if (txScope === 'beneficiary' && tx.txType !== 'beneficiary_transfer') {
        return false;
      }
      if (txSearch.trim()) {
        const q = txSearch.trim().toLowerCase();
        return (
          tx.destinationLabel.toLowerCase().includes(q) ||
          tx.txType.toLowerCase().includes(q) ||
          tx.status.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [data?.recentTransactions, txScope, txSearch]);

  const cashFlowChartData = useMemo(() => {
    const cycles = (data?.recentCycles ?? []).slice().reverse();
    if (cycles.length === 0) {
      return [];
    }
    return cycles.map((c) => ({
      name: formatDateOnly(c.receivedAt),
      allocated: Math.round(c.allocatedAmountKobo / 100),
      retained: Math.round(c.remainingAmountKobo / 100),
    }));
  }, [data?.recentCycles]);

  const partitionStats = useMemo(() => {
    const rules = data?.activeRules ?? [];
    const baseSalary =
      data?.salaryProfile?.expectedSalaryKobo ||
      data?.recentCycles?.[0]?.grossAmountKobo ||
      0;

    let walletKobo = 0;
    let beneficiaryKobo = 0;

    for (const r of rules) {
      const est =
        r.ruleType === 'fixed'
          ? r.fixedAmountKobo ?? 0
          : baseSalary > 0
            ? Math.floor((baseSalary * (r.percentageBps ?? 0)) / 10000)
            : 0;
      if (r.destinationType === 'savings') walletKobo += est;
      else beneficiaryKobo += est;
    }

    const totalRuleKobo = walletKobo + beneficiaryKobo;
    const remainderKobo = Math.max(0, baseSalary - totalRuleKobo);
    const allocatedPct =
      baseSalary > 0 ? Math.min(100, Math.round((totalRuleKobo / baseSalary) * 100)) : 0;

    const slices =
      totalRuleKobo > 0 || remainderKobo > 0
        ? [
            { name: 'Wallets', value: Math.max(0, Math.round(walletKobo / 100)), color: '#2273cc' },
            { name: 'Beneficiaries', value: Math.max(0, Math.round(beneficiaryKobo / 100)), color: '#2e9e5b' },
            { name: 'Remainder', value: Math.max(0, Math.round(remainderKobo / 100)), color: '#93aec4' },
          ].filter((s) => s.value > 0)
        : [{ name: 'Unconfigured', value: 1, color: '#93aec4' }];

    return { walletKobo, beneficiaryKobo, remainderKobo, allocatedPct, baseSalary, slices };
  }, [data?.activeRules, data?.recentCycles, data?.salaryProfile?.expectedSalaryKobo]);

  if (dashQuery.isLoading) {
    return (
      <AppShell title="Dashboard" hideHeaderBar>
        <div className="py-6">
          <LoadingRows count={6} />
        </div>
      </AppShell>
    );
  }

  if (dashQuery.isError || !data) {
    return (
      <AppShell title="Dashboard" hideHeaderBar>
        <div className={alertErrorCls}>
          Unable to load dashboard telemetry. Please refresh or check your connection.
        </div>
      </AppShell>
    );
  }

  const notifications = data.recentNotifications ?? [];
  const activeNotif = notifications[notifIndex % Math.max(1, notifications.length)] ?? null;
  const firstName = user?.firstName?.trim() || 'there';
  const kycApproved = data.kyc.status === 'verified';
  const emailVerified = data.userFlags.emailVerified;
  const todayLabel = new Intl.DateTimeFormat('en-NG', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(new Date());

  const walletsWithTargets = data.wallets.filter((w) => w.targetKobo > 0).length;

  return (
    <AppShell title="Dashboard" hideHeaderBar>
      <div className="space-y-6">
        {/* Hero Obsidian Card matching docs/design/23.00.38.png */}
        <section className="rounded-[14px] bg-hero text-white px-5 py-6 sm:px-7 sm:py-7 border border-line/20">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-5">
            <div className="space-y-3 max-w-xl">
              <div>
                <p className="text-xs font-medium text-brand-300 uppercase tracking-wider">{todayLabel}</p>
                <h1 className="mt-1 text-2xl sm:text-3xl font-bold tracking-tight text-white">
                  {getGreeting()}, {firstName}!
                </h1>
              </div>

              {activeNotif ? (
                <div className="rounded-xl bg-white/10 border border-white/15 px-4 py-3 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 text-[11px] font-semibold text-brand-300">
                      <span className="uppercase">{activeNotif.category.replaceAll('_', ' ')}</span>
                      {!activeNotif.readAt && <span className="h-1.5 w-1.5 rounded-full bg-brand-300" />}
                    </div>
                    <p className="text-xs font-semibold text-white truncate">{activeNotif.title}</p>
                    <p className="text-xs text-white/75 truncate">{activeNotif.message}</p>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {notifications.length > 1 && (
                      <button
                        type="button"
                        onClick={() =>
                          setNotifIndex((prev) => (prev - 1 + notifications.length) % notifications.length)
                        }
                        className="p-1 rounded-md hover:bg-white/10 text-white/80"
                        aria-label="Previous notification"
                      >
                        <ChevronLeft className="w-3.5 h-3.5" />
                      </button>
                    )}
                    {notifications.length > 1 && (
                      <button
                        type="button"
                        onClick={() => setNotifIndex((prev) => (prev + 1) % notifications.length)}
                        className="p-1 rounded-md hover:bg-white/10 text-white/80"
                        aria-label="Next notification"
                      >
                        <ChevronRight className="w-3.5 h-3.5" />
                      </button>
                    )}
                    <Link
                      to="/notifications"
                      className="text-xs font-semibold text-brand-300 hover:underline whitespace-nowrap pl-1"
                    >
                      View &gt;
                    </Link>
                  </div>
                </div>
              ) : (
                <p className="text-sm text-white/75">
                  Configure your salary collection account, wallets, beneficiaries, and automated split rules.
                </p>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2.5 shrink-0">
              <Link
                to="/statements"
                className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-white/25 bg-white/10 px-3.5 py-2 text-xs font-semibold text-white hover:bg-white/20 transition-colors whitespace-nowrap"
              >
                <FileDown className="w-3.5 h-3.5" />
                Export
              </Link>
              <Link
                to="/savings?create=1"
                className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-white/25 bg-white/10 px-3.5 py-2 text-xs font-semibold text-white hover:bg-white/20 transition-colors whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5" />
                Create Wallet
              </Link>
              <button
                type="button"
                onClick={() => {
                  setRunFeedback(null);
                  setRunError(null);
                  setRunModalOpen(true);
                }}
                className={btnPrimarySmCls}
              >
                <Play className="w-3.5 h-3.5" />
                Run Now
                {data.eligibleManualSplit.count > 0 && (
                  <span className="ml-0.5 rounded-full bg-white/20 px-1.5 py-0.5 text-[10px] tabular-nums">
                    {data.eligibleManualSplit.count}
                  </span>
                )}
              </button>
            </div>
          </div>
        </section>

        {/* Compliance & Onboarding Action Banners */}
        {(!emailVerified || !kycApproved) && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {!emailVerified && (
              <div className="rounded-xl border border-warning-line bg-warning-soft px-4 py-3 flex items-center justify-between gap-3">
                <div className="flex items-start gap-2.5 text-xs text-warning-text">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <div>
                    <span className="font-semibold">Email verification pending.</span> Verify your 6-digit OTP to
                    complete account setup.
                  </div>
                </div>
                <Link to="/onboarding" className="text-xs font-semibold text-brand-text whitespace-nowrap hover:underline">
                  Verify Now →
                </Link>
              </div>
            )}
            {!kycApproved && (
              <div className="rounded-xl border border-warning-line bg-warning-soft px-4 py-3 flex items-center justify-between gap-3">
                <div className="flex items-start gap-2.5 text-xs text-warning-text">
                  <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
                  <div>
                    <span className="font-semibold">KYC Verification:</span>{' '}
                    <span className="capitalize">{data.kyc.status.replaceAll('_', ' ')}</span>. Disbursements and
                    wallet withdrawals remain gated until approved.
                  </div>
                </div>
                <Link to="/kyc" className="text-xs font-semibold text-brand-text whitespace-nowrap hover:underline">
                  Complete KYC →
                </Link>
              </div>
            )}
          </div>
        )}

        {/* 4 KPI Cards */}
        <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 -mt-1">
          <div className={cardClsSm}>
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-ink-3">Salary Account Balance</span>
              <button
                type="button"
                onClick={() => setShowBalance((v) => !v)}
                className="p-1 text-ink-3 hover:text-ink rounded"
                aria-label={showBalance ? 'Hide salary account balance' : 'Show salary account balance'}
              >
                {showBalance ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
              </button>
            </div>
            <div className="mt-2 text-2xl font-bold text-ink tabular-nums">
              {showBalance ? formatNgn(data.balances.collectionAccountBalanceKobo) : '₦ •••••••'}
            </div>
            <div className="mt-2 text-xs text-ink-3 truncate">
              {data.collectionAccount
                ? `${maskNuban(data.collectionAccount.account_number)} • ${data.collectionAccount.bank_name} • TEST`
                : 'Salary collection account pending KYC'}
            </div>
            <div className="mt-2">
              <Link to="/settings/salary" className="text-xs font-semibold text-brand-text hover:underline">
                View Account Details →
              </Link>
            </div>
          </div>

          <div className={cardClsSm}>
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-ink-3">Split Allocation</span>
              <StatusText status={data.activeRules.length > 0 ? 'active' : 'draft'} />
            </div>
            <div className="mt-2 text-2xl font-bold text-ink tabular-nums">
              {partitionStats.allocatedPct}% <span className="text-sm font-normal text-ink-3">of salary</span>
            </div>
            <div className="mt-2 text-xs text-ink-3">
              {data.activeRules.length} active split {data.activeRules.length === 1 ? 'rule' : 'rules'} configured
            </div>
            <div className="mt-2">
              <Link to="/rules" className="text-xs font-semibold text-brand-text hover:underline">
                Manage Split Rules →
              </Link>
            </div>
          </div>

          <div className={cardClsSm}>
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-ink-3">Total in Wallets</span>
              <Wallet className="w-4 h-4 text-brand-text" />
            </div>
            <div className="mt-2 text-2xl font-bold text-ink tabular-nums">
              {showBalance ? formatNgn(data.balances.savingsBalanceKobo) : '₦ •••••••'}
            </div>
            <div className="mt-2 text-xs text-ink-3">
              {data.wallets.length} active {data.wallets.length === 1 ? 'wallet' : 'wallets'} • {walletsWithTargets} with
              targets
            </div>
            <div className="mt-2">
              <Link to="/savings" className="text-xs font-semibold text-brand-text hover:underline">
                Explore Wallets →
              </Link>
            </div>
          </div>

          <div className={cardClsSm}>
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-ink-3">Expected Next Split Run</span>
              {data.salaryProfile?.isExpectedDateAwaited && (
                <span className="text-[11px] font-semibold text-warning-text">Awaiting deposit</span>
              )}
            </div>
            <div className="mt-2 text-xl font-bold text-ink">
              {data.salaryProfile?.nextExpectedDate ? formatDateOnly(data.salaryProfile.nextExpectedDate) : 'Not Set'}
            </div>
            <div className="mt-2 text-xs text-ink-3 truncate">
              {data.salaryProfile?.employerName
                ? `${data.salaryProfile.employerName} • Payday ${data.salaryProfile.payDayOfMonth}`
                : 'Set expected payday in Salary Settings'}
            </div>
            <div className="mt-2">
              <Link to="/settings/salary" className="text-xs font-semibold text-brand-text hover:underline">
                Update Salary Schedule →
              </Link>
            </div>
          </div>
        </section>

        {/* Middle Row: Cash Flow BarChart (8 cols) + Salary Partition Donut (4 cols) */}
        <section className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className={`${cardCls} lg:col-span-8`}>
            <div className="flex items-center justify-between gap-3 mb-4">
              <div>
                <h2 className="text-base font-bold text-ink">Salary Allocation &amp; Split Cash Flow</h2>
                <p className="text-xs text-ink-3">
                  Allocated disbursements vs retained remainder across recent verified pay-ins
                </p>
              </div>
              <Link to="/cycles" className="text-xs font-semibold text-brand-text hover:underline whitespace-nowrap">
                View Cycles &gt;
              </Link>
            </div>

            {cashFlowChartData.length === 0 ? (
              <div className="h-60 rounded-xl border border-dashed border-line flex flex-col items-center justify-center text-center p-6">
                <p className="text-sm font-medium text-ink-2">No salary pay-ins settled yet</p>
                <p className="mt-1 text-xs text-ink-3 max-w-md">
                  Once your employer deposits salary into your dedicated PaySplit account, each cycle&apos;s allocated
                  vs retained cash flow will appear here.
                </p>
              </div>
            ) : (
              <div className="h-64 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={cashFlowChartData} margin={{ top: 10, right: 12, left: 0, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="var(--color-line)" vertical={false} />
                    <XAxis dataKey="name" tick={{ fill: 'var(--color-ink-3)', fontSize: 11 }} axisLine={false} />
                    <YAxis
                      tick={{ fill: 'var(--color-ink-3)', fontSize: 11 }}
                      axisLine={false}
                      tickFormatter={(v: number) => `₦${(v / 1000).toFixed(0)}k`}
                    />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: 'var(--color-surface)',
                        borderColor: 'var(--color-line)',
                        borderRadius: '10px',
                        color: 'var(--color-ink)',
                        fontSize: '12px',
                      }}
                      formatter={(val, name) => [
                        formatNgn(Number(val ?? 0) * 100),
                        String(name) === 'allocated' ? 'Allocated' : 'Retained in Collection',
                      ]}
                    />
                    <Bar dataKey="allocated" name="allocated" fill="#2273cc" radius={[6, 6, 0, 0]} maxBarSize={36} />
                    <Bar dataKey="retained" name="retained" fill="#2e9e5b" radius={[6, 6, 0, 0]} maxBarSize={36} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            )}
          </div>

          <div className={`${cardCls} lg:col-span-4 flex flex-col justify-between`}>
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-base font-bold text-ink">Salary Partition</h2>
              <Link to="/rules" className="text-xs font-semibold text-brand-text hover:underline whitespace-nowrap">
                See rules &gt;
              </Link>
            </div>

            <div className="relative h-52 my-2 flex items-center justify-center">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie
                    data={partitionStats.slices}
                    dataKey="value"
                    nameKey="name"
                    innerRadius={58}
                    outerRadius={80}
                    paddingAngle={2}
                    stroke="none"
                  >
                    {partitionStats.slices.map((s) => (
                      <Cell key={s.name} fill={s.color} />
                    ))}
                  </Pie>
                  <Tooltip
                    contentStyle={{
                      backgroundColor: 'var(--color-surface)',
                      borderColor: 'var(--color-line)',
                      borderRadius: '10px',
                      color: 'var(--color-ink)',
                      fontSize: '12px',
                    }}
                    formatter={(value) => formatNgn(Number(value ?? 0) * 100)}
                  />
                </PieChart>
              </ResponsiveContainer>
              <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none">
                <span className="text-[11px] text-ink-3">Salary Remaining</span>
                <span className="text-sm font-bold text-ink tabular-nums">
                  {partitionStats.baseSalary > 0 ? formatNgn(partitionStats.remainderKobo) : '₦0.00'}
                </span>
              </div>
            </div>

            <div className="space-y-2 border-t border-line pt-3 text-xs">
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-2 text-ink-2">
                  <span className="h-2.5 w-2.5 rounded-full bg-[#2273cc]" />
                  Wallets
                </span>
                <span className="font-semibold text-ink tabular-nums">{formatNgn(partitionStats.walletKobo)}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-2 text-ink-2">
                  <span className="h-2.5 w-2.5 rounded-full bg-[#2e9e5b]" />
                  Beneficiaries
                </span>
                <span className="font-semibold text-ink tabular-nums">
                  {formatNgn(partitionStats.beneficiaryKobo)}
                </span>
              </div>
            </div>
          </div>
        </section>

        {/* Bottom Row: Recent Activity & Splits (8 cols) + Wallets Quick List (4 cols) */}
        <section className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className={`${cardCls} lg:col-span-8`}>
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
              <div>
                <h2 className="text-base font-bold text-ink">Recent Activity &amp; Splits</h2>
                <p className="text-xs text-ink-3">Latest disbursements, wallet allocations, and movements</p>
              </div>
              <Link
                to="/transactions"
                className="text-xs font-semibold text-brand-text hover:underline whitespace-nowrap"
              >
                View Full Ledger &gt;
              </Link>
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
              <div className="inline-flex rounded-lg border border-line bg-subtle p-1 self-start">
                {(
                  [
                    ['all', 'All Transactions'],
                    ['wallet', 'Wallets'],
                    ['beneficiary', 'Beneficiaries'],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setTxScope(key)}
                    className={`px-3 py-1.5 rounded-md text-xs font-semibold whitespace-nowrap transition-colors ${
                      txScope === key ? 'bg-surface text-ink shadow-xs' : 'text-ink-3 hover:text-ink'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <SearchField
                value={txSearch}
                onChange={setTxSearch}
                placeholder="Search activity..."
                className="w-full sm:w-56"
              />
            </div>

            {filteredTransactions.length === 0 ? (
              <div className="py-10 text-center text-sm text-ink-3 border border-dashed border-line rounded-xl">
                No transactions match this filter yet.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-line text-left text-xs text-ink-3">
                      <th className="py-2.5 pr-3 font-medium">Destination</th>
                      <th className="py-2.5 pr-3 font-medium">Type</th>
                      <th className="py-2.5 pr-3 font-medium">Date</th>
                      <th className="py-2.5 pr-3 font-medium">Amount</th>
                      <th className="py-2.5 pr-3 font-medium">Status</th>
                      <th className="py-2.5 text-right font-medium">Detail</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {filteredTransactions.map((tx) => (
                      <tr key={tx.id} className="hover:bg-hover/40">
                        <td className="py-3 pr-3 font-medium text-ink">{tx.destinationLabel}</td>
                        <td className="py-3 pr-3 text-xs text-ink-2 capitalize">
                          {tx.txType.replaceAll('_', ' ')}
                        </td>
                        <td className="py-3 pr-3 text-xs text-ink-3 whitespace-nowrap">
                          {formatDateTime(tx.createdAt)}
                        </td>
                        <td className="py-3 pr-3 font-semibold text-ink tabular-nums whitespace-nowrap">
                          {formatNgn(tx.amountKobo)}
                        </td>
                        <td className="py-3 pr-3">
                          <StatusText status={tx.status} />
                        </td>
                        <td className="py-3 text-right">
                          <Link
                            to={`/transactions/${tx.id}`}
                            className="inline-flex items-center gap-1 text-xs font-semibold text-brand-text hover:underline whitespace-nowrap"
                          >
                            View
                            <ArrowUpRight className="w-3.5 h-3.5" />
                          </Link>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className={`${cardCls} lg:col-span-4`}>
            <div className="flex items-center justify-between gap-2 mb-4">
              <h2 className="text-base font-bold text-ink">Wallets</h2>
              <Link to="/savings" className="text-xs font-semibold text-brand-text hover:underline whitespace-nowrap">
                View all &gt;
              </Link>
            </div>

            {data.wallets.length === 0 ? (
              <div className="py-8 text-center text-xs text-ink-3 border border-dashed border-line rounded-xl">
                No wallets created yet.
              </div>
            ) : (
              <div className="space-y-3">
                {data.wallets.slice(0, 5).map((w) => (
                  <Link
                    key={w.id}
                    to={`/savings/${w.id}`}
                    className="block rounded-xl border border-line bg-subtle/40 hover:bg-hover/70 p-3.5 transition-colors"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex items-center gap-2 min-w-0">
                        <span
                          className={`h-2.5 w-2.5 rounded-full shrink-0 ${
                            ACCENT_DOT[w.accentColor] ?? ACCENT_DOT.green
                          }`}
                        />
                        <span className="text-sm font-semibold text-ink truncate">{w.name}</span>
                      </span>
                      <span className="text-sm font-bold text-ink tabular-nums whitespace-nowrap">
                        {formatNgn(w.balanceKobo)}
                      </span>
                    </div>
                    <div className="mt-1.5 flex items-center justify-between text-[11px] text-ink-3">
                      <span>{w.category}</span>
                      {w.targetKobo > 0 ? (
                        <span className="tabular-nums">
                          {Math.min(100, Math.round((w.balanceKobo / w.targetKobo) * 100))}% of target
                        </span>
                      ) : (
                        <span className="capitalize">{w.status}</span>
                      )}
                    </div>
                  </Link>
                ))}
              </div>
            )}
          </div>
        </section>
      </div>

      {/* Pre-Execution Manual Run Now Modal */}
      {runModalOpen && (
        <ModalFrame
          title="Execute Salary Split"
          subtitle="Run active allocation rules against an incoming salary deposit"
          onClose={() => setRunModalOpen(false)}
          maxWidth="max-w-xl"
        >
          {runFeedback && <div className={`${alertSuccessCls} mb-4`}>{runFeedback}</div>}
          {runError && <div className={`${alertErrorCls} mb-4`}>{runError}</div>}

          {!kycApproved ? (
            <div className="space-y-4">
              <div className={alertWarningCls}>
                Backend compliance enforcement blocks split disbursement until your KYC identity verification is
                approved.
              </div>
              <div className="flex justify-end gap-2">
                <button type="button" onClick={() => setRunModalOpen(false)} className={btnSecondarySmCls}>
                  Close
                </button>
                <Link to="/kyc" className={btnPrimarySmCls}>
                  Complete KYC Verification
                </Link>
              </div>
            </div>
          ) : eligibleQuery.isLoading ? (
            <LoadingRows count={3} />
          ) : !eligibleQuery.data || eligibleQuery.data.eligibleCycles.length === 0 ? (
            <div className="space-y-4">
              <div className="rounded-xl border border-line bg-subtle p-4 text-sm text-ink-2">
                No eligible unsplit or pending salary deposit is available right now. Collection balance:{' '}
                <strong className="text-ink tabular-nums">
                  {formatNgn(eligibleQuery.data?.collectionBalanceKobo ?? data.balances.collectionAccountBalanceKobo)}
                </strong>
                .
              </div>
              <div className="flex justify-end gap-2">
                <button type="button" onClick={() => setRunModalOpen(false)} className={btnSecondarySmCls}>
                  Close
                </button>
                <Link to="/settings/salary" className={linkCls + ' self-center text-xs'}>
                  Check Salary Account
                </Link>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              {(() => {
                const cycle = eligibleQuery.data.eligibleCycles[0];
                const preview = eligibleQuery.data.nextCyclePreview;
                return (
                  <>
                    <div className="rounded-xl border border-line bg-subtle/60 p-4 flex items-center justify-between">
                      <div>
                        <div className="text-xs text-ink-3">Eligible Pay-In ({cycle.providerReference})</div>
                        <div className="text-lg font-bold text-ink tabular-nums">
                          {formatNgn(cycle.grossAmountKobo)}
                        </div>
                      </div>
                      <StatusText status={cycle.status} />
                    </div>

                    {preview && (
                      <div className="space-y-2.5">
                        <div className="text-xs font-semibold text-ink-2">Planned Rule Execution</div>
                        {preview.items.length === 0 ? (
                          <div className="text-xs text-ink-3">No active rules matched this cycle balance.</div>
                        ) : (
                          <div className="divide-y divide-line rounded-xl border border-line">
                            {preview.items.map((item) => (
                              <div key={item.ruleId} className="px-3.5 py-2.5 flex items-center justify-between text-xs">
                                <div>
                                  <div className="font-semibold text-ink">
                                    P{item.priority} • {item.ruleName}
                                  </div>
                                  <div className="text-ink-3">{item.destinationLabel}</div>
                                </div>
                                <span className="font-bold text-ink tabular-nums">{formatNgn(item.amountKobo)}</span>
                              </div>
                            ))}
                          </div>
                        )}

                        {preview.skippedItems.length > 0 && (
                          <div className={alertWarningCls}>
                            {preview.skippedItems.length} rule(s) will be skipped due to insufficient funds (e.g.{' '}
                            {preview.skippedItems[0].ruleName}: {preview.skippedItems[0].skipReason}).
                          </div>
                        )}

                        <div className="flex items-center justify-between text-xs pt-1">
                          <span className="text-ink-3">Remainder left in Salary Collection Account:</span>
                          <span className="font-bold text-ink tabular-nums">
                            {formatNgn(preview.remainingBalanceKobo)}
                          </span>
                        </div>
                      </div>
                    )}

                    <div className="flex justify-end gap-2 pt-2">
                      <button type="button" onClick={() => setRunModalOpen(false)} className={btnSecondarySmCls}>
                        Cancel
                      </button>
                      <button
                        type="button"
                        disabled={runMutation.isPending}
                        onClick={() => runMutation.mutate(cycle.id)}
                        className={btnNavySmCls}
                      >
                        <Play className="w-3.5 h-3.5" />
                        {runMutation.isPending ? 'Processing Split...' : 'Confirm & Run Split'}
                      </button>
                    </div>
                  </>
                );
              })()}
            </div>
          )}
        </ModalFrame>
      )}
    </AppShell>
  );
}
