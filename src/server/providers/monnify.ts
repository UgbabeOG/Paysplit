import crypto from 'node:crypto';
import {
  type BankOption,
  type DedicatedAccountInput,
  type DedicatedAccountResult,
  type InitiateTransferInput,
  type PaymentProvider,
  ProviderApiError,
  ProviderCredentialsMissingError,
  type TransferRecipientInput,
  type TransferRecipientResult,
  type TransferStatusResult,
  type VerifiedIncomingPayment,
} from './types.ts';
import { timingSafeHexEquals } from '../utils/crypto.ts';

const NIGERIAN_FALLBACK_BANKS: BankOption[] = [
  { name: 'Access Bank', code: '044' },
  { name: 'First Bank of Nigeria', code: '011' },
  { name: 'Guaranty Trust Bank (GTBank)', code: '058' },
  { name: 'United Bank for Africa (UBA)', code: '033' },
  { name: 'Zenith Bank', code: '057' },
  { name: 'Kuda Microfinance Bank', code: '50211' },
  { name: 'OPay Digital Services', code: '999992' },
  { name: 'PalmPay', code: '999991' },
  { name: 'Moniepoint MFB', code: '50515' },
  { name: 'Stanbic IBTC Bank', code: '221' },
  { name: 'Sterling Bank', code: '232' },
  { name: 'Fidelity Bank', code: '070' },
];

interface MonnifyEnvelope<T> {
  requestSuccessful?: boolean;
  responseMessage?: string;
  responseCode?: string;
  responseBody?: T;
}

interface ReservedAccountData {
  accountNumber?: string;
  accountName?: string;
  bankName?: string;
  bankCode?: string;
  reservationReference?: string;
  accountReference?: string;
  status?: string;
}

export class MonnifyProvider implements PaymentProvider {
  public readonly providerName = 'monnify';

  private accessToken = '';
  private tokenExpiresAt = 0;

  private getBaseUrl(): string {
    return process.env.MONNIFY_BASE_URL?.trim().replace(/\/+$/, '') || 'https://sandbox.monnify.com';
  }

  private getCredentials(): { apiKey: string; secretKey: string; contractCode: string } {
    const apiKey = process.env.MONNIFY_API_KEY?.trim() ?? '';
    const secretKey = process.env.MONNIFY_SECRET_KEY?.trim() ?? '';
    const contractCode = process.env.MONNIFY_CONTRACT_CODE?.trim() ?? '';
    const missing = [
      ...(!apiKey ? ['MONNIFY_API_KEY'] : []),
      ...(!secretKey ? ['MONNIFY_SECRET_KEY'] : []),
      ...(!contractCode ? ['MONNIFY_CONTRACT_CODE'] : []),
    ];
    if (missing.length > 0) {
      throw new ProviderCredentialsMissingError('Monnify', missing);
    }
    return { apiKey, secretKey, contractCode };
  }

  public isConfigured(): boolean {
    return Boolean(
      process.env.MONNIFY_API_KEY?.trim() &&
        process.env.MONNIFY_SECRET_KEY?.trim() &&
        process.env.MONNIFY_CONTRACT_CODE?.trim(),
    );
  }

  public signatureRequired(): boolean {
    const base = this.getBaseUrl().toLowerCase();
    return (
      !base.includes('sandbox') && !base.includes('localhost') && !base.includes('127.0.0.1')
    );
  }

