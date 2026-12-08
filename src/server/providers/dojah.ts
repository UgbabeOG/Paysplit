import crypto from 'node:crypto';
import { ProviderApiError, ProviderCredentialsMissingError } from './types.ts';
import { timingSafeHexEquals } from '../utils/crypto.ts';

export interface DojahBvnResult {
  matched: boolean;
  firstNameMatch: boolean;
  lastNameMatch: boolean;
  referenceId: string;
}

export interface DojahNinSelfieResult {
  matched: boolean;
  confidence: number;
  referenceId: string;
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

    const res = await fetch(`${this.getBaseUrl()}/api/v1/kyc/bvn?${params.toString()}`, {
      method: 'GET',
      headers: {
        AppId: appId,
        Authorization: secretKey,
      },
      signal: AbortSignal.timeout(15_000),
    });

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
      throw new ProviderApiError('dojah', res.status || 502, json.error || 'Dojah BVN lookup failed');
    }

    const firstNameMatch = json.entity?.first_name?.status ?? true;
    const lastNameMatch = json.entity?.last_name?.status ?? true;
    const bvnValid = json.entity?.bvn?.status ?? true;

    return {
      matched: Boolean(bvnValid && firstNameMatch && lastNameMatch),
      firstNameMatch: Boolean(firstNameMatch),
      lastNameMatch: Boolean(lastNameMatch),
      referenceId: json.entity?.reference_id ?? `dojah_bvn_${Date.now()}`,
    };
  }

  public async verifyNinWithSelfie(input: {
    nin: string;
    selfieBase64: string;
    threshold?: number;
  }): Promise<DojahNinSelfieResult> {
    const { appId, secretKey } = this.getCredentials();
    const cleanedSelfie = input.selfieBase64.replace(/^data:image\/\w+;base64,/, '');

    const res = await fetch(`${this.getBaseUrl()}/api/v1/kyc/nin/verify`, {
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

    const json = (await res.json().catch(() => ({}))) as {
      error?: string;
      entity?: {
        selfie_verification?: { match?: boolean; confidence_value?: number };
        reference_id?: string;
      };
    };

    if (!res.ok || json.error) {
      throw new ProviderApiError(
        'dojah',
        res.status || 502,
        json.error || 'Dojah NIN & selfie verification failed',
      );
    }

    const match = Boolean(json.entity?.selfie_verification?.match);
    const confidence = Number(json.entity?.selfie_verification?.confidence_value ?? (match ? 95 : 0));

    return {
      matched: match,
      confidence,
      referenceId: json.entity?.reference_id ?? `dojah_nin_${Date.now()}`,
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
      throw new ProviderApiError('dojah', res.status || 502, json.error || 'Dojah status lookup failed');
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
