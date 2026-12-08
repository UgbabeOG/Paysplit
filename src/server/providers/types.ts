export class ProviderCredentialsMissingError extends Error {
  public readonly provider: string;
  public readonly missingVars: string[];

  constructor(provider: string, missingVars: string[]) {
    super(`${provider} sandbox credentials are not configured (${missingVars.join(', ')}).`);
    this.name = 'ProviderCredentialsMissingError';
    this.provider = provider;
    this.missingVars = missingVars;
  }
}

export class ProviderApiError extends Error {
  public readonly provider: string;
  public readonly statusCode: number;

  constructor(provider: string, statusCode: number, message: string) {
    super(message);
    this.name = 'ProviderApiError';
    this.provider = provider;
    this.statusCode = statusCode;
  }
}

export interface DedicatedAccountInput {
  email: string;
  firstName: string;
  lastName: string;
  phone: string;
}

export interface DedicatedAccountResult {
  provider: string;
  customerCode: string;
  providerAccountId: string;
  accountNumber: string;
  accountName: string;
  bankName: string;
  bankSlug: string;
  currency: string;
}

export interface VerifiedIncomingPayment {
  reference: string;
  amountKobo: number;
  currency: string;
  status: 'success' | 'pending' | 'failed';
  channel?: string;
  senderName: string;
  senderBank: string;
  receiverAccountNumber: string;
  paidAt: string;
}

export interface TransferRecipientInput {
  name: string;
  accountNumber: string;
  bankCode: string;
}

export interface TransferRecipientResult {
  recipientCode: string;
  accountName: string;
  bankName: string;
}

export interface InitiateTransferInput {
  amountKobo: number;
  recipientCode: string;
  reference: string;
  reason: string;
}

export interface TransferStatusResult {
  reference: string;
  transferCode: string;
  status: 'pending' | 'processing' | 'successful' | 'failed' | 'reversed';
  failureReason?: string;
}

export interface BankOption {
  name: string;
  code: string;
}

export interface PaymentProvider {
  readonly providerName: string;
  isConfigured(): boolean;
  listBanks(): Promise<BankOption[]>;
  createDedicatedAccount(input: DedicatedAccountInput): Promise<DedicatedAccountResult>;
  requeryDedicatedAccount(accountNumber: string, bankSlug: string): Promise<void>;
  verifyIncomingPayment(reference: string): Promise<VerifiedIncomingPayment>;
  createTransferRecipient(input: TransferRecipientInput): Promise<TransferRecipientResult>;
  initiateTransfer(input: InitiateTransferInput): Promise<TransferStatusResult>;
  verifyTransfer(reference: string): Promise<TransferStatusResult>;
  verifyWebhookSignature(rawBody: Buffer | string, signatureHeader: string | undefined): boolean;
}
