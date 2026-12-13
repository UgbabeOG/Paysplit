import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { createDatabase } from '../src/server/db/client.ts';
import { createPaySplitApp } from '../src/server/app.ts';
import { NinjaKycProvider } from '../src/server/providers/ninja.ts';
import { NotificationService } from '../src/server/providers/resend.ts';
import {
  IntlVerificationAdapter,
  VerificationRegionRouter,
} from '../src/server/providers/verification.ts';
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

class ParityPaymentProvider implements PaymentProvider {
  public readonly providerName = 'paystack';
  public transferCalls: InitiateTransferInput[] = [];
  public verifiedPayments = new Map<string, VerifiedIncomingPayment>();
  public readonly webhookSecret = 'parity_secret';

  isConfigured() {
    return true;
  }
  async listBanks(): Promise<BankOption[]> {
    return [{ name: 'GTBank', code: '058' }];
  }
  async resolveBankAccount(accountNumber: string, bankCode: string): Promise<ResolvedBankAccount> {
    return { accountNumber, accountName: 'PARITY TEST HOLDER', bankCode };
  }
  async createDedicatedAccount(input: DedicatedAccountInput): Promise<DedicatedAccountResult> {
    return {
      provider: 'paystack',
      customerCode: 'CUS_parity_1',
      providerAccountId: '201',
      accountNumber: '9930001122',
      accountName: `${input.firstName} ${input.lastName}`,
      bankName: 'Test Bank',
      bankSlug: 'test-bank',
      currency: 'NGN',
    };
  }
  async requeryDedicatedAccount(): Promise<void> {}
  async verifyIncomingPayment(reference: string): Promise<VerifiedIncomingPayment> {
    const found = this.verifiedPayments.get(reference);
    if (!found) throw new Error('Not found');
    return found;
  }
  async createTransferRecipient(input: TransferRecipientInput): Promise<TransferRecipientResult> {
    return { recipientCode: `RCP_${input.accountNumber}`, accountName: input.name, bankName: 'GTBank' };
  }
  async initiateTransfer(input: InitiateTransferInput): Promise<TransferStatusResult> {
    this.transferCalls.push(input);
    return { reference: input.reference, transferCode: `TRF_${input.reference}`, status: 'successful' };
  }
  async verifyTransfer(reference: string): Promise<TransferStatusResult> {
    return { reference, transferCode: `TRF_${reference}`, status: 'successful' };
  }
  verifyWebhookSignature(rawBody: Buffer | string, signatureHeader: string | undefined): boolean {
    if (!signatureHeader) return false;
    return crypto.createHmac('sha512', this.webhookSecret).update(rawBody).digest('hex') === signatureHeader;
  }
}

async function createHarness() {
  process.env.DEV_ADMIN_BOOTSTRAP = 'true';
  const db = await createDatabase({ pgliteDir: 'memory://' });
  const paymentProvider = new ParityPaymentProvider();
  const kycProvider = new NinjaKycProvider();
  const notifications = new NotificationService(db);
  const app = createPaySplitApp({ db, paymentProvider, kycProvider, notifications });

  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const port = (server.address() as AddressInfo).port;
  return {
    db,
    paymentProvider,
    baseUrl: `http://127.0.0.1:${port}`,
    async close() {
      await new Promise<void>((r) => server.close(() => r()));
      await db.close();
    },
  };
}

