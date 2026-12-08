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

export class PaystackProvider implements PaymentProvider {
  public readonly providerName = 'paystack';
  private readonly baseUrl = 'https://api.paystack.co';

  private getSecretKey(): string {
    const key = process.env.PAYSTACK_SECRET_KEY?.trim();
    if (!key) {
      throw new ProviderCredentialsMissingError('Paystack', ['PAYSTACK_SECRET_KEY']);
    }
    if (!key.startsWith('sk_test_')) {
      throw new ProviderApiError('paystack', 403, 'This build only permits Paystack test-mode credentials.', 'TEST_MODE_ONLY');
    }
    return key;
  }

  public isConfigured(): boolean {
    return Boolean(process.env.PAYSTACK_SECRET_KEY?.trim().startsWith('sk_test_'));
  }

  private async request<T>(method: string, endpoint: string, body?: unknown): Promise<T> {
    const key = this.getSecretKey();
    const res = await fetch(`${this.baseUrl}${endpoint}`, {
      method,
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15_000),
    });

    const json = (await res.json().catch(() => ({}))) as {
      status?: boolean;
      message?: string;
      data?: T;
    };

    if (!res.ok || !json.status) {
      throw new ProviderApiError(
        'paystack',
        res.status || 502,
        json.message || `Paystack request failed with HTTP ${res.status}`,
      );
    }

