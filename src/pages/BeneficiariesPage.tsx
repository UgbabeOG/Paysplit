import React, { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Trash2, Plus } from 'lucide-react';
import { AppShell, LoadingRows, StatusText } from '../components/AppShell.tsx';
import { usePaySplitAuth } from '../lib/authContext.tsx';
import { apiFetch } from '../lib/api.ts';

interface Beneficiary {
  id: string;
  name: string;
  relationship: string;
  bankCode: string;
  bankName: string;
  accountNumber: string;
  accountName: string;
  isActive: boolean;
}

interface BankOption {
  name: string;
  code: string;
}

export function BeneficiariesPage() {
  const { getAccessToken } = usePaySplitAuth();
  const queryClient = useQueryClient();

  const [name, setName] = useState('');
  const [relationship, setRelationship] = useState('');
  const [bankCode, setBankCode] = useState('058');
  const [accountNumber, setAccountNumber] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const banksQuery = useQuery({
    queryKey: ['banks'],
    queryFn: async () => {
      const token = await getAccessToken();
      return apiFetch<{ banks: BankOption[] }>('/api/v1/banks', { token });
    },
  });

  const benQuery = useQuery({
    queryKey: ['beneficiaries'],
    queryFn: async () => {
      const token = await getAccessToken();
      return apiFetch<{ beneficiaries: Beneficiary[] }>('/api/v1/beneficiaries', { token });
    },
  });

  const banks = banksQuery.data?.banks ?? [];
  const selectedBank = banks.find((b) => b.code === bankCode);

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (name.trim().length < 2) {
      setError('Beneficiary name must be at least 2 characters.');
      return;
    }
    if (!/^\d{10}$/.test(accountNumber)) {
      setError('Account number must be a 10-digit NUBAN.');
      return;
    }

    setSubmitting(true);
    try {
      const token = await getAccessToken();
      await apiFetch('/api/v1/beneficiaries', {
        method: 'POST',
        token,
        body: {
          name: name.trim(),
          relationship: relationship.trim(),
          bankCode,
          bankName: selectedBank?.name ?? 'Nigerian Bank',
          accountNumber,
          accountName: name.trim(),
        },
      });
      setName('');
      setRelationship('');
      setAccountNumber('');
      await queryClient.invalidateQueries({ queryKey: ['beneficiaries'] });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to add beneficiary');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async (id: string) => {
    const token = await getAccessToken();
    await apiFetch(`/api/v1/beneficiaries/${id}`, { method: 'DELETE', token });
    await queryClient.invalidateQueries({ queryKey: ['beneficiaries'] });
    await queryClient.invalidateQueries({ queryKey: ['rules'] });
  };

  const handleToggle = async (b: Beneficiary) => {
    const token = await getAccessToken();
    await apiFetch(`/api/v1/beneficiaries/${b.id}`, {
      method: 'PUT',
      token,
      body: { isActive: !b.isActive },
    });
    await queryClient.invalidateQueries({ queryKey: ['beneficiaries'] });
  };

  return (
    <AppShell title="Beneficiaries" breadcrumb="Recipients / NUBAN Accounts">
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-6 self-start">
          <h2 className="text-base font-semibold text-slate-900">Add Beneficiary</h2>
          <p className="mt-1 text-xs text-slate-500">
            Save Nigerian bank accounts for fixed or percentage salary allocations.
          </p>

          {error && (
            <div className="mt-4 p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-[#DC2626]" role="alert">
              {error}
            </div>
          )}

          <form onSubmit={handleAdd} className="mt-5 space-y-4">
            <div>
              <label htmlFor="ben-name" className="block text-sm font-medium text-slate-700">
                Full Name
              </label>
              <input
                id="ben-name"
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Mrs. Ngozi Okafor"
                className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0D7A5F]"
              />
            </div>

            <div>
              <label htmlFor="ben-rel" className="block text-sm font-medium text-slate-700">
                Relationship / Label
              </label>
              <input
                id="ben-rel"
                type="text"
                value={relationship}
                onChange={(e) => setRelationship(e.target.value)}
                placeholder="e.g. Mother, Brother, Landlord"
                className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0D7A5F]"
              />
            </div>

            <div>
              <label htmlFor="ben-bank" className="block text-sm font-medium text-slate-700">
                Bank
              </label>
              <select
                id="ben-bank"
                value={bankCode}
                onChange={(e) => setBankCode(e.target.value)}
                className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-[#0D7A5F]"
              >
                {banks.map((bank) => (
                  <option key={bank.code} value={bank.code}>
                    {bank.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="ben-acct" className="block text-sm font-medium text-slate-700">
                10-Digit NUBAN Account Number
              </label>
              <input
                id="ben-acct"
                type="text"
                inputMode="numeric"
                maxLength={10}
                value={accountNumber}
                onChange={(e) => setAccountNumber(e.target.value.replace(/\D/g, ''))}
                placeholder="0123456789"
                className="mt-1 w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0D7A5F]"
              />
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="w-full py-2.5 px-4 text-sm font-semibold text-white bg-[#0D7A5F] hover:bg-[#095C47] disabled:opacity-50 rounded-lg inline-flex items-center justify-center gap-2"
            >
              <Plus className="w-4 h-4" />
              {submitting ? 'Saving...' : 'Add Beneficiary'}
            </button>
          </form>
        </div>

        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-6">
          <h2 className="text-base font-semibold text-slate-900 mb-4">Saved Beneficiaries</h2>

          {benQuery.isLoading && <LoadingRows count={4} />}

          {benQuery.data && benQuery.data.beneficiaries.length === 0 && (
            <div className="py-12 text-center text-sm text-slate-500">
              No beneficiaries saved yet. Add your first beneficiary on the left to start building allocation rules.
            </div>
          )}

          {benQuery.data && benQuery.data.beneficiaries.length > 0 && (
            <div className="divide-y divide-slate-100">
              {benQuery.data.beneficiaries.map((b) => (
                <div key={b.id} className="py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-sm text-slate-900">{b.name}</span>
                      {b.relationship && (
                        <span className="text-xs text-slate-500">· {b.relationship}</span>
                      )}
                    </div>
                    <div className="mt-1 text-xs text-slate-600 font-mono tabular-nums">
                      {b.bankName} · {b.accountNumber}
                    </div>
                  </div>
                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      onClick={() => handleToggle(b)}
                      className="px-2.5 py-1 text-xs font-medium border border-slate-200 rounded-md hover:bg-slate-50"
                    >
                      <StatusText status={b.isActive ? 'active' : 'inactive'} />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDelete(b.id)}
                      className="p-1.5 text-slate-400 hover:text-[#DC2626] rounded-md"
                      aria-label={`Delete ${b.name}`}
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </AppShell>
  );
}
