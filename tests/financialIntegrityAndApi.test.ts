import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { createDatabase } from '../src/server/db/client.ts';
import { createPaySplitApp } from '../src/server/app.ts';
import { NinjaKycProvider } from '../src/server/providers/ninja.ts';
import { NotificationService } from '../src/server/providers/resend.ts';
import { reconcileUserBalances } from '../src/server/domain/ledgerService.ts';
import { SalarySplitService } from '../src/server/domain/salarySplitService.ts';
import { BackgroundWorker } from '../src/server/domain/backgroundWorker.ts';
import {
  type BankOption,
  type DedicatedAccountInput,
  type DedicatedAccountResult,
  type InitiateTransferInput,
  type PaymentProvider,
  type ResolvedBankAccount,
  type TransferRecipientInput,
  type TransferRecipientResult,
  type TransferStatusResult,
  type VerifiedIncomingPayment,
} from '../src/server/providers/types.ts';

class TestPaymentProvider implements PaymentProvider {
  public readonly providerName = 'monnify';
  public transferCalls: InitiateTransferInput[] = [];
  public verifyTransferCalls: string[] = [];
  public failForRecipient: Set<string> = new Set();
  public pendingOnFirstAttempt: Set<string> = new Set();
  public verifiedPayments = new Map<string, VerifiedIncomingPayment>();
  public transferResults = new Map<string, TransferStatusResult>();
  public readonly webhookSecret = 'test_monnify_webhook_secret';

  isConfigured() {
    return true;
  }

  async listBanks(): Promise<BankOption[]> {
    return [{ name: 'GTBank', code: '058' }];
  }

  async resolveBankAccount(accountNumber: string, bankCode: string): Promise<ResolvedBankAccount> {
    return {
      accountNumber,
      accountName: 'RESOLVED TEST ACCOUNT',
      bankCode,
    };
  }