test('VerificationRegionRouter dispatches Nigeria and International KYC through decoupled provider adapters', async () => {
  const saved = {
    apiKey: process.env.NINJA_API_KEY,
    flowId: process.env.NINJA_FLOW_ID,
    baseUrl: process.env.NINJA_BASE_URL,
  };
  const originalFetch = globalThis.fetch;
  process.env.NINJA_API_KEY = 'sk_test';
  process.env.NINJA_FLOW_ID = 'vf_test1';
  process.env.NINJA_BASE_URL = 'https://api.sandbox.ninja.boucloud.io';
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    if (url.pathname === '/api/flows') {
      return new Response(JSON.stringify([{
        id: 'vf_test1',
        status: 'active',
        sandbox: true,
        id_types: ['nin'],
        rules: { fields: [
          { field: 'first_name', match: 'exact_ci', source: 'business', required: true },
          { field: 'last_name', match: 'exact', source: 'business', required: true },
        ] },
        selfie_required: true,
        liveness_required: true,
        selfie_threshold: 85,
        liveness_threshold: 90,
      }]), { status: 200 });
    }
    return new Response(JSON.stringify({
      id: 'vs_test1',
      url: 'https://www.ninja.ng/kyc/?t=opaque',
      expires_at: '2030-01-02T03:04:05Z',
      sandbox: true,
    }), { status: 200 });
  };
  try {
    const router = new VerificationRegionRouter(new NinjaKycProvider(), new IntlVerificationAdapter());
    const ngRes = await router.resolve('NG').startKyc({
      region: 'NG',
      customerRef: 'user-test',
      ngIdType: 'nin',
      firstName: 'Ada',
      lastName: 'Okafor',
    });
    assert.equal(ngRes.provider, 'ninja');
    assert.equal(ngRes.status, 'in_progress');
    assert.equal(ngRes.verificationUrl, 'https://www.ninja.ng/kyc/?t=opaque');

    const intlRes = await router.resolve('INTL').startKyc({
      region: 'INTL',
      country: 'GB',
      documentType: 'passport',
      documentNumber: 'P55443322',
      dob: '1993-05-12',
      selfieBase64: 'data:image/jpeg;base64,' + 'A'.repeat(64),
      firstName: 'Ada',
      lastName: 'Okafor',
    });
    assert.equal(intlRes.provider, 'manual_intl_review');
    assert.equal(intlRes.status, 'pending');
  } finally {
    globalThis.fetch = originalFetch;
    if (saved.apiKey === undefined) delete process.env.NINJA_API_KEY;
    else process.env.NINJA_API_KEY = saved.apiKey;
    if (saved.flowId === undefined) delete process.env.NINJA_FLOW_ID;
    else process.env.NINJA_FLOW_ID = saved.flowId;
    if (saved.baseUrl === undefined) delete process.env.NINJA_BASE_URL;
    else process.env.NINJA_BASE_URL = saved.baseUrl;
  }
});

