import React, { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Check, Copy, Edit3, Eye, EyeOff, Plus, Trash2 } from 'lucide-react';
import { usePaySplitAuth } from '../lib/authContext.tsx';
import { ApiError, apiFetch } from '../lib/api.ts';
import { formatBpsAsPercent, formatDateOnly, formatDateTime, formatNgn } from '../lib/format.ts';
import { AppShell, LoadingRows, ModalFrame, SearchField, StatusText } from '../components/AppShell.tsx';
import {
  alertErrorCls,
  alertWarningCls,
  btnDangerCls,
  btnPrimarySmCls,
  btnSecondarySmCls,
  cardCls,
  cardClsSm,
  fieldCls,
  labelXsCls,
} from '../components/ui.ts';

const BENEFICIARY_CATEGORIES = [
  'Family',
  'Personal',
  'Rent',
  'Utilities',
  'Education',
  'Bills',
  'Friends',
  'Business',
  'Other',
] as const;

interface BankItem {
  code: string;
  name: string;
}

interface BeneficiaryRecord {
  id: string;
  name: string;
  category: string;
  relationship: string;
  narration: string;
  bankCode: string;
  bankName: string;
  accountNumber: string;
  accountNumberMasked: string;
  accountName: string;
  isVerified: boolean;
  isActive: boolean;
  linkedRulesCount?: number;
  createdAt: string;
}

interface BeneficiaryDetailResponse {
  beneficiary: BeneficiaryRecord;
  stats: {
    totalAllocatedKobo: number;
    pendingKobo: number;
    transferCount: number;
  };
  linkedRule: {
    id: string;
    name: string;
    ruleType: 'fixed' | 'percentage';
    fixedAmountKobo: number | null;
    percentageBps: number | null;
    priority: number;
    status: string;
  } | null;
  transactions: Array<{
    id: string;
    amountKobo: number;
    status: string;
    providerReference: string;
    createdAt: string;
  }>;
}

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

