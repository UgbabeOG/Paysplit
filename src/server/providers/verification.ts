import { DojahKycProvider } from './dojah.ts';
import { ProviderApiError } from './types.ts';

export type KycRegion = 'NG' | 'INTL';

export type CanonicalKycStatus =
  | 'unverified'
  | 'in_progress'
  | 'pending'
  | 'requires_review'
  | 'verified'
  | 'rejected'
  | 'reverification_required';

export interface StartKycInput {
  region: KycRegion;
  firstName: string;
  lastName: string;
  dob: string;
  selfieBase64: string;
  ngIdType?: 'bvn' | 'nin' | 'both';
  bvn?: string;
  nin?: string;
  documentType?: 'passport' | 'national_id' | 'drivers_license';
  documentNumber?: string;
  country?: string;
}

export interface VerificationStartResult {
  provider: string;
  region: KycRegion;
  status: CanonicalKycStatus;
  livenessStatus: 'submitted' | 'passed' | 'failed';
  livenessConfidence: number | null;
  providerReference: string;
  providerCode: string;
  rejectionReason: string;
  deferredToReview: boolean;
}

export interface VerificationStatusResult {
  status: CanonicalKycStatus;
  providerStatus: string;
}

export interface VerificationProvider {
  readonly providerName: string;
  readonly region: KycRegion;
  isConfigured(): boolean;
  startKyc(input: StartKycInput): Promise<VerificationStartResult>;
  getStatus(reference: string): Promise<VerificationStatusResult>;
  verifyWebhookSignature(rawBody: Buffer | string, signatureHeader: string | undefined): boolean;
  parseWebhookStatus(rawStatus: string): CanonicalKycStatus;
}

export function mapProviderStatusToCanonical(rawStatus: string): CanonicalKycStatus {
  const lower = (rawStatus || '').toLowerCase();
  if (lower === 'completed' || lower === 'verified' || lower === 'approved') return 'verified';
  if (lower === 'failed' || lower === 'rejected') return 'rejected';
  if (lower === 'review' || lower === 'requires_review' || lower === 'action_required') {
    return 'requires_review';
  }
  if (lower === 'reverification_required' || lower === 'expired') return 'reverification_required';
  if (lower === 'in_progress') return 'in_progress';
  return 'pending';
}

export class DojahVerificationAdapter implements VerificationProvider {
  public readonly providerName = 'dojah';
  public readonly region: KycRegion = 'NG';

  constructor(private readonly dojah: DojahKycProvider) {}

  public isConfigured(): boolean {
    return this.dojah.isConfigured();
  }

