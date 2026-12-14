import { NinjaKycProvider } from './ninja.ts';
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
  nin?: string;
  customerRef?: string;
  dob?: string;
  selfieBase64?: string;
  ngIdType?: 'nin';
  documentType?: 'passport' | 'national_id' | 'drivers_license';
  documentNumber?: string;
  country?: string;
}

export interface VerificationStartResult {
  provider: string;
  region: KycRegion;
  status: CanonicalKycStatus;
  livenessStatus: 'not_started' | 'submitted' | 'passed' | 'failed';
  livenessConfidence: number | null;
  providerReference: string;
  providerCode: string;
  rejectionReason: string;
  deferredToReview: boolean;
  verificationUrl?: string;
}

export interface VerificationStatusResult {
  status: CanonicalKycStatus;
  providerStatus: string;
  providerCode?: string;
  rejectionReason?: string;
  livenessStatus?: 'not_started' | 'submitted' | 'passed' | 'failed';
  livenessConfidence?: number | null;
}

export interface VerificationProvider {
  readonly providerName: string;
  readonly region: KycRegion;
  isConfigured(): boolean;
  startKyc(input: StartKycInput): Promise<VerificationStartResult>;
  getStatus(reference: string, customerRef?: string): Promise<VerificationStatusResult>;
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

export class NinjaVerificationAdapter implements VerificationProvider {
  public readonly providerName = 'ninja';
  public readonly region: KycRegion = 'NG';

  constructor(private readonly ninja: NinjaKycProvider) {}

  public isConfigured(): boolean {
    return this.ninja.isConfigured();
  }

  public async startKyc(input: StartKycInput): Promise<VerificationStartResult> {
    const result = await this.ninja.verifyNIN({
      nin: input.nin || '',
      firstName: input.firstName,
      lastName: input.lastName,
    });
    let status: CanonicalKycStatus = 'rejected';
    let providerCode = 'NIN_NOT_FOUND';
    let rejectionReason = 'Ninja could not find this NIN.';
    if (result.found) {
      if (result.verified) {
        status = 'verified';
        providerCode = 'VERIFIED';
        rejectionReason = '';
      } else if (result.recommendation === 'review') {
        status = 'requires_review';
        providerCode = 'REVIEW';
        rejectionReason = 'Ninja requires additional identity review.';
      } else {
        providerCode = 'NIN_MISMATCH';
        rejectionReason = 'The NIN did not match the name on the PaySplit profile.';
      }
    } else if (result.status === 'suspended') {
      providerCode = 'NIN_SUSPENDED';
      rejectionReason = 'Ninja reported this NIN as suspended.';
    }
    return {
      provider: 'ninja',
      region: 'NG',
      status,
      livenessStatus: 'not_started',
      livenessConfidence: null,
      providerReference: '',
      providerCode,
      rejectionReason,
      deferredToReview: status === 'requires_review',
    };
  }

  public async getStatus(reference: string, customerRef = ''): Promise<VerificationStatusResult> {
    const result = await this.ninja.getVerification(reference);
    if (!customerRef || result.customer_ref !== customerRef) {
      throw new ProviderApiError('ninja', 502, 'Ninja verification reference did not match this account.');
    }
    let status: CanonicalKycStatus = 'in_progress';
    let providerCode = 'PENDING';
    let rejectionReason = '';
    let livenessStatus: 'submitted' | 'passed' | 'failed' = 'submitted';
    if (result.status === 'completed') {
      switch (result.outcome) {
        case 'verified':
          status = 'verified';
          providerCode = 'VERIFIED';
          livenessStatus = 'passed';
          break;
        case 'review':
          status = 'requires_review';
          providerCode = 'REVIEW';
          rejectionReason = 'Ninja requires additional compliance review.';
          break;
        case 'mismatch':
          status = 'rejected';
          providerCode = 'NIN_MISMATCH';
          rejectionReason = 'Identity details did not match the submitted NIN.';
          break;
        case 'not_found':
          status = 'rejected';
          providerCode = 'INVALID_ID';
          rejectionReason = 'Ninja could not find this identity.';
          break;
        case 'underage':
          status = 'rejected';
          providerCode = 'UNDERAGE';
          rejectionReason = 'The identity does not meet the minimum age requirement.';
          break;
        case 'face_mismatch':
          status = 'rejected';
          providerCode = 'FACE_MISMATCH';
          rejectionReason = 'Facial verification did not match.';
          livenessStatus = 'failed';
          break;
        case 'liveness_failed':
          status = 'rejected';
          providerCode = 'LIVENESS_FAILED';
          rejectionReason = 'Liveness verification did not pass.';
          livenessStatus = 'failed';
          break;
        default:
          status = 'requires_review';
          providerCode = 'MALFORMED_RESPONSE';
          rejectionReason = 'Ninja completed verification without a supported outcome.';
      }
    } else if (['failed', 'cancelled', 'expired'].includes(result.status)) {
      status = 'rejected';
      providerCode = 'VERIFICATION_INCOMPLETE';
      rejectionReason = 'Ninja verification was not completed.';
    }
    return {
      status,
      providerStatus: result.status,
      providerCode,
      rejectionReason,
      livenessStatus,
      livenessConfidence: result.liveness_score ?? null,
    };
  }

  public verifyWebhookSignature(): boolean {
    return false;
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

  constructor(ninjaProvider: NinjaKycProvider, intlProvider?: VerificationProvider) {
    this.providers = {
      NG: new NinjaVerificationAdapter(ninjaProvider),
      INTL: intlProvider ?? new IntlVerificationAdapter(),
    };
  }

  public resolve(region: KycRegion): VerificationProvider {
    return this.providers[region] ?? this.providers.NG;
  }
}
