import React, { useEffect, useMemo, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Calculator, PauseCircle, PlayCircle, Plus, Trash2 } from 'lucide-react';
import { Cell, Pie, PieChart, ResponsiveContainer, Tooltip } from 'recharts';
import { usePaySplitAuth } from '../lib/authContext.tsx';
import { ApiError, apiFetch } from '../lib/api.ts';
import {
  formatBpsAsPercent,
  formatDateOnly,
  formatDateTime,
  formatNgn,
  koboToNairaInput,
  nairaStringToKobo,
  percentStringToBps,
} from '../lib/format.ts';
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
  fieldCls,
  labelXsCls,
} from '../components/ui.ts';

interface RuleItem {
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
  status: 'active' | 'paused' | 'draft';
  createdAt: string;
}

interface PreviewItem {
  ruleId: string;
  ruleName: string;
  destinationType: 'beneficiary' | 'savings';
  destinationLabel: string;
  amountKobo: number;
  priority: number;
  status: string;
  skipReason?: string;
}

interface PreviewResponse {
  grossSalaryKobo: number;
  totalAllocatedKobo: number;
  remainingBalanceKobo: number;
  totalPercentageBps: number;
  isValid: boolean;
  validationErrors: string[];
  items: PreviewItem[];
  skippedItems: PreviewItem[];
}

interface RuleDetailResponse {
  rule: RuleItem;
  totalAllocatedKobo: number;
  executions: Array<{
    id: string;
    salaryCycleId: string;
    cycleReference: string;
    cycleGrossAmountKobo: number;
    amountKobo: number;
    status: string;
    skipReason: string;
    paymentTransactionId: string | null;
    transferStatus: string | null;
    executedAt: string;
  }>;
}

const SLICE_COLORS = ['#2273cc', '#2e9e5b', '#e8a33d', '#8b5cf6', '#f43f5e', '#14b8a6'];