  public async startKyc(input: StartKycInput): Promise<VerificationStartResult> {
    if (!this.dojah.isConfigured()) {
      return {
        provider: 'dojah',
        region: 'NG',
        status: 'pending',
        livenessStatus: 'submitted',
        livenessConfidence: null,
        providerReference: '',
        providerCode: '',
        rejectionReason: '',
        deferredToReview: true,
      };
    }

    const ngIdType = input.ngIdType ?? (input.bvn && input.nin ? 'both' : input.bvn ? 'bvn' : 'nin');
    const bvn = (input.bvn || '').trim();
    const nin = (input.nin || '').trim();

    if (ngIdType === 'both') {
      const bvnCheck = await this.dojah.verifyBvn({
        bvn,
        firstName: input.firstName,
        lastName: input.lastName,
        dob: input.dob,
      });
      const ninSelfieCheck = await this.dojah.verifyNinWithSelfie({
        nin,
        selfieBase64: input.selfieBase64,
        threshold: 85,
      });
      const verified = bvnCheck.matched && ninSelfieCheck.matched;
      const status: CanonicalKycStatus = verified
        ? 'verified'
        : bvnCheck.matched || ninSelfieCheck.confidence >= 65
          ? 'requires_review'
          : 'rejected';
      return {
        provider: 'dojah',
        region: 'NG',
        status,
        livenessStatus: ninSelfieCheck.matched ? 'passed' : 'failed',
        livenessConfidence: ninSelfieCheck.confidence,
        providerReference: ninSelfieCheck.referenceId || bvnCheck.referenceId,
        providerCode: verified ? 'VERIFIED' : !bvnCheck.matched ? bvnCheck.providerCode : ninSelfieCheck.providerCode,
        rejectionReason: verified
          ? ''
          : !bvnCheck.matched
            ? 'BVN name/date-of-birth record did not match user profile.'
            : 'Selfie liveness match confidence fell below verification threshold.',
        deferredToReview: false,
      };
    }

    if (ngIdType === 'nin') {
      const ninSelfieCheck = await this.dojah.verifyNinWithSelfie({
        nin,
        selfieBase64: input.selfieBase64,
        threshold: 85,
      });
      const status: CanonicalKycStatus = ninSelfieCheck.matched
        ? 'verified'
        : ninSelfieCheck.confidence >= 65
          ? 'requires_review'
          : 'rejected';
      return {
        provider: 'dojah',
        region: 'NG',
        status,
        livenessStatus: ninSelfieCheck.matched ? 'passed' : 'failed',
        livenessConfidence: ninSelfieCheck.confidence,
        providerReference: ninSelfieCheck.referenceId,
        providerCode: ninSelfieCheck.providerCode,
        rejectionReason: ninSelfieCheck.matched
          ? ''
          : 'NIN selfie liveness check fell below verification threshold.',
        deferredToReview: false,
      };
    }

    const bvnSelfieCheck = await this.dojah.verifyBvnWithSelfie({
      bvn,
      firstName: input.firstName,
      lastName: input.lastName,
      dob: input.dob,
      selfieBase64: input.selfieBase64,
    });
    const status: CanonicalKycStatus = bvnSelfieCheck.matched
      ? 'verified'
      : bvnSelfieCheck.providerCode === 'BVN_MISMATCH'
        ? 'requires_review'
        : 'rejected';
    return {
      provider: 'dojah',
      region: 'NG',
      status,
      livenessStatus: bvnSelfieCheck.matched ? 'passed' : 'failed',
      livenessConfidence: bvnSelfieCheck.confidence,
      providerReference: bvnSelfieCheck.referenceId,
      providerCode: bvnSelfieCheck.providerCode,
      rejectionReason: bvnSelfieCheck.matched
        ? ''
        : bvnSelfieCheck.providerCode === 'BVN_MISMATCH'
          ? 'BVN name/date-of-birth record did not match user profile.'
          : 'BVN identity or liveness verification failed.',
      deferredToReview: false,
    };
  }

  public async getStatus(reference: string): Promise<VerificationStatusResult> {
    const statusResult = await this.dojah.getVerificationStatus(reference);
    return {
      status: mapProviderStatusToCanonical(statusResult.status),
      providerStatus: statusResult.status,
    };
  }

  public verifyWebhookSignature(rawBody: Buffer | string, signatureHeader: string | undefined): boolean {
    return this.dojah.verifyWebhookSignature(rawBody, signatureHeader);
  }

  public parseWebhookStatus(rawStatus: string): CanonicalKycStatus {
    return mapProviderStatusToCanonical(rawStatus);
  }
}

export class IntlVerificationAdapter implements VerificationProvider {
  public readonly providerName = 'manual_intl_review';
  public readonly region: KycRegion = 'INTL';

  public isConfigured(): boolean {
    return true;
  }

  public async startKyc(input: StartKycInput): Promise<VerificationStartResult> {
    if (!input.documentNumber || input.documentNumber.trim().length < 4) {
      throw new ProviderApiError(
        this.providerName,
        400,
        'International KYC requires a valid government-issued ID or passport number.',
        'INVALID_DOCUMENT',
      );
    }
    return {
      provider: this.providerName,
      region: 'INTL',
      status: 'pending',
      livenessStatus: 'submitted',
      livenessConfidence: null,
      providerReference: `intl_${Date.now()}`,
      providerCode: 'PENDING_COMPLIANCE_REVIEW',
      rejectionReason: '',
      deferredToReview: true,
    };
  }

  public async getStatus(): Promise<VerificationStatusResult> {
    return { status: 'pending', providerStatus: 'pending' };
  }

  public verifyWebhookSignature(): boolean {
    return false;
  }

  public parseWebhookStatus(rawStatus: string): CanonicalKycStatus {
    return mapProviderStatusToCanonical(rawStatus);
  }
}

export class VerificationRegionRouter {
  private readonly providers: Record<KycRegion, VerificationProvider>;

  constructor(dojahProvider: DojahKycProvider, intlProvider?: VerificationProvider) {
    this.providers = {
      NG: new DojahVerificationAdapter(dojahProvider),
      INTL: intlProvider ?? new IntlVerificationAdapter(),
    };
  }

  public resolve(region: KycRegion): VerificationProvider {
    return this.providers[region] ?? this.providers.NG;
  }
}
