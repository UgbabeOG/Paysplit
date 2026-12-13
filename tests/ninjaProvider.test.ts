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
