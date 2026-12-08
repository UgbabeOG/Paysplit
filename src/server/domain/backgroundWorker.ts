import crypto from 'node:crypto';
import { type Database } from '../db/client.ts';
import { type PaymentProvider } from '../providers/types.ts';
import { type NotificationService } from '../providers/resend.ts';
import { KycNotVerifiedError, SalarySplitService } from './salarySplitService.ts';
import { formatNgnFromKobo } from './allocationEngine.ts';
import { logger } from '../utils/logger.ts';

export class BackgroundWorker {
  private timer: NodeJS.Timeout | null = null;
  private activeTick: Promise<void> | null = null;
  private stopped = false;
  private readonly workerId = crypto.randomUUID();

  constructor(
    private readonly db: Database,
    private readonly splitService: SalarySplitService,
    private readonly paymentProvider: PaymentProvider,
    private readonly notifications: NotificationService,
  ) {}

  public start(intervalMs = 30_000): void {
    if (this.timer) return;
    this.stopped = false;
    this.timer = setInterval(() => {
      void this.runMaintenanceTick();
    }, intervalMs);
    this.timer.unref();
    logger.info('paysplit_background_worker_started', { intervalMs });
  }

  public async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.activeTick) {
      await this.activeTick.catch(() => undefined);
    }
  }

  public async runMaintenanceTick(): Promise<{
    jobsProcessed: number;
    transfersReconciled: number;
    remindersSent: number;
  }> {
    if (this.activeTick) {
      await this.activeTick;
      return { jobsProcessed: 0, transfersReconciled: 0, remindersSent: 0 };
    }

    let summary = { jobsProcessed: 0, transfersReconciled: 0, remindersSent: 0 };
    const tickPromise = (async () => {
      try {
        const jobsProcessed = await this.processPendingSplitJobs();
        const transfersReconciled = await this.pollPendingTransfers();
        const remindersSent = await this.sendExpectedPaydayNotices();
        summary = { jobsProcessed, transfersReconciled, remindersSent };
      } catch (err) {
        logger.warn('paysplit_worker_tick_error', {
          error: err instanceof Error ? err.message : 'Unknown worker error',
        });
      }
    })();

    this.activeTick = tickPromise;
    try {
      await tickPromise;
      return summary;
    } finally {
      this.activeTick = null;
    }
  }

  private async processPendingSplitJobs(): Promise<number> {
    let processed = 0;
    await this.db.query(
      `UPDATE processing_jobs
       SET status = 'failed', last_error = 'Maximum attempts exceeded after worker lease expiry',
           locked_at = NULL, locked_by = '', updated_at = NOW()
       WHERE status IN ('pending', 'running') AND attempts >= max_attempts`,
    );
    for (let i = 0; i < 10; i++) {
      if (this.stopped) break;
      const claimed = await this.db.query<{
        id: string;
        payload: { salaryCycleId?: string; userId?: string };
      }>(
        `WITH candidate AS (
           SELECT id
           FROM processing_jobs
           WHERE job_type = 'split_salary_cycle'
             AND attempts < max_attempts
             AND (
               (status = 'pending' AND next_run_at <= NOW())
               OR (status = 'running' AND (locked_at IS NULL OR locked_at < NOW() - INTERVAL '2 minutes'))
             )
           ORDER BY next_run_at ASC
           FOR UPDATE SKIP LOCKED
           LIMIT 1
         )
         UPDATE processing_jobs AS job
         SET status = 'running', attempts = attempts + 1, locked_at = NOW(),
             locked_by = $1, updated_at = NOW()
         FROM candidate
         WHERE job.id = candidate.id
         RETURNING job.id, job.payload`,
        [this.workerId],
      );
      if (claimed.rows.length === 0) continue;

      const job = claimed.rows[0];
      const cycleId = job.payload?.salaryCycleId;
      const userId = job.payload?.userId;
      if (!cycleId || !userId) {
        await this.db.query(
          `UPDATE processing_jobs
           SET status = 'failed', last_error = 'Invalid job payload',
               locked_at = NULL, locked_by = '', updated_at = NOW()
           WHERE id = $1`,
          [job.id],
        );
        continue;
      }

      try {
        await this.splitService.processSalaryCycle(cycleId, userId, 'retry');
        processed += 1;
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Retry failed';
        if (err instanceof KycNotVerifiedError) {
          await this.db.query(
            `UPDATE processing_jobs
             SET status = 'pending', attempts = GREATEST(attempts - 1, 0), last_error = $1,
                 next_run_at = NOW() + INTERVAL '1 day', locked_at = NULL, locked_by = '',
                 updated_at = NOW()
             WHERE id = $2`,
            [msg, job.id],
          );
        } else {
          await this.db.query(
            `UPDATE processing_jobs
             SET status = CASE WHEN attempts >= max_attempts THEN 'failed' ELSE 'pending' END,
                 last_error = $1,
                 next_run_at = NOW() + make_interval(secs => LEAST(3600, 15 * (2 ^ GREATEST(attempts - 1, 0)))),
                 locked_at = NULL, locked_by = '',
                 updated_at = NOW()
             WHERE id = $2`,
            [msg, job.id],
          );
        }
      }
    }
    return processed;
  }

  private async pollPendingTransfers(): Promise<number> {
    if (!this.paymentProvider.isConfigured()) {
      return 0;
    }
    let reconciled = 0;
    const rows = await this.db.query<{
      id: string;
      allocation_id: string;
      user_id: string;
      salary_cycle_id: string;
      amount_kobo: string;
      destination_label: string;
      provider_reference: string;
    }>(
      `SELECT id, allocation_id, user_id, salary_cycle_id, amount_kobo, destination_label, provider_reference
       FROM payment_transactions
       WHERE tx_type = 'beneficiary_transfer'
         AND status IN ('pending', 'processing', 'unknown', 'reconciliation_required')
         AND provider_reference IS NOT NULL
         AND provider_reference <> ''
       ORDER BY updated_at ASC
       LIMIT 20`,
    );

    const touchedCycles = new Set<string>();

    for (const tx of rows.rows) {
      if (this.stopped) break;
      try {
        const verified = await this.paymentProvider.verifyTransfer(tx.provider_reference);
        if (verified.status === 'successful') {
          await this.splitService.settleBeneficiaryTransferSuccess(
            tx.id,
            tx.allocation_id,
            tx.user_id,
            tx.salary_cycle_id,
            Number(tx.amount_kobo),
            tx.destination_label,
            verified.reference,
            verified.transferCode,
          );
          touchedCycles.add(tx.salary_cycle_id);
          reconciled += 1;
        } else if (verified.status === 'failed') {
          await this.splitService.markBeneficiaryTransferFailed(
            tx.id,
            tx.allocation_id,
            verified.failureReason || 'Transfer failed during verification poll',
          );
          touchedCycles.add(tx.salary_cycle_id);
          reconciled += 1;
        }
      } catch (err) {
        logger.warn('worker_poll_transfer_error', {
          txId: tx.id,
          error: err instanceof Error ? err.message : 'Poll error',
        });
      }
    }

    for (const cycleId of touchedCycles) {
      await this.splitService.recomputeCycleStatus(cycleId);
    }

    return reconciled;
  }

  /**
   * Sends helpful upcoming-payday or missed-payday notices based on the user's configured
   * expected salary date. NEVER creates a salary cycle or triggers any split!
   */
  private async sendExpectedPaydayNotices(): Promise<number> {
    let sent = 0;
    const now = new Date();
    const todayUtc = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const year = todayUtc.getUTCFullYear();
    const month = todayUtc.getUTCMonth();
    const daysInMonth = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
    const todayDay = todayUtc.getUTCDate();
    const monthStartIso = new Date(Date.UTC(year, month, 1)).toISOString();

    const profiles = await this.db.query<{
      user_id: string;
      email: string;
      expected_salary_kobo: string;
      pay_day_of_month: number;
      employer_name: string;
    }>(
      `SELECT sp.user_id, u.email, sp.expected_salary_kobo, sp.pay_day_of_month, sp.employer_name
       FROM salary_profiles sp
       JOIN users u ON u.id = sp.user_id
       WHERE sp.expected_salary_kobo > 0`,
    );

    for (const prof of profiles.rows) {
      if (this.stopped) break;
      const clampedPayDay = Math.min(Number(prof.pay_day_of_month), daysInMonth);
      const dayDiff = clampedPayDay - todayDay;

      if (dayDiff >= 0 && dayDiff <= 2) {
        const recentNotice = await this.db.query<{ id: string }>(
          `SELECT id FROM notifications
           WHERE user_id = $1 AND category = 'upcoming_salary_reminder' AND created_at > NOW() - INTERVAL '5 days'
           LIMIT 1`,
          [prof.user_id],
        );
        if (recentNotice.rows.length === 0) {
          await this.notifications.notifyUser({
            userId: prof.user_id,
            email: prof.email,
            category: 'upcoming_salary_reminder',
            title: 'Upcoming Expected Salary Date',
            message: `Your expected salary (${formatNgnFromKobo(Number(prof.expected_salary_kobo))}${prof.employer_name ? ` from ${prof.employer_name}` : ''}) is scheduled around day ${clampedPayDay} of this month. Splits only run automatically after a confirmed collection account deposit.`,
            sendEmail: false,
          });
          sent += 1;
        }
      } else if (todayDay > clampedPayDay && todayDay - clampedPayDay <= 3) {
        const cycleThisMonth = await this.db.query<{ id: string }>(
          `SELECT id FROM salary_cycles WHERE user_id = $1 AND received_at >= $2::timestamptz LIMIT 1`,
          [prof.user_id, monthStartIso],
        );
        if (cycleThisMonth.rows.length === 0) {
          const recentMissed = await this.db.query<{ id: string }>(
            `SELECT id FROM notifications
             WHERE user_id = $1 AND category = 'missed_payday_notice' AND created_at > NOW() - INTERVAL '10 days'
             LIMIT 1`,
            [prof.user_id],
          );
          if (recentMissed.rows.length === 0) {
            await this.notifications.notifyUser({
              userId: prof.user_id,
              email: prof.email,
              category: 'missed_payday_notice',
              title: 'No Confirmed Salary Credit Received Yet',
              message: `Your expected payday (day ${clampedPayDay}) has passed without a confirmed credit to your dedicated collection account. No automatic split was triggered.`,
              sendEmail: false,
            });
            sent += 1;
          }
        }
      }
    }
    return sent;
  }
}
