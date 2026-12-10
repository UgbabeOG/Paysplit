import React, { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ArrowRightLeft, Edit3, PauseCircle, PlayCircle, Plus, Trash2 } from 'lucide-react';
import { usePaySplitAuth } from '../lib/authContext.tsx';
import { ApiError, apiFetch } from '../lib/api.ts';
import { formatBpsAsPercent, formatDateTime, formatNgn, koboToNairaInput, nairaStringToKobo } from '../lib/format.ts';
import { AppShell, LoadingRows, ModalFrame, SearchField, StatusText } from '../components/AppShell.tsx';
import {
  alertErrorCls,
  alertSuccessCls,
  alertWarningCls,
  btnDangerCls,
  btnNavySmCls,
  btnPrimarySmCls,
  btnSecondarySmCls,
  cardCls,
  cardClsSm,
  fieldCls,
  labelXsCls,
} from '../components/ui.ts';

const WALLET_CATEGORIES = [
  'Savings',
  'Emergency',
  'Rent',
  'Bills',
  'Education',
  'Travel',
  'Investment',
  'Other',
] as const;

type WalletAccent = 'green' | 'coral' | 'purple' | 'blue';

interface WalletRecord {
  id: string;
  name: string;
  category: string;
  description: string;
  accentColor: WalletAccent;
  targetKobo: number;
  balanceKobo: number;
  status: string;
  linkedRulesCount?: number;
  createdAt: string;
}

interface WalletListResponse {
  wallets: WalletRecord[];
  totalSavingsKobo: number;
  collectionBalanceKobo: number;
}

interface WalletTx {
  id: string;
  txType: string;
  destinationLabel: string;
  amountKobo: number;
  status: string;
  providerReference: string;
  createdAt: string;
}

interface WalletDetailResponse {
  wallet: WalletRecord;
  stats: {
    availableBalanceKobo: number;
    totalAllocatedKobo: number;
    totalMovedBackKobo: number;
    pendingKobo: number;
  };
  destinationCollectionAccount: {
    accountNumber: string;
    bankName: string;
    accountName: string;
  } | null;
  linkedRule: {
    id: string;
    name: string;
    ruleType: 'fixed' | 'percentage';
    fixedAmountKobo: number | null;
    percentageBps: number | null;
    priority: number;
    status: string;
  } | null;
  transactions: WalletTx[];
}

interface WithdrawPreviewResponse {
  sourceWallet: { id: string; name: string; availableBalanceKobo: number };
  destinationAccount: string;
  amountKobo: number;
  feeKobo: number;
  netAmountKobo: number;
  remainingWalletBalanceKobo: number;
}

const ACCENT_CARD: Record<WalletAccent, { card: string; dot: string; label: string }> = {
  green: {
    card: 'border-emerald-500/25 bg-emerald-500/[0.06] dark:bg-emerald-500/[0.10]',
    dot: 'bg-emerald-500',
    label: 'Emerald',
  },
  coral: {
    card: 'border-rose-500/25 bg-rose-500/[0.06] dark:bg-rose-500/[0.10]',
    dot: 'bg-rose-500',
    label: 'Coral',
  },
  purple: {
    card: 'border-violet-500/25 bg-violet-500/[0.06] dark:bg-violet-500/[0.10]',
    dot: 'bg-violet-500',
    label: 'Violet',
  },
  blue: {
    card: 'border-sky-500/25 bg-sky-500/[0.06] dark:bg-sky-500/[0.10]',
    dot: 'bg-sky-500',
    label: 'Ocean Blue',
  },
};

function DestinationTabs({ active }: { active: 'wallets' | 'beneficiaries' }) {
  return (
    <div className="inline-flex rounded-xl border border-line bg-surface p-1">
      <Link
        to="/savings"
        className={`px-4 py-2 rounded-lg text-xs font-semibold transition-colors ${
          active === 'wallets' ? 'bg-brand-solid text-on-brand' : 'text-ink-2 hover:text-ink'
        }`}
      >
        Wallets
      </Link>
      <Link
        to="/beneficiaries"
        className={`px-4 py-2 rounded-lg text-xs font-semibold transition-colors ${
          active === 'beneficiaries' ? 'bg-brand-solid text-on-brand' : 'text-ink-2 hover:text-ink'
        }`}
      >
        Beneficiary
      </Link>
    </div>
  );
}

