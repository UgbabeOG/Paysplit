import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { createDatabase } from '../src/server/db/client.ts';
import { createPaySplitApp } from '../src/server/app.ts';
import { DojahKycProvider } from '../src/server/providers/dojah.ts';
import { NotificationService } from '../src/server/providers/resend.ts';
import { reconcileUserBalances } from '../src/server/domain/ledgerService.ts';
import {
  type BankOption,
  type DedicatedAccountInput,
  type DedicatedAccountResult,
  type InitiateTransferInput,
  type PaymentProvider,
  type TransferRecipientInput,
  type TransferRecipientResult,
  type TransferStatusResult,
  type VerifiedIncomingPayment,
} from '../src/server/providers/types.ts';

class TestPaymentProvider implements PaymentProvider {
  public readonly providerName = 'paystack';
  public transferCalls: InitiateTransferInput[] = [];
  public verifyTransferCalls: string[] = [];
  public failForRecipient: Set<string> = new Set();
  public pendingOnFirstAttempt: Set<string> = new Set();
  public verifiedPayments = new Map<string, VerifiedIncomingPayment>();
  public transferResults = new Map<string, TransferStatusResult>();
  public readonly webhookSecret = 'test_paystack_webhook_secret';

  isConfigured() {
    return true;
  }

  async listBanks(): Promise<BankOption[]> {
    return [{ name: 'GTBank', code: '058' }];
  }

  async createDedicatedAccount(input: DedicatedAccountInput): Promise<DedicatedAccountResult> {
    return {
      provider: 'paystack',
      customerCode: 'CUS_test_1',
      providerAccountId: '101',
      accountNumber: '9930000902',
      accountName: `${input.firstName} ${input.lastName}`,
      bankName: 'Test Bank',
      bankSlug: 'test-bank',
      currency: 'NGN',
    };
  }

  async requeryDedicatedAccount(): Promise<void> {}

  async verifyIncomingPayment(reference: string): Promise<VerifiedIncomingPayment> {
    const found = this.verifiedPayments.get(reference);
    if (!found) throw new Error(`Unknown payment reference ${reference}`);
    return found;
  }

  async createTransferRecipient(input: TransferRecipientInput): Promise<TransferRecipientResult> {
    return {
      recipientCode: `RCP_${input.accountNumber}`,
      accountName: input.name,
      bankName: 'GTBank',
    };
  }

  async initiateTransfer(input: InitiateTransferInput): Promise<TransferStatusResult> {
    this.transferCalls.push(input);

    if (this.pendingOnFirstAttempt.has(input.recipientCode)) {
      this.pendingOnFirstAttempt.delete(input.recipientCode);
      const result: TransferStatusResult = {
        reference: input.reference,
        transferCode: `TRF_${input.reference}`,
        status: 'processing',
      };
      // When verifyTransfer is subsequently called, it resolves as successful
      this.transferResults.set(input.reference, {
        reference: input.reference,
        transferCode: `TRF_${input.reference}`,
        status: 'successful',
      });
      return result;
    }

    if (this.failForRecipient.has(input.recipientCode)) {
      const failed: TransferStatusResult = {
        reference: input.reference,
        transferCode: `TRF_${input.reference}`,
        status: 'failed',
        failureReason: 'Simulated bank timeout',
      };
      this.transferResults.set(input.reference, failed);
      return failed;
    }

    const ok: TransferStatusResult = {
      reference: input.reference,
      transferCode: `TRF_${input.reference}`,
      status: 'successful',
    };
    this.transferResults.set(input.reference, ok);
    return ok;
  }

  async verifyTransfer(reference: string): Promise<TransferStatusResult> {
    this.verifyTransferCalls.push(reference);
    return (
      this.transferResults.get(reference) ?? {
        reference,
        transferCode: `TRF_${reference}`,
        status: 'failed',
        failureReason: 'Not found',
      }
    );
  }

