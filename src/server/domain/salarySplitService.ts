import { type Database, type DbClient } from '../db/client.ts';
import {
  type AllocationRuleInput,
  calculateAllocations,
  formatNgnFromKobo,
} from './allocationEngine.ts';
import {
  postBalancedTransaction,
  reconcileUserBalances,
} from './ledgerService.ts';
import {
  type PaymentProvider,
  ProviderApiError,
  ProviderCredentialsMissingError,
} from '../providers/types.ts';
import { type NotificationService } from '../providers/resend.ts';
import { logger } from '../utils/logger.ts';

export class KycNotVerifiedError extends Error {
  public readonly kycStatus: string;
  constructor(kycStatus: string, message?: string) {
    super(
      message ||
        `Financial action blocked: KYC verification is required (current status: ${kycStatus}).`,
    );
    this.name = 'KycNotVerifiedError';
    this.kycStatus = kycStatus;
  }
}

export class DomainConflictError extends Error {
  public readonly code: string;
  constructor(message: string, code = 'CONFLICT') {
    super(message);
    this.name = 'DomainConflictError';
    this.code = code;
  }
}

export class DomainValidationError extends Error {
  public readonly details: string[];
  constructor(message: string, details: string[] = []) {
    super(message);
    this.name = 'DomainValidationError';
    this.details = details;
  }
}

export interface IncomingSalaryInput {
  userId: string;
  collectionAccountId: string;
  providerReference: string;
  grossAmountKobo: number;
  senderName: string;
  senderBank: string;
  receivedAt?: string;
  triggerAutoSplit?: boolean;
}

export class SalarySplitService {
  private static readonly activeCycles = new Map<string, Promise<unknown>>();

  constructor(
    private readonly db: Database,
    private readonly paymentProvider: PaymentProvider,
    private readonly notifications: NotificationService,
  ) {}