test('enforces PRD parity: confirmPassword, password change + session revocation, notification prefs, wallet/beneficiary/rule detail DTOs, run-now KYC gate, and admin oversight endpoints', async () => {
  const h = await createHarness();
  try {
    // 1. Register confirmPassword mismatch rejected with 400
    const mismatchRes = await fetch(`${h.baseUrl}/api/v1/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'parity@example.com',
        password: 'StrongPassword123!',
        confirmPassword: 'DifferentPassword123!',
        firstName: 'Kemi',
        lastName: 'Balogun',
        country: 'NG',
        phone: '+2348011122233',
      }),
    });
    assert.equal(mismatchRes.status, 400);

    // Valid registration
    const regRes = await fetch(`${h.baseUrl}/api/v1/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'parity@example.com',
        password: 'StrongPassword123!',
        confirmPassword: 'StrongPassword123!',
        firstName: 'Kemi',
        lastName: 'Balogun',
        country: 'NG',
        phone: '+2348011122233',
      }),
    });
    assert.equal(regRes.status, 201);
    const regBody = (await regRes.json()) as { token: string; user: { id: string } };
    const initialToken = regBody.token;

    // 2. Notification preferences toggle & mandatory security alert preservation
    const prefUpdateRes = await fetch(`${h.baseUrl}/api/v1/me/notification-preferences`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${initialToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        monthlySplitSummaryEmail: false,
        walletGoalReminders: false,
        inAppActivityUpdates: false,
      }),
    });
    assert.equal(prefUpdateRes.status, 200);

    const prefReadRes = await fetch(`${h.baseUrl}/api/v1/me/notification-preferences`, {
      headers: { Authorization: `Bearer ${initialToken}` },
    });
    const prefRead = (await prefReadRes.json()) as {
      preferences: { monthlySplitSummaryEmail: boolean; upcomingSalaryAlerts: boolean };
      mandatoryCategories: string[];
    };
    assert.equal(prefRead.preferences.monthlySplitSummaryEmail, false);
    assert.equal(prefRead.preferences.upcomingSalaryAlerts, true);
    assert.ok(prefRead.mandatoryCategories.length >= 3);

    // 3. Password change via PUT /api/v1/me/password invalidates initial token & issues refreshed token
    const badPwdChange = await fetch(`${h.baseUrl}/api/v1/me/password`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${initialToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        currentPassword: 'WrongPassword!',
        newPassword: 'EvenStrongerPassword456!',
        confirmPassword: 'EvenStrongerPassword456!',
      }),
    });
    assert.equal(badPwdChange.status, 401);

    const pwdChangeRes = await fetch(`${h.baseUrl}/api/v1/me/password`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${initialToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        currentPassword: 'StrongPassword123!',
        newPassword: 'EvenStrongerPassword456!',
        confirmPassword: 'EvenStrongerPassword456!',
      }),
    });
    assert.equal(pwdChangeRes.status, 200);
    const pwdChangeBody = (await pwdChangeRes.json()) as { updated: boolean; token: string };
    assert.equal(pwdChangeBody.updated, true);
    const token = pwdChangeBody.token;

    // Initial token MUST now fail with 401
    const oldCheck = await fetch(`${h.baseUrl}/api/v1/me`, {
      headers: { Authorization: `Bearer ${initialToken}` },
    });
    assert.equal(oldCheck.status, 401);

    // Mandatory password_changed security notification WAS delivered despite optional prefs being disabled
    const notifCheck = await fetch(`${h.baseUrl}/api/v1/notifications`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const notifsBody = (await notifCheck.json()) as { notifications: Array<{ category: string }> };
    assert.ok(notifsBody.notifications.some((n) => n.category === 'password_changed'));

    // 4. Create customized wallet, beneficiary with narration, draft/paused/active rules & test detail endpoints
    const walletRes = await fetch(`${h.baseUrl}/api/v1/wallets`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Tuition Reserve',
        category: 'Education',
        description: 'Annual tuition reserve',
        accentColor: 'purple',
        targetKobo: 15_000_000,
      }),
    });
    assert.equal(walletRes.status, 201);
    const wallet = ((await walletRes.json()) as { wallet: { id: string; accentColor: string } }).wallet;
    assert.equal(wallet.accentColor, 'purple');

    const benRes = await fetch(`${h.baseUrl}/api/v1/beneficiaries`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Sister Allowance',
        category: 'Family',
        narration: 'Monthly tuition & upkeep',
        bankCode: '058',
        bankName: 'GTBank',
        accountNumber: '5544332211',
      }),
    });
    assert.equal(benRes.status, 201);
    const ben = ((await benRes.json()) as { beneficiary: { id: string; narration: string; accountNumberMasked: string } })
      .beneficiary;
    assert.equal(ben.narration, 'Monthly tuition & upkeep');
    assert.ok(ben.accountNumberMasked.endsWith('2211'));

    const ruleRes = await fetch(`${h.baseUrl}/api/v1/rules`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Draft Education Rule',
        destinationType: 'savings',
        savingsWalletId: wallet.id,
        ruleType: 'fixed',
        fixedAmountKobo: 5_000_000,
        priority: 1,
        status: 'draft',
      }),
    });
    assert.equal(ruleRes.status, 201);
    const rule = ((await ruleRes.json()) as { rule: { id: string; status: string; isActive: boolean } }).rule;
    assert.equal(rule.status, 'draft');
    assert.equal(rule.isActive, false);

    // Activate rule before run
    const actRes = await fetch(`${h.baseUrl}/api/v1/rules/${rule.id}`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'active' }),
    });
    assert.equal(actRes.status, 200);
    assert.equal(((await actRes.json()) as { rule: { status: string } }).rule.status, 'active');

    // Beneficiary Detail & Rule Detail DTOs
    const benDetailRes = await fetch(`${h.baseUrl}/api/v1/beneficiaries/${ben.id}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(benDetailRes.status, 200);
    assert.equal(
      ((await benDetailRes.json()) as { beneficiary: { narration: string } }).beneficiary.narration,
      'Monthly tuition & upkeep',
    );

    const ruleDetailRes = await fetch(`${h.baseUrl}/api/v1/rules/${rule.id}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(ruleDetailRes.status, 200);

    // 5. Pending transaction delete guard on wallet -> 409 WALLET_PENDING_TRANSACTIONS
    await h.db.query(
      `INSERT INTO payment_transactions (
         user_id, tx_type, savings_wallet_id, destination_label, amount_kobo, status, provider, idempotency_key
       ) VALUES ($1, 'savings_transfer', $2, 'Pending Test', 100000, 'pending', 'paystack', 'pending_guard_1')`,
      [regBody.user.id, wallet.id],
    );
    const blockedWalletDelete = await fetch(`${h.baseUrl}/api/v1/wallets/${wallet.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(blockedWalletDelete.status, 409);
    assert.equal(
      ((await blockedWalletDelete.json()) as { code: string }).code,
      'WALLET_PENDING_TRANSACTIONS',
    );
    await h.db.query(`DELETE FROM payment_transactions WHERE idempotency_key = 'pending_guard_1'`);

    // 6. Run Now blocked when KYC is unverified -> 403 KYC_NOT_VERIFIED
    const blockedRunNow = await fetch(`${h.baseUrl}/api/v1/allocations/run-now`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(blockedRunNow.status, 403);
    assert.equal(((await blockedRunNow.json()) as { code: string }).code, 'KYC_NOT_VERIFIED');

    // 7. Admin bootstrap, approve KYC, provision collection account, simulate test payin with autoSplit off -> run-now
    const admBoot = await fetch(`${h.baseUrl}/api/v1/admin/bootstrap`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'admin-parity@paysplit.local',
        password: 'AdminPassword123!',
        firstName: 'Seyi',
        lastName: 'Compliance',
      }),
    });
    assert.equal(admBoot.status, 201);
    const admToken = ((await admBoot.json()) as { token: string }).token;

    await fetch(`${h.baseUrl}/api/v1/admin/users/${regBody.user.id}/kyc`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${admToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'verified' }),
    });

    await fetch(`${h.baseUrl}/api/v1/collection-accounts`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });

    // Post pay-in with triggerAutoSplit = false to verify eligible + run-now
    const payinNoSplit = await fetch(`${h.baseUrl}/api/v1/admin/users/${regBody.user.id}/test-payin`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${admToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ amountKobo: 20_000_000, triggerAutoSplit: false }),
    });
    assert.equal(payinNoSplit.status, 201);

    const eligibleRes = await fetch(`${h.baseUrl}/api/v1/allocations/eligible`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(eligibleRes.status, 200);
    const eligibleBody = (await eligibleRes.json()) as {
      eligibleCycles: Array<{ id: string }>;
      nextCyclePreview: { totalAllocatedKobo: number };
    };
    assert.equal(eligibleBody.eligibleCycles.length, 1);
    assert.equal(eligibleBody.nextCyclePreview.totalAllocatedKobo, 5_000_000);

    const runNowRes = await fetch(`${h.baseUrl}/api/v1/allocations/run-now`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(runNowRes.status, 200);

    // Wallet Detail & Zero-Fee Withdraw Preview
    const walletDetailRes = await fetch(`${h.baseUrl}/api/v1/wallets/${wallet.id}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(walletDetailRes.status, 200);
    const walletDetail = (await walletDetailRes.json()) as {
      stats: { availableBalanceKobo: number; totalAllocatedKobo: number };
    };
    assert.equal(walletDetail.stats.availableBalanceKobo, 5_000_000);
    assert.equal(walletDetail.stats.totalAllocatedKobo, 5_000_000);

    const withdrawPreviewRes = await fetch(
      `${h.baseUrl}/api/v1/wallets/${wallet.id}/withdraw-preview?amountKobo=1000000`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    assert.equal(withdrawPreviewRes.status, 200);
    const previewBody = (await withdrawPreviewRes.json()) as { feeKobo: number; remainingWalletBalanceKobo: number };
    assert.equal(previewBody.feeKobo, 0);
    assert.equal(previewBody.remainingWalletBalanceKobo, 4_000_000);

    // Admin transactions, test-runs & admin profile firstName/lastName/phone
    const admTxRes = await fetch(`${h.baseUrl}/api/v1/admin/transactions`, {
      headers: { Authorization: `Bearer ${admToken}` },
    });
    assert.equal(admTxRes.status, 200);
    assert.ok(((await admTxRes.json()) as { total: number }).total >= 2);

    const admRunsRes = await fetch(`${h.baseUrl}/api/v1/admin/test-runs`, {
      headers: { Authorization: `Bearer ${admToken}` },
    });
    assert.equal(admRunsRes.status, 200);
    assert.equal(((await admRunsRes.json()) as { testRuns: unknown[] }).testRuns.length, 1);

    const admMePut = await fetch(`${h.baseUrl}/api/v1/admin/me`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${admToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ firstName: 'Tunde', lastName: 'Ops', phone: '+2348099988877' }),
    });
    assert.equal(admMePut.status, 200);
    const admMeBody = (await admMePut.json()) as {
      admin: { firstName: string; lastName: string; phone: string };
    };
    assert.equal(admMeBody.admin.firstName, 'Tunde');
    assert.equal(admMeBody.admin.phone, '+2348099988877');
  } finally {
    await h.close();
  }
});
