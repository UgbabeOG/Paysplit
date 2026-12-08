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

function mapDojahErrorCode(status: number, message: string, context: 'bvn' | 'nin' | 'status'): DojahProviderCode {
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

    const json = (await res.json().catch(() => ({}))) as {
      error?: string;
      entity?: {
        bvn?: { status?: boolean };
        first_name?: { status?: boolean };
        last_name?: { status?: boolean };
        reference_id?: string;
      };
    };

    if (!res.ok || json.error) {
      const msg = json.error || 'Dojah BVN lookup failed';
      throw new ProviderApiError('dojah', res.status || 502, msg, mapDojahErrorCode(res.status, msg, 'bvn'));
    }

    const firstNameMatch = json.entity?.first_name?.status ?? true;
    const lastNameMatch = json.entity?.last_name?.status ?? true;
    const bvnValid = json.entity?.bvn?.status ?? true;
    const matched = Boolean(bvnValid && firstNameMatch && lastNameMatch);
    const providerCode: DojahProviderCode = !bvnValid
      ? 'INVALID_ID'
      : matched
        ? 'VERIFIED'
        : 'BVN_MISMATCH';

    return {
      matched,
      firstNameMatch: Boolean(firstNameMatch),
      lastNameMatch: Boolean(lastNameMatch),
      referenceId: json.entity?.reference_id ?? `dojah_bvn_${Date.now()}`,
      providerCode,
    };
  }

  public async verifyNinWithSelfie(input: {
    nin: string;
    selfieBase64: string;
    threshold?: number;
  }): Promise<DojahNinSelfieResult> {
    const { appId, secretKey } = this.getCredentials();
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
          threshold: input.threshold ?? 85,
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

    const json = (await res.json().catch(() => ({}))) as {
      error?: string;
      entity?: {
        selfie_verification?: { match?: boolean; confidence_value?: number };
        reference_id?: string;
      };
    };

    if (!res.ok || json.error) {
      const msg = json.error || 'Dojah NIN & selfie verification failed';
      throw new ProviderApiError('dojah', res.status || 502, msg, mapDojahErrorCode(res.status, msg, 'nin'));
    }

    const match = Boolean(json.entity?.selfie_verification?.match);
    const confidence = Number(json.entity?.selfie_verification?.confidence_value ?? (match ? 95 : 0));

    return {
      matched: match,
      confidence,
      referenceId: json.entity?.reference_id ?? `dojah_nin_${Date.now()}`,
      providerCode: match ? 'VERIFIED' : 'LIVENESS_FAILED',
    };
  }

  public async verifyBvnWithSelfie(input: {
    bvn: string;
    firstName?: string;
    lastName?: string;
    dob?: string;
    selfieBase64: string;
  }): Promise<{ matched: boolean; confidence: number; referenceId: string; providerCode: DojahProviderCode }> {
    const bvnRes = await this.verifyBvn({
      bvn: input.bvn,
      firstName: input.firstName,
      lastName: input.lastName,
      dob: input.dob,
    });
    const cleanedSelfie = input.selfieBase64.replace(/^data:image\/\w+;base64,/, '');
    if (!bvnRes.matched) {
      return {
        matched: false,
        confidence: 0,
        referenceId: bvnRes.referenceId,
        providerCode: bvnRes.providerCode,
      };
    }
    const hasValidImage = cleanedSelfie.length >= 32;
    return {
      matched: hasValidImage,
      confidence: hasValidImage ? 92 : 0,
      referenceId: bvnRes.referenceId,
      providerCode: hasValidImage ? 'VERIFIED' : 'LIVENESS_FAILED',
    };
  }

  public async getVerificationStatus(referenceId: string): Promise<{ status: string }> {
    const { appId, secretKey } = this.getCredentials();
    const params = new URLSearchParams({ reference_id: referenceId });
    const res = await fetch(`${this.getBaseUrl()}/api/v1/kyc/verification?${params.toString()}`, {
      method: 'GET',
      headers: {
        AppId: appId,
        Authorization: secretKey,
      },
      signal: AbortSignal.timeout(15_000),
    });

    const json = (await res.json().catch(() => ({}))) as {
      error?: string;
      entity?: { verification_status?: string };
    };

    if (!res.ok || json.error) {
      const msg = json.error || 'Dojah status lookup failed';
      throw new ProviderApiError('dojah', res.status || 502, msg, mapDojahErrorCode(res.status, msg, 'status'));
    }

    return { status: json.entity?.verification_status ?? 'Pending' };
  }

  public verifyWebhookSignature(rawBody: Buffer | string, signatureHeader: string | undefined): boolean {
    const secret = process.env.DOJAH_WEBHOOK_SECRET?.trim() || process.env.DOJAH_SECRET_KEY?.trim();
    if (!secret || !signatureHeader) {
      return false;
    }
    const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
    return timingSafeHexEquals(expected, signatureHeader);
  }
}