  private async token(): Promise<string> {
    if (this.accessToken && Date.now() < this.tokenExpiresAt) {
      return this.accessToken;
    }
    const { apiKey, secretKey } = this.getCredentials();
    const basic = Buffer.from(`${apiKey}:${secretKey}`).toString('base64');
    const res = await fetch(`${this.getBaseUrl()}/api/v1/auth/login`, {
      method: 'POST',
      headers: { Authorization: `Basic ${basic}`, 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(15_000),
    });
    const json = (await res.json().catch(() => ({}))) as MonnifyEnvelope<{
      accessToken?: string;
      expiresIn?: number;
    }>;
    if (!res.ok || !json.requestSuccessful || json.responseCode !== '0') {
      throw new ProviderApiError(
        'monnify',
        res.status || 502,
        json.responseMessage || 'Monnify authentication failed',
        json.responseCode || 'AUTH_FAILED',
      );
    }
    const accessToken = json.responseBody?.accessToken?.trim() ?? '';
    if (!accessToken) {
      throw new ProviderApiError('monnify', 502, 'Monnify login did not return an access token', 'AUTH_FAILED');
    }
    const ttlMs = ((json.responseBody?.expiresIn ?? 0) || 300) * 1000;
    this.accessToken = accessToken;
    this.tokenExpiresAt = Date.now() + Math.max(ttlMs - 60_000, 30_000);
    return accessToken;
  }

  private async request<T>(method: string, endpoint: string, body?: unknown): Promise<T> {
    this.getCredentials();
    const token = await this.token();
    const res = await fetch(`${this.getBaseUrl()}${endpoint}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15_000),
    });

    if (res.status === 401) {
      this.accessToken = '';
      this.tokenExpiresAt = 0;
    }

    const json = (await res.json().catch(() => ({}))) as MonnifyEnvelope<T>;
    if (!res.ok || !json.requestSuccessful || json.responseCode !== '0') {
      throw new ProviderApiError(
        'monnify',
        res.status || 502,
        json.responseMessage || `Monnify request failed with HTTP ${res.status}`,
        json.responseCode || 'API_ERROR',
      );
    }
    return json.responseBody as T;
  }

  public async listBanks(): Promise<BankOption[]> {
    if (!this.isConfigured()) {
      return NIGERIAN_FALLBACK_BANKS;
    }
    try {
      const data = await this.request<Array<{ name: string; code: string }>>('GET', '/api/v1/banks');
      const banks = (data ?? [])
        .filter((b) => b.name?.trim() && b.code?.trim())
        .map((b) => ({ name: b.name, code: b.code }));
      return banks.length > 0 ? banks : NIGERIAN_FALLBACK_BANKS;
    } catch {
      return NIGERIAN_FALLBACK_BANKS;
    }
  }

  public async resolveBankAccount(accountNumber: string, bankCode: string): Promise<{
    accountNumber: string;
    accountName: string;
    bankCode: string;
  }> {
    const qs = new URLSearchParams({ accountNumber, bankCode });
    const data = await this.request<{ accountNumber?: string; accountName?: string; bankCode?: string }>(
      'GET',
      `/api/v2/disbursements/account/validate?${qs.toString()}`,
    );
    if (!data?.accountName?.trim()) {
      throw new ProviderApiError('monnify', 502, 'Monnify name enquiry did not return an account name', 'MALFORMED_RESPONSE');
    }
    return {
      accountNumber: data.accountNumber?.trim() || accountNumber,
      accountName: data.accountName.trim(),
      bankCode: data.bankCode?.trim() || bankCode,
    };
  }

  private accountReferenceFor(email: string, customerCode?: string): string {
    const existing = customerCode?.trim();
    if (existing) return existing;
    const hex = crypto.createHash('sha256').update(email.trim().toLowerCase()).digest('hex');
    return `PS-${hex.slice(0, 24).toUpperCase()}`;
  }

  private reservedResult(data: ReservedAccountData, reference: string, fallbackName: string): DedicatedAccountResult {
    return {
      provider: 'monnify',
      customerCode: reference,
      providerAccountId: data.reservationReference ?? '',
      accountNumber: data.accountNumber ?? '',
      accountName: data.accountName?.trim() || fallbackName,
      bankName: data.bankName?.trim() || 'Partner Bank',
      bankSlug: data.bankCode?.trim() || 'reserved-account',
      currency: 'NGN',
    };
  }

  public async createDedicatedAccount(input: DedicatedAccountInput): Promise<DedicatedAccountResult> {
    const { contractCode } = this.getCredentials();
    const name = `${input.firstName ?? ''} ${input.lastName ?? ''}`.trim() || 'PaySplit User';
    const reference = this.accountReferenceFor(input.email, input.customerCode);

    // Idempotent recovery: reuse an existing active reservation for this reference.
    try {
      const existing = await this.request<ReservedAccountData>(
        'GET',
        `/api/v1/bank-transfer/reserved-accounts/${encodeURIComponent(reference)}`,
      );
      if (existing?.accountNumber?.trim() && (existing.status ?? '').trim().toUpperCase() === 'ACTIVE') {
        return this.reservedResult(existing, reference, name);
      }
    } catch {
      // No existing reservation (or lookup failed): create a new one below.
    }

    const data = await this.request<ReservedAccountData>('POST', '/api/v1/bank-transfer/reserved-accounts', {
      accountReference: reference,
      accountName: name,
      currencyCode: 'NGN',
      contractCode,
      customerEmail: input.email,
      customerName: name,
    });

    if (!data?.accountNumber?.trim()) {
      throw new ProviderApiError('monnify', 502, 'Monnify reserved account assignment is pending', 'DVA_PENDING');
    }
    return this.reservedResult(data, reference, name);
  }

  public async requeryDedicatedAccount(): Promise<void> {
    // Monnify has no account-number requery endpoint; reserved-account
    // credits are confirmed via webhook + API transaction verification.
  }

  public async verifyIncomingPayment(reference: string): Promise<VerifiedIncomingPayment> {
    const data = await this.request<{
      transactionReference?: string;
      paymentReference?: string;
      paymentStatus?: string;
      transactionStatus?: string;
      amountPaid?: number | string;
      currency?: string;
      paymentMethod?: string;
      paidOn?: string;
      product?: { type?: string };
      destinationAccountInformation?: { accountNumber?: string };
      paymentSourceInformation?: Array<{ accountName?: string; bankName?: string }>;
    }>('GET', `/api/v1/transactions/${encodeURIComponent(reference)}`);

    const amountNaira = Number(data?.amountPaid);
    const amountKobo = Number.isFinite(amountNaira) ? Math.round(amountNaira * 100) : NaN;
    const receiverAccountNumber = data?.destinationAccountInformation?.accountNumber?.trim() ?? '';
    const refMatches =
      data?.transactionReference?.trim().toLowerCase() === reference.toLowerCase() ||
      data?.paymentReference?.trim().toLowerCase() === reference.toLowerCase();
    const currencyOk = !data?.currency?.trim() || data.currency.trim().toUpperCase() === 'NGN';
    if (!data || !refMatches || !Number.isSafeInteger(amountKobo) || amountKobo <= 0 || !currencyOk || !receiverAccountNumber) {
      throw new ProviderApiError('monnify', 502, 'Monnify returned incomplete or invalid payment details.', 'MALFORMED_RESPONSE');
    }

    const rawStatus = (data.paymentStatus ?? data.transactionStatus ?? '').trim().toUpperCase();
    const status: VerifiedIncomingPayment['status'] = ['PAID', 'SUCCESS', 'SUCCESSFUL', 'COMPLETED'].includes(rawStatus)
      ? 'success'
      : ['FAILED', 'REVERSED', 'EXPIRED'].includes(rawStatus)
        ? 'failed'
        : 'pending';

    const isReservedProduct = (data.product?.type ?? '').trim().toUpperCase() === 'RESERVED_ACCOUNT';
    const channel = isReservedProduct || !data.paymentMethod?.trim() ? 'reserved_account' : data.paymentMethod.trim().toLowerCase();

    return {
      reference,
      amountKobo,
      currency: 'NGN',
      status,
      channel,
      senderName: data.paymentSourceInformation?.[0]?.accountName?.trim() || 'Employer / Payer',
      senderBank: data.paymentSourceInformation?.[0]?.bankName?.trim() || 'Bank Transfer',
      receiverAccountNumber,
      paidAt: data.paidOn,
    };
  }

  public async createTransferRecipient(input: TransferRecipientInput): Promise<TransferRecipientResult> {
    const resolved = await this.resolveBankAccount(input.accountNumber, input.bankCode);
    const banks = await this.listBanks().catch(() => [] as BankOption[]);
    const bankName = banks.find((b) => b.code === resolved.bankCode)?.name ?? '';
    return {
      recipientCode: `${resolved.bankCode}:${resolved.accountNumber}`,
      accountName: resolved.accountName,
      bankName,
    };
  }

  private decodeRecipientCode(code: string): { bankCode: string; accountNumber: string } {
    const [bankCode, accountNumber] = code.split(':');
    if (!bankCode?.trim() || !accountNumber?.trim()) {
      throw new ProviderApiError('monnify', 400, 'Invalid Monnify recipient code', 'INVALID_RECIPIENT_CODE');
    }
    return { bankCode: bankCode.trim(), accountNumber: accountNumber.trim() };
  }

  public async initiateTransfer(input: InitiateTransferInput): Promise<TransferStatusResult> {
    const { bankCode, accountNumber } = this.decodeRecipientCode(input.recipientCode);
    const resolved = await this.resolveBankAccount(accountNumber, bankCode);
    const data = await this.request<{ reference?: string; status?: string; sessionId?: string }>(
      'POST',
      '/api/v2/disbursements/single',
      {
        amount: input.amountKobo / 100,
        reference: input.reference,
        narration: input.reason || 'Salary allocation payout',
        destinationBankCode: bankCode,
        destinationAccountNumber: accountNumber,
        destinationAccountName: resolved.accountName,
        currency: 'NGN',
      },
    );
    const status = mapMonnifyTransferStatus(data?.status ?? '');
    return {
      reference: data?.reference?.trim() || input.reference,
      transferCode: data?.sessionId ?? data?.reference ?? '',
      status,
      failureReason: status === 'failed' ? `Monnify disbursement failed with status ${(data?.status ?? '').trim()}` : undefined,
    };
  }

  public async verifyTransfer(reference: string): Promise<TransferStatusResult> {
    const data = await this.request<{ reference?: string; status?: string; sessionId?: string }>(
      'GET',
      `/api/v2/disbursements/single/${encodeURIComponent(reference)}`,
    );
    const status = mapMonnifyTransferStatus(data?.status ?? '');
    return {
      reference: data?.reference?.trim() || reference,
      transferCode: data?.sessionId ?? data?.reference ?? '',
      status,
      failureReason: status === 'failed' ? `Monnify disbursement failed with status ${(data?.status ?? '').trim()}` : undefined,
    };
  }

  public verifyWebhookSignature(rawBody: Buffer | string, signatureHeader: string | undefined): boolean {
    const secret = process.env.MONNIFY_SECRET_KEY?.trim();
    if (!secret || !signatureHeader?.trim()) {
      return false;
    }
    const expected = crypto.createHmac('sha512', secret).update(rawBody).digest('hex');
    return timingSafeHexEquals(expected, signatureHeader.trim().toLowerCase());
  }
}

function mapMonnifyTransferStatus(
  status: string,
): 'pending' | 'successful' | 'failed' {
  switch (status.trim().toUpperCase()) {
    case 'SUCCESS':
    case 'COMPLETED':
    case 'SUCCESSFUL':
      return 'successful';
    case 'FAILED':
    case 'REVERSED':
    case 'EXPIRED':
    case 'OTP_EMAIL_DISPATCH_FAILED':
      return 'failed';
    default:
      // PENDING, IN_PROGRESS, PENDING_AUTHORIZATION (MFA/OTP), unknown:
      // never treat as final — callers keep reconciling.
      return 'pending';
  }
}