    return json.data as T;
  }

  public async listBanks(): Promise<BankOption[]> {
    if (!this.isConfigured()) {
      return NIGERIAN_FALLBACK_BANKS;
    }
    try {
      const data = await this.request<Array<{ name: string; code: string; active?: boolean }>>(
        'GET',
        '/bank?country=nigeria&perPage=100',
      );
      return data
        .filter((b) => b.active !== false)
        .map((b) => ({ name: b.name, code: b.code }));
    } catch {
      return NIGERIAN_FALLBACK_BANKS;
    }
  }

  public async resolveBankAccount(accountNumber: string, bankCode: string): Promise<{
    accountNumber: string;
    accountName: string;
    bankCode: string;
  }> {
    const qs = new URLSearchParams({
      account_number: accountNumber,
      bank_code: bankCode,
    });
    const data = await this.request<{ account_number: string; account_name: string }>(
      'GET',
      `/bank/resolve?${qs.toString()}`,
    );
    return {
      accountNumber: data.account_number,
      accountName: data.account_name,
      bankCode,
    };
  }

  public async createDedicatedAccount(input: DedicatedAccountInput): Promise<DedicatedAccountResult> {
    // Paystack test mode requires preferred_bank: "test-bank" for dedicated NUBAN generation
    const preferredBank = this.getSecretKey().startsWith('sk_test_')
      ? 'test-bank'
      : 'wema-bank';

    // Single-step assignment creates customer + assigns DVA
    const assigned = await this.request<{
      id?: number;
      account_number?: string;
      account_name?: string;
      bank?: { name?: string; slug?: string };
      customer?: { customer_code?: string };
    }>('POST', '/dedicated_account/assign', {
      email: input.email,
      first_name: input.firstName || 'PaySplit',
      last_name: input.lastName || 'User',
      phone: input.phone || '+2348000000000',
      preferred_bank: preferredBank,
      country: 'NG',
    });

    // Some Paystack accounts return assignment asynchronously; if account_number is present immediately use it,
    // otherwise create customer + dedicated_account explicitly.
    if (assigned?.account_number) {
      return {
        provider: 'paystack',
        customerCode: assigned.customer?.customer_code ?? '',
        providerAccountId: String(assigned.id ?? ''),
        accountNumber: assigned.account_number,
        accountName: assigned.account_name ?? `${input.firstName} ${input.lastName}`.trim(),
        bankName: assigned.bank?.name ?? 'Test Bank',
        bankSlug: assigned.bank?.slug ?? preferredBank,
        currency: 'NGN',
      };
    }

    const customer = await this.request<{ customer_code: string }>('POST', '/customer', {
      email: input.email,
      first_name: input.firstName || 'PaySplit',
      last_name: input.lastName || 'User',
      phone: input.phone || '+2348000000000',
    });

    const dva = await this.request<{
      id: number;
      account_number: string;
      account_name: string;
      bank: { name: string; slug: string };
      currency: string;
    }>('POST', '/dedicated_account', {
      customer: customer.customer_code,
      preferred_bank: preferredBank,
    });

    return {
      provider: 'paystack',
      customerCode: customer.customer_code,
      providerAccountId: String(dva.id),
      accountNumber: dva.account_number,
      accountName: dva.account_name,
      bankName: dva.bank?.name ?? 'Test Bank',
      bankSlug: dva.bank?.slug ?? preferredBank,
      currency: dva.currency ?? 'NGN',
    };
  }

  public async requeryDedicatedAccount(accountNumber: string, bankSlug: string): Promise<void> {
    const qs = new URLSearchParams({
      account_number: accountNumber,
      provider_slug: bankSlug || 'test-bank',
    });
    await this.request('GET', `/dedicated_account/requery?${qs.toString()}`);
  }

  public async verifyIncomingPayment(reference: string): Promise<VerifiedIncomingPayment> {
    const data = await this.request<{
      reference: string;
      amount: number;
      currency: string;
      status: string;
      channel?: string;
      paid_at?: string;
      authorization?: {
        channel?: string;
        sender_name?: string;
        sender_bank?: string;
        receiver_bank_account_number?: string;
      };
    }>('GET', `/transaction/verify/${encodeURIComponent(reference)}`);
    if (
      !data ||
      data.reference !== reference ||
      !Number.isSafeInteger(data.amount) ||
      data.amount <= 0 ||
      data.currency !== 'NGN'
    ) {
      throw new ProviderApiError('paystack', 502, 'Paystack returned incomplete or invalid payment details.', 'MALFORMED_RESPONSE');
    }

    const normalizedStatus =
      data.status === 'success' ? 'success' : data.status === 'failed' ? 'failed' : 'pending';

    return {
      reference: data.reference,
      amountKobo: data.amount,
      currency: data.currency,
      status: normalizedStatus,
      channel: data.channel ?? data.authorization?.channel,
      senderName: data.authorization?.sender_name ?? '',
      senderBank: data.authorization?.sender_bank ?? '',
      receiverAccountNumber: data.authorization?.receiver_bank_account_number ?? '',
      paidAt: data.paid_at,
    };
  }

  public async createTransferRecipient(input: TransferRecipientInput): Promise<TransferRecipientResult> {
    const data = await this.request<{
      recipient_code: string;
      details?: { account_name?: string; bank_name?: string };
    }>('POST', '/transferrecipient', {
      type: 'nuban',
      name: input.name,
      account_number: input.accountNumber,
      bank_code: input.bankCode,
      currency: 'NGN',
    });

    return {
      recipientCode: data.recipient_code,
      accountName: data.details?.account_name ?? input.name,
      bankName: data.details?.bank_name ?? '',
    };
  }

  public async initiateTransfer(input: InitiateTransferInput): Promise<TransferStatusResult> {
    const data = await this.request<{
      reference: string;
      transfer_code: string;
      status: string;
    }>('POST', '/transfer', {
      source: 'balance',
      amount: input.amountKobo,
      recipient: input.recipientCode,
      reference: input.reference,
      reason: input.reason,
    });

    return {
      reference: data.reference,
      transferCode: data.transfer_code ?? '',
      status: mapPaystackTransferStatus(data.status),
    };
  }

  public async verifyTransfer(reference: string): Promise<TransferStatusResult> {
    const data = await this.request<{
      reference: string;
      transfer_code: string;
      status: string;
      reason?: string;
    }>('GET', `/transfer/verify/${encodeURIComponent(reference)}`);

    return {
      reference: data.reference,
      transferCode: data.transfer_code ?? '',
      status: mapPaystackTransferStatus(data.status),
      failureReason: data.status === 'failed' ? data.reason || 'Transfer failed at provider' : undefined,
    };
  }

  public verifyWebhookSignature(rawBody: Buffer | string, signatureHeader: string | undefined): boolean {
    const secret =
      process.env.PAYSTACK_WEBHOOK_SECRET?.trim() || process.env.PAYSTACK_SECRET_KEY?.trim();
    if (!secret || !signatureHeader) {
      return false;
    }
    const expected = crypto
      .createHmac('sha512', secret)
      .update(rawBody)
      .digest('hex');

    // Support both raw hex signature (x-paystack-signature) and v1= format if provided
    const cleaned = signatureHeader.includes('v1=')
      ? signatureHeader
          .split(',')
          .find((part) => part.trim().startsWith('v1='))
          ?.split('=')[1] ?? ''
      : signatureHeader;

    return timingSafeHexEquals(expected, cleaned);
  }
}

function mapPaystackTransferStatus(
  status: string,
): 'pending' | 'processing' | 'unknown' | 'successful' | 'failed' | 'reversed' {
  switch (status) {
    case 'success':
      return 'successful';
    case 'failed':
      return 'failed';
    case 'reversed':
      return 'reversed';
    case 'otp':
    case 'pending':
      return 'pending';
    default:
      return 'unknown';
  }
}
