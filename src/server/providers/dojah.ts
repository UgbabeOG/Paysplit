import crypto from 'node:crypto';
import { ProviderApiError, ProviderCredentialsMissingError } from './types.ts';
import { timingSafeHexEquals } from '../utils/crypto.ts';

export type DojahProviderCode =
  | 'VERIFIED'
  | 'INVALID_ID'
  | 'BVN_MISMATCH'
  | 'LIVENESS_FAILED'
  | 'PROVIDER_API_ERROR'
  | 'TIMEOUT';

export interface DojahBvnResult {
  matched: boolean;
  firstNameMatch: boolean;
  lastNameMatch: boolean;
  referenceId: string;
  providerCode: DojahProviderCode;
}

export interface DojahNinSelfieResult {
  matched: boolean;
  confidence: number;
  referenceId: string;
  providerCode: DojahProviderCode;
}

function mapDojahErrorCode(status: number, message: string, context: 'bvn' | 'nin'): DojahProviderCode {
  const lower = message.toLowerCase();
  if (status === 408 || status === 504 || lower.includes('timeout')) return 'TIMEOUT';
  if (status === 404 || lower.includes('not found') || lower.includes('invalid') || lower.includes('does not exist')) {
    return 'INVALID_ID';
  }
  if (context === 'bvn' && (lower.includes('mismatch') || lower.includes('name') || lower.includes('dob'))) {
    return 'BVN_MISMATCH';
  }
  if (context === 'nin' && (lower.includes('selfie') || lower.includes('liveness') || lower.includes('face'))) {
    return 'LIVENESS_FAILED';
  }
  return 'PROVIDER_API_ERROR';
}

export class DojahKycProvider {
  private getBaseUrl(): string {
    return (process.env.DOJAH_BASE_URL?.trim() || 'https://sandbox.dojah.io').replace(/\/$/, '');
  }

  private getCredentials(): { appId: string; secretKey: string } {
    const appId = process.env.DOJAH_APP_ID?.trim();
    const secretKey = process.env.DOJAH_SECRET_KEY?.trim();
    const missing: string[] = [];
    if (!appId) missing.push('DOJAH_APP_ID');
    if (!secretKey) missing.push('DOJAH_SECRET_KEY');
    if (missing.length > 0) {
      throw new ProviderCredentialsMissingError('Dojah', missing);
    }
    return { appId: appId!, secretKey: secretKey! };
  }

  public isConfigured(): boolean {
    return Boolean(process.env.DOJAH_APP_ID?.trim() && process.env.DOJAH_SECRET_KEY?.trim());
  }

