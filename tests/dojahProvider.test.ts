import assert from 'node:assert/strict';
import test from 'node:test';
import { DojahKycProvider } from '../src/server/providers/dojah.ts';
import { ProviderApiError } from '../src/server/providers/types.ts';

test('Dojah selfie verification requires explicit provider evidence', async () => {
  const savedEnv = {
    appId: process.env.DOJAH_APP_ID,
    secretKey: process.env.DOJAH_SECRET_KEY,
    baseUrl: process.env.DOJAH_BASE_URL,
  };
  const originalFetch = globalThis.fetch;
  process.env.DOJAH_APP_ID = 'sandbox-app';
  process.env.DOJAH_SECRET_KEY = 'sandbox-secret';
  process.env.DOJAH_BASE_URL = 'https://sandbox.example.test';
  const provider = new DojahKycProvider();

  try {
    let requestUrl = '';
    globalThis.fetch = async (input, init) => {
      requestUrl = String(input);
      assert.equal(init?.method, 'POST');
      return new Response(JSON.stringify({
        entity: {
          selfie_verification: { match: true, confidence_value: 94 },
          reference_id: 'provider-ref-1',
        },
      }), { status: 200 });
    };

    const result = await provider.verifyBvnWithSelfie({
      bvn: '12345678901',
      selfieBase64: 'aGVsbG8=',
    });
    assert.equal(new URL(requestUrl).pathname, '/api/v1/kyc/bvn/verify');
    assert.equal(result.matched, true);
    assert.equal(result.referenceId, 'provider-ref-1');

    globalThis.fetch = async () => new Response(JSON.stringify({
      entity: { reference_id: 'provider-ref-2' },
    }), { status: 200 });
    await assert.rejects(
      provider.verifyBvnWithSelfie({ bvn: '12345678901', selfieBase64: 'aGVsbG8=' }),
      (error: unknown) => error instanceof ProviderApiError && error.providerCode === 'MALFORMED_RESPONSE',
    );

    globalThis.fetch = async () => {
      assert.fail('Undocumented status lookup must not issue an HTTP request');
    };
    await assert.rejects(
      provider.getVerificationStatus('provider-ref-1'),
      (error: unknown) => error instanceof ProviderApiError && error.statusCode === 501,
    );
  } finally {
    globalThis.fetch = originalFetch;
    if (savedEnv.appId === undefined) delete process.env.DOJAH_APP_ID;
    else process.env.DOJAH_APP_ID = savedEnv.appId;
    if (savedEnv.secretKey === undefined) delete process.env.DOJAH_SECRET_KEY;
    else process.env.DOJAH_SECRET_KEY = savedEnv.secretKey;
    if (savedEnv.baseUrl === undefined) delete process.env.DOJAH_BASE_URL;
    else process.env.DOJAH_BASE_URL = savedEnv.baseUrl;
  }
});