export function BeneficiariesPage() {
  const { getAccessToken } = usePaySplitAuth();
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  const [tab, setTab] = useState<'all' | 'active' | 'paused'>('all');
  const [search, setSearch] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<BeneficiaryRecord | null>(null);

  const [bankCode, setBankCode] = useState('058');
  const [accountNumber, setAccountNumber] = useState('');
  const [accountName, setAccountName] = useState('');
  const [name, setName] = useState('');
  const [category, setCategory] = useState<(typeof BENEFICIARY_CATEGORIES)[number]>('Family');
  const [narration, setNarration] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [resolving, setResolving] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<BeneficiaryRecord | null>(null);
  const [forceDeleteNeeded, setForceDeleteNeeded] = useState(false);

  const benQuery = useQuery({
    queryKey: ['beneficiaries'],
    queryFn: async () => {
      const token = await getAccessToken();
      return apiFetch<{ beneficiaries: BeneficiaryRecord[] }>('/api/v1/beneficiaries', { token });
    },
  });

  const banksQuery = useQuery({
    queryKey: ['banks'],
    queryFn: async () => {
      const token = await getAccessToken();
      return apiFetch<{ banks: BankItem[] }>('/api/v1/banks', { token });
    },
  });

  const banks = banksQuery.data?.banks ?? [];

  const openCreateModal = () => {
    setEditing(null);
    setBankCode(banks[0]?.code ?? '058');
    setAccountNumber('');
    setAccountName('');
    setName('');
    setCategory('Family');
    setNarration('');
    setFormError(null);
    setModalOpen(true);
  };

  const openEditModal = (b: BeneficiaryRecord) => {
    setEditing(b);
    setBankCode(b.bankCode);
    setAccountNumber(b.accountNumber);
    setAccountName(b.accountName);
    setName(b.name);
    setCategory((b.category as (typeof BENEFICIARY_CATEGORIES)[number]) || 'Other');
    setNarration(b.narration || '');
    setFormError(null);
    setModalOpen(true);
  };

  const resolveBankAccount = async (acctNum: string, bCode: string) => {
    if (!/^\d{10}$/.test(acctNum) || !bCode) return;
    setResolving(true);
    setFormError(null);
    try {
      const token = await getAccessToken();
      const res = await apiFetch<{ resolved: { accountName: string } }>('/api/v1/beneficiaries/resolve', {
        method: 'POST',
        token,
        body: { accountNumber: acctNum, bankCode: bCode },
      });
      setAccountName(res.resolved.accountName);
      if (!name.trim()) {
        setName(res.resolved.accountName);
      }
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Unable to verify account name.');
    } finally {
      setResolving(false);
    }
  };

  const saveMutation = useMutation({
    mutationFn: async (andRule: boolean) => {
      const token = await getAccessToken();
      const bankName = banks.find((b) => b.code === bankCode)?.name ?? bankCode;
      const body = {
        name: name.trim(),
        category,
        narration: narration.trim(),
        bankCode,
        bankName,
        accountNumber: accountNumber.trim(),
        accountName: accountName.trim() || undefined,
      };
      if (editing) {
        const res = await apiFetch<{ beneficiary: BeneficiaryRecord }>(`/api/v1/beneficiaries/${editing.id}`, {
          method: 'PUT',
          token,
          body,
        });
        return { beneficiary: res.beneficiary, andRule };
      }
      const res = await apiFetch<{ beneficiary: BeneficiaryRecord }>('/api/v1/beneficiaries', {
        method: 'POST',
        token,
        body,
      });
      return { beneficiary: res.beneficiary, andRule };
    },
    onSuccess: ({ beneficiary, andRule }) => {
      void queryClient.invalidateQueries({ queryKey: ['beneficiaries'] });
      setModalOpen(false);
      if (andRule) {
        navigate(`/rules?beneficiaryId=${beneficiary.id}`);
      }
    },
    onError: (err) => {
      setFormError(err instanceof Error ? err.message : 'Unable to save beneficiary.');
    },
  });

  const toggleActiveMutation = useMutation({
    mutationFn: async (b: BeneficiaryRecord) => {
      const token = await getAccessToken();
      return apiFetch(`/api/v1/beneficiaries/${b.id}`, {
        method: 'PUT',
        token,
        body: { isActive: !b.isActive },
      });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['beneficiaries'] });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async ({ id, force }: { id: string; force: boolean }) => {
      const token = await getAccessToken();
      return apiFetch(`/api/v1/beneficiaries/${id}${force ? '?force=true' : ''}`, {
        method: 'DELETE',
        token,
      });
    },
    onSuccess: () => {
      setDeleteTarget(null);
      setForceDeleteNeeded(false);
      void queryClient.invalidateQueries({ queryKey: ['beneficiaries'] });
    },
    onError: (err) => {
      if (err instanceof ApiError && err.code === 'DESTINATION_IN_USE') {
        setForceDeleteNeeded(true);
      } else {
        setFormError(err instanceof Error ? err.message : 'Unable to delete beneficiary.');
      }
    },
  });

  const filtered = useMemo(() => {
    const list = benQuery.data?.beneficiaries ?? [];
    return list.filter((b) => {
      if (tab === 'active' && !b.isActive) return false;
      if (tab === 'paused' && b.isActive) return false;
      if (search.trim()) {
        const q = search.trim().toLowerCase();
        return (
          b.name.toLowerCase().includes(q) ||
          b.bankName.toLowerCase().includes(q) ||
          b.category.toLowerCase().includes(q) ||
          b.accountName.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [benQuery.data?.beneficiaries, tab, search]);

  return (
    <AppShell
      title="Destinations"
      breadcrumb="Verified external bank accounts for salary transfers and family support"
      action={
        <div className="flex items-center gap-3 flex-wrap">
          <DestinationTabs active="beneficiaries" />
          <button type="button" onClick={openCreateModal} className={btnPrimarySmCls}>
            <Plus className="w-4 h-4" />
            Add beneficiary
          </button>
        </div>
      }
    >
      <div className={cardCls}>
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
          <div className="inline-flex rounded-lg border border-line bg-subtle p-1 self-start">
            {(
              [
                ['all', 'All'],
                ['active', 'Active'],
                ['paused', 'Paused'],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                onClick={() => setTab(k)}
                className={`px-3 py-1.5 rounded-md text-xs font-semibold ${
                  tab === k ? 'bg-surface text-ink shadow-xs' : 'text-ink-3 hover:text-ink'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
          <SearchField
            value={search}
            onChange={setSearch}
            placeholder="Search beneficiary or bank..."
            className="w-full sm:w-64"
          />
        </div>

        {benQuery.isLoading ? (
          <LoadingRows count={4} />
        ) : filtered.length === 0 ? (
          <div className="py-12 text-center text-sm text-ink-3 border border-dashed border-line rounded-xl">
            No beneficiaries match this filter yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-line text-left text-xs text-ink-3">
                  <th className="py-2.5 pr-3 font-medium">Beneficiary</th>
                  <th className="py-2.5 pr-3 font-medium">Bank &amp; Account</th>
                  <th className="py-2.5 pr-3 font-medium">Category</th>
                  <th className="py-2.5 pr-3 font-medium">Narration</th>
                  <th className="py-2.5 pr-3 font-medium">Status</th>
                  <th className="py-2.5 text-right font-medium">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {filtered.map((b) => (
                  <tr key={b.id} className="hover:bg-hover/35">
                    <td className="py-3 pr-3">
                      <Link to={`/beneficiaries/${b.id}`} className="font-semibold text-ink hover:text-brand-text">
                        {b.name}
                      </Link>
                      <div className="text-xs text-ink-3">{b.accountName}</div>
                    </td>
                    <td className="py-3 pr-3">
                      <div className="text-xs font-medium text-ink">{b.bankName}</div>
                      <div className="font-mono text-xs text-ink-3">{b.accountNumberMasked}</div>
                    </td>
                    <td className="py-3 pr-3 text-xs text-ink-2">{b.category}</td>
                    <td className="py-3 pr-3 text-xs text-ink-3 max-w-[180px] truncate">{b.narration || '—'}</td>
                    <td className="py-3 pr-3">
                      <StatusText status={b.isActive ? 'active' : 'paused'} />
                    </td>
                    <td className="py-3 text-right">
                      <div className="inline-flex items-center gap-2 text-xs">
                        <Link
                          to={`/beneficiaries/${b.id}`}
                          className="font-semibold text-brand-text hover:underline"
                        >
                          View
                        </Link>
                        <button
                          type="button"
                          onClick={() => openEditModal(b)}
                          className="text-ink-2 hover:text-ink font-medium"
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          onClick={() => toggleActiveMutation.mutate(b)}
                          className="text-ink-2 hover:text-ink font-medium"
                        >
                          {b.isActive ? 'Pause' : 'Activate'}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setDeleteTarget(b);
                            setForceDeleteNeeded(false);
                          }}
                          className="text-danger-text hover:underline font-medium"
                        >
                          Delete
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

      {/* Add / Edit Beneficiary Modal matching 23.07.45.png */}
      {modalOpen && (
        <ModalFrame
          title={editing ? 'Edit Beneficiary' : 'Add Recipient'}
          subtitle="Verify NUBAN account details automatically via Paystack sandbox"
          onClose={() => setModalOpen(false)}
        >
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              saveMutation.mutate(false);
            }}
          >
            {formError && <div className={alertErrorCls}>{formError}</div>}

            <div>
              <label className={labelXsCls}>Bank</label>
              <select
                value={bankCode}
                onChange={(e) => {
                  const next = e.target.value;
                  setBankCode(next);
                  if (accountNumber.length === 10) void resolveBankAccount(accountNumber, next);
                }}
                className={fieldCls}
              >
                {banks.map((b) => (
                  <option key={b.code} value={b.code}>
                    {b.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <div className="flex items-center justify-between">
                <label className={labelXsCls}>Account Number (10-digit NUBAN)</label>
                <button
                  type="button"
                  disabled={resolving || accountNumber.length !== 10}
                  onClick={() => void resolveBankAccount(accountNumber, bankCode)}
                  className="text-[11px] font-semibold text-brand-text hover:underline disabled:opacity-40"
                >
                  {resolving ? 'Resolving...' : 'Verify Account'}
                </button>
              </div>
              <input
                required
                maxLength={10}
                value={accountNumber}
                onChange={(e) => {
                  const val = e.target.value.replace(/\D/g, '').slice(0, 10);
                  setAccountNumber(val);
                  if (val.length === 10) void resolveBankAccount(val, bankCode);
                }}
                placeholder="0123456789"
                className={`${fieldCls} font-mono`}
              />
            </div>

            <div>
              <label className={labelXsCls}>Verified Account Name</label>
              <input
                required
                value={accountName}
                onChange={(e) => setAccountName(e.target.value)}
                placeholder="Auto-resolved account holder name"
                className={fieldCls}
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className={labelXsCls}>Display Label</label>
                <input
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. Mum Support"
                  className={fieldCls}
                />
              </div>
              <div>
                <label className={labelXsCls}>Category</label>
                <select
                  value={category}
                  onChange={(e) => setCategory(e.target.value as (typeof BENEFICIARY_CATEGORIES)[number])}
                  className={fieldCls}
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
              <label className={labelXsCls}>Payment Narration / Reference Note (Optional)</label>
              <input
                value={narration}
                onChange={(e) => setNarration(e.target.value)}
                placeholder="e.g. Monthly upkeep allowance"
                className={fieldCls}
              />
            </div>

            <div className="pt-2 grid grid-cols-2 gap-3">
              <button type="submit" disabled={saveMutation.isPending} className={btnSecondarySmCls}>
                {saveMutation.isPending ? 'Saving...' : 'Save Beneficiary'}
              </button>
              <button
                type="button"
                disabled={saveMutation.isPending}
                onClick={() => saveMutation.mutate(true)}
                className={btnPrimarySmCls}
              >
                Save &amp; Create Rule
              </button>
            </div>
          </form>
        </ModalFrame>
      )}

      {/* Delete Confirmation Modal */}
      {deleteTarget && (
        <ModalFrame
          title={forceDeleteNeeded ? 'Beneficiary Linked to Split Rule' : 'Delete Beneficiary?'}
          onClose={() => setDeleteTarget(null)}
        >
          {forceDeleteNeeded ? (
            <div className={alertWarningCls}>
              <strong>{deleteTarget.name}</strong> is currently attached to a salary split rule. Deleting this
              beneficiary will also permanently remove its split rule.
            </div>
          ) : (
            <p className="text-sm text-ink-2">
              Remove <strong>{deleteTarget.name}</strong> ({deleteTarget.accountNumberMasked}) from your recipients list?
            </p>
          )}
          <div className="mt-5 flex justify-end gap-2">
            <button type="button" onClick={() => setDeleteTarget(null)} className={btnSecondarySmCls}>
              Cancel
            </button>
            <button
              type="button"
              disabled={deleteMutation.isPending}
              onClick={() => deleteMutation.mutate({ id: deleteTarget.id, force: forceDeleteNeeded })}
              className={btnDangerCls}
            >
              {forceDeleteNeeded ? 'Delete Beneficiary & Rule' : 'Confirm Delete'}
            </button>
          </div>
        </ModalFrame>
      )}
    </AppShell>
  );
}

export function BeneficiaryDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { getAccessToken } = usePaySplitAuth();
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  const [revealAcct, setRevealAcct] = useState(false);
  const [copied, setCopied] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [editName, setEditName] = useState('');
  const [editCategory, setEditCategory] = useState('Other');
  const [editNarration, setEditNarration] = useState('');
  const [deleteForce, setDeleteForce] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);

  const detailQuery = useQuery({
    queryKey: ['beneficiary-detail', id],
    enabled: Boolean(id),
    queryFn: async () => {
      const token = await getAccessToken();
      return apiFetch<BeneficiaryDetailResponse>(`/api/v1/beneficiaries/${id}`, { token });
    },
  });

  const updateMutation = useMutation({
    mutationFn: async (body: Record<string, unknown>) => {
      const token = await getAccessToken();
      return apiFetch(`/api/v1/beneficiaries/${id}`, { method: 'PUT', token, body });
    },
    onSuccess: () => {
      setEditOpen(false);
      void queryClient.invalidateQueries({ queryKey: ['beneficiary-detail', id] });
      void queryClient.invalidateQueries({ queryKey: ['beneficiaries'] });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async (force: boolean) => {
      const token = await getAccessToken();
      return apiFetch(`/api/v1/beneficiaries/${id}${force ? '?force=true' : ''}`, {
        method: 'DELETE',
        token,
      });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['beneficiaries'] });
      navigate('/beneficiaries');
    },
    onError: (err) => {
      if (err instanceof ApiError && err.code === 'DESTINATION_IN_USE') {
        setDeleteForce(true);
      }
    },
  });

  if (detailQuery.isLoading) {
    return (
      <AppShell title="Beneficiary Details">
        <LoadingRows count={5} />
      </AppShell>
    );
  }

  const data = detailQuery.data;
  if (!data) {
    return (
      <AppShell title="Beneficiary Not Found">
        <div className={alertErrorCls}>Unable to load beneficiary record.</div>
      </AppShell>
    );
  }

  const { beneficiary, stats, linkedRule, transactions } = data;

  const copyAcct = () => {
    void navigator.clipboard.writeText(beneficiary.accountNumber);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  return (
    <AppShell
      title={beneficiary.name}
      breadcrumb={`${beneficiary.category} Beneficiary • ${beneficiary.bankName}`}
      action={
        <div className="flex flex-wrap items-center gap-2">
          <Link to="/beneficiaries" className={btnSecondarySmCls}>
            <ArrowLeft className="w-3.5 h-3.5" />
            Beneficiaries
          </Link>
          <button
            type="button"
            onClick={() => {
              setEditName(beneficiary.name);
              setEditCategory(beneficiary.category);
              setEditNarration(beneficiary.narration || '');
              setEditOpen(true);
            }}
            className={btnSecondarySmCls}
          >
            <Edit3 className="w-3.5 h-3.5" />
            Edit
          </button>
          <button
            type="button"
            onClick={() => {
              setDeleteForce(false);
              setDeleteOpen(true);
            }}
            className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-danger-line bg-danger-soft px-3 py-2 text-xs font-semibold text-danger-text hover:bg-danger-line/40"
          >
            <Trash2 className="w-3.5 h-3.5" />
            Delete
          </button>
        </div>
      }
    >
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left Column matching 23.07.13.png (NO verification status badge under account details) */}
        <div className="lg:col-span-5 space-y-4">
          <div className={cardClsSm}>
            <div className="text-xs text-ink-3">Total Allocated</div>
            <div className="mt-1.5 text-2xl font-bold text-ink tabular-nums">
              {formatNgn(stats.totalAllocatedKobo)}
            </div>
            <div className="mt-1 text-xs text-ink-3">
              Across {stats.transferCount} transfer{stats.transferCount === 1 ? '' : 's'}
              {stats.pendingKobo > 0 ? ` • Pending ${formatNgn(stats.pendingKobo)}` : ''}
            </div>
          </div>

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
                  Manage Rule →
                </Link>
              </div>
            ) : (
              <div className="mt-3 space-y-3 text-xs text-ink-3">
                <p>No split rule is attached to this recipient yet.</p>
                <Link to={`/rules?beneficiaryId=${beneficiary.id}`} className={btnPrimarySmCls + ' w-full'}>
                  + Create Split Rule
                </Link>
              </div>
            )}
          </div>

          <div className={cardClsSm}>
            <h2 className="text-sm font-bold text-ink mb-3">Account Details</h2>
            <dl className="space-y-3 text-xs">
              <div className="flex items-center justify-between gap-2">
                <dt className="text-ink-3">Account Number</dt>
                <dd className="flex items-center gap-2 font-mono font-semibold text-ink">
                  <span>{revealAcct ? beneficiary.accountNumber : beneficiary.accountNumberMasked}</span>
                  <button
                    type="button"
                    onClick={() => setRevealAcct((v) => !v)}
                    className="p-1 text-ink-3 hover:text-ink rounded"
                    aria-label={revealAcct ? 'Mask account number' : 'Reveal account number'}
                  >
                    {revealAcct ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                  </button>
                  <button
                    type="button"
                    onClick={copyAcct}
                    className="p-1 text-ink-3 hover:text-ink rounded"
                    aria-label="Copy account number"
                  >
                    {copied ? <Check className="w-3.5 h-3.5 text-success-text" /> : <Copy className="w-3.5 h-3.5" />}
                  </button>
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-ink-3">Account Name</dt>
                <dd className="font-medium text-ink text-right">{beneficiary.accountName}</dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-ink-3">Bank</dt>
                <dd className="font-medium text-ink text-right">{beneficiary.bankName}</dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-ink-3">Category</dt>
                <dd className="font-medium text-ink text-right">{beneficiary.category}</dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-ink-3">Payment Narration</dt>
                <dd className="font-medium text-ink text-right">{beneficiary.narration || '—'}</dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-ink-3">Added</dt>
                <dd className="text-ink-2 text-right">{formatDateOnly(beneficiary.createdAt)}</dd>
              </div>
            </dl>
          </div>
        </div>

        {/* Right Column: Transfer History */}
        <div className={`${cardCls} lg:col-span-7`}>
          <h2 className="text-base font-bold text-ink mb-4">Transfer History</h2>
          {transactions.length === 0 ? (
            <div className="py-12 text-center text-xs text-ink-3 border border-dashed border-line rounded-xl">
              No disbursements have been sent to this beneficiary yet.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-line text-left text-xs text-ink-3">
                    <th className="py-2 pr-3 font-medium">Date</th>
                    <th className="py-2 pr-3 font-medium">Reference</th>
                    <th className="py-2 pr-3 font-medium">Amount</th>
                    <th className="py-2 pr-3 font-medium">Status</th>
                    <th className="py-2 text-right font-medium">Receipt</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {transactions.map((t) => (
                    <tr key={t.id}>
                      <td className="py-2.5 pr-3 text-xs text-ink-3">{formatDateTime(t.createdAt)}</td>
                      <td className="py-2.5 pr-3 font-mono text-xs text-ink-2">{t.providerReference || '—'}</td>
                      <td className="py-2.5 pr-3 font-semibold text-ink tabular-nums">{formatNgn(t.amountKobo)}</td>
                      <td className="py-2.5 pr-3">
                        <StatusText status={t.status} />
                      </td>
                      <td className="py-2.5 text-right space-x-2 text-xs">
                        <Link to={`/transactions/${t.id}`} className="font-semibold text-brand-text hover:underline">
                          Detail
                        </Link>
                        <Link
                          to={`/transactions/${t.id}/receipt`}
                          className="font-medium text-ink-2 hover:text-ink hover:underline"
                        >
                          Receipt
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

      {editOpen && (
        <ModalFrame title="Edit Beneficiary Details" onClose={() => setEditOpen(false)}>
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              updateMutation.mutate({
                name: editName.trim(),
                category: editCategory,
                narration: editNarration.trim(),
              });
            }}
          >
            <div>
              <label className={labelXsCls}>Display Label</label>
              <input required value={editName} onChange={(e) => setEditName(e.target.value)} className={fieldCls} />
            </div>
            <div>
              <label className={labelXsCls}>Category</label>
              <select value={editCategory} onChange={(e) => setEditCategory(e.target.value)} className={fieldCls}>
                {BENEFICIARY_CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelXsCls}>Payment Narration</label>
              <input value={editNarration} onChange={(e) => setEditNarration(e.target.value)} className={fieldCls} />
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

      {deleteOpen && (
        <ModalFrame
          title={deleteForce ? 'Beneficiary Linked to Split Rule' : 'Delete Beneficiary?'}
          onClose={() => setDeleteOpen(false)}
        >
          {deleteForce ? (
            <div className={alertWarningCls}>
              This beneficiary is attached to a split rule. Confirming will permanently remove both the beneficiary and
              its split rule.
            </div>
          ) : (
            <p className="text-sm text-ink-2">
              Are you sure you want to delete <strong>{beneficiary.name}</strong>?
            </p>
          )}
          <div className="mt-5 flex justify-end gap-2">
            <button type="button" onClick={() => setDeleteOpen(false)} className={btnSecondarySmCls}>
              Cancel
            </button>
            <button
              type="button"
              disabled={deleteMutation.isPending}
              onClick={() => deleteMutation.mutate(deleteForce)}
              className={btnDangerCls}
            >
              {deleteForce ? 'Delete Beneficiary & Rule' : 'Delete Beneficiary'}
            </button>
          </div>
        </ModalFrame>
      )}
    </AppShell>
  );
}