  public async verifyBvn(input: {
    bvn: string;
    firstName?: string;
    lastName?: string;
    dob?: string;
  }): Promise<DojahBvnResult> {
    const { appId, secretKey } = this.getCredentials();
    const params = new URLSearchParams({ bvn: input.bvn });
    if (input.firstName) params.set('first_name', input.firstName);
    if (input.lastName) params.set('last_name', input.lastName);
    if (input.dob) params.set('dob', input.dob);

    let res: Response;
    try {
      res = await fetch(`${this.getBaseUrl()}/api/v1/kyc/bvn?${params.toString()}`, {
        method: 'GET',
        headers: {
          AppId: appId,
          Authorization: secretKey,
        },
        signal: AbortSignal.timeout(15_000),
      });
    } catch (err) {
      const isTimeout = err instanceof Error && (err.name === 'TimeoutError' || err.message.toLowerCase().includes('timeout'));
      throw new ProviderApiError(
        'dojah',
        isTimeout ? 504 : 502,
        isTimeout ? 'Dojah BVN verification timed out.' : 'Dojah BVN service could not be reached.',
        isTimeout ? 'TIMEOUT' : 'PROVIDER_API_ERROR',
      );
    }

    let json: {
      error?: string;
      entity?: {
        bvn?: { status?: boolean };
        first_name?: { status?: boolean };
        last_name?: { status?: boolean };
        reference_id?: string;
      };
    };
    try {
      json = (await res.json()) as typeof json;
    } catch {
      throw new ProviderApiError('dojah', 502, 'Dojah returned an invalid BVN response.', 'MALFORMED_RESPONSE');
    }

    if (!res.ok || json.error) {
      const msg = 'Dojah BVN lookup failed.';
      throw new ProviderApiError('dojah', res.status || 502, msg, mapDojahErrorCode(res.status, json.error || msg, 'bvn'));
    }

    const entity = json.entity;
    if (typeof entity?.bvn?.status !== 'boolean') {
      throw new ProviderApiError('dojah', 502, 'Dojah BVN response omitted the required identifier result.', 'MALFORMED_RESPONSE');
    }
    const firstNameMatch = input.firstName ? entity.first_name?.status === true : true;
    const lastNameMatch = input.lastName ? entity.last_name?.status === true : true;
    const bvnValid = entity.bvn.status === true;
    if (typeof entity.reference_id !== 'string' || !entity.reference_id.trim()) {
      throw new ProviderApiError('dojah', 502, 'Dojah BVN response omitted its provider reference.', 'MALFORMED_RESPONSE');
    }
    const matched = bvnValid && firstNameMatch && lastNameMatch;
    const providerCode: DojahProviderCode = !bvnValid
      ? 'INVALID_ID'
      : matched
        ? 'VERIFIED'
        : 'BVN_MISMATCH';

    return {
      matched,
      firstNameMatch: Boolean(firstNameMatch),
      lastNameMatch: Boolean(lastNameMatch),
      referenceId: entity.reference_id,
      providerCode,
    };
  }

  public async verifyNinWithSelfie(input: {
    nin: string;
    selfieBase64: string;
    threshold?: number;
  }): Promise<DojahNinSelfieResult> {
    const { appId, secretKey } = this.getCredentials();
    const threshold = input.threshold ?? 90;
    if (!Number.isFinite(threshold) || threshold < 50 || threshold > 100) {
      throw new Error('Dojah selfie threshold must be between 50 and 100.');
    }
    const cleanedSelfie = input.selfieBase64.replace(/^data:image\/\w+;base64,/, '');

    let res: Response;
    try {
      res = await fetch(`${this.getBaseUrl()}/api/v1/kyc/nin/verify`, {
        method: 'POST',
        headers: {
          AppId: appId,
          Authorization: secretKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          nin: input.nin,
          selfie_image: cleanedSelfie,
          threshold,
        }),
        signal: AbortSignal.timeout(20_000),
      });
    } catch (err) {
      const isTimeout = err instanceof Error && (err.name === 'TimeoutError' || err.message.toLowerCase().includes('timeout'));
      throw new ProviderApiError(
        'dojah',
        isTimeout ? 504 : 502,
        isTimeout ? 'Dojah NIN & liveness verification timed out.' : 'Dojah NIN verification service could not be reached.',
        isTimeout ? 'TIMEOUT' : 'PROVIDER_API_ERROR',
      );
    }

    let json: {
      error?: string;
      entity?: {
        selfie_verification?: { match?: boolean; confidence_value?: number };
        reference_id?: string;
      };
    };
    try {
      json = (await res.json()) as typeof json;
    } catch {
      throw new ProviderApiError('dojah', 502, 'Dojah returned an invalid NIN selfie response.', 'MALFORMED_RESPONSE');
    }

    if (!res.ok || json.error) {
      const msg = 'Dojah NIN & selfie verification failed.';
      throw new ProviderApiError('dojah', res.status || 502, msg, mapDojahErrorCode(res.status, json.error || msg, 'nin'));
    }

    const verification = json.entity?.selfie_verification;
    const referenceId = json.entity?.reference_id;
    if (typeof verification?.match !== 'boolean' || typeof verification.confidence_value !== 'number' ||
        !Number.isFinite(verification.confidence_value) || verification.confidence_value < 0 ||
        verification.confidence_value > 100 || typeof referenceId !== 'string' || !referenceId.trim()) {
      throw new ProviderApiError('dojah', 502, 'Dojah selfie response omitted an explicit verification result.', 'MALFORMED_RESPONSE');
    }
    const match = verification.match && verification.confidence_value >= threshold;
    const confidence = verification.confidence_value;

