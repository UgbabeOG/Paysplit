import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDownLeft, Plus, Trash2, Pencil, AlertTriangle } from 'lucide-react';
import { AppShell, LoadingRows, StatusText } from '../components/AppShell.tsx';
import { usePaySplitAuth } from '../lib/authContext.tsx';
import { ApiError, apiFetch } from '../lib/api.ts';
import { formatDateTime, formatNgn, humanizeStatus, koboToNairaInput, nairaStringToKobo } from '../lib/format.ts';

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

interface WalletItem {
  id: string;
  name: string;
  category: string;
  targetKobo: number;
  balanceKobo: number;
  status: 'active' | 'paused';
  linkedRulesCount?: number;
  createdAt: string;
}

interface WalletsResponse {
  wallets: WalletItem[];
  totalSavingsKobo: number;
  collectionBalanceKobo: number;
}

export function SavingsPage() {
  const { getAccessToken } = usePaySplitAuth();
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  const [newName, setNewName] = useState('');
  const [newCategory, setNewCategory] = useState<string>('Savings');
  const [newTargetNaira, setNewTargetNaira] = useState('');
  const [creating, setCreating] = useState(false);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editCategory, setEditCategory] = useState('Savings');
  const [editTargetNaira, setEditTargetNaira] = useState('');

  const [withdrawWalletId, setWithdrawWalletId] = useState<string | null>(null);
  const [withdrawNaira, setWithdrawNaira] = useState('');
  const [withdrawing, setWithdrawing] = useState(false);

  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<{ id: string; name: string; linkedRulesCount: number } | null>(
    null,
  );

  const walletsQuery = useQuery({
    queryKey: ['wallets'],
    queryFn: async () => {
      const token = await getAccessToken();
      return apiFetch<WalletsResponse>('/api/v1/wallets', { token });
    },
  });

  const txQuery = useQuery({
    queryKey: ['savings-transactions'],
    queryFn: async () => {
      const token = await getAccessToken();
      return apiFetch<{
        transactions: Array<{
          id: string;
          txType: string;
          destinationLabel: string;
          amountKobo: number;
          status: string;
          providerReference: string;
          createdAt: string;
        }>;
      }>('/api/v1/savings/transactions', { token });
    },
  });

  const createWallet = async (redirectToRule: boolean) => {
    setError(null);
    setMessage(null);
    if (newName.trim().length < 2) {
      setError('Wallet name must be at least 2 characters.');
      return;
    }
    let targetKobo = 0;
    if (newTargetNaira.trim()) {
      const parsed = nairaStringToKobo(newTargetNaira);
      if (parsed === null || parsed < 0) {
        setError('Enter a valid optional target amount in NGN or leave blank.');
        return;
      }
      targetKobo = parsed;
    }
    setCreating(true);
    try {
      const token = await getAccessToken();
      const res = await apiFetch<{ wallet: WalletItem }>('/api/v1/wallets', {
        method: 'POST',
        token,
        body: { name: newName.trim(), category: newCategory, targetKobo, status: 'active' },
      });
      setNewName('');
      setNewTargetNaira('');
      setMessage('Internal wallet created.');
      await queryClient.invalidateQueries({ queryKey: ['wallets'] });
      await queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      if (redirectToRule && res.wallet?.id) {
        navigate(`/rules?walletId=${encodeURIComponent(res.wallet.id)}`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create wallet');
    } finally {
      setCreating(false);
    }
  };

  const handleCreateWallet = async (e: React.FormEvent) => {
    e.preventDefault();
    await createWallet(false);
  };

  const handleStartEdit = (w: WalletItem) => {
    setEditingId(w.id);
    setEditName(w.name);
    setEditCategory(w.category || 'Savings');
    setEditTargetNaira(w.targetKobo > 0 ? koboToNairaInput(w.targetKobo) : '');
    setError(null);
    setMessage(null);
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingId) return;
    setError(null);
    setMessage(null);
    let targetKobo = 0;
    if (editTargetNaira.trim()) {
      const parsed = nairaStringToKobo(editTargetNaira);
      if (parsed === null || parsed < 0) {
        setError('Enter a valid target amount or leave blank.');
        return;
      }
      targetKobo = parsed;
    }
    try {
      const token = await getAccessToken();
      await apiFetch(`/api/v1/wallets/${editingId}`, {
        method: 'PUT',
        token,
        body: { name: editName.trim(), category: editCategory, targetKobo },
      });
      setEditingId(null);
      setMessage('Wallet updated.');
      await queryClient.invalidateQueries({ queryKey: ['wallets'] });
      await queryClient.invalidateQueries({ queryKey: ['rules'] });
      await queryClient.invalidateQueries({ queryKey: ['dashboard'] });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update wallet');
    }
  };

  const handleDeleteWallet = async (w: WalletItem, force = false) => {
    setError(null);
    setMessage(null);
    try {
      const token = await getAccessToken();
      await apiFetch(`/api/v1/wallets/${w.id}${force ? '?force=true' : ''}`, {
        method: 'DELETE',
        token,
      });
      setPendingDelete(null);
      setMessage(`Deleted wallet "${w.name}".`);
      await queryClient.invalidateQueries({ queryKey: ['wallets'] });
      await queryClient.invalidateQueries({ queryKey: ['rules'] });
      await queryClient.invalidateQueries({ queryKey: ['dashboard'] });
    } catch (err) {
      if (err instanceof ApiError && err.code === 'DESTINATION_IN_USE' && !force) {
        const count = Number(err.payload?.linkedRulesCount ?? 1);
        setPendingDelete({ id: w.id, name: w.name, linkedRulesCount: count });
      } else {
        setError(err instanceof Error ? err.message : 'Unable to delete wallet');
      }
    }
  };

  const handleWithdraw = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!withdrawWalletId) return;
    setError(null);
    setMessage(null);
    const amountKobo = nairaStringToKobo(withdrawNaira);
    if (!amountKobo || amountKobo <= 0) {
      setError('Enter a positive NGN amount to move back to your salary account.');
      return;
    }
    setWithdrawing(true);
    try {
      const token = await getAccessToken();
      await apiFetch(`/api/v1/wallets/${withdrawWalletId}/withdraw`, {
        method: 'POST',
        token,
        body: { amountKobo },
      });
      setWithdrawWalletId(null);
      setWithdrawNaira('');
      setMessage('Funds moved back to your dedicated salary collection account.');
      await queryClient.invalidateQueries({ queryKey: ['wallets'] });
      await queryClient.invalidateQueries({ queryKey: ['savings-transactions'] });
      await queryClient.invalidateQueries({ queryKey: ['dashboard'] });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to move funds from wallet');
    } finally {
      setWithdrawing(false);
    }
  };

  const wallets = walletsQuery.data?.wallets ?? [];

  return (
    <AppShell title="Internal Wallets" breadcrumb="Vaults / Multi-Wallet Ledger">
      {walletsQuery.isLoading && <LoadingRows count={4} />}

      {pendingDelete && (
        <div
          className="mb-6 p-4 rounded-xl bg-amber-50 border border-amber-300 text-sm text-amber-950 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
          role="alert"
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="w-5 h-5 text-[#D97706] shrink-0 mt-0.5" />
            <div>
              <p className="font-semibold">
                {pendingDelete.name} is linked to {pendingDelete.linkedRulesCount} split rule(s).
              </p>
              <p className="text-xs text-amber-900 mt-0.5">
                Confirm deletion to permanently remove both this wallet and its linked split rule.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setPendingDelete(null)}
              className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => {
                const target = wallets.find((item) => item.id === pendingDelete.id);
                if (target) void handleDeleteWallet(target, true);
              }}
              className="px-3 py-1.5 text-xs font-semibold text-white bg-[#DC2626] hover:bg-red-700 rounded-lg"
            >
              Confirm Delete Wallet & Rule
            </button>
          </div>
        </div>
      )}

      {error && (
        <div className="mb-6 p-3.5 rounded-lg bg-red-50 border border-red-200 text-sm text-[#DC2626]" role="alert">
          {error}
        </div>
      )}

      {message && (
        <div className="mb-6 p-3.5 rounded-lg bg-emerald-50 border border-emerald-200 text-sm text-emerald-900">
          {message}
        </div>
      )}

      {walletsQuery.data && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <div className="text-xs text-slate-500">Total Internal Wallets</div>
              <div className="mt-2 text-2xl font-bold font-mono tabular-nums text-[#0D7A5F]">
                {formatNgn(walletsQuery.data.totalSavingsKobo)}
              </div>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <div className="text-xs text-slate-500">Salary Collection Balance</div>
              <div className="mt-2 text-2xl font-bold font-mono tabular-nums text-slate-900">
                {formatNgn(walletsQuery.data.collectionBalanceKobo)}
              </div>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <div className="text-xs text-slate-500">Active Wallets</div>
              <div className="mt-2 text-2xl font-bold font-mono tabular-nums text-slate-900">
                {wallets.length}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-5 space-y-6">
              <div className="bg-white border border-slate-200 rounded-xl p-6">
                <h2 className="text-base font-semibold text-slate-900">Create Internal Wallet</h2>
                <p className="mt-1 text-xs text-slate-500">
                  Organize salary reserves into dedicated wallets (Emergency, Rent, Bills, Education). Target amount is optional and informational only.
                </p>
                <form onSubmit={handleCreateWallet} className="mt-4 space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label htmlFor="new-wallet-name" className="block text-sm font-medium text-slate-700">
                        Wallet Name
                      </label>
                      <input
                        id="new-wallet-name"
                        type="text"
                        value={newName}
                        onChange={(e) => setNewName(e.target.value)}
                        placeholder="e.g. Annual Rent Reserve"
                        className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                      />
                    </div>
                    <div>
                      <label htmlFor="new-wallet-cat" className="block text-sm font-medium text-slate-700">
                        Category
                      </label>
                      <select
                        id="new-wallet-cat"
                        value={newCategory}
                        onChange={(e) => setNewCategory(e.target.value)}
                        className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                      >
                        {WALLET_CATEGORIES.map((c) => (
                          <option key={c} value={c}>
                            {c}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                  <div>
                    <label htmlFor="new-wallet-target" className="block text-sm font-medium text-slate-700">
                      Optional Target Amount (₦)
                    </label>
                    <input
                      id="new-wallet-target"
                      type="text"
                      value={newTargetNaira}
                      onChange={(e) => setNewTargetNaira(e.target.value)}
                      placeholder="Leave blank for no target"
                      className="mt-1 w-full px-3 py-2 text-sm font-mono tabular-nums border border-slate-300 rounded-lg"
                    />
                  </div>
                  <div className="space-y-2">
                    <button
                      type="submit"
                      disabled={creating}
                      className="w-full py-2.5 px-4 text-sm font-semibold text-white bg-[#0D7A5F] hover:bg-[#095C47] disabled:opacity-50 rounded-lg inline-flex items-center justify-center gap-2"
                    >
                      <Plus className="w-4 h-4" />
                      {creating ? 'Creating...' : 'Save Wallet'}
                    </button>
                    <button
                      type="button"
                      disabled={creating}
                      onClick={() => void createWallet(true)}
                      className="w-full py-2.5 px-4 text-xs font-semibold text-[#0F172A] bg-slate-100 hover:bg-slate-200 disabled:opacity-50 rounded-lg"
                    >
                      Save & Create Split Rule
                    </button>
                  </div>
                </form>
              </div>

              {withdrawWalletId && (
                <div className="bg-white border border-slate-200 rounded-xl p-6">
                  <h2 className="text-base font-semibold text-slate-900">Move Funds to Salary Account</h2>
                  <p className="mt-1 text-xs text-slate-500">
                    Return eligible wallet funds back to your salary collection ledger balance (requires approved KYC).
                  </p>
                  <form onSubmit={handleWithdraw} className="mt-4 space-y-4">
                    <div>
                      <label htmlFor="withdraw-amt" className="block text-sm font-medium text-slate-700">
                        Amount to Move (₦)
                      </label>
                      <input
                        id="withdraw-amt"
                        type="text"
                        value={withdrawNaira}
                        onChange={(e) => setWithdrawNaira(e.target.value)}
                        placeholder="50000"
                        className="mt-1 w-full px-3 py-2 text-sm font-mono tabular-nums border border-slate-300 rounded-lg"
                      />
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="submit"
                        disabled={withdrawing}
                        className="px-4 py-2 text-xs font-semibold text-white bg-[#0F172A] hover:bg-slate-800 rounded-lg"
                      >
                        {withdrawing ? 'Moving...' : 'Confirm Transfer to Salary Account'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setWithdrawWalletId(null)}
                        className="px-3 py-2 text-xs text-slate-600 hover:text-slate-900"
                      >
                        Cancel
                      </button>
                    </div>
                  </form>
                </div>
              )}
            </div>

            <div className="lg:col-span-7 space-y-6">
              <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
                <h2 className="text-base font-semibold text-slate-900">Your Wallets</h2>
                {wallets.map((w) => {
                  const pct =
                    w.targetKobo > 0 ? Math.min(100, Math.round((w.balanceKobo * 100) / w.targetKobo)) : 0;
                  const isEditing = editingId === w.id;
                  return (
                    <div key={w.id} className="p-4 rounded-xl border border-slate-200 bg-[#F8FAFC] space-y-3">
                      {isEditing ? (
                        <form onSubmit={handleSaveEdit} className="space-y-3">
                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                            <input
                              type="text"
                              value={editName}
                              onChange={(e) => setEditName(e.target.value)}
                              className="px-3 py-1.5 text-sm border border-slate-300 rounded-lg bg-white"
                              aria-label="Edit wallet name"
                            />
                            <select
                              value={editCategory}
                              onChange={(e) => setEditCategory(e.target.value)}
                              className="px-3 py-1.5 text-sm border border-slate-300 rounded-lg bg-white"
                              aria-label="Edit wallet category"
                            >
                              {WALLET_CATEGORIES.map((c) => (
                                <option key={c} value={c}>
                                  {c}
                                </option>
                              ))}
                            </select>
                            <input
                              type="text"
                              value={editTargetNaira}
                              onChange={(e) => setEditTargetNaira(e.target.value)}
                              placeholder="Optional target (₦)"
                              className="px-3 py-1.5 text-sm font-mono border border-slate-300 rounded-lg bg-white"
                              aria-label="Edit wallet target"
                            />
                          </div>
                          <div className="flex gap-2">
                            <button
                              type="submit"
                              className="px-3 py-1.5 text-xs font-semibold text-white bg-[#0D7A5F] rounded-lg"
                            >
                              Save Changes
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingId(null)}
                              className="px-3 py-1.5 text-xs text-slate-600"
                            >
                              Cancel
                            </button>
                          </div>
                        </form>
                      ) : (
                        <>
                          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                            <div>
                              <div className="flex items-center gap-2 flex-wrap">
                                <span className="font-semibold text-sm text-slate-900">{w.name}</span>
                                <span className="text-xs text-slate-500">· {w.category || 'Savings'}</span>
                                <StatusText status={w.status} />
                              </div>
                              <div className="mt-1 text-2xl font-bold font-mono tabular-nums text-[#0D7A5F]">
                                {formatNgn(w.balanceKobo)}
                              </div>
                            </div>
                            <div className="flex items-center gap-2 flex-wrap">
                              <Link
                                to={`/rules?walletId=${encodeURIComponent(w.id)}`}
                                className="px-2.5 py-1.5 text-xs font-medium text-[#0D7A5F] bg-white border border-slate-200 hover:bg-slate-50 rounded-lg"
                              >
                                {(w.linkedRulesCount ?? 0) > 0 ? 'Edit Rule' : 'Add Rule'}
                              </Link>
                              <button
                                type="button"
                                disabled={w.balanceKobo <= 0}
                                onClick={() => {
                                  setWithdrawWalletId(w.id);
                                  setWithdrawNaira(koboToNairaInput(w.balanceKobo));
                                  setError(null);
                                  setMessage(null);
                                }}
                                className="px-3 py-1.5 text-xs font-semibold text-[#0F172A] bg-white border border-slate-200 hover:bg-slate-100 disabled:opacity-40 rounded-lg inline-flex items-center gap-1"
                              >
                                <ArrowDownLeft className="w-3.5 h-3.5" />
                                Move to Salary Account
                              </button>
                              <button
                                type="button"
                                onClick={() => handleStartEdit(w)}
                                className="p-1.5 text-slate-500 hover:text-slate-900 bg-white border border-slate-200 rounded-lg"
                                aria-label={`Edit ${w.name}`}
                              >
                                <Pencil className="w-3.5 h-3.5" />
                              </button>
                              {wallets.length > 1 && (
                                <button
                                  type="button"
                                  onClick={() => void handleDeleteWallet(w)}
                                  className="p-1.5 text-slate-400 hover:text-[#DC2626] bg-white border border-slate-200 rounded-lg"
                                  aria-label={`Delete ${w.name}`}
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </div>
                          </div>

                          {w.targetKobo > 0 ? (
                            <div>
                              <div className="flex items-center justify-between text-xs text-slate-500">
                                <span>Target: {formatNgn(w.targetKobo)}</span>
                                <span className="font-mono tabular-nums">{pct}%</span>
                              </div>
                              <div className="mt-1.5 h-2 bg-slate-200 rounded-full overflow-hidden">
                                <div className="h-full bg-[#0D7A5F]" style={{ width: `${pct}%` }} />
                              </div>
                            </div>
                          ) : (
                            <div className="text-xs text-slate-500">No savings target set (optional)</div>
                          )}
                        </>
                      )}
                    </div>
                  );
                })}
              </div>

              <div className="bg-white border border-slate-200 rounded-xl p-6">
                <h2 className="text-base font-semibold text-slate-900 mb-4">Wallet Ledger Movements</h2>
                {txQuery.isLoading && <LoadingRows count={3} />}
                {txQuery.data && txQuery.data.transactions.length === 0 && (
                  <p className="py-10 text-center text-sm text-slate-500">
                    No wallet movements posted yet. Create an internal wallet allocation rule to fund a vault on payday.
                  </p>
                )}
                {txQuery.data && txQuery.data.transactions.length > 0 && (
                  <div className="divide-y divide-slate-100">
                    {txQuery.data.transactions.map((t) => (
                      <div key={t.id} className="py-3 flex items-center justify-between text-sm">
                        <div>
                          <div className="font-medium text-slate-900">{t.destinationLabel}</div>
                          <div className="font-mono text-xs text-slate-500 mt-0.5">
                            {humanizeStatus(t.txType)} · {t.providerReference || t.id.slice(0, 10)} · {formatDateTime(t.createdAt)}
                          </div>
                        </div>
                        <div className="flex items-center gap-4">
                          <StatusText status={t.status} />
                          <span className="font-mono tabular-nums font-semibold text-slate-900">
                            {formatNgn(t.amountKobo)}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </AppShell>
  );
}
