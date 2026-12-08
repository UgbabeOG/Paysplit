import React, { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ResponsiveContainer, PieChart, Pie, Cell, Tooltip } from 'recharts';
import { Trash2, Plus, AlertTriangle, Pencil } from 'lucide-react';
import { AppShell, LoadingRows } from '../components/AppShell.tsx';
import { usePaySplitAuth } from '../lib/authContext.tsx';
import { ApiError, apiFetch } from '../lib/api.ts';
import {
  formatBpsAsPercent,
  formatNgn,
  koboToNairaInput,
  nairaStringToKobo,
  percentStringToBps,
} from '../lib/format.ts';

interface AllocationRule {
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
  isActive: boolean;
}

interface PreviewItem {
  ruleId: string;
  ruleName: string;
  destinationLabel: string;
  ruleType: string;
  percentageBps: number | null;
  amountKobo: number;
  priority: number;
  status: 'funded' | 'skipped_insufficient_funds';
  skipReason?: string;
}

interface PreviewResult {
  grossSalaryKobo: number;
  totalAllocatedKobo: number;
  remainingBalanceKobo: number;
  totalPercentageBps: number;
  activeRuleCount: number;
  skippedInactiveCount: number;
  skippedInsufficientFundsCount: number;
  isValid: boolean;
  validationErrors: string[];
  items: PreviewItem[];
  skippedItems: PreviewItem[];
}

const CHART_COLORS = ['#0D7A5F', '#0F172A', '#0284C7', '#D97706', '#475569', '#16A34A'];