  async createDedicatedAccount(input: DedicatedAccountInput): Promise<DedicatedAccountResult> {
    return {
      provider: 'monnify',
      customerCode: 'PS-TEST0001',
      providerAccountId: '101',
      accountNumber: '9930000902',
      accountName: `${input.firstName} ${input.lastName}`,
      bankName: 'Monnify Sandbox Bank',
      bankSlug: 'reserved-account',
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
  process.env.DEV_ADMIN_BOOTSTRAP = 'true';
  const db = await createDatabase({ pgliteDir: 'memory://' });
  const paymentProvider = new TestPaymentProvider();
  const kycProvider = new NinjaKycProvider();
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
    notifications,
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

test('collects phone at signup, persists it to the profile, and carries updates into KYC prefill', async () => {
  const h = await startTestHarness();
  try {
    // Registration without a phone number is rejected.
    const missingPhoneRes = await fetch(`${h.baseUrl}/api/v1/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'phone-signup@example.com',
        password: 'StrongPassword123!',
        firstName: 'Ada',
        lastName: 'Okafor',
      }),
    });
    assert.equal(missingPhoneRes.status, 400);

    // Registration with a phone persists it on the profile (the KYC prefill source).
    const { token } = await registerUser(h.baseUrl, 'phone-signup@example.com');
    const headers = { Authorization: `Bearer ${token}` };

    const meRes = await fetch(`${h.baseUrl}/api/v1/me`, { headers });
    assert.equal(meRes.status, 200);
    const me = (await meRes.json()) as { phone?: string };
    assert.equal(me.phone, '+2348012345678');

    // A phone change (e.g. corrected during onboarding/KYC) updates the profile
    // and remains the value KYC prefills from on the next visit.
    const updateRes = await fetch(`${h.baseUrl}/api/v1/me`, {
      method: 'PUT',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone: '+2348098765432' }),
    });
    assert.equal(updateRes.status, 200);
    const updated = (await updateRes.json()) as { phone?: string };
    assert.equal(updated.phone, '+2348098765432');

    const meAfterRes = await fetch(`${h.baseUrl}/api/v1/me`, { headers });
    assert.equal(meAfterRes.status, 200);
    const meAfter = (await meAfterRes.json()) as { phone?: string };
    assert.equal(meAfter.phone, '+2348098765432');

    // Invalid phone formats are rejected on profile update.
    const invalidRes = await fetch(`${h.baseUrl}/api/v1/me`, {
      method: 'PUT',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone: 'not-a-phone' }),
    });
    assert.equal(invalidRes.status, 400);
  } finally {
    await h.close();
  }
});

test('direct Nigerian KYC returns a synchronous result and persists only a masked NIN', async () => {
  const saved = {
    apiKey: process.env.NINJA_API_KEY,
    secretKey: process.env.NINJA_API_SECRET_KEY,
    flowId: process.env.NINJA_FLOW_ID,
    baseUrl: process.env.NINJA_BASE_URL,
    apiBaseUrl: process.env.NINJA_API_BASE_URL,
  };
  const originalFetch = globalThis.fetch;
  process.env.NINJA_API_KEY = 'sk_test';
  delete process.env.NINJA_API_SECRET_KEY;
  delete process.env.NINJA_FLOW_ID;
  process.env.NINJA_BASE_URL = 'https://api.sandbox.ninja.boucloud.io';
  delete process.env.NINJA_API_BASE_URL;
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname !== '/api/identity/identify') {
      return originalFetch(input, init);
    }
    assert.deepEqual(JSON.parse(String(init?.body)), {
      idType: 'nin',
      mode: 'verify',
      idNumber: '12345678901',
      firstName: 'Ada',
      lastName: 'Okafor',
    });
    return new Response(JSON.stringify({
      found: true,
      verified: true,
      status: 'found',
      recommendation: 'accept',
      score: 1,
    }), { status: 200 });
  };
  const h = await startTestHarness();

  try {
    const user = await registerUser(h.baseUrl, 'nin-verification@example.com');
    const response = await fetch(`${h.baseUrl}/api/v1/kyc/initiate`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${user.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ kycRegion: 'NG', ngIdType: 'nin', nin: '12345678901' }),
    });
    const responseText = await response.text();
    assert.equal(response.status, 200);
    assert.equal(responseText.includes('12345678901'), false);
    const result = JSON.parse(responseText) as { status: string; ninMasked: string; livenessStatus: string };
    assert.equal(result.status, 'verified');
    assert.equal(result.ninMasked, '*******8901');
    assert.equal(result.livenessStatus, 'not_started');

    const stored = await h.db.query<{
      status: string;
      nin_masked: string;
      nin_encrypted: string;
      nin_hash: string;
      liveness_status: string;
      provider_reference: string;
    }>(
      `SELECT status, nin_masked, nin_encrypted, nin_hash, liveness_status, provider_reference
       FROM kyc_records WHERE user_id = $1`,
      [user.user.id],
    );
    assert.equal(stored.rows[0].status, 'verified');
    assert.equal(stored.rows[0].nin_masked, '*******8901');
    assert.equal(stored.rows[0].nin_encrypted, '');
    assert.match(stored.rows[0].nin_hash, /^[a-f0-9]{64}$/);
    assert.equal(stored.rows[0].liveness_status, 'not_started');
    assert.equal(stored.rows[0].provider_reference, '');

    const statusResponse = await fetch(`${h.baseUrl}/api/v1/kyc/status`, {
      headers: { Authorization: `Bearer ${user.token}` },
    });
    const statusText = await statusResponse.text();
    assert.equal(statusResponse.status, 200);
    assert.equal(statusText.includes('12345678901'), false);
    assert.ok(statusText.includes('*******8901'));
  } finally {
    await h.close();
    globalThis.fetch = originalFetch;
    if (saved.apiKey === undefined) delete process.env.NINJA_API_KEY;
    else process.env.NINJA_API_KEY = saved.apiKey;
    if (saved.secretKey === undefined) delete process.env.NINJA_API_SECRET_KEY;
    else process.env.NINJA_API_SECRET_KEY = saved.secretKey;
    if (saved.flowId === undefined) delete process.env.NINJA_FLOW_ID;
    else process.env.NINJA_FLOW_ID = saved.flowId;
    if (saved.baseUrl === undefined) delete process.env.NINJA_BASE_URL;
    else process.env.NINJA_BASE_URL = saved.baseUrl;
    if (saved.apiBaseUrl === undefined) delete process.env.NINJA_API_BASE_URL;
    else process.env.NINJA_API_BASE_URL = saved.apiBaseUrl;
  }
});

test('enforces auth, cross-user isolation, webhook signatures, KYC gate, ledger balance, idempotency, retries & reversals', async () => {
  const h = await startTestHarness();

  try {
    // 1. Security: unauthenticated access rejected
    const unauth = await fetch(`${h.baseUrl}/api/v1/dashboard`);
    assert.equal(unauth.status, 401);

    // 2. Register User A and User B
    const userA = await registerUser(h.baseUrl, 'ada@example.com');
    const userB = await registerUser(h.baseUrl, 'chidi@example.com');

    // 3. Dedicated collection account creation MUST be blocked until KYC is verified
    const blockedDvaRes = await fetch(`${h.baseUrl}/api/v1/collection-accounts`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${userA.token}` },
    });
    assert.equal(blockedDvaRes.status, 403);
    assert.equal(((await blockedDvaRes.json()) as { code: string }).code, 'KYC_NOT_VERIFIED');

    // Verify User A KYC temporarily so collection account can be provisioned, disable auto-split initially
    await h.db.query(
      `INSERT INTO kyc_records (user_id, status, liveness_status, verified_at)
       VALUES ($1, 'verified', 'passed', NOW())
       ON CONFLICT (user_id) DO UPDATE SET status = 'verified', verified_at = NOW()`,
      [userA.user.id],
    );
    await fetch(`${h.baseUrl}/api/v1/salary-profile`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${userA.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        employerName: 'Talent Nation',
        expectedSalaryKobo: 60_000_000,
        payDayOfMonth: 25,
        autoSplitEnabled: false,
      }),
    });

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
        category: 'Family',
        relationship: 'Mother',
        bankCode: '058',
        bankName: 'GTBank',
        accountNumber: '0123456789',
      }),
    });
    assert.equal(ben1Res.status, 201);
    const ben1 = ((await ben1Res.json()) as { beneficiary: { id: string; isVerified: boolean } }).beneficiary;
    assert.equal(ben1.isVerified, true);

    const ben2Res = await fetch(`${h.baseUrl}/api/v1/beneficiaries`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${userA.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Brother',
        category: 'Family',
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
    const badSigRes = await fetch(`${h.baseUrl}/api/v1/webhooks/monnify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'monnify-signature': 'bad_sig' },
      body: JSON.stringify({ eventType: 'SUCCESSFUL_TRANSACTION', eventData: { transactionReference: 'SAL_1' } }),
    });
    assert.equal(badSigRes.status, 401);

    // 7b. Non-reserved-account payment (e.g. ordinary card payment) MUST NOT trigger salary cycle or credit ledger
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
      eventType: 'SUCCESSFUL_TRANSACTION',
      eventData: {
        transactionReference: 'CARD_REF_999',
        paymentStatus: 'PAID',
        amountPaid: 500000,
        currency: 'NGN',
        paymentMethod: 'CARD',
        destinationAccountInformation: { accountNumber: '9930000902' },
      },
    });
    const cardSig = crypto
      .createHmac('sha512', h.paymentProvider.webhookSecret)
      .update(cardPayload)
      .digest('hex');
    const cardWhRes = await fetch(`${h.baseUrl}/api/v1/webhooks/monnify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'monnify-signature': cardSig },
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

    // 8. Valid Monnify reserved collection account incoming salary webhook (₦600,000 = 60,000,000 kobo)
    h.paymentProvider.verifiedPayments.set('SAL_REF_001', {
      reference: 'SAL_REF_001',
      amountKobo: 60_000_000,
      currency: 'NGN',
      status: 'success',
      channel: 'reserved_account',
      senderName: 'Talent Nation Payroll',
      senderBank: 'Zenith Bank',
      receiverAccountNumber: '9930000902',
      paidAt: new Date().toISOString(),
    });

    const webhookPayload = JSON.stringify({
      eventType: 'SUCCESSFUL_TRANSACTION',
      eventData: {
        transactionReference: 'SAL_REF_001',
        paymentStatus: 'PAID',
        amountPaid: 600000,
        currency: 'NGN',
        paymentMethod: 'ACCOUNT_TRANSFER',
        product: { type: 'RESERVED_ACCOUNT', reference: 'PS-TEST0001' },
        destinationAccountInformation: { accountNumber: '9930000902' },
      },
    });
    const validSig = crypto
      .createHmac('sha512', h.paymentProvider.webhookSecret)
      .update(webhookPayload)
      .digest('hex');

    const wh1 = await fetch(`${h.baseUrl}/api/v1/webhooks/monnify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'monnify-signature': validSig },
      body: webhookPayload,
    });
    assert.equal(wh1.status, 200);

    // Duplicate webhook must NOT double-credit or create a second salary cycle
    const wh2 = await fetch(`${h.baseUrl}/api/v1/webhooks/monnify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'monnify-signature': validSig },
      body: webhookPayload,
    });
    assert.equal(wh2.status, 200);
    assert.equal(((await wh2.json()) as { duplicate?: boolean }).duplicate, true);

    const cyclesRes = await fetch(`${h.baseUrl}/api/v1/salary-cycles`, {
      headers: { Authorization: `Bearer ${userA.token}` },
    });
    const cycles = ((await cyclesRes.json()) as { cycles: Array<{ id: string; status: string }> }).cycles;
    assert.equal(cycles.length, 1);
    assert.equal(cycles[0].status, 'received'); // Auto-split off initially

    // 9. Security: Direct API disbursement attempts MUST be blocked with 403 across ALL non-verified KYC states
    for (const kycState of [
      'unverified',
      'in_progress',
      'pending',
      'requires_review',
      'rejected',
      'reverification_required',
    ]) {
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

    // 9b. Verified incoming funds are recorded and held while user KYC is incomplete
    h.paymentProvider.verifiedPayments.set('SAL_BLOCKED_KYC', {
      reference: 'SAL_BLOCKED_KYC',
      amountKobo: 10_000_000,
      currency: 'NGN',
      status: 'success',
      channel: 'reserved_account',
      senderName: 'Blocked Employer',
      senderBank: 'Zenith Bank',
      receiverAccountNumber: '9930000902',
      paidAt: new Date().toISOString(),
    });
    const blockedWhPayload = JSON.stringify({
      eventType: 'SUCCESSFUL_TRANSACTION',
      eventData: {
        transactionReference: 'SAL_BLOCKED_KYC',
        paymentStatus: 'PAID',
        amountPaid: 100000,
        currency: 'NGN',
        product: { type: 'RESERVED_ACCOUNT', reference: 'PS-TEST0001' },
        destinationAccountInformation: { accountNumber: '9930000902' },
      },
    });
    const blockedWhSig = crypto
      .createHmac('sha512', h.paymentProvider.webhookSecret)
      .update(blockedWhPayload)
      .digest('hex');
    const blockedWhRes = await fetch(`${h.baseUrl}/api/v1/webhooks/monnify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'monnify-signature': blockedWhSig },
      body: blockedWhPayload,
    });
    assert.equal(blockedWhRes.status, 200);
    assert.equal(((await blockedWhRes.json()) as { status?: string }).status, 'processed');
    const heldCycle = await h.db.query<{ status: string; gross_amount_kobo: string }>(
      `SELECT status, gross_amount_kobo FROM salary_cycles WHERE user_id = $1 AND provider_reference = $2`,
      [userA.user.id, 'SAL_BLOCKED_KYC'],
    );
    assert.equal(heldCycle.rows.length, 1);
    assert.equal(heldCycle.rows[0].status, 'received');
    assert.equal(Number(heldCycle.rows[0].gross_amount_kobo), 10_000_000);
    const heldCredit = await h.db.query<{ status: string }>(
      `SELECT status FROM payment_transactions WHERE user_id = $1 AND idempotency_key = $2`,
      [userA.user.id, 'salary:SAL_BLOCKED_KYC'],
    );
    assert.equal(heldCredit.rows[0]?.status, 'successful');
    assert.equal(h.paymentProvider.transferCalls.length, 0);

    // 10. Simulate KYC verified in DB and enable autoSplitEnabled, then test partial completion + retry!
    await h.db.query(`UPDATE kyc_records SET status = 'verified', verified_at = NOW() WHERE user_id = $1`, [
      userA.user.id,
    ]);
    await fetch(`${h.baseUrl}/api/v1/salary-profile`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${userA.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ autoSplitEnabled: true }),
    });

    // Fail Brother's transfer on first attempt while Mother & Savings succeed
    h.paymentProvider.failForRecipient.add('RCP_0987654321');
    const partialRes = await fetch(`${h.baseUrl}/api/v1/salary-cycles/${cycles[0].id}/process`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${userA.token}` },
    });
    assert.equal(partialRes.status, 200);
    const partialBody = (await partialRes.json()) as {
      cycleStatus: string;
      reconciliation: {
        equationBalanced: boolean;
        entriesBalanced: boolean;
        savingsKobo: number;
        allocationClearingKobo: number;
      };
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
    assert.equal(retryBody.reconciliation.collectionKobo, 39_000_000); // held 10M plus the 29M unallocated remainder
    assert.equal(retryBody.reconciliation.savingsKobo, 20_000_000);
    assert.equal(retryBody.reconciliation.externalDisbursementKobo, 11_000_000);
    assert.equal(retryBody.reconciliation.allocationClearingKobo, 0);
    assert.equal(retryBody.reconciliation.externalFundingKobo, 70_000_000);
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
        periodSalaryReceivedKobo: number;
        collectionAccountBalanceKobo: number;
        savingsBalanceKobo: number;
        totalDistributedKobo: number;
        ledgerBalanced: boolean;
      };
    };
    assert.equal(dashBody.balances.totalIncomingSalaryKobo, 70_000_000);
    assert.equal(dashBody.balances.periodSalaryReceivedKobo, 70_000_000);
    assert.equal(dashBody.balances.collectionAccountBalanceKobo, 39_000_000);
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
      channel: 'reserved_account',
      senderName: 'Talent Nation Payroll',
      senderBank: 'Zenith Bank',
      receiverAccountNumber: '9930000902',
      paidAt: new Date().toISOString(),
    });
    const whPayload2 = JSON.stringify({
      eventType: 'SUCCESSFUL_TRANSACTION',
      eventData: {
        transactionReference: 'SAL_REF_002',
        paymentStatus: 'PAID',
        amountPaid: 300000,
        currency: 'NGN',
        product: { type: 'RESERVED_ACCOUNT', reference: 'PS-TEST0001' },
        destinationAccountInformation: { accountNumber: '9930000902' },
      },
    });
    const sig2 = crypto.createHmac('sha512', h.paymentProvider.webhookSecret).update(whPayload2).digest('hex');
    const whCycle2 = await fetch(`${h.baseUrl}/api/v1/webhooks/monnify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'monnify-signature': sig2 },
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

    // 14. Reversal of failed transfer back to collection balance + cycle recomputation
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

test('covers email verification, international KYC, beneficiary resolution, multi-wallet withdrawal, max-1-rule, insufficient-funds skip, and admin isolation', async () => {
  const h = await startTestHarness();

  try {
    // 1. Register international user with country = GB
    const regRes = await fetch(`${h.baseUrl}/api/v1/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'intl@example.com',
        password: 'StrongPassword123!',
        firstName: 'Tolu',
        lastName: 'Ade',
        phone: '+447700900123',
        country: 'GB',
      }),
    });
    assert.equal(regRes.status, 201);
    const regBody = (await regRes.json()) as {
      token: string;
      user: { id: string; country: string; emailVerified: boolean };
    };
    assert.equal(regBody.user.country, 'GB');
    assert.equal(regBody.user.emailVerified, false);

    // 2. Verify 6-digit email code delivered in sandbox Notification Centre
    const notifRes = await fetch(`${h.baseUrl}/api/v1/notifications`, {
      headers: { Authorization: `Bearer ${regBody.token}` },
    });
    const notifs = ((await notifRes.json()) as { notifications: Array<{ message: string }> }).notifications;
    const codeMatch = notifs[0]?.message.match(/\b(\d{6})\b/);
    assert.ok(codeMatch?.[1], 'Expected 6-digit verification code in notification message');

    const verifyRes = await fetch(`${h.baseUrl}/api/v1/auth/verify-email`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${regBody.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: codeMatch[1] }),
    });
    assert.equal(verifyRes.status, 200);
    assert.equal(((await verifyRes.json()) as { emailVerified: boolean }).emailVerified, true);

    // 3. Submit International KYC -> pending (202)
    const intlKycRes = await fetch(`${h.baseUrl}/api/v1/kyc/initiate`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${regBody.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        kycRegion: 'INTL',
        country: 'GB',
        documentType: 'passport',
        documentNumber: 'P98765432',
        dob: '1994-06-15',
        selfieBase64: 'data:image/jpeg;base64,' + 'A'.repeat(64),
      }),
    });
    assert.equal(intlKycRes.status, 202);
    assert.equal(((await intlKycRes.json()) as { status: string }).status, 'pending');

    // Provisioning collection account before KYC approval must be blocked (403)
    const blockedDva = await fetch(`${h.baseUrl}/api/v1/collection-accounts`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${regBody.token}` },
    });
    assert.equal(blockedDva.status, 403);

    // 4. Verify beneficiary account resolution & save categorized beneficiary
    const resolveRes = await fetch(`${h.baseUrl}/api/v1/beneficiaries/resolve`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${regBody.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ accountNumber: '1122334455', bankCode: '058' }),
    });
    assert.equal(resolveRes.status, 200);
    const resolved = ((await resolveRes.json()) as { resolved: { accountName: string } }).resolved;
    assert.equal(resolved.accountName, 'RESOLVED TEST ACCOUNT');

    const benRes = await fetch(`${h.baseUrl}/api/v1/beneficiaries`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${regBody.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Family Account',
        category: 'Family',
        bankCode: '058',
        bankName: 'GTBank',
        accountNumber: '1122334455',
        accountName: resolved.accountName,
      }),
    });
    assert.equal(benRes.status, 201);
    const ben = ((await benRes.json()) as { beneficiary: { id: string } }).beneficiary;

    // 5. Create second internal wallet with category and enforce max 1 rule per destination (409)
    const wallet2Res = await fetch(`${h.baseUrl}/api/v1/wallets`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${regBody.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Rent Vault', category: 'Rent', targetKobo: 0 }),
    });
    assert.equal(wallet2Res.status, 201);
    const wallet2 = ((await wallet2Res.json()) as { wallet: { id: string; category: string } }).wallet;
    assert.equal(wallet2.category, 'Rent');

    const r1Res = await fetch(`${h.baseUrl}/api/v1/rules`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${regBody.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Rent Vault 60k',
        destinationType: 'savings',
        savingsWalletId: wallet2.id,
        ruleType: 'fixed',
        fixedAmountKobo: 6_000_000,
        priority: 1,
      }),
    });
    assert.equal(r1Res.status, 201);

    // Duplicate rule for same wallet must return 409 Conflict with existingRuleId
    const dupWalletRule = await fetch(`${h.baseUrl}/api/v1/rules`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${regBody.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Duplicate Wallet Rule',
        destinationType: 'savings',
        savingsWalletId: wallet2.id,
        ruleType: 'fixed',
        fixedAmountKobo: 1_000_000,
        priority: 2,
      }),
    });
    assert.equal(dupWalletRule.status, 409);
    const dupWalletBody = (await dupWalletRule.json()) as { code: string; existingRuleId: string };
    assert.equal(dupWalletBody.code, 'RULE_EXISTS_FOR_DESTINATION');
    assert.ok(dupWalletBody.existingRuleId);

    const r2Res = await fetch(`${h.baseUrl}/api/v1/rules`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${regBody.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Family 80k',
        destinationType: 'beneficiary',
        beneficiaryId: ben.id,
        ruleType: 'fixed',
        fixedAmountKobo: 8_000_000,
        priority: 2,
      }),
    });
    assert.equal(r2Res.status, 201);

    // Duplicate rule for same beneficiary must return 409 Conflict
    const dupBenRule = await fetch(`${h.baseUrl}/api/v1/rules`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${regBody.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Duplicate Ben Rule',
        destinationType: 'beneficiary',
        beneficiaryId: ben.id,
        ruleType: 'fixed',
        fixedAmountKobo: 500_000,
        priority: 3,
      }),
    });
    assert.equal(dupBenRule.status, 409);

    // 6. Isolated Admin Bootstrap + Auth Separation checks
    const userOnAdminRes = await fetch(`${h.baseUrl}/api/v1/admin/users`, {
      headers: { Authorization: `Bearer ${regBody.token}` },
    });
    assert.equal(userOnAdminRes.status, 403);

    const bootRes = await fetch(`${h.baseUrl}/api/v1/admin/bootstrap`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'compliance@paysplit.local',
        password: 'AdminPassword123!',
        displayName: 'Lead Compliance',
      }),
    });
    assert.equal(bootRes.status, 201);
    const adminToken = ((await bootRes.json()) as { token: string }).token;

    // Admin token MUST NOT work on user endpoints
    const adminOnUserRes = await fetch(`${h.baseUrl}/api/v1/dashboard`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(adminOnUserRes.status, 401);

    // Test pay-in for pending KYC user MUST be blocked with 403 KYC_NOT_VERIFIED
    const blockedPayin = await fetch(`${h.baseUrl}/api/v1/admin/users/${regBody.user.id}/test-payin`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ amountKobo: 10_000_000 }),
    });
    assert.equal(blockedPayin.status, 403);
    assert.equal(((await blockedPayin.json()) as { code: string }).code, 'KYC_NOT_VERIFIED');

    // 7. Admin approves International KYC -> user provisions DVA -> Admin executes ₦100,000 pay-in
    const approveRes = await fetch(`${h.baseUrl}/api/v1/admin/users/${regBody.user.id}/kyc`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'verified' }),
    });
    assert.equal(approveRes.status, 200);

    const dvaRes = await fetch(`${h.baseUrl}/api/v1/collection-accounts`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${regBody.token}` },
    });
    assert.equal(dvaRes.status, 201);

    const payinRes = await fetch(`${h.baseUrl}/api/v1/admin/users/${regBody.user.id}/test-payin`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ amountKobo: 10_000_000, triggerAutoSplit: true }),
    });
    assert.equal(payinRes.status, 201);
    const payinBody = (await payinRes.json()) as {
      salaryCycleId: string;
      reconciliation: { collectionKobo: number; savingsKobo: number; equationBalanced: boolean };
    };
    assert.equal(payinBody.reconciliation.savingsKobo, 6_000_000);
    assert.equal(payinBody.reconciliation.collectionKobo, 4_000_000);
    assert.equal(payinBody.reconciliation.equationBalanced, true);

    const cycleDetail = (await (await fetch(`${h.baseUrl}/api/v1/salary-cycles/${payinBody.salaryCycleId}`, {
      headers: { Authorization: `Bearer ${regBody.token}` },
    })).json()) as { allocations: Array<{ ruleName: string; status: string; skipReason?: string }> };
    const skippedAlloc = cycleDetail.allocations.find((a) => a.ruleName === 'Family 80k');
    assert.equal(skippedAlloc?.status, 'skipped_insufficient_funds');
    assert.ok(skippedAlloc?.skipReason?.length);

    // 8. Move ₦20,000 (2_000_000 kobo) from Rent Vault back to salary collection account
    const withdrawRes = await fetch(`${h.baseUrl}/api/v1/wallets/${wallet2.id}/withdraw`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${regBody.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ amountKobo: 2_000_000 }),
    });
    assert.equal(withdrawRes.status, 200);
    const withdrawBody = (await withdrawRes.json()) as {
      wallet: { balanceKobo: number };
      reconciliation: {
        collectionKobo: number;
        savingsKobo: number;
        equationBalanced: boolean;
        entriesBalanced: boolean;
      };
    };
    assert.equal(withdrawBody.wallet.balanceKobo, 4_000_000);
    assert.equal(withdrawBody.reconciliation.savingsKobo, 4_000_000);
    assert.equal(withdrawBody.reconciliation.collectionKobo, 6_000_000);
    assert.equal(withdrawBody.reconciliation.equationBalanced, true);
    assert.equal(withdrawBody.reconciliation.entriesBalanced, true);

    // 9. Withdrawal blocked if KYC changes to reverification_required
    const reverRes = await fetch(`${h.baseUrl}/api/v1/admin/users/${regBody.user.id}/kyc`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'reverification_required', rejectionReason: 'Expired passport' }),
    });
    assert.equal(reverRes.status, 200);

    const blockedWithdraw = await fetch(`${h.baseUrl}/api/v1/wallets/${wallet2.id}/withdraw`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${regBody.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ amountKobo: 1_000_000 }),
    });
    assert.equal(blockedWithdraw.status, 403);
    assert.equal(((await blockedWithdraw.json()) as { code: string }).code, 'KYC_NOT_VERIFIED');
  } finally {
    await h.close();
  }
});

