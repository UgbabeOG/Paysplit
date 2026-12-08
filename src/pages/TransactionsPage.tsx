import React, { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, Printer, FileText, ChevronLeft, ChevronRight } from 'lucide-react';
import { AppShell, LoadingRows, StatusText } from '../components/AppShell.tsx';
import { usePaySplitAuth } from '../lib/authContext.tsx';
import { apiFetch, downloadWithAuth } from '../lib/api.ts';
import { formatDateTime, formatNgn, humanizeStatus } from '../lib/format.ts';

interface TxDto {
  id: string;
  salaryCycleId: string | null;
  txType: string;
  destinationLabel: string;
  amountKobo: number;
  currency: string;
  status: string;
  provider: string;
  providerReference: string;
  failureReason: string;
  retryCount: number;
  createdAt: string;
}

const PAGE_LIMIT = 20;

export function TransactionsPage() {
  const { getAccessToken } = usePaySplitAuth();
  const [searchText, setSearchText] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [typeFilter, setTypeFilter] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [offset, setOffset] = useState(0);

  const query = useQuery({
    queryKey: ['transactions', searchText, statusFilter, typeFilter, fromDate, offset],
    queryFn: async () => {
      const token = await getAccessToken();
      const params = new URLSearchParams();
      if (searchText.trim()) params.set('q', searchText.trim());
      if (statusFilter) params.set('status', statusFilter);
      if (typeFilter) params.set('txType', typeFilter);
      if (fromDate) params.set('from', `${fromDate}T00:00:00Z`);
      params.set('limit', String(PAGE_LIMIT));
      params.set('offset', String(offset));
      return apiFetch<{ transactions: TxDto[]; total: number; limit: number; offset: number }>(
        `/api/v1/transactions?${params.toString()}`,
        { token },
      );
    },
  });

  const total = query.data?.total ?? 0;
  const hasPrev = offset > 0;
  const hasNext = offset + PAGE_LIMIT < total;

  return (
    <AppShell
      title="Transaction History"
      breadcrumb="Ledger / Transfers & Credits"
      action={
        <Link
          to="/statements"
          className="px-3 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg whitespace-nowrap"
        >
          Statements
        </Link>
      }
    >
      <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <input
            type="text"
            value={searchText}
            onChange={(e) => {
              setSearchText(e.target.value);
              setOffset(0);
            }}
            placeholder="Search destination or reference..."
            className="px-3 py-2 text-sm border border-slate-300 rounded-lg"
            aria-label="Search transactions"
          />

          <select
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value);
              setOffset(0);
            }}
            className="px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
            aria-label="Filter by status"
          >
            <option value="">All Statuses</option>
            <option value="successful">Successful</option>
            <option value="pending">Pending</option>
            <option value="processing">Processing</option>
            <option value="failed">Failed</option>
            <option value="reversed">Reversed</option>
          </select>

          <select
            value={typeFilter}
            onChange={(e) => {
              setTypeFilter(e.target.value);
              setOffset(0);
            }}
            className="px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
            aria-label="Filter by type"
          >
            <option value="">All Transaction Types</option>
            <option value="salary_credit">Salary Credit</option>
            <option value="beneficiary_transfer">Beneficiary Transfer</option>
            <option value="savings_transfer">Savings Transfer</option>
            <option value="wallet_withdrawal">Wallet Withdrawal</option>
            <option value="fee">Fee</option>
            <option value="refund">Refund</option>
          </select>

          <input
            type="date"
            value={fromDate}
            onChange={(e) => {
              setFromDate(e.target.value);
              setOffset(0);
            }}
            className="px-3 py-2 text-sm border border-slate-300 rounded-lg"
            aria-label="Filter from date"
          />
        </div>

        {query.isLoading && <LoadingRows count={5} />}

        {query.data && query.data.transactions.length === 0 && (
          <div className="py-12 text-center text-sm text-slate-500">
            No transactions match your current filters.
          </div>
        )}

        {query.data && query.data.transactions.length > 0 && (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-slate-200 text-left text-xs text-slate-500">
                    <th className="pb-2.5 font-medium">Reference</th>
                    <th className="pb-2.5 font-medium">Date</th>
                    <th className="pb-2.5 font-medium">Destination</th>
                    <th className="pb-2.5 font-medium">Type</th>
                    <th className="pb-2.5 font-medium">Status</th>
                    <th className="pb-2.5 font-medium text-right">Amount</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {query.data.transactions.map((tx) => (
                    <tr key={tx.id} className="hover:bg-slate-50">
                      <td className="py-3 pr-3 font-mono text-xs">
                        <Link to={`/transactions/${tx.id}`} className="text-[#0D7A5F] hover:underline">
                          {tx.providerReference || tx.id.slice(0, 12)}
                        </Link>
                      </td>
                      <td className="py-3 pr-3 text-xs text-slate-500 whitespace-nowrap">
                        {formatDateTime(tx.createdAt)}
                      </td>
                      <td className="py-3 pr-3 font-medium text-slate-900">{tx.destinationLabel}</td>
                      <td className="py-3 pr-3 text-xs text-slate-600">{humanizeStatus(tx.txType)}</td>
                      <td className="py-3 pr-3">
                        <StatusText status={tx.status} />
                      </td>
                      <td className="py-3 text-right font-mono tabular-nums font-semibold text-slate-900">
                        {formatNgn(tx.amountKobo)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="pt-4 border-t border-slate-100 flex items-center justify-between text-xs text-slate-600">
              <span>
                Showing {offset + 1}–{Math.min(offset + query.data.transactions.length, total)} of {total} movements
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={!hasPrev}
                  onClick={() => setOffset(Math.max(0, offset - PAGE_LIMIT))}
                  className="px-3 py-1.5 border border-slate-200 rounded-lg disabled:opacity-40 inline-flex items-center gap-1"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                  Previous
                </button>
                <button
                  type="button"
                  disabled={!hasNext}
                  onClick={() => setOffset(offset + PAGE_LIMIT)}
                  className="px-3 py-1.5 border border-slate-200 rounded-lg disabled:opacity-40 inline-flex items-center gap-1"
                >
                  Next
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </AppShell>
  );
}

export function TransactionDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { getAccessToken } = usePaySplitAuth();
  const queryClient = useQueryClient();
  const [reversing, setReversing] = useState(false);

  const query = useQuery({
    queryKey: ['transaction', id],
    queryFn: async () => {
      const token = await getAccessToken();
      return apiFetch<{
        transaction: TxDto & {
          idempotencyKey: string;
          ledgerReference: string | null;
          ledgerEntries: Array<{ accountType: string; direction: string; amountKobo: number }>;
        };
      }>(`/api/v1/transactions/${id}`, { token });
    },
    enabled: Boolean(id),
  });

  const handleReverse = async () => {
    if (!id) return;
    setReversing(true);
    try {
      const token = await getAccessToken();
      await apiFetch(`/api/v1/transactions/${id}/reverse`, { method: 'POST', token });
      await queryClient.invalidateQueries({ queryKey: ['transaction', id] });
      await queryClient.invalidateQueries({ queryKey: ['dashboard'] });
    } finally {
      setReversing(false);
    }
  };

  const tx = query.data?.transaction;

  return (
    <AppShell
      title="Transaction Details"
      breadcrumb="Transactions / Ledger Audit"
      action={
        tx ? (
          <Link
            to={`/transactions/${tx.id}/receipt`}
            className="px-3.5 py-2 text-xs font-semibold text-white bg-[#0F172A] rounded-lg whitespace-nowrap"
          >
            View Receipt
          </Link>
        ) : null
      }
    >
      {query.isLoading && <LoadingRows count={4} />}
      {tx && (
        <div className="space-y-6">
          <div className="bg-white border border-slate-200 rounded-xl p-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-5 border-b border-slate-200">
              <div>
                <div className="text-xs text-slate-500">{humanizeStatus(tx.txType)}</div>
                <div className="mt-1 text-2xl font-bold font-mono tabular-nums text-slate-900">
                  {formatNgn(tx.amountKobo)}
                </div>
              </div>
              <StatusText status={tx.status} />
            </div>

            <dl className="mt-5 grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
              <div>
                <dt className="text-xs text-slate-500">Destination</dt>
                <dd className="mt-1 font-medium text-slate-900">{tx.destinationLabel}</dd>
              </div>
              <div>
                <dt className="text-xs text-slate-500">Provider Reference</dt>
                <dd className="mt-1 font-mono text-xs text-slate-800">{tx.providerReference || 'Pending'}</dd>
              </div>
              <div>
                <dt className="text-xs text-slate-500">Idempotency Key</dt>
                <dd className="mt-1 font-mono text-xs text-slate-800">{tx.idempotencyKey}</dd>
              </div>
              <div>
                <dt className="text-xs text-slate-500">Timestamp</dt>
                <dd className="mt-1 text-slate-800">{formatDateTime(tx.createdAt)}</dd>
              </div>
            </dl>

            {tx.failureReason && (
              <div className="mt-5 p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-[#DC2626] flex items-center justify-between gap-4">
                <span>Failure reason: {tx.failureReason}</span>
                {tx.status === 'failed' && (
                  <button
                    type="button"
                    disabled={reversing}
                    onClick={() => void handleReverse()}
                    className="px-3 py-1.5 text-xs font-semibold text-white bg-[#DC2626] rounded-lg whitespace-nowrap"
                  >
                    {reversing ? 'Reversing...' : 'Reverse to Collection Balance'}
                  </button>
                )}
              </div>
            )}
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-6">
            <h2 className="text-base font-semibold text-slate-900 mb-3">
              Double-Entry Ledger Entries {tx.ledgerReference ? `(${tx.ledgerReference})` : ''}
            </h2>
            {tx.ledgerEntries.length === 0 ? (
              <p className="text-sm text-slate-500">
                Ledger entries are posted once this transaction settles or reverses.
              </p>
            ) : (
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-slate-200 text-left text-xs text-slate-500">
                    <th className="pb-2 font-medium">Ledger Account</th>
                    <th className="pb-2 font-medium">Direction</th>
                    <th className="pb-2 font-medium text-right">Amount</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {tx.ledgerEntries.map((le, i) => (
                    <tr key={i}>
                      <td className="py-2.5 font-mono text-xs text-slate-800">{le.accountType}</td>
                      <td className="py-2.5 capitalize text-slate-600">{le.direction}</td>
                      <td className="py-2.5 text-right font-mono tabular-nums font-medium">
                        {formatNgn(le.amountKobo)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      )}
    </AppShell>
  );
}

export function ReceiptPage() {
  const { id } = useParams<{ id: string }>();
  const { getAccessToken } = usePaySplitAuth();
  const [downloading, setDownloading] = useState(false);

  const query = useQuery({
    queryKey: ['receipt', id],
    queryFn: async () => {
      const token = await getAccessToken();
      return apiFetch<{
        receipt: {
          receiptNumber: string;
          issuedAt: string;
          accountHolder: string;
          accountEmail: string;
          transactionId: string;
          providerReference: string;
          txType: string;
          destination: string;
          formattedAmount: string;
          status: string;
          provider: string;
          timestamp: string;
        };
      }>(`/api/v1/transactions/${id}/receipt`, { token });
    },
    enabled: Boolean(id),
  });

  const handleDownloadPdf = async () => {
    if (!id) return;
    setDownloading(true);
    try {
      const token = await getAccessToken();
      await downloadWithAuth(
        `/api/v1/transactions/${id}/receipt?format=pdf`,
        `paysplit-receipt-${id.slice(0, 8)}.pdf`,
        token,
      );
    } finally {
      setDownloading(false);
    }
  };

  const r = query.data?.receipt;

  return (
    <AppShell
      title="Transaction Receipt"
      breadcrumb="Transactions / Printable Receipt"
      action={
        <div className="flex items-center gap-2 no-print">
          <button
            type="button"
            disabled={downloading}
            onClick={() => void handleDownloadPdf()}
            className="px-3.5 py-2 text-xs font-semibold text-white bg-[#0D7A5F] hover:bg-[#095C47] rounded-lg inline-flex items-center gap-1.5"
          >
            <FileText className="w-3.5 h-3.5" />
            {downloading ? 'Generating PDF...' : 'Download PDF'}
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            className="px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg inline-flex items-center gap-1.5"
          >
            <Printer className="w-3.5 h-3.5" />
            Print
          </button>
        </div>
      }
    >
      {query.isLoading && <LoadingRows count={4} />}
      {r && (
        <div className="max-w-xl mx-auto bg-white border border-slate-200 rounded-xl p-8 space-y-6">
          <div className="flex items-start justify-between border-b border-slate-200 pb-5">
            <div>
              <div className="text-xl font-bold text-[#0F172A]">PaySplit</div>
              <div className="text-xs text-slate-500 mt-1">Sandbox Financial Receipt</div>
            </div>
            <div className="text-right">
              <div className="font-mono text-xs font-semibold text-slate-900">{r.receiptNumber}</div>
              <div className="text-xs text-slate-500 mt-1">{formatDateTime(r.timestamp)}</div>
            </div>
          </div>

          <div className="text-center py-4 bg-[#F8FAFC] rounded-lg border border-slate-200">
            <div className="text-xs text-slate-500">{humanizeStatus(r.txType)}</div>
            <div className="mt-1 text-3xl font-bold font-mono tabular-nums text-slate-900">
              {r.formattedAmount}
            </div>
            <div className="mt-2">
              <StatusText status={r.status} />
            </div>
          </div>

          <dl className="space-y-3 text-sm">
            <div className="flex justify-between">
              <dt className="text-slate-500">Account Holder</dt>
              <dd className="font-medium text-slate-900">{r.accountHolder}</dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-slate-500">Destination</dt>
              <dd className="font-medium text-slate-900">{r.destination}</dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-slate-500">Provider</dt>
              <dd className="uppercase text-xs font-medium text-slate-700">{r.provider}</dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-slate-500">Reference</dt>
              <dd className="font-mono text-xs text-slate-800">{r.providerReference}</dd>
            </div>
          </dl>
        </div>
      )}
    </AppShell>
  );
}

export function StatementsPage() {
  const { getAccessToken } = usePaySplitAuth();
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [downloadingPdf, setDownloadingPdf] = useState(false);
  const [downloadingCsv, setDownloadingCsv] = useState(false);

  const buildFilterQuery = (format?: 'csv' | 'pdf') => {
    const params = new URLSearchParams();
    if (format) params.set('format', format);
    if (fromDate) params.set('from', `${fromDate}T00:00:00Z`);
    if (toDate) params.set('to', `${toDate}T23:59:59Z`);
    const q = params.toString();
    return q ? `?${q}` : '';
  };

  const query = useQuery({
    queryKey: ['statements', fromDate, toDate],
    queryFn: async () => {
      const token = await getAccessToken();
      return apiFetch<{
        generatedAt: string;
        reconciliation: {
          collectionKobo: number;
          savingsKobo: number;
          allocationClearingKobo: number;
          externalDisbursementKobo: number;
          externalFundingKobo: number;
          equationBalanced: boolean;
          entriesBalanced: boolean;
        };
        transactions: TxDto[];
      }>(`/api/v1/statements${buildFilterQuery()}`, { token });
    },
  });

  const handleDownloadCsv = async () => {
    setDownloadingCsv(true);
    try {
      const token = await getAccessToken();
      await downloadWithAuth(`/api/v1/statements${buildFilterQuery('csv')}`, 'paysplit-statement.csv', token);
    } finally {
      setDownloadingCsv(false);
    }
  };

  const handleDownloadPdf = async () => {
    setDownloadingPdf(true);
    try {
      const token = await getAccessToken();
      await downloadWithAuth(`/api/v1/statements${buildFilterQuery('pdf')}`, 'paysplit-statement.pdf', token);
    } finally {
      setDownloadingPdf(false);
    }
  };

  return (
    <AppShell
      title="Account Statements"
      breadcrumb="Ledger / Reconciliation & Exports"
      action={
        <div className="flex items-center gap-2 no-print">
          <button
            type="button"
            disabled={downloadingPdf}
            onClick={() => void handleDownloadPdf()}
            className="px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            <FileText className="w-3.5 h-3.5" />
            {downloadingPdf ? 'Generating PDF...' : 'Download PDF'}
          </button>
          <button
            type="button"
            disabled={downloadingCsv}
            onClick={() => void handleDownloadCsv()}
            className="px-4 py-2 text-xs font-semibold text-white bg-[#0D7A5F] hover:bg-[#095C47] rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            {downloadingCsv ? 'Exporting...' : 'Download CSV'}
          </button>
        </div>
      }
    >
      <div className="mb-6 bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap items-end gap-4 no-print">
        <div>
          <label htmlFor="stmt-from" className="block text-xs font-medium text-slate-600">
            From Date
          </label>
          <input
            id="stmt-from"
            type="date"
            value={fromDate}
            onChange={(e) => setFromDate(e.target.value)}
            className="mt-1 px-3 py-1.5 text-sm border border-slate-300 rounded-lg"
          />
        </div>
        <div>
          <label htmlFor="stmt-to" className="block text-xs font-medium text-slate-600">
            To Date
          </label>
          <input
            id="stmt-to"
            type="date"
            value={toDate}
            onChange={(e) => setToDate(e.target.value)}
            className="mt-1 px-3 py-1.5 text-sm border border-slate-300 rounded-lg"
          />
        </div>
        {(fromDate || toDate) && (
          <button
            type="button"
            onClick={() => {
              setFromDate('');
              setToDate('');
            }}
            className="px-3 py-1.5 text-xs text-slate-600 hover:text-slate-900 border border-slate-200 rounded-lg"
          >
            Clear Dates
          </button>
        )}
      </div>

      {query.isLoading && <LoadingRows count={4} />}
      {query.data && (
        <div className="space-y-6">
          <div className="bg-white border border-slate-200 rounded-xl p-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-4 border-b border-slate-200">
              <div>
                <h2 className="text-base font-semibold text-slate-900">Double-Entry Balance Reconciliation</h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Statement Generated: {formatDateTime(query.data.generatedAt)}
                </p>
              </div>
              <span className="text-xs font-medium text-[#16A34A]">
                {query.data.reconciliation.equationBalanced && query.data.reconciliation.entriesBalanced
                  ? 'Debits = Credits Verified'
                  : 'Reconciliation Attention Needed'}
              </span>
            </div>
            <div className="mt-4 grid grid-cols-1 sm:grid-cols-3 lg:grid-cols-5 gap-4 text-sm">
              <div>
                <div className="text-xs text-slate-500">Collection</div>
                <div className="mt-1 font-mono tabular-nums font-semibold">
                  {formatNgn(query.data.reconciliation.collectionKobo)}
                </div>
              </div>
              <div>
                <div className="text-xs text-slate-500">Savings</div>
                <div className="mt-1 font-mono tabular-nums font-semibold">
                  {formatNgn(query.data.reconciliation.savingsKobo)}
                </div>
              </div>
              <div>
                <div className="text-xs text-slate-500">In Progress</div>
                <div className="mt-1 font-mono tabular-nums font-semibold">
                  {formatNgn(query.data.reconciliation.allocationClearingKobo)}
                </div>
              </div>
              <div>
                <div className="text-xs text-slate-500">Disbursed</div>
                <div className="mt-1 font-mono tabular-nums font-semibold">
                  {formatNgn(query.data.reconciliation.externalDisbursementKobo)}
                </div>
              </div>
              <div>
                <div className="text-xs text-slate-500">Total Funding</div>
                <div className="mt-1 font-mono tabular-nums font-semibold text-[#0D7A5F]">
                  {formatNgn(query.data.reconciliation.externalFundingKobo)}
                </div>
              </div>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-6">
            <h2 className="text-base font-semibold text-slate-900 mb-4">Statement Lines</h2>
            {query.data.transactions.length === 0 ? (
              <p className="py-8 text-center text-sm text-slate-500">No posted movements on statement yet.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-slate-200 text-left text-xs text-slate-500">
                      <th className="pb-2 font-medium">Date</th>
                      <th className="pb-2 font-medium">Description</th>
                      <th className="pb-2 font-medium">Status</th>
                      <th className="pb-2 font-medium text-right">Amount</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {query.data.transactions.map((tx) => (
                      <tr key={tx.id}>
                        <td className="py-2.5 pr-3 text-xs text-slate-500 whitespace-nowrap">
                          {formatDateTime(tx.createdAt)}
                        </td>
                        <td className="py-2.5 pr-3 font-medium text-slate-900">{tx.destinationLabel}</td>
                        <td className="py-2.5 pr-3"><StatusText status={tx.status} /></td>
                        <td className="py-2.5 text-right font-mono tabular-nums">{formatNgn(tx.amountKobo)}</td>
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