export function RulesPage({ focusPreview = false }: { focusPreview?: boolean }) {
  const { getAccessToken } = usePaySplitAuth();
  const queryClient = useQueryClient();
  const [searchParams] = useSearchParams();

  const [name, setName] = useState('');
  const [destinationType, setDestinationType] = useState<'beneficiary' | 'savings'>('beneficiary');
  const [beneficiaryId, setBeneficiaryId] = useState('');
  const [savingsWalletId, setSavingsWalletId] = useState('');
  const [ruleType, setRuleType] = useState<'fixed' | 'percentage'>('fixed');
  const [valueInput, setValueInput] = useState('');
  const [priority, setPriority] = useState('1');
  const [previewSalaryInput, setPreviewSalaryInput] = useState('600000');
  const [preview, setPreview] = useState<PreviewResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Inline Edit Rule state
  const [editingRuleId, setEditingRuleId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editRuleType, setEditRuleType] = useState<'fixed' | 'percentage'>('fixed');
  const [editValueInput, setEditValueInput] = useState('');
  const [editPriority, setEditPriority] = useState('1');
  const [editIsActive, setEditIsActive] = useState(true);
  const [savingEdit, setSavingEdit] = useState(false);

  const rulesQuery = useQuery({
    queryKey: ['rules'],
    queryFn: async () => {
      const token = await getAccessToken();
      return apiFetch<{ rules: AllocationRule[] }>('/api/v1/rules', { token });
    },
  });

  const benQuery = useQuery({
    queryKey: ['beneficiaries'],
    queryFn: async () => {
      const token = await getAccessToken();
      return apiFetch<{ beneficiaries: Array<{ id: string; name: string; bankName: string }> }>(
        '/api/v1/beneficiaries',
        { token },
      );
    },
  });

  const walletsQuery = useQuery({
    queryKey: ['wallets'],
    queryFn: async () => {
      const token = await getAccessToken();
      return apiFetch<{ wallets: Array<{ id: string; name: string; balanceKobo: number }> }>(
        '/api/v1/wallets',
        { token },
      );
    },
  });

  const existingRules = rulesQuery.data?.rules ?? [];
  const usedBeneficiaryIds = new Set(
    existingRules.map((r) => r.beneficiaryId).filter((v): v is string => Boolean(v)),
  );
  const usedWalletIds = new Set(
    existingRules.map((r) => r.savingsWalletId).filter((v): v is string => Boolean(v)),
  );

  const beginEditRule = (rule: AllocationRule) => {
    setEditingRuleId(rule.id);
    setEditName(rule.name);
    setEditRuleType(rule.ruleType);
    setEditValueInput(
      rule.ruleType === 'fixed'
        ? koboToNairaInput(rule.fixedAmountKobo ?? 0)
        : String(((rule.percentageBps ?? 0) / 100).toString()),
    );
    setEditPriority(String(rule.priority));
    setEditIsActive(rule.isActive);
    setError(null);
  };

  // Pre-select destination or open edit mode from query parameters
  useEffect(() => {
    const paramBen = searchParams.get('beneficiaryId');
    const paramWallet = searchParams.get('walletId');
    const paramEditRule = searchParams.get('editRuleId');

    if (paramEditRule && existingRules.length > 0) {
      const found = existingRules.find((r) => r.id === paramEditRule);
      if (found) beginEditRule(found);
      return;
    }

    if (paramBen) {
      setDestinationType('beneficiary');
      setBeneficiaryId(paramBen);
      const existingForBen = existingRules.find((r) => r.beneficiaryId === paramBen);
      if (existingForBen) {
        beginEditRule(existingForBen);
      }
      return;
    }

    if (paramWallet) {
      setDestinationType('savings');
      setSavingsWalletId(paramWallet);
      const existingForWallet = existingRules.find((r) => r.savingsWalletId === paramWallet);
      if (existingForWallet) {
        beginEditRule(existingForWallet);
      }
    }
  }, [searchParams, rulesQuery.data]);

  useEffect(() => {
    if (!beneficiaryId && benQuery.data?.beneficiaries.length) {
      const firstUnused = benQuery.data.beneficiaries.find((b) => !usedBeneficiaryIds.has(b.id));
      setBeneficiaryId((firstUnused ?? benQuery.data.beneficiaries[0]).id);
    }
  }, [benQuery.data, beneficiaryId]);

  useEffect(() => {
    if (!savingsWalletId && walletsQuery.data?.wallets.length) {
      const firstUnused = walletsQuery.data.wallets.find((w) => !usedWalletIds.has(w.id));
      setSavingsWalletId((firstUnused ?? walletsQuery.data.wallets[0]).id);
    }
  }, [walletsQuery.data, savingsWalletId]);

  const runPreview = async () => {
    const kobo = nairaStringToKobo(previewSalaryInput);
    if (!kobo || kobo <= 0) return;
    const token = await getAccessToken();
    const res = await apiFetch<PreviewResult>('/api/v1/allocations/preview', {
      method: 'POST',
      token,
      body: { grossSalaryKobo: kobo },
    });
    setPreview(res);
  };

  useEffect(() => {
    if (rulesQuery.data) {
      void runPreview();
    }
  }, [rulesQuery.data]);

  const existingRuleForSelectedDestination =
    destinationType === 'beneficiary'
      ? existingRules.find((r) => r.beneficiaryId === beneficiaryId)
      : existingRules.find((r) => r.savingsWalletId === savingsWalletId);

  const selectedDestinationHasRule = Boolean(existingRuleForSelectedDestination);

  const handleCreateRule = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (name.trim().length < 2) {
      setError('Enter a descriptive rule name.');
      return;
    }
    if (destinationType === 'beneficiary' && !beneficiaryId) {
      setError('Add a beneficiary first before creating a beneficiary allocation rule.');
      return;
    }
    if (destinationType === 'savings' && !savingsWalletId) {
      setError('Create an internal wallet first before creating a wallet allocation rule.');
      return;
    }
    if (selectedDestinationHasRule && existingRuleForSelectedDestination) {
      setError('Only one split rule is allowed per destination. Switched to edit the existing rule.');
      beginEditRule(existingRuleForSelectedDestination);
      return;
    }

    const prio = Number(priority);
    if (!Number.isInteger(prio) || prio < 1 || prio > 10) {
      setError('Priority must be an integer between 1 and 10.');
      return;
    }

    let fixedAmountKobo: number | null = null;
    let percentageBps: number | null = null;

    if (ruleType === 'fixed') {
      fixedAmountKobo = nairaStringToKobo(valueInput);
      if (!fixedAmountKobo || fixedAmountKobo <= 0) {
        setError('Enter a positive NGN amount.');
        return;
      }
    } else {
      percentageBps = percentStringToBps(valueInput);
      if (!percentageBps) {
        setError('Enter a percentage between 0.01% and 100%.');
        return;
      }
    }

    setSubmitting(true);
    try {
      const token = await getAccessToken();
      await apiFetch('/api/v1/rules', {
        method: 'POST',
        token,
        body: {
          name: name.trim(),
          destinationType,
          beneficiaryId: destinationType === 'beneficiary' ? beneficiaryId : null,
          savingsWalletId: destinationType === 'savings' ? savingsWalletId : null,
          ruleType,
          fixedAmountKobo,
          percentageBps,
          priority: prio,
          isActive: true,
        },
      });
      setName('');
      setValueInput('');
      await queryClient.invalidateQueries({ queryKey: ['rules'] });
      await queryClient.invalidateQueries({ queryKey: ['dashboard'] });
    } catch (err) {
      if (err instanceof ApiError && err.code === 'RULE_EXISTS_FOR_DESTINATION') {
        const existingId = typeof err.payload?.existingRuleId === 'string' ? err.payload.existingRuleId : null;
        const found = existingId ? existingRules.find((r) => r.id === existingId) : undefined;
        if (found) beginEditRule(found);
      }
      setError(err instanceof Error ? err.message : 'Unable to save allocation rule');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSaveEditRule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingRuleId) return;
    setError(null);
    if (editName.trim().length < 2) {
      setError('Rule name must be at least 2 characters.');
      return;
    }
    const prio = Number(editPriority);
    if (!Number.isInteger(prio) || prio < 1 || prio > 10) {
      setError('Priority must be between 1 and 10.');
      return;
    }
    let fixedAmountKobo: number | null = null;
    let percentageBps: number | null = null;
    if (editRuleType === 'fixed') {
      fixedAmountKobo = nairaStringToKobo(editValueInput);
      if (!fixedAmountKobo || fixedAmountKobo <= 0) {
        setError('Enter a positive NGN amount.');
        return;
      }
    } else {
      percentageBps = percentStringToBps(editValueInput);
      if (!percentageBps) {
        setError('Enter a percentage between 0.01% and 100%.');
        return;
      }
    }

    setSavingEdit(true);
    try {
      const token = await getAccessToken();
      await apiFetch(`/api/v1/rules/${editingRuleId}`, {
        method: 'PUT',
        token,
        body: {
          name: editName.trim(),
          ruleType: editRuleType,
          fixedAmountKobo,
          percentageBps,
          priority: prio,
          isActive: editIsActive,
        },
      });
      setEditingRuleId(null);
      await queryClient.invalidateQueries({ queryKey: ['rules'] });
      await queryClient.invalidateQueries({ queryKey: ['dashboard'] });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update rule');
    } finally {
      setSavingEdit(false);
    }
  };

  const handleToggleRule = async (rule: AllocationRule) => {
    setError(null);
    try {
      const token = await getAccessToken();
      await apiFetch(`/api/v1/rules/${rule.id}`, {
        method: 'PUT',
        token,
        body: { isActive: !rule.isActive },
      });
      await queryClient.invalidateQueries({ queryKey: ['rules'] });
      await queryClient.invalidateQueries({ queryKey: ['dashboard'] });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to toggle rule');
    }
  };

  const handleDeleteRule = async (id: string) => {
    setError(null);
    try {
      const token = await getAccessToken();
      await apiFetch(`/api/v1/rules/${id}`, { method: 'DELETE', token });
      if (editingRuleId === id) setEditingRuleId(null);
      await queryClient.invalidateQueries({ queryKey: ['rules'] });
      await queryClient.invalidateQueries({ queryKey: ['dashboard'] });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete rule');
    }
  };

  const pieData = preview
    ? [
        ...preview.items.map((item) => ({
          name: item.ruleName,
          value: Math.round(item.amountKobo / 100),
        })),
        ...(preview.remainingBalanceKobo > 0
          ? [{ name: 'Retained Balance', value: Math.round(preview.remainingBalanceKobo / 100) }]
          : []),
      ]
    : [];

  return (
    <AppShell
      title={focusPreview ? 'Allocation Preview' : 'Allocation Rules & Preview'}
      breadcrumb="Automation / Salary Rules"
    >
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {!focusPreview && (
          <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-6 self-start">
            <h2 className="text-base font-semibold text-slate-900">Create Allocation Rule</h2>
            <p className="mt-1 text-xs text-slate-500">
              Maximum of one split rule per beneficiary or internal wallet. Rules execute by priority order (1 = highest, max 10).
            </p>

            {error && (
              <div className="mt-4 p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-[#DC2626]" role="alert">
                {error}
              </div>
            )}

            <form onSubmit={handleCreateRule} className="mt-5 space-y-4">
              <div>
                <label htmlFor="rule-name" className="block text-sm font-medium text-slate-700">
                  Rule Name
                </label>
                <input
                  id="rule-name"
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. Mother Monthly Support"
                  className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0D7A5F]"
                />
              </div>

              <div>
                <label htmlFor="rule-dest" className="block text-sm font-medium text-slate-700">
                  Destination Type
                </label>
                <select
                  id="rule-dest"
                  value={destinationType}
                  onChange={(e) => setDestinationType(e.target.value as 'beneficiary' | 'savings')}
                  className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                >
                  <option value="beneficiary">Beneficiary Bank Account</option>
                  <option value="savings">PaySplit Internal Wallet</option>
                </select>
              </div>

              {destinationType === 'beneficiary' ? (
                <div>
                  <label htmlFor="rule-ben" className="block text-sm font-medium text-slate-700">
                    Beneficiary
                  </label>
                  <select
                    id="rule-ben"
                    value={beneficiaryId}
                    onChange={(e) => setBeneficiaryId(e.target.value)}
                    className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                  >
                    {(benQuery.data?.beneficiaries ?? []).length === 0 ? (
                      <option value="">No beneficiaries added yet</option>
                    ) : (
                      benQuery.data?.beneficiaries.map((b) => {
                        const taken = usedBeneficiaryIds.has(b.id);
                        return (
                          <option key={b.id} value={b.id}>
                            {b.name} ({b.bankName}){taken ? ' — Rule configured' : ''}
                          </option>
                        );
                      })
                    )}
                  </select>
                </div>
              ) : (
                <div>
                  <label htmlFor="rule-wallet" className="block text-sm font-medium text-slate-700">
                    Internal Wallet
                  </label>
                  <select
                    id="rule-wallet"
                    value={savingsWalletId}
                    onChange={(e) => setSavingsWalletId(e.target.value)}
                    className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                  >
                    {(walletsQuery.data?.wallets ?? []).length === 0 ? (
                      <option value="">No wallets found</option>
                    ) : (
                      walletsQuery.data?.wallets.map((w) => {
                        const taken = usedWalletIds.has(w.id);
                        return (
                          <option key={w.id} value={w.id}>
                            {w.name}{taken ? ' — Rule configured' : ''}
                          </option>
                        );
                      })
                    )}
                  </select>
                </div>
              )}

              {selectedDestinationHasRule && existingRuleForSelectedDestination && (
                <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-950 flex items-center justify-between gap-2">
                  <span>
                    This destination already has a rule (&ldquo;{existingRuleForSelectedDestination.name}&rdquo;).
                  </span>
                  <button
                    type="button"
                    onClick={() => beginEditRule(existingRuleForSelectedDestination)}
                    className="px-2.5 py-1 text-xs font-semibold text-white bg-[#0F172A] rounded-md whitespace-nowrap"
                  >
                    Edit Existing Rule
                  </button>
                </div>
              )}

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="rule-type" className="block text-sm font-medium text-slate-700">
                    Rule Type
                  </label>
                  <select
                    id="rule-type"
                    value={ruleType}
                    onChange={(e) => setRuleType(e.target.value as 'fixed' | 'percentage')}
                    className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="fixed">Fixed Amount (₦)</option>
                    <option value="percentage">Percentage (%)</option>
                  </select>
                </div>

                <div>
                  <label htmlFor="rule-val" className="block text-sm font-medium text-slate-700">
                    {ruleType === 'fixed' ? 'Amount (₦)' : 'Percent (%)'}
                  </label>
                  <input
                    id="rule-val"
                    type="text"
                    value={valueInput}
                    onChange={(e) => setValueInput(e.target.value)}
                    placeholder={ruleType === 'fixed' ? '100000' : '10'}
                    className="mt-1 w-full px-3 py-2 text-sm font-mono tabular-nums border border-slate-300 rounded-lg"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="rule-prio" className="block text-sm font-medium text-slate-700">
                  Execution Priority (1 = highest, 1–10)
                </label>
                <input
                  id="rule-prio"
                  type="number"
                  min={1}
                  max={10}
                  value={priority}
                  onChange={(e) => setPriority(e.target.value)}
                  className="mt-1 w-32 px-3 py-2 text-sm font-mono tabular-nums border border-slate-300 rounded-lg"
                />
              </div>

              <button
                type="submit"
                disabled={submitting || selectedDestinationHasRule}
                className="w-full py-2.5 px-4 text-sm font-semibold text-white bg-[#0D7A5F] hover:bg-[#095C47] disabled:opacity-50 rounded-lg inline-flex items-center justify-center gap-2"
              >
                <Plus className="w-4 h-4" />
                {submitting ? 'Saving Rule...' : 'Save Rule'}
              </button>
            </form>
          </div>
        )}

        <div className={`${focusPreview ? 'lg:col-span-12' : 'lg:col-span-7'} space-y-6`}>
          {!focusPreview && (
            <div className="bg-white border border-slate-200 rounded-xl p-6">
              <h2 className="text-base font-semibold text-slate-900 mb-4">Configured Rules</h2>
              {rulesQuery.isLoading && <LoadingRows count={3} />}
              {rulesQuery.data && rulesQuery.data.rules.length === 0 && (
                <p className="text-sm text-slate-500 py-6 text-center">No allocation rules created yet.</p>
              )}
              {rulesQuery.data && rulesQuery.data.rules.length > 0 && (
                <div className="divide-y divide-slate-100">
                  {rulesQuery.data.rules.map((r) => {
                    const isEditing = editingRuleId === r.id;
                    return (
                      <div key={r.id} className="py-3.5 space-y-3">
                        {isEditing ? (
                          <form onSubmit={handleSaveEditRule} className="p-4 rounded-xl bg-[#F8FAFC] border border-slate-200 space-y-3">
                            <div className="text-xs font-semibold text-slate-700">
                              Editing Rule · {r.destinationLabel}
                            </div>
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                              <input
                                type="text"
                                value={editName}
                                onChange={(e) => setEditName(e.target.value)}
                                className="px-3 py-1.5 text-sm border border-slate-300 rounded-lg bg-white"
                                aria-label="Edit rule name"
                              />
                              <select
                                value={editRuleType}
                                onChange={(e) => setEditRuleType(e.target.value as 'fixed' | 'percentage')}
                                className="px-3 py-1.5 text-sm border border-slate-300 rounded-lg bg-white"
                                aria-label="Edit rule type"
                              >
                                <option value="fixed">Fixed Amount (₦)</option>
                                <option value="percentage">Percentage (%)</option>
                              </select>
                            </div>
                            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-center">
                              <input
                                type="text"
                                value={editValueInput}
                                onChange={(e) => setEditValueInput(e.target.value)}
                                placeholder={editRuleType === 'fixed' ? 'Amount (₦)' : 'Percent (%)'}
                                className="px-3 py-1.5 text-sm font-mono border border-slate-300 rounded-lg bg-white"
                                aria-label="Edit rule value"
                              />
                              <input
                                type="number"
                                min={1}
                                max={10}
                                value={editPriority}
                                onChange={(e) => setEditPriority(e.target.value)}
                                className="px-3 py-1.5 text-sm font-mono border border-slate-300 rounded-lg bg-white"
                                aria-label="Edit rule priority"
                              />
                              <label className="flex items-center gap-2 text-xs text-slate-700">
                                <input
                                  type="checkbox"
                                  checked={editIsActive}
                                  onChange={(e) => setEditIsActive(e.target.checked)}
                                  className="accent-[#0D7A5F]"
                                />
                                Rule Enabled
                              </label>
                            </div>
                            <div className="flex items-center gap-2">
                              <button
                                type="submit"
                                disabled={savingEdit}
                                className="px-3.5 py-1.5 text-xs font-semibold text-white bg-[#0D7A5F] rounded-lg"
                              >
                                {savingEdit ? 'Saving...' : 'Save Rule Changes'}
                              </button>
                              <button
                                type="button"
                                onClick={() => setEditingRuleId(null)}
                                className="px-3 py-1.5 text-xs text-slate-600"
                              >
                                Cancel
                              </button>
                            </div>
                          </form>
                        ) : (
                          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                            <div>
                              <div className="flex items-center gap-2">
                                <span className="text-xs font-mono text-slate-500">P{r.priority}</span>
                                <span className="text-sm font-semibold text-slate-900">{r.name}</span>
                              </div>
                              <div className="text-xs text-slate-500 mt-0.5">
                                {r.destinationLabel} ·{' '}
                                {r.ruleType === 'fixed' ? 'Fixed' : 'Percentage of gross'}
                              </div>
                            </div>
                            <div className="flex items-center gap-2">
                              <span className="text-sm font-mono tabular-nums font-semibold text-slate-900 mr-1">
                                {r.ruleType === 'fixed'
                                  ? formatNgn(r.fixedAmountKobo ?? 0)
                                  : formatBpsAsPercent(r.percentageBps)}
                              </span>
                              <button
                                type="button"
                                onClick={() => beginEditRule(r)}
                                className="p-1.5 text-slate-500 hover:text-slate-900 border border-slate-200 rounded-md"
                                aria-label={`Edit ${r.name}`}
                              >
                                <Pencil className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleToggleRule(r)}
                                className={`px-2.5 py-1 text-xs font-medium rounded-md border ${
                                  r.isActive
                                    ? 'border-emerald-200 text-[#16A34A] bg-emerald-50'
                                    : 'border-slate-200 text-slate-500 bg-slate-50'
                                }`}
                              >
                                {r.isActive ? 'Enabled' : 'Disabled'}
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleDeleteRule(r.id)}
                                className="p-1.5 text-slate-400 hover:text-[#DC2626]"
                                aria-label={`Delete ${r.name}`}
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* Live Allocation Preview */}
          <div className="bg-white border border-slate-200 rounded-xl p-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-200">
              <div>
                <h2 className="text-base font-semibold text-slate-900">Allocation Preview Simulator</h2>
                <p className="text-xs text-slate-500">
                  Evaluates rules in priority order. Unfundable rules are skipped and remainder stays in your salary account.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={previewSalaryInput}
                  onChange={(e) => setPreviewSalaryInput(e.target.value)}
                  className="w-36 px-3 py-1.5 text-sm font-mono tabular-nums border border-slate-300 rounded-lg"
                  aria-label="Preview salary in NGN"
                />
                <button
                  type="button"
                  onClick={() => void runPreview()}
                  className="px-3 py-1.5 text-xs font-semibold text-white bg-[#0F172A] rounded-lg whitespace-nowrap"
                >
                  Recalculate
                </button>
              </div>
            </div>

            {preview && (
              <div className="mt-5 space-y-5">
                {!preview.isValid && (
                  <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-[#DC2626] space-y-1">
                    {preview.validationErrors.map((err, i) => (
                      <div key={i}>{err}</div>
                    ))}
                  </div>
                )}

                {preview.skippedInsufficientFundsCount > 0 && (
                  <div className="p-3.5 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900 space-y-2">
                    <div className="flex items-center gap-2 font-semibold">
                      <AlertTriangle className="w-4 h-4 text-[#D97706] shrink-0" />
                      <span>
                        {preview.skippedInsufficientFundsCount} rule(s) skipped due to insufficient remaining salary
                      </span>
                    </div>
                    <div className="divide-y divide-amber-200/60">
                      {preview.skippedItems.map((s) => (
                        <div key={s.ruleId} className="py-1.5 flex items-center justify-between gap-2">
                          <div>
                            <span className="font-medium">P{s.priority} · {s.ruleName}</span>
                            {s.skipReason && <span className="block text-amber-800">{s.skipReason}</span>}
                          </div>
                          <span className="font-mono tabular-nums font-semibold">
                            {formatNgn(s.amountKobo)} (Skipped)
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div className="p-3 bg-[#F8FAFC] rounded-lg border border-slate-200">
                    <div className="text-xs text-slate-500">Incoming Salary</div>
                    <div className="mt-1 text-base font-bold font-mono tabular-nums">
                      {formatNgn(preview.grossSalaryKobo)}
                    </div>
                  </div>
                  <div className="p-3 bg-[#F8FAFC] rounded-lg border border-slate-200">
                    <div className="text-xs text-slate-500">Total Allocated</div>
                    <div className="mt-1 text-base font-bold font-mono tabular-nums text-[#0D7A5F]">
                      {formatNgn(preview.totalAllocatedKobo)}
                    </div>
                  </div>
                  <div className="p-3 bg-[#F8FAFC] rounded-lg border border-slate-200">
                    <div className="text-xs text-slate-500">Remaining Balance</div>
                    <div className="mt-1 text-base font-bold font-mono tabular-nums">
                      {formatNgn(preview.remainingBalanceKobo)}
                    </div>
                  </div>
                </div>

                {pieData.length > 0 && (
                  <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-center">
                    <div className="md:col-span-5 h-48">
                      <ResponsiveContainer width="100%" height="100%">
                        <PieChart>
                          <Pie data={pieData} dataKey="value" nameKey="name" innerRadius={42} outerRadius={74}>
                            {pieData.map((_, idx) => (
                              <Cell key={idx} fill={CHART_COLORS[idx % CHART_COLORS.length]} />
                            ))}
                          </Pie>
                          <Tooltip />
                        </PieChart>
                      </ResponsiveContainer>
                    </div>
                    <div className="md:col-span-7 divide-y divide-slate-100 text-sm">
                      {preview.items.map((item) => (
                        <div key={item.ruleId} className="py-2 flex justify-between gap-2">
                          <div>
                            <div className="font-medium text-slate-900">P{item.priority} · {item.ruleName}</div>
                            <div className="text-xs text-slate-500">{item.destinationLabel}</div>
                          </div>
                          <div className="font-mono tabular-nums font-semibold text-slate-900">
                            {formatNgn(item.amountKobo)}
                          </div>
                        </div>
                      ))}
                      <div className="py-2 flex justify-between gap-2 text-[#0D7A5F] font-medium">
                        <span>Retained Collection Balance</span>
                        <span className="font-mono tabular-nums">{formatNgn(preview.remainingBalanceKobo)}</span>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </AppShell>
  );
}
