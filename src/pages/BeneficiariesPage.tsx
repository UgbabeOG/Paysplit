import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Trash2, Plus, CheckCircle2, Search, AlertTriangle } from 'lucide-react';
import { AppShell, LoadingRows, StatusText } from '../components/AppShell.tsx';
import { usePaySplitAuth } from '../lib/authContext.tsx';
import { ApiError, apiFetch } from '../lib/api.ts';

const BENEFICIARY_CATEGORIES = [
  'Family',
  'Personal',
  'Rent',
  'Utilities',
  'Education',
  'Bills',
  'Other',
] as const;

interface Beneficiary {
  id: string;
  name: string;
  category: string;
  relationship: string;
  bankCode: string;
  bankName: string;
  accountNumber: string;
  accountName: string;
  isVerified: boolean;
  isActive: boolean;
  linkedRulesCount?: number;
}

interface BankOption {
  name: string;
  code: string;
}

export function BeneficiariesPage() {
  const { getAccessToken } = usePaySplitAuth();
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  const [name, setName] = useState('');
  const [category, setCategory] = useState<string>('Family');
  const [relationship, setRelationship] = useState('');
  const [bankCode, setBankCode] = useState('058');
  const [accountNumber, setAccountNumber] = useState('');
  const [accountName, setAccountName] = useState('');
  const [resolving, setResolving] = useState(false);
  const [resolvedNote, setResolvedNote] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<{ id: string; name: string; linkedRulesCount: number } | null>(
    null,
  );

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

  const handleResolveAccount = async () => {
    setError(null);
    setResolvedNote(null);
    if (!/^\d{10}$/.test(accountNumber)) {
      setError('Enter a valid 10-digit NUBAN account number before verifying.');
      return;
    }
    setResolving(true);
    try {
      const token = await getAccessToken();
      const res = await apiFetch<{
        resolved: { accountNumber: string; accountName: string; bankCode: string; bankName?: string };
      }>('/api/v1/beneficiaries/resolve', {
        method: 'POST',
        token,
        body: { accountNumber, bankCode },
      });
      setAccountName(res.resolved.accountName);
      if (!name.trim()) {
        setName(res.resolved.accountName);
      }
      setResolvedNote(`Verified account name: ${res.resolved.accountName}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to verify bank account number.');
    } finally {
      setResolving(false);
    }
  };

  const submitBeneficiary = async (redirectToRule: boolean) => {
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
      const res = await apiFetch<{ beneficiary: Beneficiary }>('/api/v1/beneficiaries', {
        method: 'POST',
        token,
        body: {
          name: name.trim(),
          category,
          relationship: relationship.trim(),
          bankCode,
          bankName: selectedBank?.name ?? 'Nigerian Bank',
          accountNumber,
          accountName: accountName.trim() || name.trim(),
        },
      });
      setName('');
      setRelationship('');
      setAccountNumber('');
      setAccountName('');
      setResolvedNote(null);
      await queryClient.invalidateQueries({ queryKey: ['beneficiaries'] });
      if (redirectToRule && res.beneficiary?.id) {
        navigate(`/rules?beneficiaryId=${encodeURIComponent(res.beneficiary.id)}`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to add beneficiary');
    } finally {
      setSubmitting(false);
    }
  };

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    await submitBeneficiary(false);
  };

  const handleDelete = async (b: Beneficiary, force = false) => {
    setError(null);
    try {
      const token = await getAccessToken();
      await apiFetch(`/api/v1/beneficiaries/${b.id}${force ? '?force=true' : ''}`, {
        method: 'DELETE',
        token,
      });
      setPendingDelete(null);
      await queryClient.invalidateQueries({ queryKey: ['beneficiaries'] });
      await queryClient.invalidateQueries({ queryKey: ['rules'] });
    } catch (err) {
      if (err instanceof ApiError && err.code === 'DESTINATION_IN_USE' && !force) {
        const count = Number(err.payload?.linkedRulesCount ?? 1);
        setPendingDelete({ id: b.id, name: b.name, linkedRulesCount: count });
      } else {
        setError(err instanceof Error ? err.message : 'Unable to delete beneficiary');
      }
    }
  };

  const handleToggle = async (b: Beneficiary) => {
    setError(null);
    try {
      const token = await getAccessToken();
      await apiFetch(`/api/v1/beneficiaries/${b.id}`, {
        method: 'PUT',
        token,
        body: { isActive: !b.isActive },
      });
      await queryClient.invalidateQueries({ queryKey: ['beneficiaries'] });
      await queryClient.invalidateQueries({ queryKey: ['rules'] });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update beneficiary status');
    }
  };

  return (
    <AppShell title="Beneficiaries" breadcrumb="Recipients / NUBAN Accounts">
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
                Confirm deletion to permanently remove both this beneficiary and its attached split rule.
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
                const target = benQuery.data?.beneficiaries.find((item) => item.id === pendingDelete.id);
                if (target) void handleDelete(target, true);
              }}
              className="px-3 py-1.5 text-xs font-semibold text-white bg-[#DC2626] hover:bg-red-700 rounded-lg"
            >
              Confirm Delete Beneficiary & Rule
            </button>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-6 self-start">
          <h2 className="text-base font-semibold text-slate-900">Add Beneficiary</h2>
          <p className="mt-1 text-xs text-slate-500">
            Save Nigerian bank accounts and verify account names via Paystack before creating allocation rules.
          </p>

          {error && (
            <div className="mt-4 p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-[#DC2626]" role="alert">
              {error}
            </div>
          )}

          {resolvedNote && (
            <div className="mt-4 p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-900 flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-[#16A34A] shrink-0" />
              <span>{resolvedNote}</span>
            </div>
          )}

          <form onSubmit={handleAdd} className="mt-5 space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="ben-bank" className="block text-sm font-medium text-slate-700">
                  Bank
                </label>
                <select
                  id="ben-bank"
                  value={bankCode}
                  onChange={(e) => {
                    setBankCode(e.target.value);
                    setResolvedNote(null);
                  }}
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
                <label htmlFor="ben-cat" className="block text-sm font-medium text-slate-700">
                  Category
                </label>
                <select
                  id="ben-cat"
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                  className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-[#0D7A5F]"
                >
                  {BENEFICIARY_CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <label htmlFor="ben-acct" className="block text-sm font-medium text-slate-700">
                10-Digit NUBAN Account Number
              </label>
              <div className="mt-1 flex gap-2">
                <input
                  id="ben-acct"
                  type="text"
                  inputMode="numeric"
                  maxLength={10}
                  value={accountNumber}
                  onChange={(e) => {
                    setAccountNumber(e.target.value.replace(/\D/g, ''));
                    setResolvedNote(null);
                  }}
                  placeholder="0123456789"
                  className="flex-1 px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0D7A5F]"
                />
                <button
                  type="button"
                  disabled={resolving || accountNumber.length !== 10}
                  onClick={handleResolveAccount}
                  className="px-3 py-2 text-xs font-semibold text-[#0D7A5F] bg-emerald-50 border border-emerald-200 hover:bg-emerald-100 disabled:opacity-50 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap"
                >
                  <Search className="w-3.5 h-3.5" />
                  {resolving ? 'Verifying...' : 'Verify Account'}
                </button>
              </div>
            </div>

            <div>
              <label htmlFor="ben-acct-name" className="block text-sm font-medium text-slate-700">
                Verified Account Name
              </label>
              <input
                id="ben-acct-name"
                type="text"
                value={accountName}
                onChange={(e) => setAccountName(e.target.value)}
                placeholder="Click Verify Account or enter account holder name"
                className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0D7A5F]"
              />
            </div>

            <div>
              <label htmlFor="ben-name" className="block text-sm font-medium text-slate-700">
                Display Name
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
                Relationship / Note (Optional)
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

            <div className="space-y-2 pt-1">
              <button
                type="submit"
                disabled={submitting}
                className="w-full py-2.5 px-4 text-sm font-semibold text-white bg-[#0D7A5F] hover:bg-[#095C47] disabled:opacity-50 rounded-lg inline-flex items-center justify-center gap-2"
              >
                <Plus className="w-4 h-4" />
                {submitting ? 'Saving...' : 'Save Beneficiary'}
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={() => void submitBeneficiary(true)}
                className="w-full py-2.5 px-4 text-xs font-semibold text-[#0F172A] bg-slate-100 hover:bg-slate-200 disabled:opacity-50 rounded-lg"
              >
                Save & Create Split Rule
              </button>
            </div>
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
                    <div className="flex items-center flex-wrap gap-2">
                      <span className="font-semibold text-sm text-slate-900">{b.name}</span>
                      <span className="text-xs text-slate-500">· {b.category || 'Other'}</span>
                      {b.relationship && <span className="text-xs text-slate-400">({b.relationship})</span>}
                      {b.isVerified && (
                        <span className="inline-flex items-center gap-1 text-xs text-[#16A34A] font-medium">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          Verified
                        </span>
                      )}
                    </div>
                    <div className="mt-1 text-xs text-slate-600 font-mono tabular-nums">
                      {b.bankName} · {b.accountNumber}
                      {b.accountName && b.accountName !== b.name ? ` · ${b.accountName}` : ''}
                    </div>
                  </div>
                  <div className="flex items-center gap-3">
                    <Link
                      to={`/rules?beneficiaryId=${encodeURIComponent(b.id)}`}
                      className="text-xs font-medium text-[#0D7A5F] hover:underline whitespace-nowrap"
                    >
                      {(b.linkedRulesCount ?? 0) > 0 ? 'Configure Rule' : 'Add Rule'}
                    </Link>
                    <button
                      type="button"
                      onClick={() => void handleToggle(b)}
                      className="px-2.5 py-1 text-xs font-medium border border-slate-200 rounded-md hover:bg-slate-50"
                    >
                      <StatusText status={b.isActive ? 'active' : 'inactive'} />
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDelete(b)}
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
