import { ProviderApiError, ProviderCredentialsMissingError } from './types.ts';

type NinjaFlow = {
  id: string;
  status: string;
  sandbox: boolean;
  id_types: string[];
  rules: {
    fields: Array<{ field: string; match: string; source: string; required: boolean }>;
  };
  selfie_required: boolean;
  liveness_required: boolean;
  selfie_threshold: number;
  liveness_threshold: number;
};

export type NinjaVerification = {
  id: string;
  flow_id: string;
  customer_ref: string;
  status: 'pending' | 'opened' | 'id_submitted' | 'completed' | 'failed' | 'cancelled' | 'expired';
  outcome?: 'verified' | 'review' | 'mismatch' | 'not_found' | 'underage' | 'face_mismatch' | 'liveness_failed' | null;
  liveness_score?: number | null;
};

export type NinjaIdentityVerification = {
  found: boolean;
  verified: boolean;
  status?: 'not_found' | 'suspended' | 'found' | '';
  recommendation?: 'accept' | 'review' | 'reject' | '';
  score?: number | null;
};

const FLOW_ID_PATTERN = /^vf_[A-Za-z0-9]+$/;
const VERIFICATION_ID_PATTERN = /^vs_[A-Za-z0-9]+$/;
const NIN_PATTERN = /^\d{11}$/;

export class NinjaKycProvider {
  private readonly apiKey =
    process.env.NINJA_API_KEY?.trim() || process.env.NINJA_API_SECRET_KEY?.trim() || '';
  private readonly flowId = process.env.NINJA_FLOW_ID?.trim() || '';
  private readonly baseURL = (
    process.env.NINJA_BASE_URL?.trim() ||
    process.env.NINJA_API_BASE_URL?.trim() ||
    (process.env.NODE_ENV === 'production'
      ? 'https://api.ninja.boucloud.io'
      : 'https://api.sandbox.ninja.boucloud.io')
  ).replace(/\/+$/, '');

  constructor() {
    let url: URL;
    try {
      url = new URL(this.baseURL);
    } catch {
      throw new Error('NINJA_BASE_URL must be an HTTPS Ninja API URL.');
    }
    if (
      url.protocol !== 'https:' ||
      !['api.ninja.boucloud.io', 'api.sandbox.ninja.boucloud.io'].includes(url.host) ||
      url.pathname !== '/' ||
      url.search ||
      url.hash ||
      (process.env.NODE_ENV === 'production' && url.host !== 'api.ninja.boucloud.io')
    ) {
      throw new Error('NINJA_BASE_URL must be the trusted live or sandbox Ninja API endpoint.');
    }
  }

  public isConfigured(): boolean {
    return Boolean(this.apiKey);
  }

  public hasHostedFlow(): boolean {
    return Boolean(this.apiKey && FLOW_ID_PATTERN.test(this.flowId));
  }

  public async verifyNIN(input: {
    nin: string;
    firstName: string;
    lastName: string;
  }): Promise<NinjaIdentityVerification> {
    if (!this.isConfigured()) {
      throw new ProviderCredentialsMissingError('Ninja', ['NINJA_API_KEY']);
    }
    const nin = input.nin.trim();
    const firstName = input.firstName.trim();
    const lastName = input.lastName.trim();
    if (!NIN_PATTERN.test(nin) || !firstName || !lastName || firstName.length > 100 || lastName.length > 100) {
      throw new ProviderApiError('ninja', 400, 'NIN verification requires an 11-digit NIN and account first and last names.', 'INVALID_NIN_INPUT');
    }
    const result = await this.request<NinjaIdentityVerification>('POST', '/api/identity/identify', {
      idType: 'nin',
      mode: 'verify',
      idNumber: nin,
      firstName,
      lastName,
    });
    if (typeof result.found !== 'boolean' || typeof result.verified !== 'boolean') {
      throw new ProviderApiError('ninja', 502, 'Ninja returned an invalid NIN verification result.', 'MALFORMED_RESPONSE');
    }
    if (!result.found) {
      if (
        result.verified ||
        (result.status !== undefined && result.status !== '' && !['not_found', 'suspended'].includes(result.status))
      ) {
        throw new ProviderApiError('ninja', 502, 'Ninja returned an invalid NIN verification result.', 'MALFORMED_RESPONSE');
      }
      return result;
    }
    if (
      (result.status !== undefined && result.status !== '' && result.status !== 'found') ||
      typeof result.score !== 'number' ||
      !Number.isFinite(result.score) ||
      result.score < 0 ||
      result.score > 1 ||
      !['accept', 'review', 'reject'].includes(result.recommendation ?? '') ||
      result.verified !== (result.recommendation === 'accept')
    ) {
      throw new ProviderApiError('ninja', 502, 'Ninja returned an invalid NIN verification result.', 'MALFORMED_RESPONSE');
    }
    return result;
  }

