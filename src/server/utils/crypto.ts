import crypto from 'node:crypto';

const EPHEMERAL_SESSION_SECRET = crypto.randomBytes(32).toString('hex');
const EPHEMERAL_KYC_KEY = crypto.randomBytes(32);

function isProductionEnv(): boolean {
  return process.env.NODE_ENV === 'production';
}

export function assertProductionSecrets(): void {
  if (!isProductionEnv()) return;
  const required = [
    'DATABASE_URL',
    'CLERK_SECRET_KEY',
    'MONNIFY_API_KEY',
    'MONNIFY_SECRET_KEY',
    'MONNIFY_CONTRACT_CODE',
    'RESEND_API_KEY',
    'ADMIN_PASSCODE',
  ];
  const missing = required.filter((name) => !process.env[name]?.trim());
  if (!process.env.NINJA_API_KEY?.trim() && !process.env.NINJA_API_SECRET_KEY?.trim()) {
    missing.push('NINJA_API_KEY or NINJA_API_SECRET_KEY');
  }
  if (missing.length > 0) {
    throw new Error(`FATAL: Missing production configuration: ${missing.join(', ')}.`);
  }
  const sessionSecret = process.env.SESSION_SECRET?.trim();
  if (!sessionSecret || sessionSecret.length < 32) {
    throw new Error('FATAL: SESSION_SECRET must be set (>= 32 chars) in production.');
  }
  const kycKey = process.env.KYC_ENCRYPTION_KEY?.trim();
  if (!kycKey || kycKey.length < 32) {
    throw new Error('FATAL: KYC_ENCRYPTION_KEY must be configured (>= 32 chars or 64-hex / base64 32 bytes) in production.');
  }
}

function getSessionSecret(): string {
  const configured = process.env.SESSION_SECRET?.trim();
  if (configured && configured.length >= 16) {
    return configured;
  }
  if (isProductionEnv()) {
    throw new Error('SESSION_SECRET is missing or too short in production.');
  }
  return EPHEMERAL_SESSION_SECRET;
}

function getKycEncryptionKey(): Buffer {
  const raw = process.env.KYC_ENCRYPTION_KEY?.trim();
  if (!raw) {
    if (isProductionEnv()) {
      throw new Error('KYC_ENCRYPTION_KEY is missing in production.');
    }
    return EPHEMERAL_KYC_KEY;
  }
  if (/^[0-9a-fA-F]{64}$/.test(raw)) {
    return Buffer.from(raw, 'hex');
  }
  try {
    const decoded = Buffer.from(raw, 'base64');
    if (decoded.length === 32) {
      return decoded;
    }
  } catch {
    // fall through to sha256 derivation
  }
  return crypto.createHash('sha256').update(raw).digest();
}

export function encryptKycValue(plaintext: string): string {
  if (!plaintext) return '';
  const key = getKycEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64')}.${tag.toString('base64')}.${encrypted.toString('base64')}`;
}

export function decryptKycValue(ciphertext: string): string {
  if (!ciphertext) return '';
  const [ivB64, tagB64, dataB64] = ciphertext.split('.');
  if (!ivB64 || !tagB64 || !dataB64) {
    throw new Error('Invalid encrypted KYC payload format');
  }
  const key = getKycEncryptionKey();
  const iv = Buffer.from(ivB64, 'base64');
  const tag = Buffer.from(tagB64, 'base64');
  const encrypted = Buffer.from(dataB64, 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
}

export function hashKycValue(plaintext: string): string {
  const fingerprintKey = crypto
    .createHmac('sha256', getKycEncryptionKey())
    .update('paysplit:kyc-fingerprint:v1')
    .digest();
  return crypto.createHmac('sha256', fingerprintKey).update(plaintext).digest('hex');
}

export function maskIdentityNumber(value: string): string {
  const clean = value.replace(/\s+/g, '');
  if (!clean) return '';
  if (clean.length <= 4) {
    return '*'.repeat(clean.length);
  }
  return `${'*'.repeat(clean.length - 4)}${clean.slice(-4)}`;
}

export function hashPassword(password: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const salt = crypto.randomBytes(16).toString('hex');
    crypto.scrypt(password, salt, 64, (err, derivedKey) => {
      if (err) return reject(err);
      resolve(`${salt}:${derivedKey.toString('hex')}`);
    });
  });
}

export function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const [salt, keyHex] = storedHash.split(':');
    if (!salt || !keyHex) return resolve(false);
    crypto.scrypt(password, salt, 64, (err, derivedKey) => {
      if (err) return reject(err);
      const expected = Buffer.from(keyHex, 'hex');
      if (expected.length !== derivedKey.length) return resolve(false);
      resolve(crypto.timingSafeEqual(expected, derivedKey));
    });
  });
}

export function generateVerificationCode(): string {
  return String(crypto.randomInt(100_000, 1_000_000));
}

export function generateResetToken(): string {
  return crypto.randomBytes(24).toString('hex');
}

export interface SessionTokenPayload {
  sub: string;
  email: string;
  role?: 'user' | 'admin';
  tokenVersion?: number;
  exp: number;
}

export function signLocalToken(payload: Omit<SessionTokenPayload, 'exp'>, ttlSeconds = 60 * 60 * 24): string {
  const fullPayload: SessionTokenPayload = {
    ...payload,
    role: payload.role ?? 'user',
    tokenVersion: payload.tokenVersion ?? 1,
    exp: Math.floor(Date.now() / 1000) + ttlSeconds,
  };
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(fullPayload)).toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(`${header}.${body}`)
    .digest('base64url');
  return `${header}.${body}.${sig}`;
}

export function verifyLocalToken(token: string): SessionTokenPayload | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [header, body, sig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(`${header}.${body}`)
    .digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return null;
  }
  try {
    const decoded = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as SessionTokenPayload;
    if (!decoded.sub || !decoded.exp || decoded.exp < Math.floor(Date.now() / 1000)) {
      return null;
    }
    return decoded;
  } catch {
    return null;
  }
}

export function timingSafeHexEquals(aHex: string, bHex: string): boolean {
  const a = Buffer.from(aHex.trim().toLowerCase(), 'utf8');
  const b = Buffer.from(bHex.trim().toLowerCase(), 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}
