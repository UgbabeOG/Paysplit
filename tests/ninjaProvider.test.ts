import assert from 'node:assert/strict';
import test from 'node:test';
import { NinjaKycProvider } from '../src/server/providers/ninja.ts';
import { ProviderApiError } from '../src/server/providers/types.ts';

const activeSandboxFlow = [{
  id: 'vf_test1',
  status: 'active',
  sandbox: true,
  id_types: ['nin'],
  rules: {
    fields: [
      { field: 'first_name', match: 'exact_ci', source: 'business', required: true },
      { field: 'last_name', match: 'exact', source: 'business', required: true },
    ],
  },
  selfie_required: true,
  liveness_required: true,
  selfie_threshold: 85,
  liveness_threshold: 90,
}];

test('Ninja rejects hosted links outside its trusted HTTPS flow', async () => {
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
      return new Response(JSON.stringify(activeSandboxFlow), { status: 200 });
    }
    return new Response(JSON.stringify({
      id: 'vs_test1',
      url: 'https://attacker.example/kyc/?t=opaque',
      expires_at: '2030-01-02T03:04:05Z',
      sandbox: true,
    }), { status: 200 });
  };

  try {
    const provider = new NinjaKycProvider();
    await assert.rejects(
      provider.createVerificationLink({
        customerRef: 'user-test',
        firstName: 'Ada',
        lastName: 'Okafor',
      }),
      (error: unknown) => error instanceof ProviderApiError && error.providerCode === 'MALFORMED_RESPONSE',
    );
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

test('Ninja verifies NIN with the minimal direct verify request', async () => {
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
    assert.equal(new URL(String(input)).pathname, '/api/identity/identify');
    assert.equal(init?.method, 'POST');
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer sk_test');
    assert.equal(new Headers(init?.headers).get('origin'), null);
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

  try {
    const result = await new NinjaKycProvider().verifyNIN({
      nin: '12345678901',
      firstName: ' Ada ',
      lastName: 'Okafor',
    });
    assert.equal(result.found, true);
    assert.equal(result.verified, true);
    assert.equal(result.recommendation, 'accept');
  } finally {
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

test('Ninja rejects invalid NIN input and malformed direct verification responses', async () => {
  const saved = {
    apiKey: process.env.NINJA_API_KEY,
    flowId: process.env.NINJA_FLOW_ID,
    baseUrl: process.env.NINJA_BASE_URL,
  };
  const originalFetch = globalThis.fetch;
  let calls = 0;
  process.env.NINJA_API_KEY = 'sk_test';
  delete process.env.NINJA_FLOW_ID;
  process.env.NINJA_BASE_URL = 'https://api.sandbox.ninja.boucloud.io';
  globalThis.fetch = async () => {
    calls += 1;
    return new Response(JSON.stringify({
      found: true,
      verified: true,
      recommendation: 'reject',
      score: 0.2,
    }), { status: 200 });
  };

  try {
    const provider = new NinjaKycProvider();
    await assert.rejects(
      provider.verifyNIN({ nin: '123', firstName: 'Ada', lastName: 'Okafor' }),
      (error: unknown) => error instanceof ProviderApiError && error.providerCode === 'INVALID_NIN_INPUT',
    );
    await assert.rejects(
      provider.verifyNIN({ nin: '12345678901', firstName: 'Ada', lastName: 'Okafor' }),
      (error: unknown) => error instanceof ProviderApiError && error.providerCode === 'MALFORMED_RESPONSE',
    );
    assert.equal(calls, 1);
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