  verifyWebhookSignature(rawBody: Buffer | string, signatureHeader: string | undefined): boolean {
    if (!signatureHeader) return false;
    const expected = crypto.createHmac('sha512', this.webhookSecret).update(rawBody).digest('hex');
    return expected === signatureHeader;
  }
}

async function startTestHarness() {
  const db = await createDatabase({ pgliteDir: 'memory://' });
  const paymentProvider = new TestPaymentProvider();
  const kycProvider = new DojahKycProvider();
  const notifications = new NotificationService(db);
  const app = createPaySplitApp({ db, paymentProvider, kycProvider, notifications });

  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;

  return {
    db,
    paymentProvider,
    baseUrl,
    async close() {
      await new Promise<void>((r) => server.close(() => r()));
      await db.close();
    },
  };
}

async function registerUser(baseUrl: string, email: string) {
  const res = await fetch(`${baseUrl}/api/v1/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email,
      password: 'StrongPassword123!',
      firstName: 'Ada',
      lastName: 'Okafor',
      phone: '+2348012345678',
    }),
  });
  assert.equal(res.status, 201);
  return (await res.json()) as { token: string; user: { id: string; email: string } };
}

test('enforces auth, cross-user isolation, webhook signatures, KYC gate, ledger balance, idempotency, retries & reversals', async () => {
  const h = await startTestHarness();

  try {
    // 1. Security: unauthenticated access rejected
    const unauth = await fetch(`${h.baseUrl}/api/v1/dashboard`);
    assert.equal(unauth.status, 401);

    // 2. Register User A and User B
    const userA = await registerUser(h.baseUrl, 'ada@example.com');
    const userB = await registerUser(h.baseUrl, 'chidi@example.com');

    // 3. Create dedicated collection account for User A
    const dvaRes = await fetch(`${h.baseUrl}/api/v1/collection-accounts`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${userA.token}` },
    });
    assert.equal(dvaRes.status, 201);

    // 4. Add two beneficiaries for User A
    const ben1Res = await fetch(`${h.baseUrl}/api/v1/beneficiaries`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${userA.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Mother',
        relationship: 'Mother',
        bankCode: '058',
        bankName: 'GTBank',
        accountNumber: '0123456789',
      }),
    });
    assert.equal(ben1Res.status, 201);
    const ben1 = ((await ben1Res.json()) as { beneficiary: { id: string } }).beneficiary;

    const ben2Res = await fetch(`${h.baseUrl}/api/v1/beneficiaries`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${userA.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Brother',
        relationship: 'Brother',
        bankCode: '058',
        bankName: 'GTBank',
        accountNumber: '0987654321',
      }),
    });
    assert.equal(ben2Res.status, 201);
    const ben2 = ((await ben2Res.json()) as { beneficiary: { id: string } }).beneficiary;

    // 5. Security: Cross-user resource isolation (User B cannot delete or modify User A's beneficiary)
    const crossDelete = await fetch(`${h.baseUrl}/api/v1/beneficiaries/${ben1.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${userB.token}` },
    });
    assert.equal(crossDelete.status, 404);

    // 6. Configure rules: 10% Mother (60k), ₦50k Brother, ₦200k Savings on ₦600k salary
    for (const ruleBody of [
      {
        name: 'Mother 10%',
        destinationType: 'beneficiary',
        beneficiaryId: ben1.id,
        ruleType: 'percentage',
        percentageBps: 1000,
        priority: 1,
      },
      {
        name: 'Brother Fixed',
        destinationType: 'beneficiary',
        beneficiaryId: ben2.id,
        ruleType: 'fixed',
        fixedAmountKobo: 5_000_000,
        priority: 2,
      },
      {
        name: 'Emergency Savings',
        destinationType: 'savings',
        ruleType: 'fixed',
        fixedAmountKobo: 20_000_000,
        priority: 3,
      },
    ]) {
      const rRes = await fetch(`${h.baseUrl}/api/v1/rules`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${userA.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(ruleBody),
      });
      assert.equal(rRes.status, 201);
    }

    // 7. Invalid webhook signature rejected
    const badSigRes = await fetch(`${h.baseUrl}/api/v1/webhooks/payments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-paystack-signature': 'bad_sig' },
      body: JSON.stringify({ event: 'charge.success', data: { reference: 'SAL_1' } }),
    });
    assert.equal(badSigRes.status, 401);

    // 7b. Non-dedicated-collection-account charge (e.g. ordinary card payment) MUST NOT trigger salary cycle or credit ledger
    h.paymentProvider.verifiedPayments.set('CARD_REF_999', {
      reference: 'CARD_REF_999',
      amountKobo: 50_000_000,
      currency: 'NGN',
      status: 'success',
      channel: 'card',
      senderName: 'Card Checkout',
      senderBank: 'Visa',
      receiverAccountNumber: '9930000902',
      paidAt: new Date().toISOString(),
    });
    const cardPayload = JSON.stringify({
      event: 'charge.success',
      data: { id: 4999, reference: 'CARD_REF_999', amount: 50_000_000 },
    });
    const cardSig = crypto
      .createHmac('sha512', h.paymentProvider.webhookSecret)
      .update(cardPayload)
      .digest('hex');
    const cardWhRes = await fetch(`${h.baseUrl}/api/v1/webhooks/payments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-paystack-signature': cardSig },
      body: cardPayload,
    });
    assert.equal(cardWhRes.status, 200);
    assert.equal(((await cardWhRes.json()) as { status?: string }).status, 'ignored');

    const requeryCardRes = await fetch(`${h.baseUrl}/api/v1/collection-accounts/requery`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${userA.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ providerReference: 'CARD_REF_999' }),
    });
    assert.equal(requeryCardRes.status, 403);

    // 8. Valid Paystack dedicated collection account incoming salary webhook (₦600,000 = 60,000,000 kobo)
    h.paymentProvider.verifiedPayments.set('SAL_REF_001', {
      reference: 'SAL_REF_001',
      amountKobo: 60_000_000,
      currency: 'NGN',
      status: 'success',
      channel: 'dedicated_nuban',
      senderName: 'Talent Nation Payroll',
      senderBank: 'Zenith Bank',
      receiverAccountNumber: '9930000902',
      paidAt: new Date().toISOString(),
    });

    const webhookPayload = JSON.stringify({
      event: 'charge.success',
      data: {
        id: 5001,
        reference: 'SAL_REF_001',
        amount: 60_000_000,
        authorization: { receiver_bank_account_number: '9930000902' },
      },
    });
    const validSig = crypto
      .createHmac('sha512', h.paymentProvider.webhookSecret)
      .update(webhookPayload)
      .digest('hex');

    const wh1 = await fetch(`${h.baseUrl}/api/v1/webhooks/payments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-paystack-signature': validSig },
      body: webhookPayload,
    });
    assert.equal(wh1.status, 200);

    // Duplicate webhook must NOT double-credit or create a second salary cycle
    const wh2 = await fetch(`${h.baseUrl}/api/v1/webhooks/payments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-paystack-signature': validSig },
      body: webhookPayload,
    });
    assert.equal(wh2.status, 200);
    assert.equal(((await wh2.json()) as { duplicate?: boolean }).duplicate, true);

    const cyclesRes = await fetch(`${h.baseUrl}/api/v1/salary-cycles`, {
      headers: { Authorization: `Bearer ${userA.token}` },
    });
    const cycles = ((await cyclesRes.json()) as { cycles: Array<{ id: string; status: string }> }).cycles;
    assert.equal(cycles.length, 1);
    assert.equal(cycles[0].status, 'received'); // Auto-split blocked because KYC is unverified!

    // 9. Security: Direct API disbursement attempts MUST be blocked with 403 across ALL non-verified KYC states
    for (const kycState of ['unverified', 'pending', 'requires_review', 'rejected']) {
      await h.db.query(`UPDATE kyc_records SET status = $1 WHERE user_id = $2`, [kycState, userA.user.id]);
      const blockedSplit = await fetch(`${h.baseUrl}/api/v1/salary-cycles/${cycles[0].id}/process`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${userA.token}` },
      });
      assert.equal(blockedSplit.status, 403);
      const blockedBody = (await blockedSplit.json()) as { code: string };
      assert.equal(blockedBody.code, 'KYC_NOT_VERIFIED');
      assert.equal(h.paymentProvider.transferCalls.length, 0);
    }

    // 10. Simulate KYC verified in DB (as Dojah webhook would) and test partial completion + retry!
    await h.db.query(`UPDATE kyc_records SET status = 'verified', verified_at = NOW() WHERE user_id = $1`, [
      userA.user.id,
    ]);

    // Fail Brother's transfer on first attempt while Mother & Savings succeed
    h.paymentProvider.failForRecipient.add('RCP_0987654321');
    const partialRes = await fetch(`${h.baseUrl}/api/v1/salary-cycles/${cycles[0].id}/process`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${userA.token}` },
    });
    assert.equal(partialRes.status, 200);
    const partialBody = (await partialRes.json()) as {
      cycleStatus: string;
      reconciliation: { equationBalanced: boolean; entriesBalanced: boolean; savingsKobo: number; allocationClearingKobo: number };
    };
    assert.equal(partialBody.cycleStatus, 'partially_completed');
    assert.equal(partialBody.reconciliation.equationBalanced, true);
    assert.equal(partialBody.reconciliation.entriesBalanced, true);
    assert.equal(partialBody.reconciliation.savingsKobo, 20_000_000);
    assert.equal(partialBody.reconciliation.allocationClearingKobo, 5_000_000);
    assert.equal(h.paymentProvider.transferCalls.length, 2);

    // 11. Clear failure and retry split: MUST ONLY retry Brother's failed transfer (never repeat Mother!)
    h.paymentProvider.failForRecipient.delete('RCP_0987654321');
    const retryRes = await fetch(`${h.baseUrl}/api/v1/salary-cycles/${cycles[0].id}/process`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${userA.token}` },
    });
    assert.equal(retryRes.status, 200);
    const retryBody = (await retryRes.json()) as {
      cycleStatus: string;
      reconciliation: {
        collectionKobo: number;
        savingsKobo: number;
        allocationClearingKobo: number;
        externalDisbursementKobo: number;
        externalFundingKobo: number;
        equationBalanced: boolean;
        entriesBalanced: boolean;
        projectionsMatchLedger: boolean;
      };
    };
    assert.equal(retryBody.cycleStatus, 'completed');
    assert.equal(h.paymentProvider.transferCalls.length, 3); // 2 initial + 1 retry = 3 total!
    assert.equal(retryBody.reconciliation.collectionKobo, 29_000_000); // 60M - (6M + 5M + 20M) = 29M
    assert.equal(retryBody.reconciliation.savingsKobo, 20_000_000);
    assert.equal(retryBody.reconciliation.externalDisbursementKobo, 11_000_000);
    assert.equal(retryBody.reconciliation.allocationClearingKobo, 0);
    assert.equal(retryBody.reconciliation.externalFundingKobo, 60_000_000);
    assert.equal(retryBody.reconciliation.equationBalanced, true);
    assert.equal(retryBody.reconciliation.entriesBalanced, true);
    assert.equal(retryBody.reconciliation.projectionsMatchLedger, true);

    // Verify dashboard balances match the exact ledger-derived numbers
    const dashRes = await fetch(`${h.baseUrl}/api/v1/dashboard`, {
      headers: { Authorization: `Bearer ${userA.token}` },
    });
    assert.equal(dashRes.status, 200);
    const dashBody = (await dashRes.json()) as {
      balances: {
        totalIncomingSalaryKobo: number;
        collectionAccountBalanceKobo: number;
        savingsBalanceKobo: number;
        totalDistributedKobo: number;
        ledgerBalanced: boolean;
      };
    };
    assert.equal(dashBody.balances.totalIncomingSalaryKobo, 60_000_000);
    assert.equal(dashBody.balances.collectionAccountBalanceKobo, 29_000_000);
    assert.equal(dashBody.balances.savingsBalanceKobo, 20_000_000);
    assert.equal(dashBody.balances.totalDistributedKobo, 31_000_000);
    assert.equal(dashBody.balances.ledgerBalanced, true);

    // 12. Repeated manual trigger on completed cycle is idempotent (no new transfers)
    const repeatRes = await fetch(`${h.baseUrl}/api/v1/salary-cycles/${cycles[0].id}/process`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${userA.token}` },
    });
    assert.equal(repeatRes.status, 200);
    assert.equal(((await repeatRes.json()) as { alreadyCompleted: boolean }).alreadyCompleted, true);
    assert.equal(h.paymentProvider.transferCalls.length, 3);

    // 13. Provider timeout / processing status verification before retry
    h.paymentProvider.pendingOnFirstAttempt.add('RCP_0123456789');
    h.paymentProvider.failForRecipient.add('RCP_0987654321');
    h.paymentProvider.verifiedPayments.set('SAL_REF_002', {
      reference: 'SAL_REF_002',
      amountKobo: 30_000_000,
      currency: 'NGN',
      status: 'success',
      senderName: 'Talent Nation Payroll',
      senderBank: 'Zenith Bank',
      receiverAccountNumber: '9930000902',
      paidAt: new Date().toISOString(),
    });
    const whPayload2 = JSON.stringify({
      event: 'charge.success',
      data: {
        id: 5002,
        reference: 'SAL_REF_002',
        amount: 30_000_000,
        authorization: { receiver_bank_account_number: '9930000902' },
      },
    });
    const sig2 = crypto.createHmac('sha512', h.paymentProvider.webhookSecret).update(whPayload2).digest('hex');
    const whCycle2 = await fetch(`${h.baseUrl}/api/v1/webhooks/payments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-paystack-signature': sig2 },
      body: whPayload2,
    });
    assert.equal(whCycle2.status, 200);

    // Verify transfer was checked via verifyTransfer when reprocessing cycle 2
    const cycles2 = ((await (await fetch(`${h.baseUrl}/api/v1/salary-cycles`, {
      headers: { Authorization: `Bearer ${userA.token}` },
    })).json()) as { cycles: Array<{ id: string }> }).cycles;
    const cycle2Id = cycles2[0].id;

    await fetch(`${h.baseUrl}/api/v1/salary-cycles/${cycle2Id}/process`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${userA.token}` },
    });
    assert.ok(h.paymentProvider.verifyTransferCalls.length >= 1);

    // 14. Reversal of failed transfer back to collection balance
    const txs = ((await (await fetch(`${h.baseUrl}/api/v1/transactions?status=failed`, {
      headers: { Authorization: `Bearer ${userA.token}` },
    })).json()) as { transactions: Array<{ id: string }> }).transactions;
    assert.ok(txs.length >= 1);

    const revRes = await fetch(`${h.baseUrl}/api/v1/transactions/${txs[0].id}/reverse`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${userA.token}` },
    });
    assert.equal(revRes.status, 200);

    const finalReconcile = await h.db.transaction((c) => reconcileUserBalances(c, userA.user.id));
    assert.equal(finalReconcile.equationBalanced, true);
    assert.equal(finalReconcile.entriesBalanced, true);
    assert.equal(finalReconcile.allocationClearingKobo, 0);
  } finally {
    await h.close();
  }
});