    return {
      matched: match,
      confidence,
      referenceId,
      providerCode: match ? 'VERIFIED' : 'LIVENESS_FAILED',
    };
  }

  public async verifyBvnWithSelfie(input: {
    bvn: string;
    firstName?: string;
    lastName?: string;
    dob?: string;
    selfieBase64: string;
    threshold?: number;
  }): Promise<{ matched: boolean; confidence: number; referenceId: string; providerCode: DojahProviderCode }> {
    const { appId, secretKey } = this.getCredentials();
    const threshold = input.threshold ?? 90;
    if (!Number.isFinite(threshold) || threshold < 50 || threshold > 100) {
      throw new Error('Dojah selfie threshold must be between 50 and 100.');
    }
    const cleanedSelfie = input.selfieBase64.replace(/^data:image\/\w+;base64,/, '');
    let res: Response;
    try {
      res = await fetch(`${this.getBaseUrl()}/api/v1/kyc/bvn/verify`, {
        method: 'POST',
        headers: {
          AppId: appId,
          Authorization: secretKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ bvn: input.bvn, selfie_image: cleanedSelfie, threshold }),
        signal: AbortSignal.timeout(20_000),
      });
    } catch (err) {
      const isTimeout = err instanceof Error && (err.name === 'TimeoutError' || err.message.toLowerCase().includes('timeout'));
      throw new ProviderApiError(
        'dojah',
        isTimeout ? 504 : 502,
        isTimeout ? 'Dojah BVN selfie verification timed out.' : 'Dojah BVN selfie service could not be reached.',
        isTimeout ? 'TIMEOUT' : 'PROVIDER_API_ERROR',
      );
    }

    let json: {
      error?: string;
      entity?: {
        selfie_verification?: { match?: boolean; confidence_value?: number };
        reference_id?: string;
      };
    };
    try {
      json = (await res.json()) as typeof json;
    } catch {
      throw new ProviderApiError('dojah', 502, 'Dojah returned an invalid BVN selfie response.', 'MALFORMED_RESPONSE');
    }
    if (!res.ok || json.error) {
      const msg = 'Dojah BVN selfie verification failed.';
      throw new ProviderApiError('dojah', res.status || 502, msg, mapDojahErrorCode(res.status, json.error || msg, 'bvn'));
    }
    const verification = json.entity?.selfie_verification;
    const referenceId = json.entity?.reference_id;
    if (typeof verification?.match !== 'boolean' || typeof verification.confidence_value !== 'number' ||
        !Number.isFinite(verification.confidence_value) || verification.confidence_value < 0 ||
        verification.confidence_value > 100 || typeof referenceId !== 'string' || !referenceId.trim()) {
      throw new ProviderApiError('dojah', 502, 'Dojah BVN selfie response omitted an explicit verification result.', 'MALFORMED_RESPONSE');
    }
    const confidence = verification.confidence_value;
    const matched = verification.match && confidence >= threshold;
    return {
      matched,
      confidence,
      referenceId,
      providerCode: matched ? 'VERIFIED' : 'LIVENESS_FAILED',
    };
  }

  public async getVerificationStatus(_referenceId: string): Promise<{ status: string }> {
    throw new ProviderApiError(
      'dojah',
      501,
      'Dojah verification status lookup is unavailable until a documented status endpoint is confirmed.',
      'FEATURE_UNSUPPORTED',
    );
  }

  public verifyWebhookSignature(rawBody: Buffer | string, signatureHeader: string | undefined): boolean {
    const secret = process.env.DOJAH_WEBHOOK_SECRET?.trim();
    if (!secret || !signatureHeader) {
      return false;
    }
    const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
    return timingSafeHexEquals(expected, signatureHeader);
  }
}
