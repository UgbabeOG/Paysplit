import React, { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Play, RotateCcw } from 'lucide-react';
import { usePaySplitAuth } from '../lib/authContext.tsx';
import { apiFetch } from '../lib/api.ts';
import { formatBpsAsPercent, formatDateOnly, formatDateTime, formatNgn } from '../lib/format.ts';
import { AppShell, LoadingRows, StatusText } from '../components/AppShell.tsx';
import { alertErrorSmCls, btnPrimarySmCls, btnSecondarySmCls, cardCls } from '../components/ui.ts';

interface SalaryCycle {
  id: string;
  providerReference: string;
  senderName: string;
  senderBank: string;
  grossAmountKobo: number;
  allocatedAmountKobo: number;
  remainingAmountKobo: number;
  status: string;
  failureReason: string;
  receivedAt: string;
  processedAt: string | null;
}

export function CyclesPage() {
  const { getAccessToken } = usePaySplitAuth();
  const queryClient = useQueryClient();
  const [actionMsg, setActionMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const cyclesQuery = useQuery({
    queryKey: ['salary-cycles'],
    queryFn: async () => {
      const token = await getAccessToken();
      return apiFetch<{ cycles: SalaryCycle[] }>('/api/v1/salary-cycles', { token });
    },
  });

  const profileQuery = useQuery({
    queryKey: ['salary-profile'],
    queryFn: async () => {
      const token = await getAccessToken();
      return apiFetch<{
        employerName: string;
        expectedSalaryKobo: number;
        nextExpectedDate: string;
        isExpectedDateAwaited?: boolean;
      }>('/api/v1/salary-profile', { token });
    },
  });

  const handleProcess = async (cycleId: string) => {
    setBusyId(cycleId);
    setActionMsg(null);
    try {
      const token = await getAccessToken();
      const res = await apiFetch<{ cycleStatus: string }>(`/api/v1/salary-cycles/${cycleId}/process`, {
        method: 'POST',
        token,
      });
      await queryClient.invalidateQueries({ queryKey: ['salary-cycles'] });
      await queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      setActionMsg({ type: 'success', text: `Cycle execution status: ${res.cycleStatus}` });
    } catch (err) {
      setActionMsg({ type: 'error', text: err instanceof Error ? err.message : 'Unable to run split' });
    } finally {
      setBusyId(null);
    }
  };

  return (
    <AppShell
      title="Salary Cycles"
      breadcrumb="Payroll / Upcoming & Historical Salary Cycles"
      action={
        <Link to="/rules" className={btnSecondarySmCls}>
          Manage Split Rules
        </Link>
      }
    >
      {actionMsg && (
        <div
          className={`mb-6 p-3.5 rounded-lg border text-sm ${
            actionMsg.type === 'success'
              ? 'bg-success-soft border-success-line text-success-text'
              : 'bg-danger-soft border-danger-line text-danger-text'
          }`}
          role="alert"
        >
          {actionMsg.text}
        </div>
      )}

      {profileQuery.data && profileQuery.data.expectedSalaryKobo > 0 && (
        <div className="mb-6 bg-surface border border-line rounded-xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 text-xs text-ink-3">
              <span>Upcoming Expected Salary Cycle (Informational Schedule)</span>
              {profileQuery.data.isExpectedDateAwaited && (
                <span className="font-semibold text-warning-text">• Expected — awaiting deposit</span>
              )}
            </div>
            <div className="mt-1 text-base font-semibold text-ink">
              {profileQuery.data.employerName || 'Primary Employer'} · {formatDateOnly(profileQuery.data.nextExpectedDate)}
            </div>
          </div>
          <div className="flex items-center gap-4">
            <div className="text-right">
              <div className="text-xs text-ink-3">Expected Gross</div>
              <div className="text-lg font-bold font-mono tabular-nums text-ink">
                {formatNgn(profileQuery.data.expectedSalaryKobo)}
              </div>
            </div>
            <Link to="/rules/preview" className={btnSecondarySmCls}>
              Preview Split
            </Link>
          </div>
        </div>
      )}

      <div className={cardCls}>
        <h2 className="text-base font-semibold text-ink mb-4">Previous &amp; Active Salary Cycles</h2>

        {cyclesQuery.isLoading && <LoadingRows count={4} />}

        {cyclesQuery.error && (
          <div className={alertErrorSmCls} role="alert">
            {cyclesQuery.error instanceof Error ? cyclesQuery.error.message : 'Unable to load salary cycles'}
          </div>
        )}

        {cyclesQuery.data && cyclesQuery.data.cycles.length === 0 && (
          <div className="py-12 text-center text-sm text-ink-3 border border-dashed border-line rounded-xl">
            No salary credits have arrived yet. Once a verified deposit hits your dedicated collection account, the cycle
            appears here.
          </div>
        )}

        {cyclesQuery.data && cyclesQuery.data.cycles.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-line text-left text-xs text-ink-3">
                  <th scope="col" className="pb-2.5 font-medium">Date</th>
                  <th scope="col" className="pb-2.5 font-medium">Reference / Source</th>
                  <th scope="col" className="pb-2.5 font-medium text-right">Gross</th>
                  <th scope="col" className="pb-2.5 font-medium text-right">Allocated</th>
                  <th scope="col" className="pb-2.5 font-medium text-right">Retained</th>
                  <th scope="col" className="pb-2.5 font-medium">Status</th>
                  <th scope="col" className="pb-2.5 font-medium text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {cyclesQuery.data.cycles.map((c) => (
                  <tr key={c.id} className="hover:bg-hover/40">
                    <td className="py-3 pr-3 text-xs text-ink-2 whitespace-nowrap">
                      {formatDateTime(c.receivedAt)}
                    </td>
                    <td className="py-3 pr-3">
                      <Link to={`/cycles/${c.id}`} className="font-medium text-ink hover:text-brand-text">
                        {c.senderName || 'Salary Deposit'}
                      </Link>
                      <div className="text-xs font-mono text-ink-3">{c.providerReference}</div>
                    </td>
                    <td className="py-3 pr-3 text-right font-mono tabular-nums font-medium">
                      {formatNgn(c.grossAmountKobo)}
                    </td>
                    <td className="py-3 pr-3 text-right font-mono tabular-nums text-brand-text">
                      {formatNgn(c.allocatedAmountKobo)}
                    </td>
                    <td className="py-3 pr-3 text-right font-mono tabular-nums text-ink-2">
                      {formatNgn(c.remainingAmountKobo)}
                    </td>
                    <td className="py-3 pr-3">
                      <StatusText status={c.status} />
                    </td>
                    <td className="py-3 text-right whitespace-nowrap">
                      {c.status !== 'completed' ? (
                        <button
                          type="button"
                          disabled={busyId === c.id}
                          onClick={() => handleProcess(c.id)}
                          className={btnPrimarySmCls}
                        >
                          {c.status === 'received' ? <Play className="w-3 h-3" /> : <RotateCcw className="w-3 h-3" />}
                          {busyId === c.id ? 'Running...' : c.status === 'received' ? 'Run Now' : 'Retry Split'}
                        </button>
                      ) : (
                        <Link to={`/cycles/${c.id}`} className="text-xs font-medium text-brand-text hover:underline">
                          Details
                        </Link>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </AppShell>
  );
}

export function CycleDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { getAccessToken } = usePaySplitAuth();
  const queryClient = useQueryClient();
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const detailQuery = useQuery({
    queryKey: ['salary-cycle', id],
    queryFn: async () => {
      const token = await getAccessToken();
      return apiFetch<{
        cycle: SalaryCycle;
        allocations: Array<{
          id: string;
          ruleName: string;
          destinationType: string;
          ruleType: string;
          percentageBps: number | null;
          amountKobo: number;
          priority: number;
          status: string;
          skipReason?: string;
          paymentTransactionId: string | null;
          transferStatus: string | null;
          providerReference: string | null;
          failureReason: string | null;
          retryCount: number;
        }>;
      }>(`/api/v1/salary-cycles/${id}`, { token });
    },
    enabled: Boolean(id),
  });

  const handleRetry = async () => {
    if (!id) return;
    setBusy(true);
    setMsg(null);
    try {
      const token = await getAccessToken();
      await apiFetch(`/api/v1/salary-cycles/${id}/process`, { method: 'POST', token });
      await queryClient.invalidateQueries({ queryKey: ['salary-cycle', id] });
      setMsg('Cycle split executed safely without duplicating already completed allocations.');
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Unable to run split');
    } finally {
      setBusy(false);
    }
  };

  return (
    <AppShell
      title="Salary Cycle Details"
      breadcrumb="Salary Cycles / Breakdown"
      action={
        <div className="flex items-center gap-2">
          <Link to="/cycles" className={btnSecondarySmCls}>
            <ArrowLeft className="w-3.5 h-3.5" />
            All Cycles
          </Link>
          {detailQuery.data && detailQuery.data.cycle.status !== 'completed' && (
            <button type="button" disabled={busy} onClick={handleRetry} className={btnPrimarySmCls}>
              {busy ? 'Running...' : 'Run Now'}
            </button>
          )}
        </div>
      }
    >
      {detailQuery.isLoading && <LoadingRows count={4} />}
      {detailQuery.error && (
        <div className={`mb-4 ${alertErrorSmCls}`} role="alert">
          {detailQuery.error instanceof Error ? detailQuery.error.message : 'Unable to load cycle breakdown'}
        </div>
      )}
      {msg && (
        <div className="mb-4 p-3 rounded-lg bg-subtle border border-line text-sm text-ink">{msg}</div>
      )}
      {detailQuery.data && (
        <div className="space-y-6">
          <div className="bg-surface border border-line rounded-xl p-6 grid grid-cols-1 sm:grid-cols-4 gap-4">
            <div>
              <div className="text-xs text-ink-3">Gross Salary</div>
              <div className="mt-1 text-lg font-bold font-mono tabular-nums">
                {formatNgn(detailQuery.data.cycle.grossAmountKobo)}
              </div>
            </div>
            <div>
              <div className="text-xs text-ink-3">Allocated</div>
              <div className="mt-1 text-lg font-bold font-mono tabular-nums text-brand-text">
                {formatNgn(detailQuery.data.cycle.allocatedAmountKobo)}
              </div>
            </div>
            <div>
              <div className="text-xs text-ink-3">Retained in Salary Account</div>
              <div className="mt-1 text-lg font-bold font-mono tabular-nums">
                {formatNgn(detailQuery.data.cycle.remainingAmountKobo)}
              </div>
            </div>
            <div>
              <div className="text-xs text-ink-3">Cycle Status</div>
              <div className="mt-1.5">
                <StatusText status={detailQuery.data.cycle.status} />
              </div>
            </div>
          </div>

          <div className={cardCls}>
            <h2 className="text-base font-semibold text-ink mb-4">Allocation Instructions</h2>
            {detailQuery.data.allocations.length === 0 ? (
              <p className="text-sm text-ink-3">No allocations generated yet for this cycle.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-line text-left text-xs text-ink-3">
                      <th scope="col" className="pb-2 font-medium">Rule</th>
                      <th scope="col" className="pb-2 font-medium">Type</th>
                      <th scope="col" className="pb-2 font-medium text-right">Amount</th>
                      <th scope="col" className="pb-2 font-medium">Status</th>
                      <th scope="col" className="pb-2 font-medium text-right">Transaction</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {detailQuery.data.allocations.map((a) => (
                      <tr key={a.id}>
                        <td className="py-3 pr-3 font-medium text-ink">
                          P{a.priority} · {a.ruleName}
                          {a.status === 'skipped_insufficient_funds' && (
                            <div className="text-xs text-warning-text mt-0.5">
                              {a.skipReason ||
                                'Skipped due to insufficient remaining salary; unallocated funds remained in your salary collection account.'}
                            </div>
                          )}
                          {a.failureReason && (
                            <div className="text-xs text-danger-text mt-0.5">{a.failureReason}</div>
                          )}
                        </td>
                        <td className="py-3 pr-3 text-xs text-ink-3">
                          {a.ruleType === 'percentage' ? formatBpsAsPercent(a.percentageBps) : 'Fixed'}
                        </td>
                        <td className="py-3 pr-3 text-right font-mono tabular-nums font-semibold">
                          {formatNgn(a.amountKobo)}
                        </td>
                        <td className="py-3 pr-3">
                          <StatusText status={a.transferStatus || a.status} />
                        </td>
                        <td className="py-3 text-right">
                          {a.paymentTransactionId ? (
                            <Link
                              to={`/transactions/${a.paymentTransactionId}`}
                              className="text-xs font-medium text-brand-text hover:underline"
                            >
                              View Ledger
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
      )}
    </AppShell>
  );
}