  public async createVerificationLink(input: {
    customerRef: string;
    firstName: string;
    lastName: string;
  }): Promise<{ id: string; url: string; expiresAt: string }> {
    if (!this.hasHostedFlow()) {
      throw new ProviderCredentialsMissingError('Ninja', ['NINJA_API_KEY', 'NINJA_FLOW_ID']);
    }
    if (!input.customerRef.trim() || !input.firstName.trim() || !input.lastName.trim()) {
      throw new ProviderApiError('ninja', 400, 'Ninja verification requires a customer reference and full name.');
    }
    const flows = await this.request<NinjaFlow[]>('GET', '/api/flows?limit=100');
    const matches = flows.filter((flow) => flow.id === this.flowId);
    if (
      matches.length !== 1 ||
      !this.hasRequiredChecks(matches[0])
    ) {
      throw new ProviderApiError(
        'ninja',
        503,
        'The configured Ninja flow must be active and require NIN, name matching, selfie, and liveness.',
        'INVALID_FLOW',
      );
    }

    const link = await this.request<{ id: string; url: string; expires_at: string; sandbox: boolean }>(
      'POST',
      `/api/flows/${encodeURIComponent(this.flowId)}/links`,
      {
        customer_name: `${input.firstName.trim()} ${input.lastName.trim()}`,
        customer_ref: input.customerRef,
        values: {
          first_name: input.firstName.trim(),
          last_name: input.lastName.trim(),
        },
        ttl_hours: 24,
        send_email: false,
      },
    );
    if (
      !VERIFICATION_ID_PATTERN.test(link.id) ||
      !Number.isFinite(Date.parse(link.expires_at)) ||
      link.sandbox !== this.isSandbox() ||
      !this.isTrustedHostedURL(link.url)
    ) {
      throw new ProviderApiError('ninja', 502, 'Ninja returned an invalid hosted verification link.', 'MALFORMED_RESPONSE');
    }
    return { id: link.id, url: link.url, expiresAt: link.expires_at };
  }

  public async getVerification(id: string): Promise<NinjaVerification> {
    if (!this.hasHostedFlow()) {
      throw new ProviderCredentialsMissingError('Ninja', ['NINJA_API_KEY', 'NINJA_FLOW_ID']);
    }
    if (!VERIFICATION_ID_PATTERN.test(id)) {
      throw new ProviderApiError('ninja', 400, 'Invalid Ninja verification reference.', 'INVALID_REFERENCE');
    }
    const result = await this.request<NinjaVerification>(
      'GET',
      `/api/verifications/${encodeURIComponent(id)}`,
    );
    if (
      result.id !== id ||
      result.flow_id !== this.flowId ||
      !result.customer_ref?.trim() ||
      !['pending', 'opened', 'id_submitted', 'completed', 'failed', 'cancelled', 'expired'].includes(result.status) ||
      (result.liveness_score != null &&
        (!Number.isFinite(result.liveness_score) || result.liveness_score < 0 || result.liveness_score > 100)) ||
      (result.outcome != null &&
        !['verified', 'review', 'mismatch', 'not_found', 'underage', 'face_mismatch', 'liveness_failed'].includes(result.outcome))
    ) {
      throw new ProviderApiError('ninja', 502, 'Ninja returned an invalid verification result.', 'MALFORMED_RESPONSE');
    }
    return result;
  }

  private hasRequiredChecks(flow: NinjaFlow): boolean {
    const requiredNameCheck = (name: string) =>
      flow.rules?.fields?.some(
        (rule) =>
          rule.field === name &&
          rule.required === true &&
          rule.source === 'business' &&
          ['exact', 'exact_ci'].includes(rule.match),
      );
    return (
      flow.status === 'active' &&
      flow.sandbox === this.isSandbox() &&
      Array.isArray(flow.id_types) &&
      flow.id_types.length === 1 &&
      flow.id_types[0] === 'nin' &&
      flow.selfie_required === true &&
      flow.liveness_required === true &&
      Number.isFinite(flow.selfie_threshold) &&
      flow.selfie_threshold >= 85 &&
      flow.selfie_threshold <= 100 &&
      Number.isFinite(flow.liveness_threshold) &&
      flow.liveness_threshold >= 90 &&
      flow.liveness_threshold <= 100 &&
      Boolean(requiredNameCheck('first_name')) &&
      Boolean(requiredNameCheck('last_name'))
    );
  }

  private isSandbox(): boolean {
    return new URL(this.baseURL).host === 'api.sandbox.ninja.boucloud.io';
  }

  private isTrustedHostedURL(raw: string): boolean {
    try {
      const url = new URL(raw);
      return (
        url.protocol === 'https:' &&
        url.host === 'www.ninja.ng' &&
        url.pathname === '/kyc/' &&
        Boolean(url.searchParams.get('t')) &&
        !url.hash &&
        !url.username &&
        !url.password
      );
    } catch {
      return false;
    }
  }

  private async request<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
    if (!this.apiKey) {
      throw new ProviderCredentialsMissingError('Ninja', ['NINJA_API_KEY']);
    }
    let response: Response;
    try {
      response = await fetch(`${this.baseURL}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          Accept: 'application/json',
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(20_000),
      });
    } catch (error) {
      const timeout = error instanceof Error && error.name === 'TimeoutError';
      throw new ProviderApiError(
        'ninja',
        timeout ? 504 : 502,
        timeout ? 'Ninja verification request timed out.' : 'Ninja verification service could not be reached.',
        timeout ? 'TIMEOUT' : 'PROVIDER_API_ERROR',
      );
    }
    if (!response.ok) {
      throw new ProviderApiError('ninja', response.status, `Ninja request failed with status ${response.status}.`);
    }
    try {
      return (await response.json()) as T;
    } catch {
      throw new ProviderApiError('ninja', 502, 'Ninja returned an invalid response.', 'MALFORMED_RESPONSE');
    }
  }
}