test('covers concurrent split execution, direct Ninja KYC gating, full rule edit, destination delete guard, PDFs, export, password reset, worker, and admin KPIs/profile', async () => {
  const h = await startTestHarness();

  try {
    // 1. Register user and ensure Nigerian KYC does not proceed without Ninja
    const u = await registerUser(h.baseUrl, 'prd@example.com');

    const kycStart = await fetch(`${h.baseUrl}/api/v1/kyc/initiate`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${u.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        kycRegion: 'NG',
        ngIdType: 'nin',
        nin: '12345678901',
      }),
    });
    assert.equal(kycStart.status, 503);

    // Verify KYC directly for split concurrency & PDF tests
    await h.db.query(`UPDATE kyc_records SET status = 'verified', verified_at = NOW() WHERE user_id = $1`, [u.user.id]);
    const dvaRes = await fetch(`${h.baseUrl}/api/v1/collection-accounts`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${u.token}` },
    });
    assert.equal(dvaRes.status, 201);

    // 2. Create beneficiary + rule, test PUT /rules/:id validation & full edit + DESTINATION_IN_USE guard
    const benRes = await fetch(`${h.baseUrl}/api/v1/beneficiaries`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${u.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Landlord',
        category: 'Rent',
        bankCode: '058',
        bankName: 'GTBank',
        accountNumber: '2233445566',
      }),
    });
    assert.equal(benRes.status, 201);
    const benId = ((await benRes.json()) as { beneficiary: { id: string } }).beneficiary.id;

    const ruleRes = await fetch(`${h.baseUrl}/api/v1/rules`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${u.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Rent Rule',
        destinationType: 'beneficiary',
        beneficiaryId: benId,
        ruleType: 'fixed',
        fixedAmountKobo: 5_000_000,
        priority: 1,
      }),
    });
    assert.equal(ruleRes.status, 201);
    const ruleId = ((await ruleRes.json()) as { rule: { id: string } }).rule.id;

    // Priority > 10 rejected
    const badPrio = await fetch(`${h.baseUrl}/api/v1/rules/${ruleId}`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${u.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ priority: 15 }),
    });
    assert.equal(badPrio.status, 400);

    // Edit rule from fixed to percentage (25%) with priority 2
    const editRuleRes = await fetch(`${h.baseUrl}/api/v1/rules/${ruleId}`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${u.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Rent 25%',
        ruleType: 'percentage',
        percentageBps: 2500,
        priority: 2,
      }),
    });
    assert.equal(editRuleRes.status, 200);
    const updatedRule = ((await editRuleRes.json()) as { rule: { ruleType: string; percentageBps: number; priority: number } }).rule;
    assert.equal(updatedRule.ruleType, 'percentage');
    assert.equal(updatedRule.percentageBps, 2500);
    assert.equal(updatedRule.priority, 2);

    // Attempting to delete beneficiary linked to rule without ?force=true returns 409 DESTINATION_IN_USE
    const delGuard = await fetch(`${h.baseUrl}/api/v1/beneficiaries/${benId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${u.token}` },
    });
    assert.equal(delGuard.status, 409);
    assert.equal(((await delGuard.json()) as { code: string }).code, 'DESTINATION_IN_USE');

    // Create disposable second beneficiary + rule and confirm ?force=true deletes both
    const ben2Res = await fetch(`${h.baseUrl}/api/v1/beneficiaries`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${u.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Temp Friend',
        category: 'Personal',
        bankCode: '058',
        bankName: 'GTBank',
        accountNumber: '3344556677',
      }),
    });
    const ben2Id = ((await ben2Res.json()) as { beneficiary: { id: string } }).beneficiary.id;
    await fetch(`${h.baseUrl}/api/v1/rules`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${u.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Temp Rule',
        destinationType: 'beneficiary',
        beneficiaryId: ben2Id,
        ruleType: 'fixed',
        fixedAmountKobo: 100_000,
        priority: 3,
      }),
    });
    const forceDel = await fetch(`${h.baseUrl}/api/v1/beneficiaries/${ben2Id}?force=true`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${u.token}` },
    });
    assert.equal(forceDel.status, 200);

    // 3. Concurrency safety: fire two simultaneous POST /salary-cycles/:id/process calls
    await fetch(`${h.baseUrl}/api/v1/salary-profile`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${u.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        employerName: 'Concurrent Corp',
        expectedSalaryKobo: 40_000_000,
        payDayOfMonth: new Date().getUTCDate(),
        autoSplitEnabled: false,
      }),
    });

    h.paymentProvider.verifiedPayments.set('SAL_CONC_1', {
      reference: 'SAL_CONC_1',
      amountKobo: 40_000_000,
      currency: 'NGN',
      status: 'success',
      channel: 'reserved_account',
      senderName: 'Concurrent Corp',
      senderBank: 'GTBank',
      receiverAccountNumber: '9930000902',
      paidAt: new Date().toISOString(),
    });
    const concWhPayload = JSON.stringify({
      eventType: 'SUCCESSFUL_TRANSACTION',
      eventData: {
        transactionReference: 'SAL_CONC_1',
        paymentStatus: 'PAID',
        amountPaid: 400000,
        currency: 'NGN',
        product: { type: 'RESERVED_ACCOUNT', reference: 'PS-TEST0001' },
        destinationAccountInformation: { accountNumber: '9930000902' },
      },
    });
    const concWhSig = crypto
      .createHmac('sha512', h.paymentProvider.webhookSecret)
      .update(concWhPayload)
      .digest('hex');
    await fetch(`${h.baseUrl}/api/v1/webhooks/monnify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'monnify-signature': concWhSig },
      body: concWhPayload,
    });
    const concCycleId = (
      (await (await fetch(`${h.baseUrl}/api/v1/salary-cycles`, {
        headers: { Authorization: `Bearer ${u.token}` },
      })).json()) as { cycles: Array<{ id: string }> }
    ).cycles[0].id;

    const [p1, p2] = await Promise.all([
      fetch(`${h.baseUrl}/api/v1/salary-cycles/${concCycleId}/process`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${u.token}` },
      }),
      fetch(`${h.baseUrl}/api/v1/salary-cycles/${concCycleId}/process`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${u.token}` },
      }),
    ]);
    assert.equal(p1.status, 200);
    assert.equal(p2.status, 200);
    assert.equal(h.paymentProvider.transferCalls.length, 1); // Exactly ONE transfer ever executed!

    const rec = await h.db.transaction((c) => reconcileUserBalances(c, u.user.id));
    assert.equal(rec.externalDisbursementKobo, 10_000_000); // 25% of 400k = 100k
    assert.equal(rec.collectionKobo, 30_000_000);
    assert.equal(rec.equationBalanced, true);

    // 4. Transaction search/pagination + PDF receipt & PDF statement downloads + personal data export
    const txSearchRes = await fetch(`${h.baseUrl}/api/v1/transactions?q=Landlord&limit=5&offset=0`, {
      headers: { Authorization: `Bearer ${u.token}` },
    });
    assert.equal(txSearchRes.status, 200);
    const txSearchBody = (await txSearchRes.json()) as {
      transactions: Array<{ id: string }>;
      total: number;
      limit: number;
      offset: number;
    };
    assert.equal(txSearchBody.limit, 5);
    assert.equal(txSearchBody.offset, 0);
    assert.ok(txSearchBody.total >= 1);

    const receiptPdfRes = await fetch(
      `${h.baseUrl}/api/v1/transactions/${txSearchBody.transactions[0].id}/receipt?format=pdf`,
      { headers: { Authorization: `Bearer ${u.token}` } },
    );
    assert.equal(receiptPdfRes.status, 200);
    assert.equal(receiptPdfRes.headers.get('content-type'), 'application/pdf');
    const receiptPdfBytes = new Uint8Array(await receiptPdfRes.arrayBuffer());
    assert.equal(new TextDecoder().decode(receiptPdfBytes.slice(0, 5)), '%PDF-');

    const stmtPdfRes = await fetch(`${h.baseUrl}/api/v1/statements?format=pdf`, {
      headers: { Authorization: `Bearer ${u.token}` },
    });
    assert.equal(stmtPdfRes.status, 200);
    assert.equal(stmtPdfRes.headers.get('content-type'), 'application/pdf');
    const stmtPdfBytes = new Uint8Array(await stmtPdfRes.arrayBuffer());
    assert.equal(new TextDecoder().decode(stmtPdfBytes.slice(0, 5)), '%PDF-');

    const exportRes = await fetch(`${h.baseUrl}/api/v1/me/export`, {
      headers: { Authorization: `Bearer ${u.token}` },
    });
    assert.equal(exportRes.status, 200);
    const exportBody = (await exportRes.json()) as { profile: { email: string }; transactions: unknown[] };
    assert.equal(exportBody.profile.email, 'prd@example.com');
    assert.ok(exportBody.transactions.length >= 2);

    // 5. Failed webhook retry path
    await h.db.query(
      `INSERT INTO webhook_events (provider, provider_event_id, event_type, signature_valid, payload, status)
       VALUES ('monnify', 'SUCCESSFUL_TRANSACTION:SAL_RETRY_WH', 'SUCCESSFUL_TRANSACTION', TRUE, '{}'::jsonb, 'failed')`,
    );
    h.paymentProvider.verifiedPayments.set('SAL_RETRY_WH', {
      reference: 'SAL_RETRY_WH',
      amountKobo: 5_000_000,
      currency: 'NGN',
      status: 'success',
      channel: 'reserved_account',
      senderName: 'Retry Employer',
      senderBank: 'GTBank',
      receiverAccountNumber: '9930000902',
      paidAt: new Date().toISOString(),
    });
    const retryWhPayload = JSON.stringify({
      eventType: 'SUCCESSFUL_TRANSACTION',
      eventData: {
        transactionReference: 'SAL_RETRY_WH',
        paymentStatus: 'PAID',
        amountPaid: 50000,
        currency: 'NGN',
        product: { type: 'RESERVED_ACCOUNT', reference: 'PS-TEST0001' },
        destinationAccountInformation: { accountNumber: '9930000902' },
      },
    });
    const retryWhSig = crypto
      .createHmac('sha512', h.paymentProvider.webhookSecret)
      .update(retryWhPayload)
      .digest('hex');
    const retryWhRes = await fetch(`${h.baseUrl}/api/v1/webhooks/monnify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'monnify-signature': retryWhSig },
      body: retryWhPayload,
    });
    assert.equal(retryWhRes.status, 200);
    const retryWhBody = (await retryWhRes.json()) as { duplicate?: boolean };
    assert.equal(retryWhBody.duplicate, undefined);

    // 6. BackgroundWorker tick runs payday notifications without inventing salary cycles
    const splitService = new SalarySplitService(h.db, h.paymentProvider, h.notifications);
    const worker = new BackgroundWorker(h.db, splitService, h.paymentProvider, h.notifications);
    const cyclesBeforeWorker = (await h.db.query<{ cnt: string }>(`SELECT COUNT(*) AS cnt FROM salary_cycles`)).rows[0].cnt;
    await worker.runMaintenanceTick();
    const cyclesAfterWorker = (await h.db.query<{ cnt: string }>(`SELECT COUNT(*) AS cnt FROM salary_cycles`)).rows[0].cnt;
    assert.equal(cyclesAfterWorker, cyclesBeforeWorker);

    // 7. Password forgot/reset + logout token_version revocation
    const forgotRes = await fetch(`${h.baseUrl}/api/v1/auth/forgot-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'prd@example.com' }),
    });
    assert.equal(forgotRes.status, 200);
    const forgotBody = (await forgotRes.json()) as { sandboxResetToken: string };
    assert.ok(forgotBody.sandboxResetToken);

    const resetRes = await fetch(`${h.baseUrl}/api/v1/auth/reset-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'prd@example.com',
        resetToken: forgotBody.sandboxResetToken,
        newPassword: 'UpdatedPassword999!',
      }),
    });
    assert.equal(resetRes.status, 200);

    // Old token invalidated via token_version increment
    const oldTokenMe = await fetch(`${h.baseUrl}/api/v1/me`, {
      headers: { Authorization: `Bearer ${u.token}` },
    });
    assert.equal(oldTokenMe.status, 401);

    const loginNewRes = await fetch(`${h.baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'prd@example.com', password: 'UpdatedPassword999!' }),
    });
    assert.equal(loginNewRes.status, 200);
    const newToken = ((await loginNewRes.json()) as { token: string }).token;

    // Logout revokes active session immediately
    const logoutRes = await fetch(`${h.baseUrl}/api/v1/auth/logout`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${newToken}` },
    });
    assert.equal(logoutRes.status, 200);
    const postLogoutMe = await fetch(`${h.baseUrl}/api/v1/me`, {
      headers: { Authorization: `Bearer ${newToken}` },
    });
    assert.equal(postLogoutMe.status, 401);

    // 8. Admin Overview KPIs, masked beneficiary numbers, admin profile & admin password reset
    const admBoot = await fetch(`${h.baseUrl}/api/v1/admin/bootstrap`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'ops@paysplit.local',
        password: 'AdminPassword123!',
        displayName: 'Ops Lead',
      }),
    });
    assert.equal(admBoot.status, 201);
    const admToken = ((await admBoot.json()) as { token: string }).token;

    const ovRes = await fetch(`${h.baseUrl}/api/v1/admin/overview`, {
      headers: { Authorization: `Bearer ${admToken}` },
    });
    assert.equal(ovRes.status, 200);
    const ov = ((await ovRes.json()) as { overview: { totalUsers: number; verifiedUsers: number } }).overview;
    assert.equal(ov.totalUsers, 1);
    assert.equal(ov.verifiedUsers, 1);

    const detailRes = await fetch(`${h.baseUrl}/api/v1/admin/users/${u.user.id}`, {
      headers: { Authorization: `Bearer ${admToken}` },
    });
    assert.equal(detailRes.status, 200);
    const detailBody = (await detailRes.json()) as {
      beneficiaries: Array<{ accountNumberMasked: string; accountNumber?: string }>;
    };
    assert.ok(detailBody.beneficiaries[0].accountNumberMasked.endsWith('5566'));
    assert.equal(detailBody.beneficiaries[0].accountNumber, undefined);

    const updAdmProfile = await fetch(`${h.baseUrl}/api/v1/admin/me`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${admToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ displayName: 'Senior Compliance Lead' }),
    });
    assert.equal(updAdmProfile.status, 200);
    assert.equal(
      ((await updAdmProfile.json()) as { admin: { displayName: string } }).admin.displayName,
      'Senior Compliance Lead',
    );
  } finally {
    await h.close();
  }
});
