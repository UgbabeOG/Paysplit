import React, { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AppShell, LoadingRows, StatusText } from '../components/AppShell.tsx';
import { usePaySplitAuth } from '../lib/authContext.tsx';
import { apiFetch } from '../lib/api.ts';
import { formatDateTime, formatNgn, koboToNairaInput, nairaStringToKobo } from '../lib/format.ts';

interface WalletDto {
  wallet: {
    id: string;
    name: string;
    targetKobo: number;
    balanceKobo: number;
    status: 'active' | 'paused';
  };
}

export function SavingsPage() {
  const { getAccessToken } = usePaySplitAuth();
  const queryClient = useQueryClient();

  const [name, setName] = useState('Primary Savings Vault');
  const [targetNaira, setTargetNaira] = useState('2400000.00');
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const walletQuery = useQuery({
    queryKey: ['savings-wallet'],
    queryFn: async () => {
      const token = await getAccessToken();
      return apiFetch<WalletDto>('/api/v1/savings', { token });
    },
  });

  const txQuery = useQuery({
    queryKey: ['savings-transactions'],
    queryFn: async () => {
      const token = await getAccessToken();
      return apiFetch<{
        transactions: Array<{
          id: string;
          amountKobo: number;
          status: string;
          providerReference: string;
          createdAt: string;
        }>;
      }>('/api/v1/savings/transactions', { token });
    },
  });

  useEffect(() => {
    if (walletQuery.data?.wallet) {
      setName(walletQuery.data.wallet.name);
      setTargetNaira(koboToNairaInput(walletQuery.data.wallet.targetKobo));
    }
  }, [walletQuery.data]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetKobo = nairaStringToKobo(targetNaira);
    if (targetKobo === null) return;
    setSaving(true);
    setMessage(null);
    try {
      const token = await getAccessToken();
      await apiFetch('/api/v1/savings', {
        method: 'PUT',
        token,
        body: { name: name.trim(), targetKobo },
      });
      await queryClient.invalidateQueries({ queryKey: ['savings-wallet'] });
      setMessage('Savings wallet settings updated.');
    } finally {
      setSaving(false);
    }
  };

  const w = walletQuery.data?.wallet;
  const pct = w && w.targetKobo > 0 ? Math.min(100, Math.round((w.balanceKobo * 100) / w.targetKobo)) : 0;

  return (
    <AppShell title="Savings Wallet" breadcrumb="Vault / Internal Ledger">
      {walletQuery.isLoading && <LoadingRows count={4} />}

      {w && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-6 space-y-5">
            <div>
              <div className="text-xs text-slate-500">{w.name}</div>
              <div className="mt-1 text-3xl font-bold font-mono tabular-nums text-[#0D7A5F]">
                {formatNgn(w.balanceKobo)}
              </div>
              <div className="mt-2 flex items-center justify-between text-xs text-slate-500">
                <span>Target: {formatNgn(w.targetKobo)}</span>
                <span className="font-mono tabular-nums">{pct}%</span>
              </div>
              <div className="mt-2 h-2 bg-slate-100 rounded-full overflow-hidden">
                <div className="h-full bg-[#0D7A5F]" style={{ width: `${pct}%` }} />
              </div>
            </div>

            {message && (
              <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-900">
                {message}
              </div>
            )}

            <form onSubmit={handleSave} className="space-y-4 pt-4 border-t border-slate-200">
              <div>
                <label htmlFor="sav-name" className="block text-sm font-medium text-slate-700">
                  Vault Name
                </label>
                <input
                  id="sav-name"
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label htmlFor="sav-target" className="block text-sm font-medium text-slate-700">
                  Savings Target (₦)
                </label>
                <input
                  id="sav-target"
                  type="text"
                  value={targetNaira}
                  onChange={(e) => setTargetNaira(e.target.value)}
                  className="mt-1 w-full px-3 py-2 text-sm font-mono tabular-nums border border-slate-300 rounded-lg"
                />
              </div>
              <button
                type="submit"
                disabled={saving}
                className="px-5 py-2 text-sm font-semibold text-white bg-[#0D7A5F] hover:bg-[#095C47] rounded-lg"
              >
                {saving ? 'Updating...' : 'Update Vault'}
              </button>
            </form>
          </div>

          <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-6">
            <h2 className="text-base font-semibold text-slate-900 mb-4">Savings Allocation Ledger</h2>
            {txQuery.isLoading && <LoadingRows count={3} />}
            {txQuery.data && txQuery.data.transactions.length === 0 && (
              <p className="py-10 text-center text-sm text-slate-500">
                No savings allocations posted yet. Create a Savings Wallet allocation rule to fund this vault on payday.
              </p>
            )}
            {txQuery.data && txQuery.data.transactions.length > 0 && (
              <div className="divide-y divide-slate-100">
                {txQuery.data.transactions.map((t) => (
                  <div key={t.id} className="py-3 flex items-center justify-between text-sm">
                    <div>
                      <div className="font-mono text-xs text-slate-500">{t.providerReference || t.id}</div>
                      <div className="text-xs text-slate-500 mt-0.5">{formatDateTime(t.createdAt)}</div>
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
      )}
    </AppShell>
  );
}