export function SavingsPage() {
  const { getAccessToken } = usePaySplitAuth();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  const [createOpen, setCreateOpen] = useState(searchParams.get('create') === '1');
  const [name, setName] = useState('');
  const [category, setCategory] = useState<(typeof WALLET_CATEGORIES)[number]>('Savings');
  const [description, setDescription] = useState('');
  const [accentColor, setAccentColor] = useState<WalletAccent>('green');
  const [noTarget, setNoTarget] = useState(false);
  const [targetNaira, setTargetNaira] = useState('500000');
  const [formError, setFormError] = useState<string | null>(null);
  const [activityTab, setActivityTab] = useState<'all' | 'in' | 'out'>('all');
  const [activitySearch, setActivitySearch] = useState('');

  useEffect(() => {
    if (searchParams.get('create') === '1') {
      setCreateOpen(true);
    }
  }, [searchParams]);

  const closeModal = () => {
    setCreateOpen(false);
    setFormError(null);
    if (searchParams.has('create')) {
      searchParams.delete('create');
      setSearchParams(searchParams, { replace: true });
    }
  };

  const walletsQuery = useQuery({
    queryKey: ['wallets'],
    queryFn: async () => {
      const token = await getAccessToken();
      return apiFetch<WalletListResponse>('/api/v1/wallets', { token });
    },
  });

  const activityQuery = useQuery({
    queryKey: ['wallet-activity'],
    queryFn: async () => {
      const token = await getAccessToken();
      return apiFetch<{ transactions: WalletTx[] }>('/api/v1/transactions?scope=wallet&limit=50', { token });
    },
  });

  const createMutation = useMutation({
    mutationFn: async (andRule: boolean) => {
      const token = await getAccessToken();
      const targetKobo = noTarget ? 0 : nairaStringToKobo(targetNaira);
      if (targetKobo === null || (!noTarget && targetKobo <= 0)) {
        throw new Error('Enter a valid positive target amount or check "No Targeted Amount".');
      }
      const res = await apiFetch<{ wallet: WalletRecord }>('/api/v1/wallets', {
        method: 'POST',
        token,
        body: {
          name: name.trim(),
          category,
          description: description.trim(),
          accentColor,
          targetKobo,
        },
      });
      return { wallet: res.wallet, andRule };
    },
    onSuccess: ({ wallet, andRule }) => {
      void queryClient.invalidateQueries({ queryKey: ['wallets'] });
      void queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      setName('');
      setDescription('');
      closeModal();
      if (andRule) {
        navigate(`/rules?walletId=${wallet.id}`);
      }
    },
    onError: (err) => {
      setFormError(err instanceof Error ? err.message : 'Unable to create wallet.');
    },
  });

  const filteredActivity = useMemo(() => {
    const txs = activityQuery.data?.transactions ?? [];
    return txs.filter((tx) => {
      if (activityTab === 'in' && tx.txType !== 'savings_transfer') return false;
      if (activityTab === 'out' && tx.txType !== 'wallet_withdrawal') return false;
      if (activitySearch.trim()) {
        const q = activitySearch.trim().toLowerCase();
        return tx.destinationLabel.toLowerCase().includes(q) || tx.providerReference.toLowerCase().includes(q);
      }
      return true;
    });
  }, [activityQuery.data?.transactions, activityTab, activitySearch]);

  const data = walletsQuery.data;

  return (
    <AppShell
      title="Destinations"
      breadcrumb="Manage internal savings & goal wallets alongside external payout recipients"
      action={
        <div className="flex items-center gap-3 flex-wrap">
          <DestinationTabs active="wallets" />
          <button type="button" onClick={() => setCreateOpen(true)} className={btnPrimarySmCls}>
            <Plus className="w-4 h-4" />
            Create Wallet
          </button>
        </div>
      }
    >
      <div className="space-y-6">
        {walletsQuery.isLoading ? (
          <LoadingRows count={4} />
        ) : (
          <>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div className={cardClsSm}>
                <div className="text-xs text-ink-3">Total Wallet Balance</div>
                <div className="mt-1 text-2xl font-bold text-ink tabular-nums">
                  {formatNgn(data?.totalSavingsKobo ?? 0)}
                </div>
              </div>
              <div className={cardClsSm}>
                <div className="text-xs text-ink-3">Active Wallets</div>
                <div className="mt-1 text-2xl font-bold text-ink tabular-nums">
                  {(data?.wallets ?? []).filter((w) => w.status === 'active').length}
                </div>
              </div>
              <div className={cardClsSm}>
                <div className="text-xs text-ink-3">Salary Collection Account</div>
                <div className="mt-1 text-2xl font-bold text-ink tabular-nums">
                  {formatNgn(data?.collectionBalanceKobo ?? 0)}
                </div>
              </div>
            </div>

            {!data || data.wallets.length === 0 ? (
              <div className={`${cardCls} text-center py-12`}>
                <p className="text-sm font-semibold text-ink">No wallets yet</p>
                <p className="mt-1 text-xs text-ink-3">
                  Create a Savings, Emergency, Rent, or Bills wallet to automatically route part of your salary.
                </p>
                <button type="button" onClick={() => setCreateOpen(true)} className={`${btnPrimarySmCls} mt-4`}>
                  + Create Your First Wallet
                </button>
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                {data.wallets.map((w) => {
                  const accent = ACCENT_CARD[w.accentColor] ?? ACCENT_CARD.green;
                  const pct =
                    w.targetKobo > 0 ? Math.min(100, Math.round((w.balanceKobo / w.targetKobo) * 100)) : null;
                  return (
                    <div
                      key={w.id}
                      className={`rounded-2xl border p-5 flex flex-col justify-between gap-4 transition-shadow hover:shadow-sm ${accent.card}`}
                    >
                      <div>
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <span className={`h-2.5 w-2.5 rounded-full shrink-0 ${accent.dot}`} />
                            <h2 className="text-base font-bold text-ink truncate">{w.name}</h2>
                          </div>
                          <StatusText status={w.status} />
                        </div>
                        <div className="mt-1 text-xs font-medium text-ink-2">{w.category}</div>
                        {w.description && <p className="mt-1.5 text-xs text-ink-3 line-clamp-2">{w.description}</p>}

                        <div className="mt-4 text-2xl font-bold text-ink tabular-nums">{formatNgn(w.balanceKobo)}</div>

                        {w.targetKobo > 0 && pct !== null && (
                          <div className="mt-3 space-y-1.5">
                            <div className="flex items-center justify-between text-[11px] text-ink-2">
                              <span>Target (informational)</span>
                              <span className="tabular-nums font-semibold">
                                {pct}% of {formatNgn(w.targetKobo)}
                              </span>
                            </div>
                            <div className="h-2 rounded-full bg-surface/80 border border-line overflow-hidden">
                              <div className={`h-full rounded-full ${accent.dot}`} style={{ width: `${pct}%` }} />
                            </div>
                          </div>
                        )}
                      </div>

                      <div className="pt-3 border-t border-line/60 flex items-center justify-between gap-2 text-xs">
                        <Link to={`/savings/${w.id}`} className="font-semibold text-brand-text hover:underline">
                          Open Wallet →
                        </Link>
                        {(w.linkedRulesCount ?? 0) > 0 ? (
                          <Link to="/rules" className="text-ink-2 hover:text-ink">
                            Rule Linked
                          </Link>
                        ) : (
                          <Link to={`/rules?walletId=${w.id}`} className="text-ink-2 hover:text-ink font-medium">
                            + Add Rule
                          </Link>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* All Wallet Activity */}
            <div className={cardCls}>
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
                <div>
                  <h2 className="text-base font-bold text-ink">All Wallet Activity</h2>
                  <p className="text-xs text-ink-3">Ledger-verified salary allocations in and movements back to salary</p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <div className="inline-flex rounded-lg border border-line bg-subtle p-1">
                    {(
                      [
                        ['all', 'All'],
                        ['in', 'Money in'],
                        ['out', 'Money out'],
                      ] as const
                    ).map(([k, label]) => (
                      <button
                        key={k}
                        type="button"
                        onClick={() => setActivityTab(k)}
                        className={`px-3 py-1 rounded-md text-xs font-semibold ${
                          activityTab === k ? 'bg-surface text-ink shadow-xs' : 'text-ink-3 hover:text-ink'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  <SearchField
                    value={activitySearch}
                    onChange={setActivitySearch}
                    placeholder="Search wallet activity..."
                    className="w-48"
                  />
                </div>
              </div>

              {filteredActivity.length === 0 ? (
                <div className="py-8 text-center text-xs text-ink-3 border border-dashed border-line rounded-xl">
                  No wallet movements recorded yet.
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-line text-left text-xs text-ink-3">
                        <th className="py-2 pr-3 font-medium">Wallet / Description</th>
                        <th className="py-2 pr-3 font-medium">Direction</th>
                        <th className="py-2 pr-3 font-medium">Date</th>
                        <th className="py-2 pr-3 font-medium">Amount</th>
                        <th className="py-2 pr-3 font-medium">Status</th>
                        <th className="py-2 text-right font-medium">Record</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line">
                      {filteredActivity.map((tx) => (
                        <tr key={tx.id}>
                          <td className="py-2.5 pr-3 font-medium text-ink">{tx.destinationLabel}</td>
                          <td className="py-2.5 pr-3 text-xs text-ink-2">
                            {tx.txType === 'savings_transfer' ? 'Money in (Split)' : 'Money out (Moved to Salary)'}
                          </td>
                          <td className="py-2.5 pr-3 text-xs text-ink-3">{formatDateTime(tx.createdAt)}</td>
                          <td className="py-2.5 pr-3 font-semibold text-ink tabular-nums">
                            {formatNgn(tx.amountKobo)}
                          </td>
                          <td className="py-2.5 pr-3">
                            <StatusText status={tx.status} />
                          </td>
                          <td className="py-2.5 text-right">
                            <Link to={`/transactions/${tx.id}`} className="text-xs font-semibold text-brand-text hover:underline">
                              View
                            </Link>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </>
        )}
      </div>

      {/* Create New Wallet Modal matching docs/design/23.06.38.png */}
      {createOpen && (
        <ModalFrame
          title="Create New Wallet"
          subtitle="Organize your salary goals into dedicated internal PaySplit vaults"
          onClose={closeModal}
        >
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              createMutation.mutate(false);
            }}
          >
            {formError && <div className={alertErrorCls}>{formError}</div>}

            <div>
              <label htmlFor="w-name" className={labelXsCls}>
                Wallet Name
              </label>
              <input
                id="w-name"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Emergency Fund, House Rent"
                className={fieldCls}
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="w-cat" className={labelXsCls}>
                  Category
                </label>
                <select
                  id="w-cat"
                  value={category}
                  onChange={(e) => setCategory(e.target.value as (typeof WALLET_CATEGORIES)[number])}
                  className={fieldCls}
                >
                  {WALLET_CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="w-target" className={labelXsCls}>
                  Target Amount (NGN)
                </label>
                <input
                  id="w-target"
                  disabled={noTarget}
                  value={noTarget ? '' : targetNaira}
                  onChange={(e) => setTargetNaira(e.target.value)}
                  placeholder="500000"
                  className={fieldCls}
                />
              </div>
            </div>

            <label className="inline-flex items-center gap-2 text-xs font-medium text-ink-2 cursor-pointer">
              <input
                type="checkbox"
                checked={noTarget}
                onChange={(e) => setNoTarget(e.target.checked)}
                className="rounded border-line-strong text-brand focus:ring-brand"
              />
              No Targeted Amount (track balance without goal cap)
            </label>

            <div>
              <label htmlFor="w-desc" className={labelXsCls}>
                Description (Optional)
              </label>
              <input
                id="w-desc"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Optional note on what this wallet covers"
                className={fieldCls}
              />
            </div>

            <div>
              <span className={labelXsCls}>Card Color Accent</span>
              <div className="mt-2 grid grid-cols-4 gap-2">
                {(['green', 'coral', 'purple', 'blue'] as WalletAccent[]).map((color) => {
                  const cfg = ACCENT_CARD[color];
                  const selected = accentColor === color;
                  return (
                    <button
                      key={color}
                      type="button"
                      onClick={() => setAccentColor(color)}
                      className={`flex items-center justify-center gap-1.5 py-2 rounded-lg border text-xs font-medium transition-all ${
                        selected ? 'border-brand ring-2 ring-brand/40 bg-subtle' : 'border-line bg-surface hover:bg-hover'
                      }`}
                    >
                      <span className={`h-3 w-3 rounded-full ${cfg.dot}`} />
                      {cfg.label.split(' ')[0]}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="pt-2 grid grid-cols-2 gap-3">
              <button
                type="submit"
                disabled={createMutation.isPending}
                className={btnSecondarySmCls}
              >
                Save Wallet
              </button>
              <button
                type="button"
                disabled={createMutation.isPending}
                onClick={() => createMutation.mutate(true)}
                className={btnPrimarySmCls}
              >
                {createMutation.isPending ? 'Saving...' : 'Create Split Rule'}
              </button>
            </div>
          </form>
        </ModalFrame>
      )}
    </AppShell>
  );
}

export function WalletDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { getAccessToken } = usePaySplitAuth();
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  const [txTab, setTxTab] = useState<'all' | 'allocated' | 'moved'>('all');
  const [editOpen, setEditOpen] = useState(false);
  const [moveOpen, setMoveOpen] = useState(false);
  const [moveStep, setMoveStep] = useState<'amount' | 'review'>('amount');
  const [moveAmountNaira, setMoveAmountNaira] = useState('');
  const [movePreview, setMovePreview] = useState<WithdrawPreviewResponse | null>(null);
  const [moveError, setMoveError] = useState<string | null>(null);
  const [moveSuccess, setMoveSuccess] = useState<string | null>(null);

  const [deleteConfirmForce, setDeleteConfirmForce] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const [editName, setEditName] = useState('');
  const [editCategory, setEditCategory] = useState<string>('Savings');
  const [editDesc, setEditDesc] = useState('');
  const [editTargetNaira, setEditTargetNaira] = useState('0');
  const [editAccent, setEditAccent] = useState<WalletAccent>('green');
  const [editError, setEditError] = useState<string | null>(null);

  const detailQuery = useQuery({
    queryKey: ['wallet-detail', id],
    enabled: Boolean(id),
    queryFn: async () => {
      const token = await getAccessToken();
      return apiFetch<WalletDetailResponse>(`/api/v1/wallets/${id}`, { token });
    },
  });

  useEffect(() => {
    if (detailQuery.data?.wallet) {
      const w = detailQuery.data.wallet;
      setEditName(w.name);
      setEditCategory(w.category);
      setEditDesc(w.description);
      setEditTargetNaira(w.targetKobo > 0 ? koboToNairaInput(w.targetKobo) : '0');
      setEditAccent(w.accentColor || 'green');
    }
  }, [detailQuery.data?.wallet]);

  const updateMutation = useMutation({
    mutationFn: async (patch: Record<string, unknown>) => {
      const token = await getAccessToken();
      return apiFetch(`/api/v1/wallets/${id}`, { method: 'PUT', token, body: patch });
    },
    onSuccess: () => {
      setEditOpen(false);
      setEditError(null);
      void queryClient.invalidateQueries({ queryKey: ['wallet-detail', id] });
      void queryClient.invalidateQueries({ queryKey: ['wallets'] });
      void queryClient.invalidateQueries({ queryKey: ['dashboard'] });
    },
    onError: (err) => setEditError(err instanceof Error ? err.message : 'Unable to update wallet.'),
  });

  const deleteMutation = useMutation({
    mutationFn: async (force: boolean) => {
      const token = await getAccessToken();
      return apiFetch(`/api/v1/wallets/${id}${force ? '?force=true' : ''}`, {
        method: 'DELETE',
        token,
      });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['wallets'] });
      void queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      navigate('/savings');
    },
    onError: (err) => {
      if (err instanceof ApiError && err.code === 'DESTINATION_IN_USE') {
        setDeleteConfirmForce(true);
        setDeleteError(null);
      } else {
        setDeleteConfirmForce(false);
        setDeleteError(err instanceof Error ? err.message : 'Unable to delete wallet.');
      }
    },
  });

  const previewMoveMutation = useMutation({
    mutationFn: async () => {
      const kobo = nairaStringToKobo(moveAmountNaira);
      if (!kobo || kobo <= 0) throw new Error('Enter a valid amount in NGN to move.');
      const token = await getAccessToken();
      return apiFetch<WithdrawPreviewResponse>(`/api/v1/wallets/${id}/withdraw-preview?amountKobo=${kobo}`, {
        token,
      });
    },
    onSuccess: (res) => {
      setMoveError(null);
      setMovePreview(res);
      setMoveStep('review');
    },
    onError: (err) => setMoveError(err instanceof Error ? err.message : 'Unable to preview movement.'),
  });

  const confirmMoveMutation = useMutation({
    mutationFn: async () => {
      if (!movePreview) return;
      const token = await getAccessToken();
      return apiFetch(`/api/v1/wallets/${id}/withdraw`, {
        method: 'POST',
        token,
        body: { amountKobo: movePreview.amountKobo },
      });
    },
    onSuccess: () => {
      setMoveError(null);
      setMoveSuccess('Funds moved back to your salary collection account.');
      setMoveOpen(false);
      void queryClient.invalidateQueries({ queryKey: ['wallet-detail', id] });
      void queryClient.invalidateQueries({ queryKey: ['wallets'] });
      void queryClient.invalidateQueries({ queryKey: ['dashboard'] });
    },
    onError: (err) => setMoveError(err instanceof Error ? err.message : 'Withdrawal failed.'),
  });

  const data = detailQuery.data;
  const filteredTx = useMemo(() => {
    const txs = data?.transactions ?? [];
    if (txTab === 'allocated') return txs.filter((t) => t.txType === 'savings_transfer');
    if (txTab === 'moved') return txs.filter((t) => t.txType === 'wallet_withdrawal');
    return txs;
  }, [data?.transactions, txTab]);

  if (detailQuery.isLoading) {
    return (
      <AppShell title="Wallet Details" breadcrumb="Internal Wallet">
        <LoadingRows count={5} />
      </AppShell>
    );
  }

  if (!data) {
    return (
      <AppShell title="Wallet Not Found">
        <div className={alertErrorCls}>This wallet could not be loaded.</div>
      </AppShell>
    );
  }

  const { wallet, stats, linkedRule, destinationCollectionAccount } = data;
  const accent = ACCENT_CARD[wallet.accentColor] ?? ACCENT_CARD.green;
  const targetPct =
    wallet.targetKobo > 0 ? Math.min(100, Math.round((stats.availableBalanceKobo / wallet.targetKobo) * 100)) : null;

  return (
    <AppShell
      title={wallet.name}
      breadcrumb={`${wallet.category} Wallet${wallet.description ? ` • ${wallet.description}` : ''}`}
      action={
        <div className="flex flex-wrap items-center gap-2">
          <Link to="/savings" className={btnSecondarySmCls}>
            <ArrowLeft className="w-3.5 h-3.5" />
            Wallets
          </Link>
          <button type="button" onClick={() => setEditOpen(true)} className={btnSecondarySmCls}>
            <Edit3 className="w-3.5 h-3.5" />
            Edit
          </button>
          <button
            type="button"
            onClick={() => updateMutation.mutate({ status: wallet.status === 'active' ? 'paused' : 'active' })}
            className={btnSecondarySmCls}
          >
            {wallet.status === 'active' ? (
              <>
                <PauseCircle className="w-3.5 h-3.5" /> Pause
              </>
            ) : (
              <>
                <PlayCircle className="w-3.5 h-3.5" /> Resume
              </>
            )}
          </button>
          <button
            type="button"
            disabled={stats.availableBalanceKobo <= 0}
            onClick={() => {
              setMoveError(null);
              setMoveStep('amount');
              setMovePreview(null);
              setMoveAmountNaira(koboToNairaInput(stats.availableBalanceKobo));
              setMoveOpen(true);
            }}
            className={btnPrimarySmCls}
          >
            <ArrowRightLeft className="w-3.5 h-3.5" />
            Move to Salary Account
          </button>
        </div>
      }
    >
      <div className="space-y-6">
        {moveSuccess && <div className={alertSuccessCls}>{moveSuccess}</div>}
        {deleteError && <div className={alertErrorCls}>{deleteError}</div>}

        {/* 4 KPI Summary Cards matching 23.06.48.png */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className={cardClsSm}>
            <div className="flex items-center justify-between">
              <span className="text-xs text-ink-3">Available Balance</span>
              <StatusText status={wallet.status} />
            </div>
            <div className="mt-2 text-2xl font-bold text-ink tabular-nums">
              {formatNgn(stats.availableBalanceKobo)}
            </div>
            {stats.pendingKobo > 0 && (
              <div className="mt-1 text-xs text-warning-text tabular-nums">
                Pending: {formatNgn(stats.pendingKobo)}
              </div>
            )}
          </div>

          <div className={cardClsSm}>
            <div className="text-xs text-ink-3">Total Allocated</div>
            <div className="mt-2 text-2xl font-bold text-ink tabular-nums">
              {formatNgn(stats.totalAllocatedKobo)}
            </div>
            <div className="mt-1 text-xs text-ink-3">Inbound salary splits settled</div>
          </div>

          <div className={cardClsSm}>
            <div className="text-xs text-ink-3">Total Moved Back</div>
            <div className="mt-2 text-2xl font-bold text-ink tabular-nums">
              {formatNgn(stats.totalMovedBackKobo)}
            </div>
            <div className="mt-1 text-xs text-ink-3">Zero-fee transfers to salary account</div>
          </div>

          <div className={cardClsSm}>
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs text-ink-3">Goal Progress Target</span>
              <button
                type="button"
                onClick={() => setEditOpen(true)}
                className="text-[11px] font-semibold text-brand-text hover:underline"
              >
                Edit Target
              </button>
            </div>
            {wallet.targetKobo > 0 && targetPct !== null ? (
              <>
                <div className="mt-2 text-lg font-bold text-ink tabular-nums">
                  {targetPct}% • {formatNgn(wallet.targetKobo)}
                </div>
                <div className="mt-2 h-2 rounded-full bg-subtle overflow-hidden">
                  <div className={`h-full rounded-full ${accent.dot}`} style={{ width: `${targetPct}%` }} />
                </div>
                <p className="mt-1.5 text-[11px] text-ink-3">Informational only — splits never auto-stop.</p>
              </>
            ) : (
              <p className="mt-2 text-xs text-ink-3">No target goal set. Add one anytime for tracking.</p>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Left Panel: Linked Split Rule & Danger Zone */}
          <div className="lg:col-span-4 space-y-4">
            <div className={cardClsSm}>
              <h2 className="text-sm font-bold text-ink">Linked Split Rule</h2>
              {linkedRule ? (
                <div className="mt-3 space-y-2 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-ink">{linkedRule.name}</span>
                    <StatusText status={linkedRule.status} />
                  </div>
                  <div className="text-ink-2">
                    Priority P{linkedRule.priority} •{' '}
                    {linkedRule.ruleType === 'fixed'
                      ? formatNgn(linkedRule.fixedAmountKobo ?? 0)
                      : formatBpsAsPercent(linkedRule.percentageBps)}
                  </div>
                  <Link to={`/rules/${linkedRule.id}`} className="inline-block font-semibold text-brand-text hover:underline pt-1">
                    Manage Split Rule →
                  </Link>
                </div>
              ) : (
                <div className="mt-3 space-y-3 text-xs text-ink-3">
                  <p>No split rule funds this wallet automatically yet.</p>
                  <Link to={`/rules?walletId=${wallet.id}`} className={btnSecondarySmCls + ' w-full'}>
                    + Create Rule for This Wallet
                  </Link>
                </div>
              )}
            </div>

            {destinationCollectionAccount && (
              <div className={cardClsSm}>
                <h2 className="text-sm font-bold text-ink">Withdrawal Destination</h2>
                <p className="mt-1 text-xs text-ink-3">
                  Funds moved out of this wallet settle directly into your verified salary collection account at zero
                  fee.
                </p>
                <div className="mt-2 text-xs font-medium text-ink">
                  {destinationCollectionAccount.bankName} • {destinationCollectionAccount.accountNumber}
                </div>
              </div>
            )}

            <div className={cardClsSm}>
              <h2 className="text-sm font-bold text-danger-text">Delete Wallet</h2>
              <p className="mt-1 text-xs text-ink-3">
                Allowed only when balance is ₦0.00 and zero pending transactions exist.
              </p>
              <button
                type="button"
                disabled={deleteMutation.isPending}
                onClick={() => deleteMutation.mutate(false)}
                className="mt-3 inline-flex items-center gap-1.5 text-xs font-semibold text-danger-text hover:underline"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Delete Wallet
              </button>
            </div>
          </div>

          {/* Right Panel: Wallet Transaction History */}
          <div className={`${cardCls} lg:col-span-8`}>
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
              <h2 className="text-base font-bold text-ink">Wallet Transaction History</h2>
              <div className="inline-flex rounded-lg border border-line bg-subtle p-1 self-start">
                {(
                  [
                    ['all', 'All'],
                    ['allocated', 'Allocated'],
                    ['moved', 'Moved'],
                  ] as const
                ).map(([k, label]) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setTxTab(k)}
                    className={`px-3 py-1 rounded-md text-xs font-semibold ${
                      txTab === k ? 'bg-surface text-ink shadow-xs' : 'text-ink-3 hover:text-ink'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            {filteredTx.length === 0 ? (
              <div className="py-10 text-center text-xs text-ink-3 border border-dashed border-line rounded-xl">
                No transactions match this filter.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-line text-left text-xs text-ink-3">
                      <th className="py-2 pr-3 font-medium">Type</th>
                      <th className="py-2 pr-3 font-medium">Reference</th>
                      <th className="py-2 pr-3 font-medium">Date</th>
                      <th className="py-2 pr-3 font-medium">Amount</th>
                      <th className="py-2 pr-3 font-medium">Status</th>
                      <th className="py-2 text-right font-medium">Detail</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {filteredTx.map((t) => (
                      <tr key={t.id}>
                        <td className="py-2.5 pr-3 font-medium text-ink">
                          {t.txType === 'savings_transfer' ? 'Salary Allocation In' : 'Moved to Salary Account'}
                        </td>
                        <td className="py-2.5 pr-3 font-mono text-xs text-ink-3">{t.providerReference || '—'}</td>
                        <td className="py-2.5 pr-3 text-xs text-ink-3">{formatDateTime(t.createdAt)}</td>
                        <td className="py-2.5 pr-3 font-semibold text-ink tabular-nums">
                          {formatNgn(t.amountKobo)}
                        </td>
                        <td className="py-2.5 pr-3">
                          <StatusText status={t.status} />
                        </td>
                        <td className="py-2.5 text-right">
                          <Link to={`/transactions/${t.id}`} className="text-xs font-semibold text-brand-text hover:underline">
                            View
                          </Link>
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

      {/* Edit Wallet Modal */}
      {editOpen && (
        <ModalFrame title="Edit Wallet" onClose={() => setEditOpen(false)}>
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              const kobo = nairaStringToKobo(editTargetNaira);
              if (kobo === null) {
                setEditError('Enter 0 or a valid target amount.');
                return;
              }
              updateMutation.mutate({
                name: editName.trim(),
                category: editCategory,
                description: editDesc.trim(),
                targetKobo: kobo,
                accentColor: editAccent,
              });
            }}
          >
            {editError && <div className={alertErrorCls}>{editError}</div>}
            <div>
              <label className={labelXsCls}>Wallet Name</label>
              <input value={editName} onChange={(e) => setEditName(e.target.value)} required className={fieldCls} />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelXsCls}>Category</label>
                <select value={editCategory} onChange={(e) => setEditCategory(e.target.value)} className={fieldCls}>
                  {WALLET_CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className={labelXsCls}>Target Amount (NGN, 0 = none)</label>
                <input
                  value={editTargetNaira}
                  onChange={(e) => setEditTargetNaira(e.target.value)}
                  className={fieldCls}
                />
              </div>
            </div>
            <div>
              <label className={labelXsCls}>Description</label>
              <input value={editDesc} onChange={(e) => setEditDesc(e.target.value)} className={fieldCls} />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setEditOpen(false)} className={btnSecondarySmCls}>
                Cancel
              </button>
              <button type="submit" disabled={updateMutation.isPending} className={btnPrimarySmCls}>
                {updateMutation.isPending ? 'Saving...' : 'Save Changes'}
              </button>
            </div>
          </form>
        </ModalFrame>
      )}

      {/* 2-Step Move Funds Back to Salary Account Modal */}
      {moveOpen && (
        <ModalFrame
          title="Move Funds to Salary Account"
          subtitle="Zero-fee internal movement back to your dedicated salary collection account"
          onClose={() => setMoveOpen(false)}
        >
          {moveError && <div className={`${alertErrorCls} mb-4`}>{moveError}</div>}

          {moveStep === 'amount' ? (
            <div className="space-y-4">
              <div className="rounded-xl border border-line bg-subtle/60 p-3.5 flex items-center justify-between text-xs">
                <span className="text-ink-2">Available Wallet Balance</span>
                <span className="font-bold text-ink tabular-nums">{formatNgn(stats.availableBalanceKobo)}</span>
              </div>
              <div>
                <div className="flex items-center justify-between">
                  <label className={labelXsCls}>Amount to Move (NGN)</label>
                  <button
                    type="button"
                    onClick={() => setMoveAmountNaira(koboToNairaInput(stats.availableBalanceKobo))}
                    className="text-[11px] font-semibold text-brand-text hover:underline"
                  >
                    Use Max
                  </button>
                </div>
                <input
                  value={moveAmountNaira}
                  onChange={(e) => setMoveAmountNaira(e.target.value)}
                  placeholder="50000"
                  className={fieldCls}
                />
              </div>
              <div className="flex justify-end gap-2">
                <button type="button" onClick={() => setMoveOpen(false)} className={btnSecondarySmCls}>
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={previewMoveMutation.isPending}
                  onClick={() => previewMoveMutation.mutate()}
                  className={btnPrimarySmCls}
                >
                  {previewMoveMutation.isPending ? 'Calculating...' : 'Review Transfer'}
                </button>
              </div>
            </div>
          ) : movePreview ? (
            <div className="space-y-4">
              <div className="rounded-xl border border-line bg-subtle/50 p-4 space-y-2.5 text-xs">
                <div className="flex justify-between">
                  <span className="text-ink-3">Source Wallet</span>
                  <span className="font-semibold text-ink">{movePreview.sourceWallet.name}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-ink-3">Destination</span>
                  <span className="font-semibold text-ink">{movePreview.destinationAccount}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-ink-3">Transfer Amount</span>
                  <span className="font-semibold text-ink tabular-nums">{formatNgn(movePreview.amountKobo)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-ink-3">Internal Fee</span>
                  <span className="font-semibold text-success-text tabular-nums">{formatNgn(movePreview.feeKobo)}</span>
                </div>
                <div className="border-t border-line pt-2 flex justify-between font-bold text-ink">
                  <span>Final Wallet Balance</span>
                  <span className="tabular-nums">{formatNgn(movePreview.remainingWalletBalanceKobo)}</span>
                </div>
              </div>
              <div className="flex justify-between gap-2">
                <button type="button" onClick={() => setMoveStep('amount')} className={btnSecondarySmCls}>
                  Back
                </button>
                <button
                  type="button"
                  disabled={confirmMoveMutation.isPending}
                  onClick={() => confirmMoveMutation.mutate()}
                  className={btnNavySmCls}
                >
                  {confirmMoveMutation.isPending ? 'Moving...' : 'Confirm & Move Funds'}
                </button>
              </div>
            </div>
          ) : null}
        </ModalFrame>
      )}

      {/* Linked Rule Cascade Delete Confirmation Modal */}
      {deleteConfirmForce && (
        <ModalFrame
          title="Wallet Linked to Split Rule"
          subtitle="Deleting this wallet will also permanently delete its linked salary split rule."
          onClose={() => setDeleteConfirmForce(false)}
        >
          <div className={alertWarningCls}>
            Are you sure you want to permanently remove <strong>{wallet.name}</strong> and its associated split rule?
          </div>
          <div className="mt-5 flex justify-end gap-2">
            <button type="button" onClick={() => setDeleteConfirmForce(false)} className={btnSecondarySmCls}>
              Cancel
            </button>
            <button
              type="button"
              disabled={deleteMutation.isPending}
              onClick={() => deleteMutation.mutate(true)}
              className={btnDangerCls}
            >
              Delete Wallet &amp; Rule
            </button>
          </div>
        </ModalFrame>
      )}
    </AppShell>
  );
}
