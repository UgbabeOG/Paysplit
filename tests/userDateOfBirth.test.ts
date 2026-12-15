import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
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
import { createDatabase } from '../src/server/db/client.ts';
import { createPaySplitApp } from '../src/server/app.ts';
import { NinjaKycProvider } from '../src/server/providers/ninja.ts';
import { NotificationService } from '../src/server/providers/resend.ts';

class TestPaymentProvider implements PaymentProvider {
  public readonly providerName = 'monnify';

  isConfigured() {
    return true;
  }
  async listBanks(): Promise<BankOption[]> {
    return [{ name: 'GTBank', code: '058' }];
  }
  async resolveBankAccount(): Promise<ResolvedBankAccount> {
    return { accountNumber: '0000000000', accountName: 'TEST', bankCode: '058' };
  }
  async createDedicatedAccount(): Promise<DedicatedAccountResult> {
    return {
      provider: 'monnify',
      customerCode: 'PS-TEST',
      providerAccountId: '1',
      accountNumber: '0000000000',
      accountName: 'TEST',
      bankName: 'Sandbox Bank',
      bankSlug: 'reserved-account',
      currency: 'NGN',
    };
  }
  async requeryDedicatedAccount(): Promise<void> {}
  async verifyIncomingPayment(): Promise<VerifiedIncomingPayment> {
    throw new Error('not used');
  }
  async createTransferRecipient(): Promise<TransferRecipientResult> {
    return { recipientCode: 'RCP_TEST', accountName: 'TEST', bankName: 'GTBank' };
  }
  async initiateTransfer(): Promise<TransferStatusResult> {
    return { reference: 'ref', transferCode: 'TRF_TEST', status: 'successful' };
  }
  async verifyTransfer(): Promise<TransferStatusResult> {
    return { reference: 'ref', transferCode: 'TRF_TEST', status: 'successful' };
  }
  verifyWebhookSignature(): boolean {
    return false;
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

async function fetchMe(baseUrl: string, token: string) {
  const res = await fetch(`${baseUrl}/api/v1/me`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  return { res, json: (await res.json()) as { dateOfBirth?: string } };
}

test('user can view and update their date of birth on their profile', async (t) => {
  const h = await startTestHarness();
  try {
    const { token } = await registerUser(h.baseUrl, 'dob-user@example.com');

    let res = await fetchMe(h.baseUrl, token);
    assert.equal(res.res.status, 200);
    assert.equal(res.json.dateOfBirth, '');

    const updateRes = await fetch(`${h.baseUrl}/api/v1/me`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ dateOfBirth: '1990-03-15' }),
    });
    assert.equal(updateRes.status, 200);
    const updated = (await updateRes.json()) as { dateOfBirth?: string };
    assert.equal(updated.dateOfBirth, '1990-03-15');

    res = await fetchMe(h.baseUrl, token);
    assert.equal(res.res.status, 200);
    assert.equal(res.json.dateOfBirth, '1990-03-15');

    // Updating another field leaves DOB intact.
    await fetch(`${h.baseUrl}/api/v1/me`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone: '+2348098765432' }),
    });
    res = await fetchMe(h.baseUrl, token);
    assert.equal(res.json.dateOfBirth, '1990-03-15');

    // Clearing DOB sets it back to empty.
    const clearRes = await fetch(`${h.baseUrl}/api/v1/me`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ dateOfBirth: '' }),
    });
    assert.equal(clearRes.status, 200);
    const cleared = (await clearRes.json()) as { dateOfBirth?: string };
    assert.equal(cleared.dateOfBirth, '');

    await t.test('rejects future dates', async () => {
      const tomorrow = new Date();
      tomorrow.setDate(tomorrow.getDate() + 1);
      const iso = tomorrow.toISOString().slice(0, 10);
      const bad = await fetch(`${h.baseUrl}/api/v1/me`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ dateOfBirth: iso }),
      });
      assert.equal(bad.status, 400);
    });

    await t.test('rejects wrong format', async () => {
      const bad = await fetch(`${h.baseUrl}/api/v1/me`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ dateOfBirth: '15/03/1990' }),
      });
      assert.equal(bad.status, 400);
    });

    await t.test('rejects impossible calendar dates', async () => {
      const bad = await fetch(`${h.baseUrl}/api/v1/me`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ dateOfBirth: '2000-02-30' }),
      });
      assert.equal(bad.status, 400);
    });

    await t.test('rejects underage dates', async () => {
      const bad = await fetch(`${h.baseUrl}/api/v1/me`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ dateOfBirth: '2020-01-01' }),
      });
      assert.equal(bad.status, 400);
    });

    await t.test('requires authentication', async () => {
      const unauthed = await fetch(`${h.baseUrl}/api/v1/me`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dateOfBirth: '1990-03-15' }),
      });
      assert.equal(unauthed.status, 401);
    });
  } finally {
    await h.close();
  }
});