export function RulesPage({ focusPreview = false }: { focusPreview?: boolean }) {
  const { getAccessToken } = usePaySplitAuth();
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();

  const [statusTab, setStatusTab] = useState<'all' | 'active' | 'paused' | 'draft'>('all');
  const [search, setSearch] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [modalStep, setModalStep] = useState<'configure' | 'review'>('configure');
  const [editingRule, setEditingRule] = useState<RuleItem | null>(null);

  const [name, setName] = useState('');
  const [destinationType, setDestinationType] = useState<'savings' | 'beneficiary'>('savings');
  const [savingsWalletId, setSavingsWalletId] = useState('');
  const [beneficiaryId, setBeneficiaryId] = useState('');
  const [ruleType, setRuleType] = useState<'fixed' | 'percentage'>('fixed');
  const [fixedNaira, setFixedNaira] = useState('100000');
  const [percentStr, setPercentStr] = useState('10');
  const [priority, setPriority] = useState('1');
  const [formError, setFormError] = useState<string | null>(null);
  const [duplicateRuleId, setDuplicateRuleId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const [simSalaryNaira, setSimSalaryNaira] = useState('600000');
  const [simResult, setSimResult] = useState<PreviewResponse | null>(null);

  const rulesQuery = useQuery({
    queryKey: ['rules'],
    queryFn: async () => {
      const token = await getAccessToken();
      return apiFetch<{ rules: RuleItem[] }>('/api/v1/rules', { token });
    },
  });

  const walletsQuery = useQuery({
    queryKey: ['wallets'],
    queryFn: async () => {
      const token = await getAccessToken();
      return apiFetch<{ wallets: Array<{ id: string; name: string; category: string }> }>('/api/v1/wallets', {
        token,
      });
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

  const salaryProfileQuery = useQuery({
    queryKey: ['salary-profile'],
    queryFn: async () => {
      const token = await getAccessToken();
      return apiFetch<{
        expectedSalaryKobo: number;
        payDayOfMonth: number;
        nextExpectedDate: string;
        isExpectedDateAwaited: boolean;
      }>('/api/v1/salary-profile', { token });
    },
  });

  const rules = rulesQuery.data?.rules ?? [];
  const wallets = walletsQuery.data?.wallets ?? [];
  const beneficiaries = benQuery.data?.beneficiaries ?? [];

  useEffect(() => {
    const exp = salaryProfileQuery.data?.expectedSalaryKobo;
    if (exp && exp > 0) {
      setSimSalaryNaira(koboToNairaInput(exp));
    }
  }, [salaryProfileQuery.data?.expectedSalaryKobo]);

  // Pre-open modal when arriving via ?walletId=... or ?beneficiaryId=... or ?edit=...
  useEffect(() => {
    const qWallet = searchParams.get('walletId');
    const qBen = searchParams.get('beneficiaryId');
    const qEdit = searchParams.get('edit');
    if (qEdit && rules.length > 0) {
      const target = rules.find((r) => r.id === qEdit);
      if (target) openEdit(target);
      searchParams.delete('edit');
      setSearchParams(searchParams, { replace: true });
    } else if (qWallet) {
      setEditingRule(null);
      setDestinationType('savings');
      setSavingsWalletId(qWallet);
      setModalStep('configure');
      setFormError(null);
      setDuplicateRuleId(null);
      setModalOpen(true);
      searchParams.delete('walletId');
      setSearchParams(searchParams, { replace: true });
    } else if (qBen) {
      setEditingRule(null);
      setDestinationType('beneficiary');
      setBeneficiaryId(qBen);
      setModalStep('configure');
      setFormError(null);
      setDuplicateRuleId(null);
      setModalOpen(true);
      searchParams.delete('beneficiaryId');
      setSearchParams(searchParams, { replace: true });
    }
  }, [searchParams, setSearchParams, rules]);

  const openCreate = () => {
    setEditingRule(null);
    setName('');
    setDestinationType('savings');
    setSavingsWalletId(wallets[0]?.id ?? '');
    setBeneficiaryId(beneficiaries[0]?.id ?? '');
    setRuleType('fixed');
    setFixedNaira('100000');
    setPercentStr('10');
    setPriority(String(Math.min(10, rules.length + 1)));
    setFormError(null);
    setDuplicateRuleId(null);
    setModalStep('configure');
    setModalOpen(true);
  };

  function openEdit(r: RuleItem) {
    setEditingRule(r);
    setName(r.name);
    setDestinationType(r.destinationType);
    setSavingsWalletId(r.savingsWalletId ?? wallets[0]?.id ?? '');
    setBeneficiaryId(r.beneficiaryId ?? beneficiaries[0]?.id ?? '');
    setRuleType(r.ruleType);
    setFixedNaira(r.fixedAmountKobo ? koboToNairaInput(r.fixedAmountKobo) : '50000');
    setPercentStr(r.percentageBps ? String(r.percentageBps / 100) : '10');
    setPriority(String(r.priority));
    setFormError(null);
    setDuplicateRuleId(null);
    setModalStep('configure');
    setModalOpen(true);
  }

  const saveRuleMutation = useMutation({
    mutationFn: async (status: 'active' | 'draft') => {
      const token = await getAccessToken();
      const fixedAmountKobo = ruleType === 'fixed' ? nairaStringToKobo(fixedNaira) : null;
      const percentageBps = ruleType === 'percentage' ? percentStringToBps(percentStr) : null;
      const pri = Number(priority);
      if (!Number.isInteger(pri) || pri < 1 || pri > 10) {
        throw new Error('Priority must be between 1 and 10.');
      }
      if (ruleType === 'fixed' && (!fixedAmountKobo || fixedAmountKobo <= 0)) {
        throw new Error('Enter a valid fixed amount in NGN.');
      }
      if (ruleType === 'percentage' && (!percentageBps || percentageBps <= 0)) {
        throw new Error('Enter a valid percentage between 0.01% and 100%.');
      }
      const payload = {
        name: name.trim(),
        destinationType,
        savingsWalletId: destinationType === 'savings' ? savingsWalletId || null : null,
        beneficiaryId: destinationType === 'beneficiary' ? beneficiaryId || null : null,
        ruleType,
        fixedAmountKobo,
        percentageBps,
        priority: pri,
        status,
      };
      if (editingRule) {
        return apiFetch(`/api/v1/rules/${editingRule.id}`, { method: 'PUT', token, body: payload });
      }
      return apiFetch('/api/v1/rules', { method: 'POST', token, body: payload });
    },
    onSuccess: (_res, status) => {
      setModalOpen(false);
      setFeedback(`Split rule ${editingRule ? 'updated' : status === 'draft' ? 'saved as draft' : 'activated'}.`);
      void queryClient.invalidateQueries({ queryKey: ['rules'] });
      void queryClient.invalidateQueries({ queryKey: ['dashboard'] });
    },
    onError: (err) => {
      if (err instanceof ApiError && err.code === 'RULE_EXISTS_FOR_DESTINATION') {
        setDuplicateRuleId(typeof err.payload?.existingRuleId === 'string' ? err.payload.existingRuleId : null);
      }
      setFormError(err instanceof Error ? err.message : 'Unable to save rule.');
    },
  });

  const statusToggleMutation = useMutation({
    mutationFn: async (r: RuleItem) => {
      const token = await getAccessToken();
      const nextStatus = r.status === 'active' ? 'paused' : 'active';
      return apiFetch(`/api/v1/rules/${r.id}`, {
        method: 'PUT',
        token,
        body: { status: nextStatus },
      });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['rules'] });
      void queryClient.invalidateQueries({ queryKey: ['dashboard'] });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      const token = await getAccessToken();
      return apiFetch(`/api/v1/rules/${id}`, { method: 'DELETE', token });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['rules'] });
      void queryClient.invalidateQueries({ queryKey: ['dashboard'] });
    },
  });

  const runPreview = async () => {
    const kobo = nairaStringToKobo(simSalaryNaira);
    if (!kobo || kobo <= 0) return;
    const token = await getAccessToken();
    const res = await apiFetch<PreviewResponse>('/api/v1/allocations/preview', {
      method: 'POST',
      token,
      body: { grossSalaryKobo: kobo },
    });
    setSimResult(res);
  };

  useEffect(() => {
    if (rulesQuery.isSuccess) {
      void runPreview();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rulesQuery.data, simSalaryNaira]);

  const filteredRules = useMemo(() => {
    return rules.filter((r) => {
      const st = r.status || (r.isActive ? 'active' : 'paused');
      if (statusTab !== 'all' && st !== statusTab) return false;
      if (search.trim()) {
        const q = search.trim().toLowerCase();
        return r.name.toLowerCase().includes(q) || r.destinationLabel.toLowerCase().includes(q);
      }
      return true;
    });
  }, [rules, statusTab, search]);

  const expectedKobo = salaryProfileQuery.data?.expectedSalaryKobo || 0;

  return (
    <AppShell
      title="Split Rules"
      breadcrumb="Automate fixed & percentage salary allocations in priority order (1 = highest)"
      action={
        <div className="flex items-center gap-2">
          <Link to="/cycles" className={btnSecondarySmCls}>
            Salary Cycles
          </Link>
          <button type="button" onClick={openCreate} className={btnPrimarySmCls}>
            <Plus className="w-4 h-4" />
            Add New Rule
          </button>
        </div>
      }
    >
      <div className="space-y-6">
        {feedback && <div className={alertSuccessCls}>{feedback}</div>}

        {/* Monthly Salary Baseline Card matching 23.10.40.png */}
        <div className={cardCls}>
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-4">
            <div>
              <h2 className="text-base font-bold text-ink">Monthly Salary Baseline</h2>
              <p className="text-xs text-ink-3">
                Expected monthly salary:{' '}
                <strong className="text-ink tabular-nums">
                  {expectedKobo > 0 ? formatNgn(expectedKobo) : 'Not set (simulating ₦600,000.00)'}
                </strong>
                {salaryProfileQuery.data?.nextExpectedDate && (
                  <> • Next payday: {formatDateOnly(salaryProfileQuery.data.nextExpectedDate)}</>
                )}
                {salaryProfileQuery.data?.isExpectedDateAwaited && (
                  <span className="ml-2 font-semibold text-warning-text">• Expected — awaiting deposit</span>
                )}
              </p>
            </div>
            <Link to="/settings/salary" className="text-xs font-semibold text-brand-text hover:underline">
              Edit Salary Baseline →
            </Link>
          </div>

          {simResult && (
            <div className="space-y-3">
              <div className="h-3.5 rounded-full bg-subtle overflow-hidden flex border border-line">
                {simResult.items.map((item, idx) => {
                  const widthPct =
                    simResult.grossSalaryKobo > 0
                      ? (item.amountKobo / simResult.grossSalaryKobo) * 100
                      : 0;
                  return (
                    <div
                      key={item.ruleId}
                      style={{ width: `${widthPct}%`, backgroundColor: SLICE_COLORS[idx % SLICE_COLORS.length] }}
                      title={`${item.ruleName}: ${formatNgn(item.amountKobo)}`}
                    />
                  );
                })}
              </div>
              <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
                <span className="text-ink-2">
                  Total Allocated:{' '}
                  <strong className="text-ink tabular-nums">{formatNgn(simResult.totalAllocatedKobo)}</strong>
                </span>
                <span className="text-ink-2">
                  Spend Account Remainder:{' '}
                  <strong className="text-ink tabular-nums">{formatNgn(simResult.remainingBalanceKobo)}</strong>
                </span>
              </div>
            </div>
          )}
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Rules Table */}
          <div className={`${cardCls} lg:col-span-7`}>
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
              <div className="inline-flex rounded-lg border border-line bg-subtle p-1 self-start">
                {(
                  [
                    ['all', 'All'],
                    ['active', 'Active'],
                    ['paused', 'Paused'],
                    ['draft', 'Draft'],
                  ] as const
                ).map(([k, label]) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setStatusTab(k)}
                    className={`px-3 py-1 rounded-md text-xs font-semibold ${
                      statusTab === k ? 'bg-surface text-ink shadow-xs' : 'text-ink-3 hover:text-ink'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <SearchField value={search} onChange={setSearch} placeholder="Search rules..." className="w-full sm:w-52" />
            </div>

            {rulesQuery.isLoading ? (
              <LoadingRows count={4} />
            ) : filteredRules.length === 0 ? (
              <div className="py-12 text-center text-xs text-ink-3 border border-dashed border-line rounded-xl">
                No split rules in this filter. Click &ldquo;+ Add New Rule&rdquo; to automate your salary.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-line text-left text-xs text-ink-3">
                      <th className="py-2 pr-2 font-medium">Priority</th>
                      <th className="py-2 pr-3 font-medium">Rule &amp; Destination</th>
                      <th className="py-2 pr-3 font-medium">Allocation</th>
                      <th className="py-2 pr-3 font-medium">Status</th>
                      <th className="py-2 text-right font-medium">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {filteredRules.map((r) => (
                      <tr key={r.id} className="hover:bg-hover/35">
                        <td className="py-3 pr-2 font-mono text-xs font-bold text-ink">P{r.priority}</td>
                        <td className="py-3 pr-3">
                          <Link to={`/rules/${r.id}`} className="font-semibold text-ink hover:text-brand-text">
                            {r.name}
                          </Link>
                          <div className="text-xs text-ink-3">
                            {r.destinationType === 'savings' ? 'Wallet' : 'Beneficiary'} • {r.destinationLabel}
                          </div>
                        </td>
                        <td className="py-3 pr-3 font-semibold text-ink tabular-nums whitespace-nowrap">
                          {r.ruleType === 'fixed'
                            ? formatNgn(r.fixedAmountKobo ?? 0)
                            : formatBpsAsPercent(r.percentageBps)}
                        </td>
                        <td className="py-3 pr-3">
                          <StatusText status={r.status || (r.isActive ? 'active' : 'paused')} />
                        </td>
                        <td className="py-3 text-right">
                          <div className="inline-flex items-center gap-2 text-xs">
                            <button
                              type="button"
                              onClick={() => statusToggleMutation.mutate(r)}
                              title={r.status === 'active' ? 'Pause rule' : 'Activate rule'}
                              className="text-ink-2 hover:text-ink"
                            >
                              {r.status === 'active' ? (
                                <PauseCircle className="w-4 h-4" />
                              ) : (
                                <PlayCircle className="w-4 h-4 text-brand-text" />
                              )}
                            </button>
                            <button type="button" onClick={() => openEdit(r)} className="text-brand-text hover:underline">
                              Edit
                            </button>
                            <button
                              type="button"
                              onClick={() => deleteMutation.mutate(r.id)}
                              className="text-danger-text hover:text-danger"
                              aria-label={`Delete ${r.name}`}
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Allocation Simulator Card */}
          <div className={`${cardCls} lg:col-span-5 ${focusPreview ? 'ring-2 ring-brand' : ''}`}>
            <div className="flex items-center gap-2 mb-3">
              <Calculator className="w-4 h-4 text-brand-text" />
              <h2 className="text-base font-bold text-ink">Allocation Simulator</h2>
            </div>
            <div>
              <label className={labelXsCls}>Test Incoming Salary (NGN)</label>
              <input
                value={simSalaryNaira}
                onChange={(e) => setSimSalaryNaira(e.target.value)}
                className={fieldCls}
              />
            </div>

            {simResult && (
              <div className="mt-4 space-y-3">
                <div className="h-44">
                  <ResponsiveContainer width="100%" height="100%">
                    <PieChart>
                      <Pie
                        data={[
                          ...simResult.items.map((it, idx) => ({
                            name: it.ruleName,
                            value: Math.round(it.amountKobo / 100),
                            color: SLICE_COLORS[idx % SLICE_COLORS.length],
                          })),
                          ...(simResult.remainingBalanceKobo > 0
                            ? [
                                {
                                  name: 'Salary Remainder',
                                  value: Math.round(simResult.remainingBalanceKobo / 100),
                                  color: '#93aec4',
                                },
                              ]
                            : []),
                        ]}
                        dataKey="value"
                        nameKey="name"
                        innerRadius={42}
                        outerRadius={66}
                        stroke="none"
                      >
                        {[
                          ...simResult.items.map((it, idx) => (
                            <Cell key={it.ruleId} fill={SLICE_COLORS[idx % SLICE_COLORS.length]} />
                          )),
                          ...(simResult.remainingBalanceKobo > 0 ? [<Cell key="rem" fill="#93aec4" />] : []),
                        ]}
                      </Pie>
                      <Tooltip formatter={(val) => formatNgn(Number(val ?? 0) * 100)} />
                    </PieChart>
                  </ResponsiveContainer>
                </div>

                {simResult.skippedItems.length > 0 && (
                  <div className={alertWarningCls}>
                    <div className="font-semibold">Skipped due to insufficient funds:</div>
                    {simResult.skippedItems.map((s) => (
                      <div key={s.ruleId} className="mt-1">
                        P{s.priority} {s.ruleName}: {s.skipReason}
                      </div>
                    ))}
                  </div>
                )}

                <div className="divide-y divide-line rounded-xl border border-line text-xs">
                  {simResult.items.map((item) => (
                    <div key={item.ruleId} className="px-3 py-2 flex items-center justify-between">
                      <span>
                        <strong>P{item.priority}</strong> • {item.ruleName}
                      </span>
                      <span className="font-semibold text-ink tabular-nums">{formatNgn(item.amountKobo)}</span>
                    </div>
                  ))}
                  <div className="px-3 py-2 flex items-center justify-between bg-subtle/50 font-semibold">
                    <span>Remaining in Salary Account</span>
                    <span className="tabular-nums">{formatNgn(simResult.remainingBalanceKobo)}</span>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* 2-Step Create / Edit Split Rule Modal matching 23.10.55.png */}
      {modalOpen && (
        <ModalFrame
          title={editingRule ? 'Edit Split Rule' : 'Create Salary Split Rule'}
          subtitle={
            modalStep === 'configure'
              ? 'Step 1 of 2 • Configure rule priority, destination, and amount'
              : 'Step 2 of 2 • Review rule summary before activating'
          }
          onClose={() => setModalOpen(false)}
        >
          {formError && (
            <div className={`${alertErrorCls} mb-4`}>
              <p>{formError}</p>
              {duplicateRuleId && (
                <button
                  type="button"
                  onClick={() => {
                    const existing = rules.find((r) => r.id === duplicateRuleId);
                    if (existing) openEdit(existing);
                  }}
                  className="mt-1.5 font-semibold underline"
                >
                  Edit Existing Rule Instead →
                </button>
              )}
            </div>
          )}

          {modalStep === 'configure' ? (
            <form
              className="space-y-4"
              onSubmit={(e) => {
                e.preventDefault();
                setFormError(null);
                setModalStep('review');
              }}
            >
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="sm:col-span-2">
                  <label className={labelXsCls}>Rule Name</label>
                  <input
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="e.g. Monthly Rent Vault"
                    className={fieldCls}
                  />
                </div>
                <div>
                  <label className={labelXsCls}>Priority (1–10)</label>
                  <select value={priority} onChange={(e) => setPriority(e.target.value)} className={fieldCls}>
                    {Array.from({ length: 10 }, (_, i) => i + 1).map((p) => (
                      <option key={p} value={String(p)}>
                        P{p} {p === 1 ? '(First)' : ''}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <span className={labelXsCls}>Destination Type</span>
                <div className="mt-1.5 grid grid-cols-2 gap-3">
                  {(
                    [
                      ['savings', 'Move to Wallet'],
                      ['beneficiary', 'Send to Beneficiary'],
                    ] as const
                  ).map(([type, label]) => (
                    <button
                      key={type}
                      type="button"
                      onClick={() => setDestinationType(type)}
                      className={`rounded-xl border px-3.5 py-2.5 text-left text-xs font-semibold transition-all ${
                        destinationType === type
                          ? 'border-brand bg-brand-soft text-brand-text'
                          : 'border-line bg-surface text-ink-2 hover:bg-hover'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              {destinationType === 'savings' ? (
                <div>
                  <label className={labelXsCls}>Target Wallet (max 1 rule per wallet)</label>
                  <select
                    required
                    value={savingsWalletId}
                    onChange={(e) => setSavingsWalletId(e.target.value)}
                    className={fieldCls}
                  >
                    {wallets.map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.name} ({w.category})
                      </option>
                    ))}
                  </select>
                </div>
              ) : (
                <div>
                  <label className={labelXsCls}>Target Beneficiary (max 1 rule per beneficiary)</label>
                  <select
                    required
                    value={beneficiaryId}
                    onChange={(e) => setBeneficiaryId(e.target.value)}
                    className={fieldCls}
                  >
                    {beneficiaries.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name} — {b.bankName}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div>
                <span className={labelXsCls}>Allocation Method</span>
                <div className="mt-1.5 grid grid-cols-2 gap-3">
                  <button
                    type="button"
                    onClick={() => setRuleType('fixed')}
                    className={`rounded-lg border py-2 text-xs font-semibold ${
                      ruleType === 'fixed'
                        ? 'border-brand bg-brand-soft text-brand-text'
                        : 'border-line bg-surface text-ink-2'
                    }`}
                  >
                    Fixed Amount (₦)
                  </button>
                  <button
                    type="button"
                    onClick={() => setRuleType('percentage')}
                    className={`rounded-lg border py-2 text-xs font-semibold ${
                      ruleType === 'percentage'
                        ? 'border-brand bg-brand-soft text-brand-text'
                        : 'border-line bg-surface text-ink-2'
                    }`}
                  >
                    Percentage (%)
                  </button>
                </div>
              </div>

              {ruleType === 'fixed' ? (
                <div>
                  <label className={labelXsCls}>Fixed Amount (NGN)</label>
                  <input
                    required
                    value={fixedNaira}
                    onChange={(e) => setFixedNaira(e.target.value)}
                    placeholder="100000"
                    className={fieldCls}
                  />
                </div>
              ) : (
                <div>
                  <label className={labelXsCls}>Percentage of Gross Salary (%)</label>
                  <input
                    required
                    value={percentStr}
                    onChange={(e) => setPercentStr(e.target.value)}
                    placeholder="15"
                    className={fieldCls}
                  />
                </div>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setModalOpen(false)} className={btnSecondarySmCls}>
                  Cancel
                </button>
                <button type="submit" className={btnPrimarySmCls}>
                  Review Rule →
                </button>
              </div>
            </form>
          ) : (
            <div className="space-y-4">
              <div className="rounded-xl border border-line bg-subtle/60 p-4 space-y-2.5 text-xs">
                <div className="flex justify-between">
                  <span className="text-ink-3">Rule Name</span>
                  <span className="font-semibold text-ink">{name}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-ink-3">Priority Order</span>
                  <span className="font-semibold text-ink">P{priority}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-ink-3">Destination</span>
                  <span className="font-semibold text-ink">
                    {destinationType === 'savings'
                      ? wallets.find((w) => w.id === savingsWalletId)?.name ?? 'Wallet'
                      : beneficiaries.find((b) => b.id === beneficiaryId)?.name ?? 'Beneficiary'}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-ink-3">Allocation</span>
                  <span className="font-bold text-ink tabular-nums">
                    {ruleType === 'fixed'
                      ? formatNgn(nairaStringToKobo(fixedNaira) ?? 0)
                      : `${percentStr}% of incoming salary`}
                  </span>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                <button type="button" onClick={() => setModalStep('configure')} className={btnSecondarySmCls}>
                  ← Edit Configuration
                </button>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={saveRuleMutation.isPending}
                    onClick={() => saveRuleMutation.mutate('draft')}
                    className={btnSecondarySmCls}
                  >
                    Save as Draft
                  </button>
                  <button
                    type="button"
                    disabled={saveRuleMutation.isPending}
                    onClick={() => saveRuleMutation.mutate('active')}
                    className={btnNavySmCls}
                  >
                    {saveRuleMutation.isPending ? 'Saving...' : 'Activate Split Rule'}
                  </button>
                </div>
              </div>
            </div>
          )}
        </ModalFrame>
      )}
    </AppShell>
  );
}

