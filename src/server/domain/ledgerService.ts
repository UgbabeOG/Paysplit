import { type DbClient } from '../db/client.ts';

export type FinancialAccountType =
  | 'collection'
  | 'savings'
  | 'allocation_clearing'
  | 'external_disbursement'
  | 'external_funding';

export type LedgerTxType =
  | 'salary_inflow'
  | 'allocation_reserve'
  | 'savings_allocation'
  | 'wallet_withdrawal'
  | 'beneficiary_disbursement'
  | 'reversal'
  | 'fee'
  | 'refund';

export interface LedgerEntryInput {
  accountType: FinancialAccountType;
  direction: 'debit' | 'credit';
  amountKobo: number;
}

export class LedgerImbalanceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LedgerImbalanceError';
  }
}

export class InsufficientFundsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InsufficientFundsError';
  }
}

const ALL_ACCOUNT_TYPES: FinancialAccountType[] = [
  'collection',
  'savings',
  'allocation_clearing',
  'external_disbursement',
  'external_funding',
];

function isCreditNormal(accountType: FinancialAccountType): boolean {
  return accountType === 'external_funding';
}

export function computeBalanceDelta(
  accountType: FinancialAccountType,
  direction: 'debit' | 'credit',
  amountKobo: number,
): number {
  if (isCreditNormal(accountType)) {
    return direction === 'credit' ? amountKobo : -amountKobo;
  }
  return direction === 'debit' ? amountKobo : -amountKobo;
}

export async function ensureUserFinancialAccounts(
  client: DbClient,
  userId: string,
): Promise<Record<FinancialAccountType, string>> {
  const map = {} as Record<FinancialAccountType, string>;

  for (const accountType of ALL_ACCOUNT_TYPES) {
    await client.query(
      `INSERT INTO financial_accounts (user_id, account_type, currency, balance_kobo)
       VALUES ($1, $2, 'NGN', 0)
       ON CONFLICT (user_id, account_type, currency) DO NOTHING`,
      [userId, accountType],
    );
  }

  const res = await client.query<{ id: string; account_type: FinancialAccountType }>(
    `SELECT id, account_type FROM financial_accounts WHERE user_id = $1 AND currency = 'NGN'`,
    [userId],
  );

  for (const row of res.rows) {
    map[row.account_type] = row.id;
  }
  return map;
}

export async function postBalancedTransaction(
  client: DbClient,
  input: {
    userId: string;
    salaryCycleId: string | null;
    reference: string;
    txType: LedgerTxType;
    description: string;
    entries: LedgerEntryInput[];
  },
): Promise<{ ledgerTransactionId: string }> {
  if (input.entries.length < 2) {
    throw new LedgerImbalanceError('A double-entry ledger transaction requires at least two entries.');
  }

  let totalDebits = 0;
  let totalCredits = 0;

  for (const entry of input.entries) {
    if (!Number.isSafeInteger(entry.amountKobo) || entry.amountKobo <= 0) {
      throw new LedgerImbalanceError(`Invalid ledger entry amount: ${entry.amountKobo}`);
    }
    if (entry.direction === 'debit') {
      totalDebits += entry.amountKobo;
    } else {
      totalCredits += entry.amountKobo;
    }
  }

  if (totalDebits !== totalCredits) {
    throw new LedgerImbalanceError(
      `Unbalanced ledger transaction ${input.reference}: debits=${totalDebits} credits=${totalCredits}`,
    );
  }

  const accountIds = await ensureUserFinancialAccounts(client, input.userId);

  const txRes = await client.query<{ id: string }>(
    `INSERT INTO ledger_transactions (user_id, salary_cycle_id, reference, tx_type, description, status)
     VALUES ($1, $2, $3, $4, $5, 'posted')
     RETURNING id`,
    [input.userId, input.salaryCycleId, input.reference, input.txType, input.description],
  );
  const ledgerTransactionId = txRes.rows[0].id;

  for (const entry of input.entries) {
    const accountId = accountIds[entry.accountType];
    if (!accountId) {
      throw new Error(`Financial account ${entry.accountType} not initialized for user ${input.userId}`);
    }

    const delta = computeBalanceDelta(entry.accountType, entry.direction, entry.amountKobo);

    // Prevent negative asset balances on collection, savings, or clearing accounts
    if (!isCreditNormal(entry.accountType) && delta < 0) {
      const balRes = await client.query<{ balance_kobo: string | number }>(
        `SELECT balance_kobo FROM financial_accounts WHERE id = $1 FOR UPDATE`,
        [accountId],
      );
      const currentBal = Number(balRes.rows[0]?.balance_kobo ?? 0);
      if (currentBal + delta < 0) {
        throw new InsufficientFundsError(
          `Insufficient balance on ${entry.accountType} account: available=${currentBal} kobo, required=${-delta} kobo`,
        );
      }
    }

    await client.query(
      `INSERT INTO ledger_entries (ledger_transaction_id, financial_account_id, direction, amount_kobo)
       VALUES ($1, $2, $3, $4)`,
      [ledgerTransactionId, accountId, entry.direction, entry.amountKobo],
    );

    await client.query(
      `UPDATE financial_accounts
       SET balance_kobo = balance_kobo + $1, updated_at = NOW()
       WHERE id = $2`,
      [delta, accountId],
    );
  }

  return { ledgerTransactionId };
}