  public async recordIncomingSalaryPayment(input: IncomingSalaryInput): Promise<{
    salaryCycleId: string;
    duplicate: boolean;
    autoSplitTriggered: boolean;
    splitResult?: { cycleStatus: string; kycBlocked?: boolean; error?: string };
  }> {
    if (!Number.isSafeInteger(input.grossAmountKobo) || input.grossAmountKobo <= 0) {
      throw new DomainValidationError('Incoming salary amount must be a positive integer in kobo.');
    }

    const existing = await this.db.query<{ id: string }>(
      `SELECT id FROM salary_cycles WHERE user_id = $1 AND provider_reference = $2`,
      [input.userId, input.providerReference],
    );

    if (existing.rows.length > 0) {
      return {
        salaryCycleId: existing.rows[0].id,
        duplicate: true,
        autoSplitTriggered: false,
      };
    }

    const userRes = await this.db.query<{ email: string }>(`SELECT email FROM users WHERE id = $1`, [
      input.userId,
    ]);
    const userEmail = userRes.rows[0]?.email ?? '';

    const salaryProfileRes = await this.db.query<{ auto_split_enabled: boolean }>(
      `SELECT auto_split_enabled FROM salary_profiles WHERE user_id = $1`,
      [input.userId],
    );
    const autoSplitEnabled =
      input.triggerAutoSplit ?? salaryProfileRes.rows[0]?.auto_split_enabled ?? true;

    const cycleId = await this.db.transaction(async (client) => {
      const cycleInsert = await client.query<{ id: string }>(
        `INSERT INTO salary_cycles (
           user_id, collection_account_id, provider_reference, sender_name, sender_bank,
           gross_amount_kobo, remaining_amount_kobo, status, received_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, $6, 'received', COALESCE($7::timestamptz, NOW()))
         ON CONFLICT (user_id, provider_reference) DO NOTHING
         RETURNING id`,
        [
          input.userId,
          input.collectionAccountId,
          input.providerReference,
          input.senderName,
          input.senderBank,
          input.grossAmountKobo,
          input.receivedAt ?? null,
        ],
      );

      if (cycleInsert.rows.length === 0) {
        const raceRow = await client.query<{ id: string }>(
          `SELECT id FROM salary_cycles WHERE user_id = $1 AND provider_reference = $2`,
          [input.userId, input.providerReference],
        );
        return raceRow.rows[0].id;
      }

      const newCycleId = cycleInsert.rows[0].id;

      const { ledgerTransactionId } = await postBalancedTransaction(client, {
        userId: input.userId,
        salaryCycleId: newCycleId,
        reference: `INFLOW:${input.providerReference}`,
        txType: 'salary_inflow',
        description: `Salary received from ${input.senderName || 'Employer'} (${input.senderBank || 'Bank Transfer'})`,
        entries: [
          { accountType: 'collection', direction: 'debit', amountKobo: input.grossAmountKobo },
          { accountType: 'external_funding', direction: 'credit', amountKobo: input.grossAmountKobo },
        ],
      });

      await client.query(
        `INSERT INTO payment_transactions (
           user_id, salary_cycle_id, tx_type, destination_label, amount_kobo,
           status, idempotency_key, provider, provider_reference, ledger_transaction_id
         )
         VALUES ($1, $2, 'salary_credit', $3, $4, 'successful', $5, $6, $7, $8)`,
        [
          input.userId,
          newCycleId,
          input.senderName || 'Collection Account Credit',
          input.grossAmountKobo,
          `salary:${input.providerReference}`,
          this.paymentProvider.providerName,
          input.providerReference,
          ledgerTransactionId,
        ],
      );

      if (autoSplitEnabled) {
        await client.query(
          `INSERT INTO processing_jobs (job_type, idempotency_key, payload, status)
           VALUES ('split_salary_cycle', $1, $2::jsonb, 'pending')
           ON CONFLICT (idempotency_key) DO NOTHING`,
          [
            `split_cycle:${newCycleId}`,
            JSON.stringify({ salaryCycleId: newCycleId, userId: input.userId }),
          ],
        );
      }

      await client.query(
        `INSERT INTO audit_logs (user_id, actor_type, actor_email, action, resource_type, resource_id, metadata)
         VALUES ($1, 'system', '', 'salary_inflow_recorded', 'salary_cycle', $2, $3::jsonb)`,
        [
          input.userId,
          newCycleId,
          JSON.stringify({
            grossAmountKobo: input.grossAmountKobo,
            providerReference: input.providerReference,
          }),
        ],
      );

      return newCycleId;
    });

    if (userEmail) {
      await this.notifications.notifyUser({
        userId: input.userId,
        email: userEmail,
        category: 'salary_received',
        title: 'Salary Payment Received',
        message: `Your collection account received ${formatNgnFromKobo(input.grossAmountKobo)} (Ref: ${input.providerReference}).`,
      });
    }

    if (!autoSplitEnabled) {
      return { salaryCycleId: cycleId, duplicate: false, autoSplitTriggered: false };
    }

    try {
      const result = await this.processSalaryCycle(cycleId, input.userId, 'automatic');
      return {
        salaryCycleId: cycleId,
        duplicate: false,
        autoSplitTriggered: true,
        splitResult: { cycleStatus: result.cycleStatus },
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Auto-split deferred';
      return {
        salaryCycleId: cycleId,
        duplicate: false,
        autoSplitTriggered: true,
        splitResult: {
          cycleStatus: 'received',
          kycBlocked: err instanceof KycNotVerifiedError,
          error: message,
        },
      };
    }
  }

  public async loadUserAllocationRules(client: DbClient, userId: string): Promise<AllocationRuleInput[]> {
    const res = await client.query<{
      id: string;
      name: string;
      destination_type: 'beneficiary' | 'savings';
      beneficiary_id: string | null;
      savings_wallet_id: string | null;
      rule_type: 'fixed' | 'percentage';
      fixed_amount_kobo: string | null;
      percentage_bps: number | null;
      priority: number;
      is_active: boolean;
      status: 'active' | 'paused' | 'draft' | null;
      created_at: string;
      beneficiary_name: string | null;
      beneficiary_category: string | null;
      beneficiary_active: boolean | null;
      savings_name: string | null;
      savings_category: string | null;
      wallet_status: string | null;
    }>(
      `SELECT
         ar.id, ar.name, ar.destination_type, ar.beneficiary_id, ar.savings_wallet_id,
         ar.rule_type, ar.fixed_amount_kobo, ar.percentage_bps, ar.priority, ar.is_active,
         ar.status,
         ar.created_at::text AS created_at,
         b.name AS beneficiary_name,
         b.category AS beneficiary_category,
         b.is_active AS beneficiary_active,
         sw.name AS savings_name,
         sw.category AS savings_category,
         sw.status AS wallet_status
       FROM allocation_rules ar
       LEFT JOIN beneficiaries b ON b.id = ar.beneficiary_id
       LEFT JOIN savings_wallets sw ON sw.id = ar.savings_wallet_id
       WHERE ar.user_id = $1
       ORDER BY ar.priority ASC, ar.created_at ASC, ar.id ASC`,
      [userId],
    );

    return res.rows.map((row) => {
      const normalizedStatus = (row.status || (row.is_active ? 'active' : 'paused')) as
        | 'active'
        | 'paused'
        | 'draft';
      const isActive = normalizedStatus === 'active' && Boolean(row.is_active);
      return {
        id: row.id,
        name: row.name,
        destinationType: row.destination_type,
        beneficiaryId: row.beneficiary_id,
        savingsWalletId: row.savings_wallet_id,
        destinationLabel:
          row.destination_type === 'savings'
            ? row.savings_name || 'Savings Wallet'
            : row.beneficiary_name || 'Beneficiary',
        destinationCategory:
          row.destination_type === 'savings'
            ? row.savings_category || 'Savings'
            : row.beneficiary_category || 'Other',
        ruleType: row.rule_type,
        fixedAmountKobo: row.fixed_amount_kobo !== null ? Number(row.fixed_amount_kobo) : null,
        percentageBps: row.percentage_bps !== null ? Number(row.percentage_bps) : null,
        priority: Number(row.priority),
        isActive,
        status: normalizedStatus,
        destinationActive:
          row.destination_type === 'savings'
            ? row.wallet_status !== 'paused'
            : row.beneficiary_active !== false,
        createdAt: row.created_at,
      };
    });
  }

  public async processSalaryCycle(
    cycleId: string,
    userId: string,
    triggerSource: 'automatic' | 'manual' | 'retry',
  ): Promise<{
    cycleId: string;
    cycleStatus: string;
    alreadyCompleted: boolean;
    allocatedKobo: number;
    remainingKobo: number;
    reconciliation: Awaited<ReturnType<typeof reconcileUserBalances>>;
  }> {
    // Serialize overlapping in-process triggers for the same salary cycle
    const previous = SalarySplitService.activeCycles.get(cycleId);
    const runTask = (previous ? previous.catch(() => undefined) : Promise.resolve()).then(() =>
      this.executeProcessSalaryCycle(cycleId, userId, triggerSource),
    );
    SalarySplitService.activeCycles.set(cycleId, runTask);
    try {
      return await runTask;
    } finally {
      if (SalarySplitService.activeCycles.get(cycleId) === runTask) {
        SalarySplitService.activeCycles.delete(cycleId);
      }
    }
  }

  private async executeProcessSalaryCycle(
    cycleId: string,
    userId: string,
    triggerSource: 'automatic' | 'manual' | 'retry',
  ): Promise<{
    cycleId: string;
    cycleStatus: string;
    alreadyCompleted: boolean;
    allocatedKobo: number;
    remainingKobo: number;
    reconciliation: Awaited<ReturnType<typeof reconcileUserBalances>>;
  }> {
    // 1. Enforce KYC verification on backend before any disbursement
    const kycRes = await this.db.query<{ status: string }>(
      `SELECT status FROM kyc_records WHERE user_id = $1`,
      [userId],
    );
    const kycStatus = kycRes.rows[0]?.status ?? 'unverified';
    if (kycStatus !== 'verified') {
      await this.db.query(
        `INSERT INTO audit_logs (user_id, actor_type, action, resource_type, resource_id, metadata)
         VALUES ($1, 'user', 'disbursement_blocked_kyc', 'salary_cycle', $2, $3::jsonb)`,
        [userId, cycleId, JSON.stringify({ kycStatus, triggerSource })],
      );
      throw new KycNotVerifiedError(kycStatus);
    }

    const userRes = await this.db.query<{ email: string }>(`SELECT email FROM users WHERE id = $1`, [
      userId,
    ]);
    const userEmail = userRes.rows[0]?.email ?? '';

    // 2. Prepare allocations and reserve funds transactionally if cycle is still 'received'
    const prepResult = await this.db.transaction(async (client) => {
      const cycleRes = await client.query<{
        id: string;
        user_id: string;
        gross_amount_kobo: string;
        allocated_amount_kobo: string;
        remaining_amount_kobo: string;
        status: string;
      }>(
        `SELECT id, user_id, gross_amount_kobo, allocated_amount_kobo, remaining_amount_kobo, status
         FROM salary_cycles
         WHERE id = $1 AND user_id = $2
         FOR UPDATE`,
        [cycleId, userId],
      );

      if (cycleRes.rows.length === 0) {
        throw new DomainValidationError('Salary cycle not found.');
      }

      const cycle = cycleRes.rows[0];
      const grossKobo = Number(cycle.gross_amount_kobo);

      if (cycle.status === 'completed') {
        return {
          alreadyCompleted: true,
          grossKobo,
          allocatedKobo: Number(cycle.allocated_amount_kobo),
          remainingKobo: Number(cycle.remaining_amount_kobo),
        };
      }

      const existingAllocations = await client.query<{ id: string }>(
        `SELECT id FROM allocations WHERE salary_cycle_id = $1`,
        [cycleId],
      );

      if (existingAllocations.rows.length === 0) {
        const rules = await this.loadUserAllocationRules(client, userId);
        const preview = calculateAllocations(grossKobo, rules);

        if (!preview.isValid) {
          throw new DomainValidationError('Allocation rules validation failed.', preview.validationErrors);
        }

        if (preview.totalAllocatedKobo > 0) {
          const colBalRes = await client.query<{ balance_kobo: string }>(
            `SELECT balance_kobo FROM financial_accounts
             WHERE user_id = $1 AND account_type = 'collection' AND currency = 'NGN'
             FOR UPDATE`,
            [userId],
          );
          const collectionBalance = Number(colBalRes.rows[0]?.balance_kobo ?? 0);
          if (collectionBalance < preview.totalAllocatedKobo) {
            throw new DomainValidationError(
              `Insufficient collection account balance (${collectionBalance} kobo) for total allocations (${preview.totalAllocatedKobo} kobo).`,
            );
          }

          await postBalancedTransaction(client, {
            userId,
            salaryCycleId: cycleId,
            reference: `RESERVE:${cycleId}`,
            txType: 'allocation_reserve',
            description: `Reserve funds for salary cycle allocations`,
            entries: [
              { accountType: 'allocation_clearing', direction: 'debit', amountKobo: preview.totalAllocatedKobo },
              { accountType: 'collection', direction: 'credit', amountKobo: preview.totalAllocatedKobo },
            ],
          });

          for (const item of preview.items) {
            const allocInsert = await client.query<{ id: string }>(
              `INSERT INTO allocations (
                 salary_cycle_id, user_id, allocation_rule_id, rule_name, destination_type,
                 beneficiary_id, savings_wallet_id, rule_type, percentage_bps, amount_kobo, priority, status, skip_reason
               )
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'pending', '')
               ON CONFLICT (salary_cycle_id, allocation_rule_id) DO NOTHING
               RETURNING id`,
              [
                cycleId,
                userId,
                item.ruleId,
                item.ruleName,
                item.destinationType,
                item.beneficiaryId,
                item.savingsWalletId,
                item.ruleType,
                item.percentageBps,
                item.amountKobo,
                item.priority,
              ],
            );

            if (allocInsert.rows.length > 0) {
              const allocId = allocInsert.rows[0].id;
              const txType = item.destinationType === 'savings' ? 'savings_transfer' : 'beneficiary_transfer';
              const idempotencyKey = `alloc:${allocId}`;
              await client.query(
                `INSERT INTO payment_transactions (
                   user_id, salary_cycle_id, allocation_id, beneficiary_id, savings_wallet_id,
                   tx_type, destination_label, amount_kobo, status, idempotency_key, provider
                 )
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'pending', $9, $10)
                 ON CONFLICT (idempotency_key) DO NOTHING`,
                [
                  userId,
                  cycleId,
                  allocId,
                  item.beneficiaryId,
                  item.savingsWalletId,
                  txType,
                  item.destinationLabel,
                  item.amountKobo,
                  idempotencyKey,
                  item.destinationType === 'savings' ? 'internal_ledger' : this.paymentProvider.providerName,
                ],
              );
            }
          }
        }

        for (const skipped of preview.skippedItems) {
          await client.query(
            `INSERT INTO allocations (
               salary_cycle_id, user_id, allocation_rule_id, rule_name, destination_type,
               beneficiary_id, savings_wallet_id, rule_type, percentage_bps, amount_kobo, priority, status, skip_reason
             )
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'skipped_insufficient_funds', $12)
             ON CONFLICT (salary_cycle_id, allocation_rule_id) DO NOTHING`,
            [
              cycleId,
              userId,
              skipped.ruleId,
              skipped.ruleName,
              skipped.destinationType,
              skipped.beneficiaryId,
              skipped.savingsWalletId,
              skipped.ruleType,
              skipped.percentageBps,
              skipped.amountKobo,
              skipped.priority,
              skipped.skipReason ?? '',
            ],
          );
        }

        await client.query(
          `UPDATE salary_cycles
           SET status = 'processing',
               allocated_amount_kobo = $1,
               remaining_amount_kobo = $2,
               failure_reason = '',
               updated_at = NOW()
           WHERE id = $3`,
          [preview.totalAllocatedKobo, preview.remainingBalanceKobo, cycleId],
        );

        return {
          alreadyCompleted: false,
          grossKobo,
          allocatedKobo: preview.totalAllocatedKobo,
          remainingKobo: preview.remainingBalanceKobo,
        };
      }

      await client.query(
        `UPDATE salary_cycles SET status = 'processing', failure_reason = '', updated_at = NOW() WHERE id = $1`,
        [cycleId],
      );

      return {
        alreadyCompleted: false,
        grossKobo,
        allocatedKobo: Number(cycle.allocated_amount_kobo),
        remainingKobo: Number(cycle.remaining_amount_kobo),
      };
    });

    if (prepResult.alreadyCompleted) {
      const reconciliation = await this.db.transaction((c) => reconcileUserBalances(c, userId));
      return {
        cycleId,
        cycleStatus: 'completed',
        alreadyCompleted: true,
        allocatedKobo: prepResult.allocatedKobo,
        remainingKobo: prepResult.remainingKobo,
        reconciliation,
      };
    }

    // 3. Execute pending/failed payment_transactions with atomic per-leg claim so concurrent calls never double-pay
    const txsRes = await this.db.query<{
      id: string;
      allocation_id: string;
      tx_type: 'savings_transfer' | 'beneficiary_transfer';
      beneficiary_id: string | null;
      savings_wallet_id: string | null;
      destination_label: string;
      amount_kobo: string;
      status: string;
      idempotency_key: string;
      provider_reference: string | null;
      retry_count: number;
    }>(
      `SELECT id, allocation_id, tx_type, beneficiary_id, savings_wallet_id, destination_label,
              amount_kobo, status, idempotency_key, provider_reference, retry_count
       FROM payment_transactions
       WHERE salary_cycle_id = $1 AND tx_type IN ('savings_transfer', 'beneficiary_transfer')
       ORDER BY created_at ASC`,
      [cycleId],
    );

    let failedCount = 0;

    for (const tx of txsRes.rows) {
      if (tx.status === 'successful' || tx.status === 'reversed') {
        continue;
      }

      const amountKobo = Number(tx.amount_kobo);

      if (tx.tx_type === 'savings_transfer') {
        await this.db.transaction(async (client) => {
          const locked = await client.query<{ status: string }>(
            `SELECT status FROM payment_transactions WHERE id = $1 FOR UPDATE`,
            [tx.id],
          );
          if (locked.rows[0]?.status === 'successful' || locked.rows[0]?.status === 'reversed') return;

          const { ledgerTransactionId } = await postBalancedTransaction(client, {
            userId,
            salaryCycleId: cycleId,
            reference: `SAVINGS:${tx.id}`,
            txType: 'savings_allocation',
            description: `Savings allocation to ${tx.destination_label}`,
            entries: [
              { accountType: 'savings', direction: 'debit', amountKobo },
              { accountType: 'allocation_clearing', direction: 'credit', amountKobo },
            ],
          });

          await client.query(
            `UPDATE payment_transactions
             SET status = 'successful', provider_reference = $1, ledger_transaction_id = $2, updated_at = NOW()
             WHERE id = $3`,
            [`SAV_${tx.id.slice(0, 12)}`, ledgerTransactionId, tx.id],
          );
          if (tx.savings_wallet_id) {
            await client.query(
              `UPDATE savings_wallets SET balance_kobo = balance_kobo + $1, updated_at = NOW() WHERE id = $2 AND user_id = $3`,
              [amountKobo, tx.savings_wallet_id, userId],
            );
          }
          await client.query(
            `UPDATE allocations SET status = 'completed', updated_at = NOW() WHERE id = $1`,
            [tx.allocation_id],
          );
        });
        continue;
      }

      // If a transfer leg is already 'processing' with a provider reference and a manual/retry refresh was requested,
      // safely query verifyTransfer first instead of skipping for 30s or issuing a duplicate transfer.
      if (['processing', 'unknown', 'reconciliation_required'].includes(tx.status) && tx.provider_reference) {
        try {
          const verified = await this.paymentProvider.verifyTransfer(tx.provider_reference);
          if (verified.status === 'successful') {
            await this.settleBeneficiaryTransferSuccess(
              tx.id,
              tx.allocation_id,
              userId,
              cycleId,
              amountKobo,
              tx.destination_label,
              verified.reference,
              verified.transferCode,
            );
            continue;
          }
          if (verified.status !== 'failed') {
            continue;
          }
          // A new attempt is safe only after the provider explicitly confirms failure.
          await this.markBeneficiaryTransferFailed(
            tx.id,
            tx.allocation_id,
            verified.failureReason || 'Transfer failed during status verification',
          );
          tx.status = 'failed';
        } catch (err) {
          logger.warn('verifyTransfer check error before retry', {
            txId: tx.id,
            error: err instanceof Error ? err.message : 'Unknown error',
          });
          continue;
        }
      }

      // Beneficiary transfer leg — atomic claim before touching external payment provider
      const claimRes = await this.db.query<{
        id: string;
        provider_reference: string | null;
        retry_count: number;
      }>(
        `UPDATE payment_transactions
         SET status = 'processing', updated_at = NOW()
         WHERE id = $1
           AND (
             status IN ('pending', 'failed')
             OR (status = 'processing' AND updated_at < NOW() - INTERVAL '30 seconds')
           )
         RETURNING id, provider_reference, retry_count`,
        [tx.id],
      );

      if (claimRes.rows.length === 0) {
        // Another active worker owns or already settled this leg
        continue;
      }

      const previousStatus = tx.status;
      const existingRef = claimRes.rows[0].provider_reference;
      let transferAttempted = false;

      try {
        // If a provider_reference already existed from a previous pending/timeout attempt, verify first before retrying
        if (existingRef && ['processing', 'pending', 'unknown', 'reconciliation_required'].includes(previousStatus)) {
          const verified = await this.paymentProvider.verifyTransfer(existingRef);
          if (verified.status === 'successful') {
            await this.settleBeneficiaryTransferSuccess(
              tx.id,
              tx.allocation_id,
              userId,
              cycleId,
              amountKobo,
              tx.destination_label,
              verified.reference,
              verified.transferCode,
            );
            continue;
          }
          if (verified.status !== 'failed') {
            continue;
          }
          await this.markBeneficiaryTransferFailed(
            tx.id,
            tx.allocation_id,
            verified.failureReason || 'Transfer failed during status verification',
          );
          tx.status = 'failed';
        }

        const recipientCode = await this.ensureTransferRecipient(userId, tx.beneficiary_id!);
        const transferReference =
          existingRef && tx.status !== 'failed'
            ? existingRef
            : `ps_trf_${tx.id.replace(/-/g, '').slice(0, 18)}_${claimRes.rows[0].retry_count + 1}`;

        // Persist reference BEFORE calling provider so timeouts can be verified safely
        await this.db.query(
          `UPDATE payment_transactions
           SET status = 'processing', provider_reference = $1, failure_reason = '', updated_at = NOW()
           WHERE id = $2`,
          [transferReference, tx.id],
        );

        transferAttempted = true;
        const transferRes = await this.paymentProvider.initiateTransfer({
          amountKobo,
          recipientCode,
          reference: transferReference,
          reason: `PaySplit allocation: ${tx.destination_label}`,
        });

        if (transferRes.status === 'successful') {
          await this.settleBeneficiaryTransferSuccess(
            tx.id,
            tx.allocation_id,
            userId,
            cycleId,
            amountKobo,
            tx.destination_label,
            transferRes.reference,
            transferRes.transferCode,
          );
        } else if (transferRes.status === 'failed') {
          failedCount += 1;
          await this.markBeneficiaryTransferFailed(
            tx.id,
            tx.allocation_id,
            transferRes.failureReason || 'Transfer declined by payment provider',
          );
        } else {
          await this.db.query(
            `UPDATE payment_transactions
             SET status = $1, provider_transfer_code = $2, updated_at = NOW()
             WHERE id = $3`,
            [transferRes.status, transferRes.transferCode, tx.id],
          );
          await this.db.query(
            `UPDATE allocations SET status = 'processing', updated_at = NOW() WHERE id = $1`,
            [tx.allocation_id],
          );
        }
      } catch (err) {
        const msg =
          err instanceof ProviderCredentialsMissingError || err instanceof ProviderApiError
            ? err.message
            : err instanceof Error
              ? err.message
              : 'Transfer execution failed';
        logger.warn('Beneficiary transfer execution error', {
          txId: tx.id,
          cycleId,
          error: msg,
        });
        if (transferAttempted) {
          await this.markBeneficiaryTransferUnknown(tx.id, tx.allocation_id, msg);
        } else {
          failedCount += 1;
          await this.markBeneficiaryTransferFailed(tx.id, tx.allocation_id, msg);
        }
      }
    }

    // 4. Compute authoritative salary cycle state from all legs
    const { cycleStatus, total, successful, failed, pending } = await this.recomputeCycleStatus(cycleId);

    await this.db.query(
      `UPDATE processing_jobs
       SET status = CASE WHEN $1 IN ('completed', 'partially_completed') THEN 'completed' ELSE 'failed' END,
           locked_at = NULL,
           locked_by = '',
           updated_at = NOW()
       WHERE idempotency_key = $2`,
      [cycleStatus, `split_cycle:${cycleId}`],
    );

    const reconciliation = await this.db.transaction((c) => reconcileUserBalances(c, userId));

    if (userEmail) {
      if (cycleStatus === 'completed') {
        await this.notifications.notifyUser({
          userId,
          email: userEmail,
          category: 'split_completed',
          title: 'Salary Split Completed',
          message: `All allocations for your salary cycle (${formatNgnFromKobo(prepResult.allocatedKobo)} distributed, ${formatNgnFromKobo(prepResult.remainingKobo)} retained) have completed.`,
        });
      } else if (cycleStatus === 'partially_completed') {
        await this.notifications.notifyUser({
          userId,
          email: userEmail,
          category: 'split_partially_completed',
          title: 'Salary Split Partially Completed',
          message: `${successful} of ${total} allocations completed (${failed} failed, ${pending} pending). You can safely retry failed transfers from Salary Cycles.`,
        });
      } else if (cycleStatus === 'failed' || failedCount > 0) {
        await this.notifications.notifyUser({
          userId,
          email: userEmail,
          category: 'transfer_failed',
          title: 'Salary Split Transfer Attention Needed',
          message: `One or more beneficiary transfers could not be completed. Funds remain safely reserved in your ledger for retry or reversal.`,
        });
      }
    }

    return {
      cycleId,
      cycleStatus,
      alreadyCompleted: false,
      allocatedKobo: prepResult.allocatedKobo,
      remainingKobo: prepResult.remainingKobo,
      reconciliation,
    };
  }

  public async recomputeCycleStatus(
    cycleId: string,
    client?: DbClient,
  ): Promise<{
    cycleStatus: 'completed' | 'partially_completed' | 'failed' | 'processing';
    total: number;
    successful: number;
    failed: number;
    pending: number;
  }> {
    const runner = client ?? this.db;
    const summaryRes = await runner.query<{
      total: string;
      successful: string;
      reversed: string;
      failed: string;
      pending: string;
    }>(
      `SELECT
         COUNT(*) AS total,
         COUNT(*) FILTER (WHERE status = 'successful') AS successful,
         COUNT(*) FILTER (WHERE status = 'reversed') AS reversed,
         COUNT(*) FILTER (WHERE status = 'failed') AS failed,
         COUNT(*) FILTER (WHERE status IN ('pending', 'processing', 'unknown', 'reconciliation_required')) AS pending
       FROM payment_transactions
       WHERE salary_cycle_id = $1 AND tx_type IN ('savings_transfer', 'beneficiary_transfer')`,
      [cycleId],
    );

    const counts = summaryRes.rows[0];
    const total = Number(counts?.total ?? 0);
    const successful = Number(counts?.successful ?? 0);
    const reversed = Number(counts?.reversed ?? 0);
    const failed = Number(counts?.failed ?? 0);
    const pending = Number(counts?.pending ?? 0);
    const settled = successful + reversed;

    let cycleStatus: 'completed' | 'partially_completed' | 'failed' | 'processing' = 'completed';
    if (total === 0 || settled === total) {
      cycleStatus = 'completed';
    } else if (pending > 0) {
      cycleStatus = settled > 0 ? 'partially_completed' : 'processing';
    } else if (failed > 0 && settled > 0) {
      cycleStatus = 'partially_completed';
    } else if (failed > 0 && settled === 0) {
      cycleStatus = 'failed';
    }

    await runner.query(
      `UPDATE salary_cycles
       SET status = $1,
           processed_at = CASE WHEN $1 = 'completed' THEN COALESCE(processed_at, NOW()) ELSE processed_at END,
           updated_at = NOW()
       WHERE id = $2`,
      [cycleStatus, cycleId],
    );

    return { cycleStatus, total, successful, failed, pending };
  }

  private async ensureTransferRecipient(userId: string, beneficiaryId: string): Promise<string> {
    const benRes = await this.db.query<{
      id: string;
      name: string;
      account_number: string;
      bank_code: string;
      bank_name: string;
      recipient_code: string | null;
    }>(
      `SELECT b.id, b.name, b.account_number, b.bank_code, b.bank_name, tr.recipient_code
       FROM beneficiaries b
       LEFT JOIN transfer_recipients tr ON tr.id = b.transfer_recipient_id
       WHERE b.id = $1 AND b.user_id = $2`,
      [beneficiaryId, userId],
    );

    if (benRes.rows.length === 0) {
      throw new DomainValidationError('Beneficiary no longer exists.');
    }

    const ben = benRes.rows[0];
    if (ben.recipient_code) {
      return ben.recipient_code;
    }

    const created = await this.paymentProvider.createTransferRecipient({
      name: ben.name,
      accountNumber: ben.account_number,
      bankCode: ben.bank_code,
    });

    await this.db.transaction(async (client) => {
      const trInsert = await client.query<{ id: string }>(
        `INSERT INTO transfer_recipients (
           user_id, provider, recipient_code, account_name, account_number, bank_code, bank_name
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (user_id, provider, account_number, bank_code)
         DO UPDATE SET recipient_code = EXCLUDED.recipient_code
         RETURNING id`,
        [
          userId,
          this.paymentProvider.providerName,
          created.recipientCode,
          created.accountName,
          ben.account_number,
          ben.bank_code,
          created.bankName || ben.bank_name,
        ],
      );
      await client.query(
        `UPDATE beneficiaries SET transfer_recipient_id = $1, updated_at = NOW() WHERE id = $2`,
        [trInsert.rows[0].id, ben.id],
      );
    });

    return created.recipientCode;
  }

  public async settleBeneficiaryTransferSuccess(
    txId: string,
    allocationId: string,
    userId: string,
    cycleId: string,
    amountKobo: number,
    destinationLabel: string,
    providerRef: string,
    transferCode: string,
  ): Promise<void> {
    await this.db.transaction(async (client) => {
      const locked = await client.query<{ status: string }>(
        `SELECT status FROM payment_transactions WHERE id = $1 FOR UPDATE`,
        [txId],
      );
      if (locked.rows[0]?.status === 'successful' || locked.rows[0]?.status === 'reversed') {
        return;
      }

      const { ledgerTransactionId } = await postBalancedTransaction(client, {
        userId,
        salaryCycleId: cycleId,
        reference: `DISB:${txId}`,
        txType: 'beneficiary_disbursement',
        description: `Beneficiary transfer to ${destinationLabel}`,
        entries: [
          { accountType: 'external_disbursement', direction: 'debit', amountKobo },
          { accountType: 'allocation_clearing', direction: 'credit', amountKobo },
        ],
      });

      await client.query(
        `UPDATE payment_transactions
         SET status = 'successful',
             provider_reference = $1,
             provider_transfer_code = $2,
             failure_reason = '',
             ledger_transaction_id = $3,
             updated_at = NOW()
         WHERE id = $4`,
        [providerRef, transferCode, ledgerTransactionId, txId],
      );
      await client.query(
        `UPDATE allocations SET status = 'completed', updated_at = NOW() WHERE id = $1`,
        [allocationId],
      );
    });
  }

  public async markBeneficiaryTransferFailed(
    txId: string,
    allocationId: string,
    reason: string,
  ): Promise<void> {
    await this.db.transaction(async (client) => {
      await client.query(
        `UPDATE payment_transactions
         SET status = 'failed',
             failure_reason = $1,
             retry_count = retry_count + 1,
             updated_at = NOW()
         WHERE id = $2 AND status NOT IN ('successful', 'reversed')`,
        [reason, txId],
      );
      await client.query(
        `UPDATE allocations SET status = 'failed', updated_at = NOW() WHERE id = $1 AND status NOT IN ('completed', 'reversed')`,
        [allocationId],
      );
    });
  }

  public async markBeneficiaryTransferUnknown(
    txId: string,
    allocationId: string,
    reason: string,
  ): Promise<void> {
    await this.db.transaction(async (client) => {
      await client.query(
        `UPDATE payment_transactions
         SET status = 'unknown',
             failure_reason = $1,
             updated_at = NOW()
         WHERE id = $2 AND status NOT IN ('successful', 'failed', 'reversed')`,
        [reason, txId],
      );
      await client.query(
        `UPDATE allocations
         SET status = 'processing', updated_at = NOW()
         WHERE id = $1 AND status NOT IN ('completed', 'failed', 'reversed')`,
        [allocationId],
      );
    });
  }

  public async reverseFailedTransferToCollection(txId: string, userId: string): Promise<void> {
    await this.db.transaction(async (client) => {
      const res = await client.query<{
        id: string;
        allocation_id: string;
        salary_cycle_id: string;
        amount_kobo: string;
        status: string;
        destination_label: string;
      }>(
        `SELECT id, allocation_id, salary_cycle_id, amount_kobo, status, destination_label
         FROM payment_transactions
         WHERE id = $1 AND user_id = $2
         FOR UPDATE`,
        [txId, userId],
      );

      if (res.rows.length === 0) {
        throw new DomainValidationError('Transaction not found.');
      }
      const tx = res.rows[0];
      if (tx.status !== 'failed') {
        throw new DomainConflictError('Only failed transactions can be reversed back to collection balance.');
      }

      const amountKobo = Number(tx.amount_kobo);
      await postBalancedTransaction(client, {
        userId,
        salaryCycleId: tx.salary_cycle_id,
        reference: `REV:${tx.id}`,
        txType: 'reversal',
        description: `Reversal of failed transfer to ${tx.destination_label}`,
        entries: [
          { accountType: 'collection', direction: 'debit', amountKobo },
          { accountType: 'allocation_clearing', direction: 'credit', amountKobo },
        ],
      });

      await client.query(
        `UPDATE payment_transactions SET status = 'reversed', updated_at = NOW() WHERE id = $1`,
        [tx.id],
      );
      await client.query(
        `UPDATE allocations SET status = 'reversed', updated_at = NOW() WHERE id = $1`,
        [tx.allocation_id],
      );
      await client.query(
        `UPDATE salary_cycles
         SET allocated_amount_kobo = GREATEST(0, allocated_amount_kobo - $1),
             remaining_amount_kobo = remaining_amount_kobo + $1,
             updated_at = NOW()
         WHERE id = $2`,
        [amountKobo, tx.salary_cycle_id],
      );

      await this.recomputeCycleStatus(tx.salary_cycle_id, client);
    });
  }

  public async withdrawFromWalletToCollection(
    userId: string,
    walletId: string,
    amountKobo: number,
    idempotencyKey?: string,
  ): Promise<{
    wallet: { id: string; name: string; category: string; targetKobo: number; balanceKobo: number; status: string };
    transactionId: string;
    feeKobo: number;
    netAmountKobo: number;
    duplicate?: boolean;
    reconciliation: Awaited<ReturnType<typeof reconcileUserBalances>>;
  }> {
    if (!Number.isSafeInteger(amountKobo) || amountKobo <= 0) {
      throw new DomainValidationError('Withdrawal amount must be a positive integer in kobo.');
    }

    // Strict backend KYC gate for wallet-to-salary movements
    const kycRes = await this.db.query<{ status: string }>(
      `SELECT status FROM kyc_records WHERE user_id = $1`,
      [userId],
    );
    const kycStatus = kycRes.rows[0]?.status ?? 'unverified';
    if (kycStatus !== 'verified') {
      await this.db.query(
        `INSERT INTO audit_logs (user_id, actor_type, action, resource_type, resource_id, metadata)
         VALUES ($1, 'user', 'wallet_withdrawal_blocked_kyc', 'savings_wallet', $2, $3::jsonb)`,
        [userId, walletId, JSON.stringify({ kycStatus, amountKobo })],
      );
      throw new KycNotVerifiedError(
        kycStatus,
        `Wallet movement blocked: KYC verification is required (current status: ${kycStatus}).`,
      );
    }

    return this.db.transaction(async (client) => {
      const resolvedIdempKey = idempotencyKey?.trim() ? `wdr:${userId}:${idempotencyKey.trim()}` : null;

      if (resolvedIdempKey) {
        const existingTx = await client.query<{ id: string }>(
          `SELECT id FROM payment_transactions WHERE idempotency_key = $1 AND user_id = $2`,
          [resolvedIdempKey, userId],
        );
        if (existingTx.rows.length > 0) {
          const wExisting = await client.query<{
            id: string;
            name: string;
            category: string;
            target_kobo: string;
            balance_kobo: string;
            status: string;
          }>(
            `SELECT id, name, category, target_kobo, balance_kobo, status FROM savings_wallets WHERE id = $1 AND user_id = $2`,
            [walletId, userId],
          );
          if (wExisting.rows.length === 0) throw new DomainValidationError('Wallet not found.');
          const ew = wExisting.rows[0];
          const reconciliation = await reconcileUserBalances(client, userId);
          return {
            wallet: {
              id: ew.id,
              name: ew.name,
              category: ew.category,
              targetKobo: Number(ew.target_kobo),
              balanceKobo: Number(ew.balance_kobo),
              status: ew.status,
            },
            transactionId: existingTx.rows[0].id,
            feeKobo: 0,
            netAmountKobo: amountKobo,
            duplicate: true,
            reconciliation,
          };
        }
      }

      const wRes = await client.query<{
        id: string;
        name: string;
        category: string;
        target_kobo: string;
        balance_kobo: string;
        status: string;
      }>(
        `SELECT id, name, category, target_kobo, balance_kobo, status
         FROM savings_wallets
         WHERE id = $1 AND user_id = $2
         FOR UPDATE`,
        [walletId, userId],
      );

      if (wRes.rows.length === 0) {
        throw new DomainValidationError('Wallet not found.');
      }

      const wallet = wRes.rows[0];
      const currentBal = Number(wallet.balance_kobo);
      if (currentBal < amountKobo) {
        throw new DomainValidationError(
          `Insufficient wallet balance (${formatNgnFromKobo(currentBal)}) for withdrawal of ${formatNgnFromKobo(amountKobo)}.`,
        );
      }

      const txRef = `WDR_${walletId.replace(/-/g, '').slice(0, 8)}_${Date.now()}`;
      const finalIdempKey = resolvedIdempKey || `wdr:${txRef}`;
      const { ledgerTransactionId } = await postBalancedTransaction(client, {
        userId,
        salaryCycleId: null,
        reference: `WALLET_WDR:${txRef}`,
        txType: 'wallet_withdrawal',
        description: `Transfer from wallet "${wallet.name}" back to salary collection account`,
        entries: [
          { accountType: 'collection', direction: 'debit', amountKobo },
          { accountType: 'savings', direction: 'credit', amountKobo },
        ],
      });

      const updatedWalletRes = await client.query<{
        id: string;
        name: string;
        category: string;
        target_kobo: string;
        balance_kobo: string;
        status: string;
      }>(
        `UPDATE savings_wallets
         SET balance_kobo = balance_kobo - $1, updated_at = NOW()
         WHERE id = $2
         RETURNING id, name, category, target_kobo, balance_kobo, status`,
        [amountKobo, walletId],
      );

      const ptRes = await client.query<{ id: string }>(
        `INSERT INTO payment_transactions (
           user_id, savings_wallet_id, tx_type, destination_label, amount_kobo,
           status, idempotency_key, provider, provider_reference, ledger_transaction_id
         )
         VALUES ($1, $2, 'wallet_withdrawal', $3, $4, 'successful', $5, 'internal_ledger', $6, $7)
         RETURNING id`,
        [
          userId,
          walletId,
          `Salary Collection Account (from ${wallet.name})`,
          amountKobo,
          finalIdempKey,
          txRef,
          ledgerTransactionId,
        ],
      );

      await client.query(
        `INSERT INTO audit_logs (user_id, actor_type, action, resource_type, resource_id, metadata)
         VALUES ($1, 'user', 'wallet_withdrawal', 'savings_wallet', $2, $3::jsonb)`,
        [userId, walletId, JSON.stringify({ amountKobo, transactionId: ptRes.rows[0].id })],
      );

      const reconciliation = await reconcileUserBalances(client, userId);
      const uw = updatedWalletRes.rows[0];
      return {
        wallet: {
          id: uw.id,
          name: uw.name,
          category: uw.category,
          targetKobo: Number(uw.target_kobo),
          balanceKobo: Number(uw.balance_kobo),
          status: uw.status,
        },
        transactionId: ptRes.rows[0].id,
        feeKobo: 0,
        netAmountKobo: amountKobo,
        reconciliation,
      };
    });
  }
}