export function RuleDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { getAccessToken } = usePaySplitAuth();
  const queryClient = useQueryClient();

  const detailQuery = useQuery({
    queryKey: ['rule-detail', id],
    enabled: Boolean(id),
    queryFn: async () => {
      const token = await getAccessToken();
      return apiFetch<RuleDetailResponse>(`/api/v1/rules/${id}`, { token });
    },
  });

  const toggleMutation = useMutation({
    mutationFn: async (nextStatus: 'active' | 'paused') => {
      const token = await getAccessToken();
      return apiFetch(`/api/v1/rules/${id}`, {
        method: 'PUT',
        token,
        body: { status: nextStatus },
      });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['rule-detail', id] });
      void queryClient.invalidateQueries({ queryKey: ['rules'] });
    },
  });

  if (detailQuery.isLoading) {
    return (
      <AppShell title="Rule Details">
        <LoadingRows count={4} />
      </AppShell>
    );
  }

  const data = detailQuery.data;
  if (!data) {
    return (
      <AppShell title="Rule Not Found">
        <div className={alertErrorCls}>Unable to load split rule details.</div>
      </AppShell>
    );
  }

  const { rule, totalAllocatedKobo, executions } = data;
  const destPath =
    rule.destinationType === 'savings' && rule.savingsWalletId
      ? `/savings/${rule.savingsWalletId}`
      : rule.beneficiaryId
        ? `/beneficiaries/${rule.beneficiaryId}`
        : '/destinations';

  return (
    <AppShell
      title={rule.name}
      breadcrumb={`Priority P${rule.priority} • ${rule.destinationLabel}`}
      action={
        <div className="flex flex-wrap items-center gap-2">
          <Link to="/rules" className={btnSecondarySmCls}>
            <ArrowLeft className="w-3.5 h-3.5" />
            All Rules
          </Link>
          <button
            type="button"
            disabled={toggleMutation.isPending}
            onClick={() => toggleMutation.mutate(rule.status === 'active' ? 'paused' : 'active')}
            className={btnSecondarySmCls}
          >
            {rule.status === 'active' ? 'Pause Rule' : 'Activate Rule'}
          </button>
          <Link to={destPath} className={btnPrimarySmCls}>
            View Destination →
          </Link>
        </div>
      }
    >
      <div className="space-y-6">
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div className={cardClsSm}>
            <div className="text-xs text-ink-3">Allocation Formula</div>
            <div className="mt-1.5 text-2xl font-bold text-ink tabular-nums">
              {rule.ruleType === 'fixed'
                ? formatNgn(rule.fixedAmountKobo ?? 0)
                : formatBpsAsPercent(rule.percentageBps)}
            </div>
            <div className="mt-1 text-xs text-ink-3 capitalize">{rule.ruleType} rule • Priority P{rule.priority}</div>
          </div>

          <div className={cardClsSm}>
            <div className="text-xs text-ink-3">Total Allocated to Date</div>
            <div className="mt-1.5 text-2xl font-bold text-ink tabular-nums">{formatNgn(totalAllocatedKobo)}</div>
            <div className="mt-1 text-xs text-ink-3">{executions.length} cycle execution record(s)</div>
          </div>

          <div className={cardClsSm}>
            <div className="text-xs text-ink-3">Current Status</div>
            <div className="mt-2">
              <StatusText status={rule.status} />
            </div>
            <div className="mt-2 text-xs text-ink-3">Created {formatDateOnly(rule.createdAt)}</div>
          </div>
        </div>

        <div className={cardCls}>
          <h2 className="text-base font-bold text-ink mb-4">Cycle Execution History</h2>
          {executions.length === 0 ? (
            <div className="py-10 text-center text-xs text-ink-3 border border-dashed border-line rounded-xl">
              This rule has not executed on a salary cycle yet.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-line text-left text-xs text-ink-3">
                    <th className="py-2 pr-3 font-medium">Executed At</th>
                    <th className="py-2 pr-3 font-medium">Salary Cycle</th>
                    <th className="py-2 pr-3 font-medium">Cycle Gross</th>
                    <th className="py-2 pr-3 font-medium">Allocated</th>
                    <th className="py-2 pr-3 font-medium">Status</th>
                    <th className="py-2 text-right font-medium">Transaction</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {executions.map((ex) => (
                    <tr key={ex.id}>
                      <td className="py-2.5 pr-3 text-xs text-ink-3">{formatDateTime(ex.executedAt)}</td>
                      <td className="py-2.5 pr-3 font-mono text-xs text-ink-2">
                        <Link to={`/cycles/${ex.salaryCycleId}`} className="hover:underline text-brand-text">
                          {ex.cycleReference}
                        </Link>
                      </td>
                      <td className="py-2.5 pr-3 text-xs text-ink-2 tabular-nums">
                        {formatNgn(ex.cycleGrossAmountKobo)}
                      </td>
                      <td className="py-2.5 pr-3 font-semibold text-ink tabular-nums">{formatNgn(ex.amountKobo)}</td>
                      <td className="py-2.5 pr-3">
                        <StatusText status={ex.status} />
                        {ex.skipReason && <div className="text-[11px] text-warning-text mt-0.5">{ex.skipReason}</div>}
                      </td>
                      <td className="py-2.5 text-right text-xs">
                        {ex.paymentTransactionId ? (
                          <Link
                            to={`/transactions/${ex.paymentTransactionId}`}
                            className="font-semibold text-brand-text hover:underline"
                          >
                            View Ledger →
                          </Link>
                        ) : (
                          '—'
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </AppShell>
  );
}