export interface ReconciliationSummary {
  collectionKobo: number;
  savingsKobo: number;
  allocationClearingKobo: number;
  externalDisbursementKobo: number;
  externalFundingKobo: number;
  equationBalanced: boolean;
  entriesBalanced: boolean;
  projectionsMatchLedger: boolean;
}

export async function reconcileUserBalances(
  client: DbClient,
  userId: string,
): Promise<ReconciliationSummary> {
  await ensureUserFinancialAccounts(client, userId);

  const accountsRes = await client.query<{
    id: string;
    account_type: FinancialAccountType;
    balance_kobo: string | number;
  }>(
    `SELECT id, account_type, balance_kobo FROM financial_accounts WHERE user_id = $1 AND currency = 'NGN'`,
    [userId],
  );

  // Derive every account balance directly from immutable ledger_entries
  const derivedRes = await client.query<{
    account_type: FinancialAccountType;
    debit_kobo: string | number;
    credit_kobo: string | number;
  }>(
    `SELECT
       fa.account_type,
       COALESCE(SUM(CASE WHEN le.direction = 'debit' THEN le.amount_kobo ELSE 0 END), 0) AS debit_kobo,
       COALESCE(SUM(CASE WHEN le.direction = 'credit' THEN le.amount_kobo ELSE 0 END), 0) AS credit_kobo
     FROM financial_accounts fa
     LEFT JOIN ledger_entries le ON le.financial_account_id = fa.id
     WHERE fa.user_id = $1 AND fa.currency = 'NGN'
     GROUP BY fa.account_type`,
    [userId],
  );

  const walletSumRes = await client.query<{ total_wallet_kobo: string | number; wallet_count: string | number }>(
    `SELECT COALESCE(SUM(balance_kobo), 0) AS total_wallet_kobo, COUNT(*) AS wallet_count
     FROM savings_wallets WHERE user_id = $1`,
    [userId],
  );

  const ledgerBalances: Record<FinancialAccountType, number> = {
    collection: 0,
    savings: 0,
    allocation_clearing: 0,
    external_disbursement: 0,
    external_funding: 0,
  };

  let totalDebits = 0;
  let totalCredits = 0;

  for (const row of derivedRes.rows) {
    const deb = Number(row.debit_kobo);
    const cred = Number(row.credit_kobo);
    totalDebits += deb;
    totalCredits += cred;
    ledgerBalances[row.account_type] = isCreditNormal(row.account_type) ? cred - deb : deb - cred;
  }

  let projectionsMatchLedger = true;
  for (const row of accountsRes.rows) {
    if (Number(row.balance_kobo) !== ledgerBalances[row.account_type]) {
      projectionsMatchLedger = false;
    }
  }

  const walletCount = Number(walletSumRes.rows[0]?.wallet_count ?? 0);
  const walletTotalKobo = Number(walletSumRes.rows[0]?.total_wallet_kobo ?? 0);
  if (walletCount > 0 && walletTotalKobo !== ledgerBalances.savings) {
    projectionsMatchLedger = false;
  }

  const leftSide =
    ledgerBalances.collection +
    ledgerBalances.savings +
    ledgerBalances.allocation_clearing +
    ledgerBalances.external_disbursement;

  return {
    collectionKobo: ledgerBalances.collection,
    savingsKobo: ledgerBalances.savings,
    allocationClearingKobo: ledgerBalances.allocation_clearing,
    externalDisbursementKobo: ledgerBalances.external_disbursement,
    externalFundingKobo: ledgerBalances.external_funding,
    equationBalanced: leftSide === ledgerBalances.external_funding,
    entriesBalanced: totalDebits === totalCredits,
    projectionsMatchLedger,
  };
}
