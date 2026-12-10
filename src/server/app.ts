import crypto from 'node:crypto';
import express, { type Express, type NextFunction, type Response } from 'express';
import { z } from 'zod';
import { type Database } from './db/client.ts';
import {
  createAuthMiddleware,
  isClerkConfigured,
  type AuthenticatedRequest,
} from './middleware/auth.ts';
import { createRateLimiter, getClientIp } from './middleware/rateLimit.ts';
import {
  calculateAllocations,
  formatNgnFromKobo,
} from './domain/allocationEngine.ts';
import {
  ensureUserFinancialAccounts,
  reconcileUserBalances,
} from './domain/ledgerService.ts';
import {
  DomainConflictError,
  DomainValidationError,
  KycNotVerifiedError,
  SalarySplitService,
} from './domain/salarySplitService.ts';
import {
  type PaymentProvider,
  ProviderApiError,
  ProviderCredentialsMissingError,
} from './providers/types.ts';
import { DojahKycProvider } from './providers/dojah.ts';
import {
  VerificationRegionRouter,
  type KycRegion,
} from './providers/verification.ts';
import { NotificationService } from './providers/resend.ts';
import {
  encryptKycValue,
  generateResetToken,
  generateVerificationCode,
  hashKycValue,
  hashPassword,
  maskIdentityNumber,
  signLocalToken,
  timingSafeHexEquals,
  verifyLocalToken,
  verifyPassword,
} from './utils/crypto.ts';
import {
  generateReceiptPdfBuffer,
  generateStatementPdfBuffer,
} from './utils/pdfGenerator.ts';
import { logger } from './utils/logger.ts';

export interface AppDependencies {
  db: Database;
  paymentProvider: PaymentProvider;
  kycProvider: DojahKycProvider;
  verificationRouter?: VerificationRegionRouter;
  notifications: NotificationService;
  splitService?: SalarySplitService;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isValidUuid(value: string): boolean {
  return UUID_REGEX.test(value);
}

const WALLET_ACCENT_COLORS = ['green', 'coral', 'purple', 'blue'] as const;

function isValidPhoneFormat(phone: string, country: string): boolean {
  const cleaned = phone.replace(/[\s()-]/g, '');
  if (!cleaned) return true;
  if (!/^\+?\d{7,16}$/.test(cleaned)) return false;
  if (country === 'NG' && cleaned.startsWith('+234')) {
    return /^\+234\d{10}$/.test(cleaned) || /^\+2340\d{10}$/.test(cleaned);
  }
  return true;
}

const WALLET_CATEGORIES = [
  'Savings',
  'Emergency',
  'Rent',
  'Bills',
  'Education',
  'Travel',
  'Investment',
  'Other',
] as const;

const BENEFICIARY_CATEGORIES = [
  'Family',
  'Personal',
  'Rent',
  'Utilities',
  'Education',
  'Bills',
  'Other',
] as const;

const KYC_STATUS_VALUES = [
  'unverified',
  'in_progress',
  'pending',
  'requires_review',
  'verified',
  'rejected',
  'reverification_required',
] as const;

export function createPaySplitApp(deps: AppDependencies): Express {
  const { db, paymentProvider, kycProvider, notifications } = deps;
  const verificationRouter = deps.verificationRouter ?? new VerificationRegionRouter(kycProvider);
  const splitService = deps.splitService ?? new SalarySplitService(db, paymentProvider, notifications);
  const requireAuth = createAuthMiddleware(db);

  const app = express();
  app.set('trust proxy', 1);

  async function assertUserKycVerified(
    uid: string,
    actionName: string,
    resourceType: string,
    resourceId = '',
    ipAddress = '',
  ): Promise<void> {
    const kycRes = await db.query<{ status: string }>(
      `SELECT status FROM kyc_records WHERE user_id = $1`,
      [uid],
    );
    const kycStatus = kycRes.rows[0]?.status ?? 'unverified';
    if (kycStatus !== 'verified') {
      await db.query(
        `INSERT INTO audit_logs (user_id, actor_type, ip_address, action, resource_type, resource_id, metadata)
         VALUES ($1, 'user', $2, $3, $4, $5, $6::jsonb)`,
        [uid, ipAddress, `${actionName}_blocked_kyc`, resourceType, resourceId, JSON.stringify({ kycStatus })],
      );
      throw new KycNotVerifiedError(
        kycStatus,
        `Action blocked: KYC verification must be approved before ${actionName.replaceAll('_', ' ')} (current status: ${kycStatus}).`,
      );
    }
  }

  async function enqueueHeldSalaryCycles(userId: string): Promise<void> {
    await db.query(
      `INSERT INTO processing_jobs (job_type, idempotency_key, payload, status, next_run_at)
       SELECT 'split_salary_cycle',
              'split_cycle:' || sc.id,
              jsonb_build_object('salaryCycleId', sc.id, 'userId', sc.user_id),
              'pending',
              NOW()
       FROM salary_cycles sc
       JOIN salary_profiles sp ON sp.user_id = sc.user_id
       WHERE sc.user_id = $1
         AND sc.status IN ('received', 'processing')
         AND sp.auto_split_enabled = TRUE
       ON CONFLICT (idempotency_key) DO UPDATE
       SET status = 'pending', attempts = 0, next_run_at = NOW(),
           locked_at = NULL, locked_by = '', last_error = '', updated_at = NOW()
       WHERE processing_jobs.status NOT IN ('completed', 'running')`,
      [userId],
    );
  }

  // Scoped CORS middleware (strict origin host equality, no wildcard on authenticated routes)
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    const allowedOrigins = new Set(
      [
        process.env.CORS_ORIGIN?.trim(),
        process.env.APP_URL?.trim(),
        'http://localhost:3000',
        'http://127.0.0.1:3000',
      ].filter(Boolean) as string[],
    );
    const hostHeader = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
    let matchesHost = false;
    if (origin && hostHeader) {
      try {
        matchesHost = new URL(origin).host === hostHeader;
      } catch {
        matchesHost = false;
      }
    }
    if (origin && (allowedOrigins.has(origin) || matchesHost)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Credentials', 'true');
    }
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-Requested-With, Idempotency-Key');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    if (req.method === 'OPTIONS') {
      return res.status(204).end();
    }
    return next();
  });

  app.use(
    express.json({
      limit: '5mb',
      verify: (req, _res, buf) => {
        (req as AuthenticatedRequest).rawBody = buf;
      },
    }),
  );

  // Structured request logging (never logs bodies/secrets)
  app.use((req, res, next) => {
    const started = Date.now();
    res.on('finish', () => {
      if (req.path.startsWith('/api') || req.path === '/health' || req.path === '/ready') {
        logger.info('http_request', {
          method: req.method,
          path: req.path,
          status: res.statusCode,
          durationMs: Date.now() - started,
        });
      }
    });
    next();
  });

  const authRateLimit = createRateLimiter({ windowMs: 60_000, maxRequests: 20, keyPrefix: 'auth' });
  const sensitiveRateLimit = createRateLimiter({ windowMs: 60_000, maxRequests: 30, keyPrefix: 'sensitive' });

  // Health & Readiness
  app.get('/health', (_req, res) => {
    res.json({ status: 'ok', service: 'paysplit-api', timestamp: new Date().toISOString() });
  });

  app.get('/ready', async (_req, res) => {
    try {
      await db.ping();
      res.json({
        status: 'ready',
        database: db.mode,
        timestamp: new Date().toISOString(),
      });
    } catch {
      res.status(503).json({ status: 'not_ready' });
    }
  });

  // Public runtime auth & provider capability config (no secrets!)
  app.get('/api/v1/auth/config', (_req, res) => {
    const clerkPub = process.env.VITE_CLERK_PUBLISHABLE_KEY?.trim() || '';
    const clerkActive = isClerkConfigured() && Boolean(clerkPub);
    res.json({
      authMode: clerkActive ? 'clerk' : 'local',
      clerkPublishableKey: clerkActive ? clerkPub : null,
      providers: {
        paystackConfigured: paymentProvider.isConfigured(),
        dojahConfigured: kycProvider.isConfigured(),
        resendConfigured: notifications.isEmailConfigured(),
        databaseMode: db.mode,
      },
    });
  });

  // Local cryptographic auth endpoints (active when Clerk keys are not configured)
  const registerSchema = z
    .object({
      email: z.string().email().max(255),
      password: z.string().min(8).max(128),
      confirmPassword: z.string().optional(),
      firstName: z.string().trim().min(1).max(80),
      lastName: z.string().trim().min(1).max(80),
      phone: z.string().trim().min(7).max(20).optional().default(''),
      country: z.string().trim().min(2).max(2).optional().default('NG'),
    })
    .refine(
      (data) => data.confirmPassword === undefined || data.confirmPassword === data.password,
      { message: 'Passwords do not match', path: ['confirmPassword'] },
    );

  app.post('/api/v1/auth/register', authRateLimit, async (req, res, next) => {
    try {
      if (isClerkConfigured()) {
        return res.status(400).json({ error: 'Registration is managed by Clerk in this environment.' });
      }
      const parsed = registerSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({
          error: parsed.error.issues[0]?.message || 'Invalid registration details',
          details: parsed.error.issues,
        });
      }
      const data = parsed.data;
      const email = data.email.toLowerCase();
      const country = data.country.toUpperCase();
      if (data.phone && !isValidPhoneFormat(data.phone, country)) {
        return res.status(400).json({ error: `Invalid phone number format for country ${country}.` });
      }
      const ip = getClientIp(req);

      const existing = await db.query<{ id: string }>(`SELECT id FROM users WHERE email = $1`, [email]);
      if (existing.rows.length > 0) {
        return res.status(409).json({ error: 'An account with this email already exists.' });
      }

      const passwordHash = await hashPassword(data.password);
      const verificationCode = generateVerificationCode();
      const verificationHash = hashKycValue(verificationCode);

      const user = await db.transaction(async (client) => {
        const inserted = await client.query<{
          id: string;
          email: string;
          first_name: string;
          last_name: string;
          phone: string;
          country: string;
          email_verified: boolean;
          token_version: number;
        }>(
          `INSERT INTO users (
             auth_provider, auth_provider_id, email, password_hash, first_name, last_name,
             phone, country, email_verified, email_verification_code_hash, token_version
           )
           VALUES ('local', $1, $2, $3, $4, $5, $6, $7, FALSE, $8, 1)
           RETURNING id, email, first_name, last_name, phone, country, email_verified, token_version`,
          [
            `local:${email}`,
            email,
            passwordHash,
            data.firstName,
            data.lastName,
            data.phone,
            country,
            verificationHash,
          ],
        );
        const uid = inserted.rows[0].id;
        await ensureUserFinancialAccounts(client, uid);
        await client.query(`INSERT INTO kyc_records (user_id, status, kyc_region) VALUES ($1, 'unverified', $2)`, [
          uid,
          country === 'NG' ? 'NG' : 'INTL',
        ]);
        await client.query(`INSERT INTO salary_profiles (user_id) VALUES ($1)`, [uid]);
        await client.query(`INSERT INTO savings_wallets (user_id, category) VALUES ($1, 'Savings')`, [uid]);
        await client.query(
          `INSERT INTO audit_logs (user_id, actor_type, actor_email, ip_address, action, resource_type, resource_id)
           VALUES ($1, 'user', $2, $3, 'user_registered', 'user', $4)`,
          [uid, email, ip, uid],
        );
        return inserted.rows[0];
      });

      const emailConfigured = notifications.isEmailConfigured();
      await notifications.notifyUser({
        userId: user.id,
        email: user.email,
        category: 'email_verification',
        title: 'Verify Your PaySplit Email',
        message: emailConfigured
          ? `Hi ${user.first_name}, your 6-digit PaySplit email verification code is ${verificationCode}.`
          : `Hi ${user.first_name}, your 6-digit PaySplit email verification code is ${verificationCode} (sandbox inbox delivery because RESEND_API_KEY is not configured).`,
      });

      const token = signLocalToken({
        sub: user.id,
        email: user.email,
        role: 'user',
        tokenVersion: Number(user.token_version ?? 1),
      });
      return res.status(201).json({
        token,
        emailDeliveryMode: emailConfigured ? 'email' : 'in_app_sandbox',
        user: {
          id: user.id,
          email: user.email,
          firstName: user.first_name,
          lastName: user.last_name,
          phone: user.phone,
          country: user.country,
          emailVerified: user.email_verified,
        },
      });
    } catch (err) {
      return next(err);
    }
  });

  const loginSchema = z.object({
    email: z.string().email(),
    password: z.string().min(1),
  });

  app.post('/api/v1/auth/login', authRateLimit, async (req, res, next) => {
    try {
      if (isClerkConfigured()) {
        return res.status(400).json({ error: 'Login is managed by Clerk in this environment.' });
      }
      const parsed = loginSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: 'Invalid email or password format.' });
      }
      const email = parsed.data.email.toLowerCase();
      const userRes = await db.query<{
        id: string;
        email: string;
        password_hash: string | null;
        first_name: string;
        last_name: string;
        phone: string;
        country: string;
        email_verified: boolean;
        token_version: number;
      }>(
        `SELECT id, email, password_hash, first_name, last_name, phone, country, email_verified, token_version
         FROM users WHERE email = $1 AND auth_provider = 'local'`,
        [email],
      );

      const user = userRes.rows[0];
      if (!user || !user.password_hash || !(await verifyPassword(parsed.data.password, user.password_hash))) {
        return res.status(401).json({ error: 'Invalid email or password.' });
      }

      const token = signLocalToken({
        sub: user.id,
        email: user.email,
        role: 'user',
        tokenVersion: Number(user.token_version ?? 1),
      });
      return res.json({
        token,
        user: {
          id: user.id,
          email: user.email,
          firstName: user.first_name,
          lastName: user.last_name,
          phone: user.phone,
          country: user.country,
          emailVerified: user.email_verified,
        },
      });
    } catch (err) {
      return next(err);
    }
  });

  app.post('/api/v1/auth/forgot-password', authRateLimit, async (req, res, next) => {
    try {
      if (isClerkConfigured()) {
        return res.status(400).json({ error: 'Password resets are managed by Clerk in this environment.' });
      }
      const schema = z.object({ email: z.string().email() });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: 'Valid email address is required.' });
      }
      const email = parsed.data.email.toLowerCase();
      const uRes = await db.query<{ id: string; email: string; first_name: string }>(
        `SELECT id, email, first_name FROM users WHERE email = $1 AND auth_provider = 'local'`,
        [email],
      );

      const emailConfigured = notifications.isEmailConfigured();
      let sandboxResetToken: string | undefined;

      if (uRes.rows.length > 0) {
        const u = uRes.rows[0];
        const resetToken = generateResetToken();
        const resetHash = hashKycValue(resetToken);
        await db.query(
          `UPDATE users
           SET password_reset_token_hash = $1,
               password_reset_expires_at = NOW() + INTERVAL '30 minutes',
               updated_at = NOW()
           WHERE id = $2`,
          [resetHash, u.id],
        );

        await notifications.notifyUser({
          userId: u.id,
          email: u.email,
          category: 'password_reset',
          title: 'PaySplit Password Reset Code',
          message: `Hi ${u.first_name}, use this password reset token within 30 minutes: ${resetToken}`,
        });

        await db.query(
          `INSERT INTO audit_logs (user_id, actor_type, actor_email, ip_address, action, resource_type, resource_id)
           VALUES ($1, 'user', $2, $3, 'password_reset_requested', 'user', $4)`,
          [u.id, u.email, getClientIp(req), u.id],
        );

        if (!emailConfigured && process.env.NODE_ENV !== 'production') {
          sandboxResetToken = resetToken;
        }
      }

      return res.json({
        sent: true,
        emailDeliveryMode: emailConfigured ? 'email' : 'in_app_sandbox',
        ...(sandboxResetToken ? { sandboxResetToken } : {}),
        message: 'If an account matches that email, password reset instructions have been issued.',
      });
    } catch (err) {
      return next(err);
    }
  });

  app.post('/api/v1/auth/reset-password', authRateLimit, async (req, res, next) => {
    try {
      if (isClerkConfigured()) {
        return res.status(400).json({ error: 'Password resets are managed by Clerk in this environment.' });
      }
      const schema = z.object({
        email: z.string().email(),
        resetToken: z.string().trim().min(12).max(128),
        newPassword: z.string().min(8).max(128),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: 'Invalid password reset request', details: parsed.error.issues });
      }
      const email = parsed.data.email.toLowerCase();
      const uRes = await db.query<{
        id: string;
        password_reset_token_hash: string;
        password_reset_expires_at: string | null;
      }>(
        `SELECT id, password_reset_token_hash, password_reset_expires_at
         FROM users WHERE email = $1 AND auth_provider = 'local'`,
        [email],
      );

      const u = uRes.rows[0];
      const expired =
        !u?.password_reset_expires_at ||
        new Date(u.password_reset_expires_at).getTime() <= Date.now();
      if (
        !u ||
        !u.password_reset_token_hash ||
        expired ||
        !timingSafeHexEquals(hashKycValue(parsed.data.resetToken), u.password_reset_token_hash)
      ) {
        return res.status(400).json({ error: 'Invalid or expired password reset token.' });
      }

      const newHash = await hashPassword(parsed.data.newPassword);
      await db.query(
        `UPDATE users
         SET password_hash = $1,
             password_reset_token_hash = '',
             password_reset_expires_at = NULL,
             token_version = token_version + 1,
             updated_at = NOW()
         WHERE id = $2`,
        [newHash, u.id],
      );

      await db.query(
        `INSERT INTO audit_logs (user_id, actor_type, actor_email, ip_address, action, resource_type, resource_id)
         VALUES ($1, 'user', $2, $3, 'password_reset_completed', 'user', $4)`,
        [u.id, email, getClientIp(req), u.id],
      );

      return res.json({ reset: true, message: 'Password updated. Please sign in with your new password.' });
    } catch (err) {
      return next(err);
    }
  });

  app.post('/api/v1/auth/verify-email', requireAuth, sensitiveRateLimit, async (req: AuthenticatedRequest, res, next) => {
    try {
      const schema = z.object({
        code: z.string().trim().regex(/^\d{6}$/, 'Verification code must be 6 digits'),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: 'Verification code must be 6 digits' });
      }
      const uid = req.authUser!.id;
      const uRes = await db.query<{
        email_verified: boolean;
        email_verification_code_hash: string;
      }>(`SELECT email_verified, email_verification_code_hash FROM users WHERE id = $1`, [uid]);

      if (uRes.rows.length === 0) return res.status(404).json({ error: 'User not found' });
      const u = uRes.rows[0];
      if (u.email_verified) {
        return res.json({ emailVerified: true, alreadyVerified: true });
      }
      if (!u.email_verification_code_hash || !timingSafeHexEquals(hashKycValue(parsed.data.code), u.email_verification_code_hash)) {
        return res.status(400).json({ error: 'Invalid verification code.' });
      }

      await db.query(
        `UPDATE users SET email_verified = TRUE, email_verification_code_hash = '', updated_at = NOW() WHERE id = $1`,
        [uid],
      );
      await db.query(
        `INSERT INTO audit_logs (user_id, actor_type, actor_email, ip_address, action, resource_type, resource_id)
         VALUES ($1, 'user', $2, $3, 'email_verified', 'user', $4)`,
        [uid, req.authUser!.email, getClientIp(req), uid],
      );
      return res.json({ emailVerified: true });
    } catch (err) {
      return next(err);
    }
  });

  app.post('/api/v1/auth/resend-verification', requireAuth, authRateLimit, async (req: AuthenticatedRequest, res, next) => {
    try {
      const uid = req.authUser!.id;
      const uRes = await db.query<{ email: string; first_name: string; email_verified: boolean }>(
        `SELECT email, first_name, email_verified FROM users WHERE id = $1`,
        [uid],
      );
      if (uRes.rows.length === 0) return res.status(404).json({ error: 'User not found' });
      const u = uRes.rows[0];
      if (u.email_verified) {
        return res.json({ emailVerified: true, sent: false });
      }
      const code = generateVerificationCode();
      await db.query(
        `UPDATE users SET email_verification_code_hash = $1, updated_at = NOW() WHERE id = $2`,
        [hashKycValue(code), uid],
      );
      const emailConfigured = notifications.isEmailConfigured();
      await notifications.notifyUser({
        userId: uid,
        email: u.email,
        category: 'email_verification',
        title: 'Verify Your PaySplit Email',
        message: emailConfigured
          ? `Your new 6-digit PaySplit verification code is ${code}.`
          : `Your new 6-digit PaySplit verification code is ${code} (sandbox inbox delivery because RESEND_API_KEY is not configured).`,
      });
      return res.json({ sent: true, emailDeliveryMode: emailConfigured ? 'email' : 'in_app_sandbox' });
    } catch (err) {
      return next(err);
    }
  });

  app.post('/api/v1/auth/logout', async (req, res) => {
    const authHeader = req.headers.authorization;
    if (authHeader?.startsWith('Bearer ')) {
      const payload = verifyLocalToken(authHeader.slice('Bearer '.length).trim());
      if (payload && payload.role !== 'admin') {
        await db.query(
          `UPDATE users SET token_version = token_version + 1, updated_at = NOW() WHERE id = $1`,
          [payload.sub],
        ).catch(() => undefined);
      }
    }
    res.json({ success: true });
  });

  // Banks list
  app.get('/api/v1/banks', requireAuth, async (_req, res, next) => {
    try {
      const banks = await paymentProvider.listBanks();
      res.json({ banks });
    } catch (err) {
      next(err);
    }
  });

  // Current user profile & data export
  app.get('/api/v1/me', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const uid = req.authUser!.id;
      const userRes = await db.query<{
        id: string;
        email: string;
        first_name: string;
        last_name: string;
        phone: string;
        country: string;
        email_verified: boolean;
        onboarding_completed: boolean;
        created_at: string;
      }>(
        `SELECT id, email, first_name, last_name, phone, country, email_verified, onboarding_completed, created_at
         FROM users WHERE id = $1`,
        [uid],
      );
      const kycRes = await db.query<{ status: string; liveness_status: string; kyc_region: string }>(
        `SELECT status, liveness_status, kyc_region FROM kyc_records WHERE user_id = $1`,
        [uid],
      );
      const u = userRes.rows[0];
      res.json({
        id: u.id,
        email: u.email,
        firstName: u.first_name,
        lastName: u.last_name,
        phone: u.phone,
        country: u.country,
        emailVerified: u.email_verified,
        onboardingCompleted: u.onboarding_completed,
        kycStatus: kycRes.rows[0]?.status ?? 'unverified',
        kycRegion: kycRes.rows[0]?.kyc_region ?? (u.country === 'NG' ? 'NG' : 'INTL'),
        livenessStatus: kycRes.rows[0]?.liveness_status ?? 'not_started',
        createdAt: u.created_at,
      });
    } catch (err) {
      next(err);
    }
  });

  app.put('/api/v1/me', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const schema = z.object({
        firstName: z.string().trim().min(1).max(80).optional(),
        lastName: z.string().trim().min(1).max(80).optional(),
        phone: z.string().trim().max(20).optional(),
        country: z.string().trim().min(2).max(2).optional(),
        onboardingCompleted: z.boolean().optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: 'Invalid profile fields', details: parsed.error.issues });
      }
      const uid = req.authUser!.id;
      const d = parsed.data;
      const curUserRes = await db.query<{ country: string; email_verified: boolean }>(
        `SELECT country, email_verified FROM users WHERE id = $1`,
        [uid],
      );
      const effectiveCountry = (d.country || curUserRes.rows[0]?.country || 'NG').toUpperCase();
      if (d.phone && !isValidPhoneFormat(d.phone, effectiveCountry)) {
        return res.status(400).json({ error: `Invalid phone number format for ${effectiveCountry}.` });
      }
      if (d.onboardingCompleted === true && curUserRes.rows[0] && !curUserRes.rows[0].email_verified) {
        return res.status(403).json({
          error: 'Verify your email address before completing onboarding.',
          code: 'EMAIL_NOT_VERIFIED',
        });
      }
      const updated = await db.query<{
        id: string;
        email: string;
        first_name: string;
        last_name: string;
        phone: string;
        country: string;
        email_verified: boolean;
        onboarding_completed: boolean;
      }>(
        `UPDATE users
         SET first_name = COALESCE($1, first_name),
             last_name = COALESCE($2, last_name),
             phone = COALESCE($3, phone),
             country = COALESCE($4, country),
             onboarding_completed = COALESCE($5, onboarding_completed),
             updated_at = NOW()
         WHERE id = $6
         RETURNING id, email, first_name, last_name, phone, country, email_verified, onboarding_completed`,
        [
          d.firstName ?? null,
          d.lastName ?? null,
          d.phone ?? null,
          d.country ? d.country.toUpperCase() : null,
          d.onboardingCompleted ?? null,
          uid,
        ],
      );
      const u = updated.rows[0];
      res.json({
        id: u.id,
        email: u.email,
        firstName: u.first_name,
        lastName: u.last_name,
        phone: u.phone,
        country: u.country,
        emailVerified: u.email_verified,
        onboardingCompleted: u.onboarding_completed,
      });
    } catch (err) {
      next(err);
    }
  });

  app.put('/api/v1/me/password', requireAuth, sensitiveRateLimit, async (req: AuthenticatedRequest, res, next) => {
    try {
      if (isClerkConfigured()) {
        return res.status(400).json({ error: 'Password changes are managed by Clerk in this environment.' });
      }
      const schema = z
        .object({
          currentPassword: z.string().min(1, 'Current password is required'),
          newPassword: z.string().min(8, 'New password must be at least 8 characters').max(128),
          confirmPassword: z.string().optional(),
        })
        .refine(
          (d) => d.confirmPassword === undefined || d.confirmPassword === d.newPassword,
          { message: 'New passwords do not match', path: ['confirmPassword'] },
        );
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({
          error: parsed.error.issues[0]?.message || 'Invalid password payload',
          details: parsed.error.issues,
        });
      }
      const uid = req.authUser!.id;
      const uRes = await db.query<{ email: string; password_hash: string | null }>(
        `SELECT email, password_hash FROM users WHERE id = $1`,
        [uid],
      );
      const user = uRes.rows[0];
      if (!user || !user.password_hash || !(await verifyPassword(parsed.data.currentPassword, user.password_hash))) {
        return res.status(401).json({ error: 'Current password is incorrect.' });
      }

      const nextHash = await hashPassword(parsed.data.newPassword);
      const updated = await db.query<{ token_version: number }>(
        `UPDATE users
         SET password_hash = $1, token_version = token_version + 1, updated_at = NOW()
         WHERE id = $2
         RETURNING token_version`,
        [nextHash, uid],
      );
      await db.query(
        `INSERT INTO audit_logs (user_id, actor_type, actor_email, ip_address, action, resource_type, resource_id)
         VALUES ($1, 'user', $2, $3, 'password_changed', 'user', $4)`,
        [uid, user.email, getClientIp(req), uid],
      );
      await notifications.notifyUser({
        userId: uid,
        email: user.email,
        category: 'password_changed',
        title: 'Password Changed',
        message: 'Your PaySplit account password was updated. All other active sessions have been signed out.',
      });

      const token = signLocalToken({
        sub: uid,
        email: user.email,
        role: 'user',
        tokenVersion: Number(updated.rows[0]?.token_version ?? 1),
      });
      res.json({ updated: true, token });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/v1/me/notification-preferences', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const uid = req.authUser!.id;
      const row = await db.query<{ notification_preferences: Record<string, boolean> | null }>(
        `SELECT notification_preferences FROM users WHERE id = $1`,
        [uid],
      );
      const prefs = row.rows[0]?.notification_preferences ?? {};
      res.json({
        preferences: {
          monthlySplitSummaryEmail: prefs.monthlySplitSummaryEmail !== false,
          upcomingSalaryAlerts: prefs.upcomingSalaryAlerts !== false,
          allocationFailureAlerts: prefs.allocationFailureAlerts !== false,
          walletGoalReminders: prefs.walletGoalReminders !== false,
          inAppActivityUpdates: prefs.inAppActivityUpdates !== false,
        },
        mandatoryCategories: [
          'Email verification codes',
          'Password resets & security updates',
          'KYC compliance status updates',
        ],
      });
    } catch (err) {
      next(err);
    }
  });

  app.put('/api/v1/me/notification-preferences', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const schema = z.object({
        monthlySplitSummaryEmail: z.boolean().optional(),
        upcomingSalaryAlerts: z.boolean().optional(),
        allocationFailureAlerts: z.boolean().optional(),
        walletGoalReminders: z.boolean().optional(),
        inAppActivityUpdates: z.boolean().optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: 'Invalid notification preferences payload' });
      }
      const uid = req.authUser!.id;
      const curRes = await db.query<{ notification_preferences: Record<string, boolean> | null }>(
        `SELECT notification_preferences FROM users WHERE id = $1`,
        [uid],
      );
      const cur = curRes.rows[0]?.notification_preferences ?? {};
      const merged = {
        monthlySplitSummaryEmail: parsed.data.monthlySplitSummaryEmail ?? cur.monthlySplitSummaryEmail ?? true,
        upcomingSalaryAlerts: parsed.data.upcomingSalaryAlerts ?? cur.upcomingSalaryAlerts ?? true,
        allocationFailureAlerts: parsed.data.allocationFailureAlerts ?? cur.allocationFailureAlerts ?? true,
        walletGoalReminders: parsed.data.walletGoalReminders ?? cur.walletGoalReminders ?? true,
        inAppActivityUpdates: parsed.data.inAppActivityUpdates ?? cur.inAppActivityUpdates ?? true,
      };
      await db.query(
        `UPDATE users SET notification_preferences = $1::jsonb, updated_at = NOW() WHERE id = $2`,
        [JSON.stringify(merged), uid],
      );
      res.json({ preferences: merged });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/v1/me/export', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const uid = req.authUser!.id;
      const [userRes, kycRes, spRes, caRes, walletsRes, benRes, rules, cyclesRes, allocRes, txRes] =
        await Promise.all([
          db.query(
            `SELECT id, email, first_name, last_name, phone, country, email_verified, onboarding_completed, created_at
             FROM users WHERE id = $1`,
            [uid],
          ),
          db.query(
            `SELECT status, kyc_region, ng_id_type, nin_masked, bvn_masked, document_type, document_masked,
                    liveness_status, provider, provider_code, verified_at, updated_at
             FROM kyc_records WHERE user_id = $1`,
            [uid],
          ),
          db.query(
            `SELECT employer_name, expected_salary_kobo, pay_day_of_month, auto_split_enabled, next_expected_date
             FROM salary_profiles WHERE user_id = $1`,
            [uid],
          ),
          db.query(
            `SELECT provider, account_number, account_name, bank_name, currency, status, created_at
             FROM collection_accounts WHERE user_id = $1`,
            [uid],
          ),
          db.query(
            `SELECT id, name, category, target_kobo, balance_kobo, status, created_at
             FROM savings_wallets WHERE user_id = $1 ORDER BY created_at ASC`,
            [uid],
          ),
          db.query(
            `SELECT id, name, category, relationship, bank_code, bank_name, account_number, account_name, is_verified, is_active, created_at
             FROM beneficiaries WHERE user_id = $1 ORDER BY created_at DESC`,
            [uid],
          ),
          splitService.loadUserAllocationRules(db, uid),
          db.query(
            `SELECT id, provider_reference, sender_name, sender_bank, gross_amount_kobo,
                    allocated_amount_kobo, remaining_amount_kobo, status, failure_reason, received_at, processed_at
             FROM salary_cycles WHERE user_id = $1 ORDER BY received_at DESC`,
            [uid],
          ),
          db.query(
            `SELECT id, salary_cycle_id, rule_name, destination_type, rule_type, percentage_bps,
                    amount_kobo, priority, status, skip_reason, created_at
             FROM allocations WHERE user_id = $1 ORDER BY created_at DESC`,
            [uid],
          ),
          db.query(
            `SELECT id, salary_cycle_id, tx_type, destination_label, amount_kobo, currency,
                    status, provider, provider_reference, failure_reason, retry_count, created_at, updated_at
             FROM payment_transactions WHERE user_id = $1 ORDER BY created_at DESC`,
            [uid],
          ),
        ]);

      await db.query(
        `INSERT INTO audit_logs (user_id, actor_type, actor_email, ip_address, action, resource_type, resource_id)
         VALUES ($1, 'user', $2, $3, 'personal_data_exported', 'user', $4)`,
        [uid, req.authUser!.email, getClientIp(req), uid],
      );

      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="paysplit-data-export.json"');
      res.send(
        JSON.stringify(
          {
            exportedAt: new Date().toISOString(),
            profile: userRes.rows[0] ?? null,
            kyc: kycRes.rows[0] ?? null,
            salaryProfile: spRes.rows[0] ?? null,
            collectionAccount: caRes.rows[0] ?? null,
            wallets: walletsRes.rows,
            beneficiaries: benRes.rows,
            rules,
            salaryCycles: cyclesRes.rows.map(mapCycleRow),
            allocations: allocRes.rows,
            transactions: txRes.rows.map(mapTxRow),
          },
          null,
          2,
        ),
      );
    } catch (err) {
      next(err);
    }
  });

  // Dashboard
  app.get('/api/v1/dashboard', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const uid = req.authUser!.id;
      const reconciliation = await db.transaction((c) => reconcileUserBalances(c, uid));
      const now = new Date();
      const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();

      const [
        userInfoRes,
        salaryProfileRes,
        kycRes,
        collectionRes,
        savingsRes,
        rules,
        cyclesRes,
        txRes,
        notifCountRes,
        recentNotifRes,
        periodSalaryRes,
        eligibleCyclesRes,
      ] = await Promise.all([
        db.query(`SELECT country, email_verified FROM users WHERE id = $1`, [uid]),
        db.query(
          `SELECT employer_name, expected_salary_kobo, pay_day_of_month, auto_split_enabled, next_expected_date
           FROM salary_profiles WHERE user_id = $1`,
          [uid],
        ),
        db.query(
          `SELECT status, kyc_region, ng_id_type, provider_code, nin_masked, bvn_masked, document_type, document_masked,
                  liveness_status, verified_at, rejection_reason
           FROM kyc_records WHERE user_id = $1`,
          [uid],
        ),
        db.query(
          `SELECT id, provider, account_number, account_name, bank_name, bank_slug, status
           FROM collection_accounts WHERE user_id = $1`,
          [uid],
        ),
        db.query(
          `SELECT id, name, category, description, accent_color, target_kobo, balance_kobo, status, created_at
           FROM savings_wallets WHERE user_id = $1 ORDER BY created_at ASC`,
          [uid],
        ),
        splitService.loadUserAllocationRules(db, uid),
        db.query(
          `SELECT id, provider_reference, sender_name, sender_bank, gross_amount_kobo,
                  allocated_amount_kobo, remaining_amount_kobo, status, received_at, processed_at
           FROM salary_cycles WHERE user_id = $1 ORDER BY received_at DESC LIMIT 5`,
          [uid],
        ),
        db.query(
          `SELECT id, tx_type, destination_label, amount_kobo, status, provider_reference, created_at
           FROM payment_transactions WHERE user_id = $1 ORDER BY created_at DESC LIMIT 8`,
          [uid],
        ),
        db.query<{ unread: string }>(
          `SELECT COUNT(*) AS unread FROM notifications WHERE user_id = $1 AND read_at IS NULL`,
          [uid],
        ),
        db.query(
          `SELECT id, category, title, message, read_at, created_at
           FROM notifications WHERE user_id = $1 ORDER BY created_at DESC LIMIT 3`,
          [uid],
        ),
        db.query<{ total_kobo: string; cycle_count: string }>(
          `SELECT COALESCE(SUM(gross_amount_kobo), 0) AS total_kobo, COUNT(*) AS cycle_count
           FROM salary_cycles WHERE user_id = $1 AND received_at >= $2::timestamptz`,
          [uid, monthStart],
        ),
        db.query<{ id: string; gross_amount_kobo: string; status: string }>(
          `SELECT id, gross_amount_kobo, status
           FROM salary_cycles
           WHERE user_id = $1 AND status IN ('received', 'partially_completed', 'failed')
           ORDER BY received_at ASC`,
          [uid],
        ),
      ]);

      const sp = salaryProfileRes.rows[0];
      const payDay = Number(sp?.pay_day_of_month ?? 25);
      const currentMonthCycleCount = Number(periodSalaryRes.rows[0]?.cycle_count ?? 0);
      const salaryScheduleMeta = computeSalaryScheduleMeta(payDay, currentMonthCycleCount > 0);
      const wallets = savingsRes.rows.map((w) => ({
        id: w.id,
        name: w.name,
        category: w.category || 'Savings',
        description: w.description || '',
        accentColor: w.accent_color || 'green',
        targetKobo: Number(w.target_kobo),
        balanceKobo: savingsRes.rows.length === 1 ? reconciliation.savingsKobo : Number(w.balance_kobo),
        status: w.status,
        createdAt: w.created_at,
      }));
      res.json({
        userFlags: {
          country: userInfoRes.rows[0]?.country ?? 'NG',
          emailVerified: Boolean(userInfoRes.rows[0]?.email_verified),
        },
        balances: {
          totalIncomingSalaryKobo: reconciliation.externalFundingKobo,
          periodSalaryReceivedKobo: Number(periodSalaryRes.rows[0]?.total_kobo ?? 0),
          collectionAccountBalanceKobo: reconciliation.collectionKobo,
          savingsBalanceKobo: reconciliation.savingsKobo,
          allocationInProgressKobo: reconciliation.allocationClearingKobo,
          totalDistributedKobo:
            reconciliation.savingsKobo + reconciliation.externalDisbursementKobo,
          ledgerBalanced:
            reconciliation.equationBalanced &&
            reconciliation.entriesBalanced &&
            reconciliation.projectionsMatchLedger,
        },
        salaryProfile: sp
          ? {
              employerName: sp.employer_name,
              expectedSalaryKobo: Number(sp.expected_salary_kobo),
              payDayOfMonth: payDay,
              autoSplitEnabled: Boolean(sp.auto_split_enabled),
              nextExpectedDate: salaryScheduleMeta.nextExpectedDate,
              expectedSplitDate: salaryScheduleMeta.nextExpectedDate,
              isExpectedDateAwaited: salaryScheduleMeta.isExpectedDateAwaited,
            }
          : null,
        kyc: kycRes.rows[0]
          ? {
              status: kycRes.rows[0].status,
              kycRegion: kycRes.rows[0].kyc_region,
              ngIdType: kycRes.rows[0].ng_id_type ?? 'bvn',
              providerCode: kycRes.rows[0].provider_code ?? '',
              ninMasked: kycRes.rows[0].nin_masked,
              bvnMasked: kycRes.rows[0].bvn_masked,
              documentType: kycRes.rows[0].document_type,
              documentMasked: kycRes.rows[0].document_masked,
              livenessStatus: kycRes.rows[0].liveness_status,
              verifiedAt: kycRes.rows[0].verified_at,
              rejectionReason: kycRes.rows[0].rejection_reason,
            }
          : { status: 'unverified', kycRegion: 'NG', ngIdType: 'bvn', providerCode: '', livenessStatus: 'not_started' },
        collectionAccount: collectionRes.rows[0] ?? null,
        savingsWallet: wallets[0] ?? null,
        wallets,
        activeRules: rules.filter((r) => r.isActive),
        recentCycles: cyclesRes.rows.map(mapCycleRow),
        recentTransactions: txRes.rows.map(mapTxRow),
        recentNotifications: recentNotifRes.rows.map((n) => ({
          id: n.id,
          category: n.category,
          title: n.title,
          message: n.message,
          readAt: n.read_at,
          createdAt: n.created_at,
        })),
        unreadNotifications: Number(notifCountRes.rows[0]?.unread ?? 0),
        eligibleManualSplit: {
          count: eligibleCyclesRes.rows.length,
          totalAmountKobo: eligibleCyclesRes.rows.reduce((s, r) => s + Number(r.gross_amount_kobo), 0),
          nextCycleId: eligibleCyclesRes.rows[0]?.id ?? null,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  // Salary Profile
  app.get('/api/v1/salary-profile', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const uid = req.authUser!.id;
      const now = new Date();
      const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
      const [row, monthCycleRes] = await Promise.all([
        db.query(
          `SELECT employer_name, expected_salary_kobo, pay_day_of_month, auto_split_enabled, next_expected_date
           FROM salary_profiles WHERE user_id = $1`,
          [uid],
        ),
        db.query<{ cnt: string }>(
          `SELECT COUNT(*) AS cnt FROM salary_cycles WHERE user_id = $1 AND received_at >= $2::timestamptz`,
          [uid, monthStart],
        ),
      ]);
      const sp = row.rows[0];
      const payDay = Number(sp?.pay_day_of_month ?? 25);
      const schedule = computeSalaryScheduleMeta(payDay, Number(monthCycleRes.rows[0]?.cnt ?? 0) > 0);
      res.json({
        employerName: sp?.employer_name ?? '',
        expectedSalaryKobo: Number(sp?.expected_salary_kobo ?? 0),
        payDayOfMonth: payDay,
        autoSplitEnabled: Boolean(sp?.auto_split_enabled ?? true),
        nextExpectedDate: schedule.nextExpectedDate,
        expectedSplitDate: schedule.nextExpectedDate,
        isExpectedDateAwaited: schedule.isExpectedDateAwaited,
      });
    } catch (err) {
      next(err);
    }
  });

  app.put('/api/v1/salary-profile', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const schema = z.object({
        employerName: z.string().trim().max(120).optional(),
        expectedSalaryKobo: z.number().int().min(0).max(1_000_000_000_000).optional(),
        payDayOfMonth: z.number().int().min(1).max(31).optional(),
        autoSplitEnabled: z.boolean().optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: 'Invalid salary profile data', details: parsed.error.issues });
      }
      const uid = req.authUser!.id;
      const existing = await db.query<{
        employer_name: string;
        expected_salary_kobo: string;
        pay_day_of_month: number;
        auto_split_enabled: boolean;
      }>(
        `SELECT employer_name, expected_salary_kobo, pay_day_of_month, auto_split_enabled
         FROM salary_profiles WHERE user_id = $1`,
        [uid],
      );
      const cur = existing.rows[0];
      const employerName = parsed.data.employerName ?? cur?.employer_name ?? '';
      const expectedSalaryKobo =
        parsed.data.expectedSalaryKobo ?? (cur ? Number(cur.expected_salary_kobo) : 0);
      const payDayOfMonth =
        parsed.data.payDayOfMonth ?? (cur ? Number(cur.pay_day_of_month) : 25);
      const autoSplitEnabled =
        parsed.data.autoSplitEnabled ?? (cur ? Boolean(cur.auto_split_enabled) : true);
      const nextDate = computeNextPayDate(payDayOfMonth);

      await db.query(
        `INSERT INTO salary_profiles (user_id, employer_name, expected_salary_kobo, pay_day_of_month, auto_split_enabled, next_expected_date)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (user_id) DO UPDATE SET
           employer_name = EXCLUDED.employer_name,
           expected_salary_kobo = EXCLUDED.expected_salary_kobo,
           pay_day_of_month = EXCLUDED.pay_day_of_month,
           auto_split_enabled = EXCLUDED.auto_split_enabled,
           next_expected_date = EXCLUDED.next_expected_date,
           updated_at = NOW()`,
        [uid, employerName, expectedSalaryKobo, payDayOfMonth, autoSplitEnabled, nextDate],
      );

      res.json({
        employerName,
        expectedSalaryKobo,
        payDayOfMonth,
        autoSplitEnabled,
        nextExpectedDate: nextDate,
      });
    } catch (err) {
      next(err);
    }
  });

  // Collection Accounts (KYC-gated on provisioning & receiving/requery)
  app.get('/api/v1/collection-accounts', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const uid = req.authUser!.id;
      const row = await db.query(
        `SELECT id, provider, account_number, account_name, bank_name, bank_slug, currency, status, created_at
         FROM collection_accounts WHERE user_id = $1`,
        [uid],
      );
      res.json({
        collectionAccount: row.rows[0]
          ? {
              id: row.rows[0].id,
              provider: row.rows[0].provider,
              accountNumber: row.rows[0].account_number,
              accountName: row.rows[0].account_name,
              bankName: row.rows[0].bank_name,
              bankSlug: row.rows[0].bank_slug,
              currency: row.rows[0].currency,
              status: row.rows[0].status,
              createdAt: row.rows[0].created_at,
            }
          : null,
        providerConfigured: paymentProvider.isConfigured(),
      });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/v1/collection-accounts', requireAuth, sensitiveRateLimit, async (req: AuthenticatedRequest, res, next) => {
    try {
      const uid = req.authUser!.id;
      await assertUserKycVerified(uid, 'provision_collection_account', 'collection_account', '', getClientIp(req));

      const existing = await db.query(
        `SELECT id, provider, account_number, account_name, bank_name, bank_slug, currency, status, created_at
         FROM collection_accounts WHERE user_id = $1`,
        [uid],
      );
      if (existing.rows.length > 0) {
        const c = existing.rows[0];
        return res.json({
          collectionAccount: {
            id: c.id,
            provider: c.provider,
            accountNumber: c.account_number,
            accountName: c.account_name,
            bankName: c.bank_name,
            bankSlug: c.bank_slug,
            currency: c.currency,
            status: c.status,
            createdAt: c.created_at,
          },
        });
      }

      const userRes = await db.query<{
        email: string;
        first_name: string;
        last_name: string;
        phone: string;
      }>(`SELECT email, first_name, last_name, phone FROM users WHERE id = $1`, [uid]);
      const u = userRes.rows[0];

      const created = await paymentProvider.createDedicatedAccount({
        email: u.email,
        firstName: u.first_name || 'PaySplit',
        lastName: u.last_name || 'User',
        phone: u.phone || '+2348000000000',
      });

      const saved = await db.query(
        `INSERT INTO collection_accounts (
           user_id, provider, provider_customer_code, provider_account_id,
           account_number, account_name, bank_name, bank_slug, currency, status
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'active')
         RETURNING id, provider, account_number, account_name, bank_name, bank_slug, currency, status, created_at`,
        [
          uid,
          created.provider,
          created.customerCode,
          created.providerAccountId,
          created.accountNumber,
          created.accountName,
          created.bankName,
          created.bankSlug,
          created.currency,
        ],
      );

      await db.query(
        `INSERT INTO audit_logs (user_id, actor_type, actor_email, ip_address, action, resource_type, resource_id)
         VALUES ($1, 'user', $2, $3, 'collection_account_created', 'collection_account', $4)`,
        [uid, req.authUser!.email, getClientIp(req), saved.rows[0].id],
      );

      const c = saved.rows[0];
      res.status(201).json({
        collectionAccount: {
          id: c.id,
          provider: c.provider,
          accountNumber: c.account_number,
          accountName: c.account_name,
          bankName: c.bank_name,
          bankSlug: c.bank_slug,
          currency: c.currency,
          status: c.status,
          createdAt: c.created_at,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/v1/collection-accounts/requery', requireAuth, sensitiveRateLimit, async (req: AuthenticatedRequest, res, next) => {
    try {
      const schema = z.object({
        providerReference: z.string().trim().min(3).max(120).optional(),
      });
      const parsed = schema.safeParse(req.body ?? {});
      if (!parsed.success) {
        return res.status(400).json({ error: 'Invalid requery payload' });
      }
      const uid = req.authUser!.id;

      const caRes = await db.query<{ id: string; account_number: string; bank_slug: string }>(
        `SELECT id, account_number, bank_slug FROM collection_accounts WHERE user_id = $1`,
        [uid],
      );
      if (caRes.rows.length === 0) {
        return res.status(404).json({ error: 'Create a collection account first.' });
      }
      const ca = caRes.rows[0];

      if (parsed.data.providerReference) {
        const verified = await paymentProvider.verifyIncomingPayment(parsed.data.providerReference);
        if (verified.status !== 'success') {
          return res.status(400).json({ error: `Payment status is ${verified.status}, not success.` });
        }
        if (verified.channel !== 'dedicated_nuban') {
          return res.status(403).json({
            error: 'Only verified dedicated collection account transfers can trigger a salary split.',
          });
        }
        if (!verified.receiverAccountNumber || verified.receiverAccountNumber !== ca.account_number) {
          return res.status(403).json({
            error: 'Verified payment did not arrive at your dedicated collection account.',
          });
        }
        const recorded = await splitService.recordIncomingSalaryPayment({
          userId: uid,
          collectionAccountId: ca.id,
          providerReference: verified.reference,
          grossAmountKobo: verified.amountKobo,
          senderName: verified.senderName,
          senderBank: verified.senderBank,
          receivedAt: verified.paidAt,
        });
        return res.json({ verified: true, ...recorded });
      }

      await paymentProvider.requeryDedicatedAccount(ca.account_number, ca.bank_slug);
      return res.json({ requeried: true, message: 'Dedicated account requery triggered with Paystack.' });
    } catch (err) {
      next(err);
    }
  });

  // KYC (Nigeria Dojah Sandbox with BVN/NIN choice + International KYC)
  app.get('/api/v1/kyc/status', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const uid = req.authUser!.id;
      const [row, userRow] = await Promise.all([
        db.query(
          `SELECT status, kyc_region, ng_id_type, provider_code, nin_masked, bvn_masked, document_type, document_masked,
                  dob, liveness_status, liveness_confidence, provider, provider_reference,
                  rejection_reason, verified_at, updated_at
           FROM kyc_records WHERE user_id = $1`,
          [uid],
        ),
        db.query<{ country: string }>(`SELECT country FROM users WHERE id = $1`, [uid]),
      ]);
      const k = row.rows[0];
      const userCountry = userRow.rows[0]?.country ?? 'NG';
      res.json({
        status: k?.status ?? 'unverified',
        kycRegion: k?.kyc_region ?? (userCountry === 'NG' ? 'NG' : 'INTL'),
        ngIdType: k?.ng_id_type ?? 'both',
        providerCode: k?.provider_code ?? '',
        country: userCountry,
        ninMasked: k?.nin_masked ?? '',
        bvnMasked: k?.bvn_masked ?? '',
        documentType: k?.document_type ?? '',
        documentMasked: k?.document_masked ?? '',
        dob: k?.dob ?? '',
        livenessStatus: k?.liveness_status ?? 'not_started',
        livenessConfidence:
          k?.liveness_confidence !== null && k?.liveness_confidence !== undefined
            ? Number(k.liveness_confidence)
            : null,
        provider: k?.provider ?? 'dojah',
        providerReference: k?.provider_reference ?? '',
        rejectionReason: k?.rejection_reason ?? '',
        verifiedAt: k?.verified_at ?? null,
        updatedAt: k?.updated_at ?? null,
        dojahConfigured: kycProvider.isConfigured(),
      });
    } catch (err) {
      next(err);
    }
  });

  const kycNgSchema = z.object({
    kycRegion: z.literal('NG').optional().default('NG'),
    ngIdType: z.enum(['bvn', 'nin', 'both']).optional(),
    nin: z.string().regex(/^\d{11}$/, 'NIN must be exactly 11 digits').optional().or(z.literal('')),
    bvn: z.string().regex(/^\d{11}$/, 'BVN must be exactly 11 digits').optional().or(z.literal('')),
    dob: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date of birth must be YYYY-MM-DD'),
    selfieBase64: z.string().min(50, 'Live camera selfie capture is required for liveness verification'),
  });

  const kycIntlSchema = z.object({
    kycRegion: z.literal('INTL'),
    country: z.string().trim().min(2).max(2).optional(),
    documentType: z.enum(['passport', 'national_id', 'drivers_license']),
    documentNumber: z.string().trim().min(4, 'Document number must be at least 4 characters').max(40),
    dob: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date of birth must be YYYY-MM-DD'),
    selfieBase64: z.string().min(50, 'Live camera selfie capture is required for liveness verification'),
  });

  app.post('/api/v1/kyc/initiate', requireAuth, sensitiveRateLimit, async (req: AuthenticatedRequest, res, next) => {
    try {
      const uid = req.authUser!.id;
      const requestedRegion: KycRegion = req.body?.kycRegion === 'INTL' ? 'INTL' : 'NG';
      const regionProvider = verificationRouter.resolve(requestedRegion);
      const ip = getClientIp(req);

      const userRes = await db.query<{ email: string; first_name: string; last_name: string; country: string }>(
        `SELECT email, first_name, last_name, country FROM users WHERE id = $1`,
        [uid],
      );
      const user = userRes.rows[0];

      if (requestedRegion === 'INTL') {
        const parsedIntl = kycIntlSchema.safeParse(req.body);
        if (!parsedIntl.success) {
          return res.status(400).json({ error: 'Invalid international KYC submission', details: parsedIntl.error.issues });
        }
        const { documentType, documentNumber, dob, country, selfieBase64 } = parsedIntl.data;
        if (country) {
          await db.query(`UPDATE users SET country = $1, updated_at = NOW() WHERE id = $2`, [
            country.toUpperCase(),
            uid,
          ]);
        }
        const startResult = await regionProvider.startKyc({
          region: 'INTL',
          firstName: user.first_name,
          lastName: user.last_name,
          dob,
          selfieBase64,
          documentType,
          documentNumber,
          country: country?.toUpperCase() || user.country,
        });
        const documentMasked = maskIdentityNumber(documentNumber);
        const documentEncrypted = encryptKycValue(documentNumber);

        await db.query(
          `INSERT INTO kyc_records (
             user_id, status, kyc_region, document_type, document_masked, document_encrypted,
             dob, liveness_status, provider, provider_reference, provider_code, rejection_reason
           )
           VALUES ($1, $2, 'INTL', $3, $4, $5, $6, $7, $8, $9, $10, $11)
           ON CONFLICT (user_id) DO UPDATE SET
             status = EXCLUDED.status,
             kyc_region = 'INTL',
             document_type = EXCLUDED.document_type,
             document_masked = EXCLUDED.document_masked,
             document_encrypted = EXCLUDED.document_encrypted,
             dob = EXCLUDED.dob,
             liveness_status = EXCLUDED.liveness_status,
             provider = EXCLUDED.provider,
             provider_reference = EXCLUDED.provider_reference,
             provider_code = EXCLUDED.provider_code,
             rejection_reason = EXCLUDED.rejection_reason,
             verified_at = NULL,
             updated_at = NOW()`,
          [
            uid,
            startResult.status,
            documentType,
            documentMasked,
            documentEncrypted,
            dob,
            startResult.livenessStatus,
            startResult.provider,
            startResult.providerReference,
            startResult.providerCode,
            startResult.rejectionReason,
          ],
        );

        await db.query(
          `INSERT INTO audit_logs (user_id, actor_type, actor_email, ip_address, action, resource_type, resource_id, metadata)
           VALUES ($1, 'user', $2, $3, 'kyc_submitted_intl', 'kyc_record', $4, $5::jsonb)`,
          [uid, user.email, ip, uid, JSON.stringify({ documentType, country: country?.toUpperCase() || user.country, provider: startResult.provider })],
        );

        await notifications.notifyUser({
          userId: uid,
          email: user.email,
          category: 'kyc_submitted',
          title: 'International KYC Submitted',
          message: `Your ${documentType.replace('_', ' ')} (${documentMasked}) and live selfie were submitted for compliance review. Financial actions remain locked until approval.`,
        });

        return res.status(202).json({
          status: startResult.status,
          kycRegion: 'INTL',
          documentType,
          documentMasked,
          livenessStatus: startResult.livenessStatus,
          rejectionReason: startResult.rejectionReason,
          message: 'International KYC and liveness capture submitted and awaiting compliance review.',
        });
      }

      const parsed = kycNgSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: 'Invalid Nigerian KYC submission', details: parsed.error.issues });
      }
      const { dob, selfieBase64 } = parsed.data;
      const nin = (parsed.data.nin || '').trim();
      const bvn = (parsed.data.bvn || '').trim();
      const inferredType =
        parsed.data.ngIdType ??
        (nin && bvn ? 'both' : bvn ? 'bvn' : nin ? 'nin' : null);

      if (!inferredType) {
        return res.status(400).json({ error: 'Provide either an 11-digit BVN or 11-digit NIN.' });
      }
      if ((inferredType === 'bvn' || inferredType === 'both') && !/^\d{11}$/.test(bvn)) {
        return res.status(400).json({ error: 'BVN must be exactly 11 digits.' });
      }
      if ((inferredType === 'nin' || inferredType === 'both') && !/^\d{11}$/.test(nin)) {
        return res.status(400).json({ error: 'NIN must be exactly 11 digits.' });
      }

      const ninMasked = nin ? maskIdentityNumber(nin) : '';
      const bvnMasked = bvn ? maskIdentityNumber(bvn) : '';
      const ninEncrypted = nin ? encryptKycValue(nin) : '';
      const bvnEncrypted = bvn ? encryptKycValue(bvn) : '';
      const ninHash = nin ? hashKycValue(nin) : '';
      const bvnHash = bvn ? hashKycValue(bvn) : '';

      const initialStatus = regionProvider.isConfigured() ? 'in_progress' : 'pending';

      await db.query(
        `INSERT INTO kyc_records (
           user_id, status, kyc_region, ng_id_type, nin_masked, nin_encrypted, nin_hash,
           bvn_masked, bvn_encrypted, bvn_hash, dob, liveness_status, provider, provider_code, rejection_reason
         )
         VALUES ($1, $2, 'NG', $3, $4, $5, $6, $7, $8, $9, $10, 'submitted', $11, '', '')
         ON CONFLICT (user_id) DO UPDATE SET
           status = EXCLUDED.status,
           kyc_region = 'NG',
           ng_id_type = EXCLUDED.ng_id_type,
           nin_masked = EXCLUDED.nin_masked,
           nin_encrypted = EXCLUDED.nin_encrypted,
           nin_hash = EXCLUDED.nin_hash,
           bvn_masked = EXCLUDED.bvn_masked,
           bvn_encrypted = EXCLUDED.bvn_encrypted,
           bvn_hash = EXCLUDED.bvn_hash,
           dob = EXCLUDED.dob,
           liveness_status = 'submitted',
           provider = EXCLUDED.provider,
           provider_code = '',
           rejection_reason = '',
           verified_at = NULL,
           updated_at = NOW()`,
        [
          uid,
          initialStatus,
          inferredType,
          ninMasked,
          ninEncrypted,
          ninHash,
          bvnMasked,
          bvnEncrypted,
          bvnHash,
          dob,
          regionProvider.providerName,
        ],
      );

      await notifications.notifyUser({
        userId: uid,
        email: user.email,
        category: 'kyc_submitted',
        title: 'KYC Verification Submitted',
        message: `Your Nigerian identity verification (${inferredType.toUpperCase()}${bvnMasked ? ` BVN ${bvnMasked}` : ''}${ninMasked ? ` NIN ${ninMasked}` : ''}) and liveness selfie were received.`,
      });

      try {
        const result = await regionProvider.startKyc({
          region: 'NG',
          ngIdType: inferredType,
          bvn,
          nin,
          firstName: user.first_name,
          lastName: user.last_name,
          dob,
          selfieBase64,
        });

        if (result.deferredToReview) {
          await db.query(
            `INSERT INTO audit_logs (user_id, actor_type, actor_email, ip_address, action, resource_type, resource_id, metadata)
             VALUES ($1, 'user', $2, $3, 'kyc_submitted_pending_review', 'kyc_record', $4, $5::jsonb)`,
            [uid, user.email, ip, uid, JSON.stringify({ kycRegion: 'NG', ngIdType: inferredType, dojahConfigured: false })],
          );
          return res.status(202).json({
            status: 'pending',
            kycRegion: 'NG',
            ngIdType: inferredType,
            livenessStatus: 'submitted',
            ninMasked,
            bvnMasked,
            providerCode: '',
            rejectionReason: '',
            dojahConfigured: false,
            message: 'KYC details and liveness capture saved as pending. Configure Dojah keys or approve via Admin Console to enable financial actions.',
          });
        }

        await db.query(
          `UPDATE kyc_records
           SET status = $1,
               liveness_status = $2,
               liveness_confidence = $3,
               provider_reference = $4,
               provider_code = $5,
               rejection_reason = $6,
               verified_at = CASE WHEN $1 = 'verified' THEN NOW() ELSE NULL END,
               updated_at = NOW()
           WHERE user_id = $7`,
          [
            result.status,
            result.livenessStatus,
            result.livenessConfidence,
            result.providerReference,
            result.providerCode,
            result.rejectionReason,
            uid,
          ],
        );
        if (result.status === 'verified') {
          await enqueueHeldSalaryCycles(uid);
        }

        await db.query(
          `INSERT INTO audit_logs (user_id, actor_type, actor_email, ip_address, action, resource_type, resource_id, metadata)
           VALUES ($1, 'user', $2, $3, 'kyc_checked', 'kyc_record', $4, $5::jsonb)`,
          [
            uid,
            user.email,
            ip,
            uid,
            JSON.stringify({
              status: result.status,
              ngIdType: inferredType,
              livenessStatus: result.livenessStatus,
              providerCode: result.providerCode,
            }),
          ],
        );

        await notifications.notifyUser({
          userId: uid,
          email: user.email,
          category: result.status === 'verified' ? 'kyc_verified' : 'kyc_rejected',
          title:
            result.status === 'verified'
              ? 'KYC Verification Approved'
              : result.status === 'requires_review'
                ? 'KYC Requires Additional Review'
                : 'KYC Verification Unsuccessful',
          message:
            result.status === 'verified'
              ? 'Your identity and liveness checks passed. Virtual collection account & disbursements are now enabled.'
              : result.rejectionReason,
        });

        return res.json({
          status: result.status,
          kycRegion: 'NG',
          ngIdType: inferredType,
          livenessStatus: result.livenessStatus,
          livenessConfidence: result.livenessConfidence,
          ninMasked,
          bvnMasked,
          providerCode: result.providerCode,
          rejectionReason: result.rejectionReason,
        });
      } catch (err) {
        if (err instanceof ProviderApiError) {
          await db.query(
            `UPDATE kyc_records
             SET status = 'requires_review',
                 provider_code = $1,
                 rejection_reason = $2,
                 updated_at = NOW()
             WHERE user_id = $3`,
            [err.providerCode, err.message, uid],
          );
        }
        throw err;
      }
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/v1/kyc/callback', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const uid = req.authUser!.id;
      const kycRes = await db.query<{ provider_reference: string; status: string; kyc_region: KycRegion }>(
        `SELECT provider_reference, status, kyc_region FROM kyc_records WHERE user_id = $1`,
        [uid],
      );
      const ref = kycRes.rows[0]?.provider_reference;
      if (!ref) {
        return res.status(400).json({ error: 'No KYC verification reference found for this user.' });
      }
      const provider = verificationRouter.resolve(kycRes.rows[0]?.kyc_region ?? 'NG');
      const statusResult = await provider.getStatus(ref);
      await db.query(
        `UPDATE kyc_records SET status = $1, verified_at = CASE WHEN $1 = 'verified' THEN NOW() ELSE verified_at END, updated_at = NOW() WHERE user_id = $2`,
        [statusResult.status, uid],
      );
      if (statusResult.status === 'verified') {
        await enqueueHeldSalaryCycles(uid);
      }
      res.json({ status: statusResult.status, providerStatus: statusResult.providerStatus });
    } catch (err) {
      next(err);
    }
  });

  // Beneficiaries (Categories + Narration + Verified Bank Resolution + Detail View + In-Use Delete Guard)
  app.get('/api/v1/beneficiaries', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const uid = req.authUser!.id;
      const rows = await db.query(
        `SELECT b.id, b.name, b.category, b.relationship, b.narration, b.bank_code, b.bank_name,
                b.account_number, b.account_name, b.is_verified, b.is_active, b.created_at,
                (SELECT COUNT(*) FROM allocation_rules ar WHERE ar.beneficiary_id = b.id) AS linked_rules_count
         FROM beneficiaries b WHERE b.user_id = $1 ORDER BY b.created_at DESC`,
        [uid],
      );
      res.json({
        beneficiaries: rows.rows.map((b) => ({
          id: b.id,
          name: b.name,
          category: b.category || 'Other',
          relationship: b.relationship,
          narration: b.narration ?? '',
          bankCode: b.bank_code,
          bankName: b.bank_name,
          accountNumber: b.account_number,
          accountNumberMasked: maskIdentityNumber(String(b.account_number)),
          accountName: b.account_name,
          isVerified: Boolean(b.is_verified),
          isActive: b.is_active,
          linkedRulesCount: Number(b.linked_rules_count ?? 0),
          createdAt: b.created_at,
        })),
      });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/v1/beneficiaries/:id', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      if (!isValidUuid(req.params.id)) return res.status(400).json({ error: 'Invalid beneficiary ID' });
      const uid = req.authUser!.id;
      const bRes = await db.query(
        `SELECT id, name, category, relationship, narration, bank_code, bank_name,
                account_number, account_name, is_verified, is_active, created_at
         FROM beneficiaries WHERE id = $1 AND user_id = $2`,
        [req.params.id, uid],
      );
      if (bRes.rows.length === 0) return res.status(404).json({ error: 'Beneficiary not found' });
      const b = bRes.rows[0];

      const [rules, txRes, statsRes] = await Promise.all([
        splitService.loadUserAllocationRules(db, uid),
        db.query(
          `SELECT id, salary_cycle_id, tx_type, destination_label, amount_kobo, currency,
                  status, provider, provider_reference, failure_reason, retry_count, created_at, updated_at
           FROM payment_transactions
           WHERE beneficiary_id = $1 AND user_id = $2
           ORDER BY created_at DESC LIMIT 50`,
          [b.id, uid],
        ),
        db.query<{ total_allocated: string; pending_kobo: string; tx_count: string }>(
          `SELECT
             COALESCE(SUM(amount_kobo) FILTER (WHERE status = 'successful'), 0) AS total_allocated,
             COALESCE(SUM(amount_kobo) FILTER (WHERE status IN ('pending', 'processing', 'unknown', 'reconciliation_required')), 0) AS pending_kobo,
             COUNT(*) AS tx_count
           FROM payment_transactions WHERE beneficiary_id = $1 AND user_id = $2`,
          [b.id, uid],
        ),
      ]);

      const linkedRule = rules.find((r) => r.beneficiaryId === b.id) ?? null;
      const st = statsRes.rows[0];

      res.json({
        beneficiary: {
          id: b.id,
          name: b.name,
          category: b.category || 'Other',
          relationship: b.relationship,
          narration: b.narration ?? '',
          bankCode: b.bank_code,
          bankName: b.bank_name,
          accountNumber: b.account_number,
          accountNumberMasked: maskIdentityNumber(String(b.account_number)),
          accountName: b.account_name,
          isVerified: Boolean(b.is_verified),
          isActive: b.is_active,
          createdAt: b.created_at,
        },
        stats: {
          totalAllocatedKobo: Number(st?.total_allocated ?? 0),
          pendingKobo: Number(st?.pending_kobo ?? 0),
          transferCount: Number(st?.tx_count ?? 0),
        },
        linkedRule,
        transactions: txRes.rows.map(mapTxRow),
      });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/v1/beneficiaries/resolve', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const schema = z.object({
        accountNumber: z.string().regex(/^\d{10}$/, 'NUBAN account number must be 10 digits'),
        bankCode: z.string().trim().min(2).max(20),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: 'Invalid account details for verification', details: parsed.error.issues });
      }
      const resolved = await paymentProvider.resolveBankAccount(
        parsed.data.accountNumber,
        parsed.data.bankCode,
      );
      return res.json({ resolved });
    } catch (err) {
      return next(err);
    }
  });

  const beneficiarySchema = z.object({
    name: z.string().trim().min(2).max(100),
    category: z.enum(BENEFICIARY_CATEGORIES).optional().default('Other'),
    relationship: z.string().trim().max(60).optional().default(''),
    narration: z.string().trim().max(100).optional().default(''),
    bankCode: z.string().trim().min(2).max(20),
    bankName: z.string().trim().min(2).max(100),
    accountNumber: z.string().regex(/^\d{10}$/, 'NUBAN account number must be 10 digits'),
    accountName: z.string().trim().min(2).max(120).optional(),
  });

  app.post('/api/v1/beneficiaries', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const parsed = beneficiarySchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: 'Invalid beneficiary details', details: parsed.error.issues });
      }
      const uid = req.authUser!.id;
      const d = parsed.data;

      let verifiedAccountName = d.accountName || d.name;
      let isVerified = false;
      if (paymentProvider.isConfigured()) {
        const resolved = await paymentProvider.resolveBankAccount(d.accountNumber, d.bankCode);
        verifiedAccountName = resolved.accountName;
        isVerified = true;
      }

      const inserted = await db.query(
        `INSERT INTO beneficiaries (user_id, name, category, relationship, narration, bank_code, bank_name, account_number, account_name, is_verified)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         RETURNING id, name, category, relationship, narration, bank_code, bank_name, account_number, account_name, is_verified, is_active, created_at`,
        [uid, d.name, d.category, d.relationship, d.narration, d.bankCode, d.bankName, d.accountNumber, verifiedAccountName, isVerified],
      );
      const b = inserted.rows[0];
      res.status(201).json({
        beneficiary: {
          id: b.id,
          name: b.name,
          category: b.category,
          relationship: b.relationship,
          narration: b.narration ?? '',
          bankCode: b.bank_code,
          bankName: b.bank_name,
          accountNumber: b.account_number,
          accountNumberMasked: maskIdentityNumber(String(b.account_number)),
          accountName: b.account_name,
          isVerified: Boolean(b.is_verified),
          isActive: b.is_active,
          linkedRulesCount: 0,
          createdAt: b.created_at,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  app.put('/api/v1/beneficiaries/:id', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      if (!isValidUuid(req.params.id)) return res.status(400).json({ error: 'Invalid beneficiary ID' });
      const parsed = beneficiarySchema.partial().extend({ isActive: z.boolean().optional() }).safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: 'Invalid update payload', details: parsed.error.issues });
      }
      const uid = req.authUser!.id;
      const d = parsed.data;

      const curRes = await db.query<{ bank_code: string; account_number: string; account_name: string; is_verified: boolean }>(
        `SELECT bank_code, account_number, account_name, is_verified FROM beneficiaries WHERE id = $1 AND user_id = $2`,
        [req.params.id, uid],
      );
      if (curRes.rows.length === 0) return res.status(404).json({ error: 'Beneficiary not found' });
      const cur = curRes.rows[0];

      let nextAccountName = d.accountName ?? null;
      let nextVerified = cur.is_verified;
      const nextAccountNum = d.accountNumber ?? cur.account_number;
      const nextBankCode = d.bankCode ?? cur.bank_code;

      if ((d.accountNumber || d.bankCode) && paymentProvider.isConfigured()) {
        const resolved = await paymentProvider.resolveBankAccount(nextAccountNum, nextBankCode);
        nextAccountName = resolved.accountName;
        nextVerified = true;
      }

      const updated = await db.query(
        `UPDATE beneficiaries
         SET name = COALESCE($1, name),
             category = COALESCE($2, category),
             relationship = COALESCE($3, relationship),
             narration = COALESCE($4, narration),
             bank_code = COALESCE($5, bank_code),
             bank_name = COALESCE($6, bank_name),
             account_number = COALESCE($7, account_number),
             account_name = COALESCE($8, account_name),
             is_verified = $9,
             is_active = COALESCE($10, is_active),
             updated_at = NOW()
         WHERE id = $11 AND user_id = $12
         RETURNING id, name, category, relationship, narration, bank_code, bank_name, account_number, account_name, is_verified, is_active, created_at`,
        [
          d.name ?? null,
          d.category ?? null,
          d.relationship ?? null,
          d.narration ?? null,
          d.bankCode ?? null,
          d.bankName ?? null,
          d.accountNumber ?? null,
          nextAccountName,
          nextVerified,
          d.isActive ?? null,
          req.params.id,
          uid,
        ],
      );
      const b = updated.rows[0];
      res.json({
        beneficiary: {
          id: b.id,
          name: b.name,
          category: b.category,
          relationship: b.relationship,
          narration: b.narration ?? '',
          bankCode: b.bank_code,
          bankName: b.bank_name,
          accountNumber: b.account_number,
          accountNumberMasked: maskIdentityNumber(String(b.account_number)),
          accountName: b.account_name,
          isVerified: Boolean(b.is_verified),
          isActive: b.is_active,
          createdAt: b.created_at,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  app.delete('/api/v1/beneficiaries/:id', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      if (!isValidUuid(req.params.id)) return res.status(400).json({ error: 'Invalid beneficiary ID' });
      const uid = req.authUser!.id;
      const force = req.query.force === 'true';

      const exists = await db.query<{ id: string }>(
        `SELECT id FROM beneficiaries WHERE id = $1 AND user_id = $2`,
        [req.params.id, uid],
      );
      if (exists.rows.length === 0) return res.status(404).json({ error: 'Beneficiary not found' });

      const ruleCountRes = await db.query<{ cnt: string }>(
        `SELECT COUNT(*) AS cnt FROM allocation_rules WHERE beneficiary_id = $1 AND user_id = $2`,
        [req.params.id, uid],
      );
      const linkedRulesCount = Number(ruleCountRes.rows[0]?.cnt ?? 0);
      if (linkedRulesCount > 0 && !force) {
        return res.status(409).json({
          error: 'This beneficiary is linked to a split rule. Confirm deletion to permanently delete both the beneficiary and its split rule.',
          code: 'DESTINATION_IN_USE',
          linkedRulesCount,
        });
      }

      await db.query(`DELETE FROM beneficiaries WHERE id = $1 AND user_id = $2`, [req.params.id, uid]);
      res.json({ deleted: true });
    } catch (err) {
      next(err);
    }
  });

  // Internal Wallets (multi-wallet + categories + description + detail view + KYC-gated withdrawals + guards)
  app.get('/api/v1/wallets', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const uid = req.authUser!.id;
      const reconciliation = await db.transaction((c) => reconcileUserBalances(c, uid));
      const rows = await db.query(
        `SELECT sw.id, sw.name, sw.category, sw.description, sw.accent_color, sw.target_kobo, sw.balance_kobo, sw.status, sw.created_at,
                (SELECT COUNT(*) FROM allocation_rules ar WHERE ar.savings_wallet_id = sw.id) AS linked_rules_count
         FROM savings_wallets sw WHERE sw.user_id = $1 ORDER BY sw.created_at ASC`,
        [uid],
      );
      const wallets = rows.rows.map((w) => ({
        id: w.id,
        name: w.name,
        category: w.category || 'Savings',
        description: w.description || '',
        accentColor: w.accent_color || 'green',
        targetKobo: Number(w.target_kobo),
        balanceKobo: rows.rows.length === 1 ? reconciliation.savingsKobo : Number(w.balance_kobo),
        status: w.status,
        linkedRulesCount: Number(w.linked_rules_count ?? 0),
        createdAt: w.created_at,
      }));
      res.json({
        wallets,
        totalSavingsKobo: reconciliation.savingsKobo,
        collectionBalanceKobo: reconciliation.collectionKobo,
      });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/v1/wallets/:id', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      if (!isValidUuid(req.params.id)) return res.status(400).json({ error: 'Invalid wallet ID' });
      const uid = req.authUser!.id;
      const wRes = await db.query(
        `SELECT id, name, category, description, accent_color, target_kobo, balance_kobo, status, created_at
         FROM savings_wallets WHERE id = $1 AND user_id = $2`,
        [req.params.id, uid],
      );
      if (wRes.rows.length === 0) return res.status(404).json({ error: 'Wallet not found' });
      const w = wRes.rows[0];

      const [countRes, reconciliation, rules, txRes, statsRes, caRes] = await Promise.all([
        db.query<{ cnt: string }>(`SELECT COUNT(*) AS cnt FROM savings_wallets WHERE user_id = $1`, [uid]),
        db.transaction((c) => reconcileUserBalances(c, uid)),
        splitService.loadUserAllocationRules(db, uid),
        db.query(
          `SELECT id, salary_cycle_id, tx_type, destination_label, amount_kobo, currency,
                  status, provider, provider_reference, failure_reason, retry_count, created_at, updated_at
           FROM payment_transactions
           WHERE savings_wallet_id = $1 AND user_id = $2
           ORDER BY created_at DESC LIMIT 50`,
          [w.id, uid],
        ),
        db.query<{
          allocated_kobo: string;
          moved_back_kobo: string;
          pending_kobo: string;
        }>(
          `SELECT
             COALESCE(SUM(amount_kobo) FILTER (WHERE tx_type = 'savings_transfer' AND status = 'successful'), 0) AS allocated_kobo,
             COALESCE(SUM(amount_kobo) FILTER (WHERE tx_type = 'wallet_withdrawal' AND status = 'successful'), 0) AS moved_back_kobo,
             COALESCE(SUM(amount_kobo) FILTER (WHERE tx_type = 'savings_transfer' AND status IN ('pending', 'processing', 'unknown', 'reconciliation_required')), 0) AS pending_kobo
           FROM payment_transactions WHERE savings_wallet_id = $1 AND user_id = $2`,
          [w.id, uid],
        ),
        db.query(
          `SELECT account_number, bank_name, account_name FROM collection_accounts WHERE user_id = $1`,
          [uid],
        ),
      ]);

      const singleWallet = Number(countRes.rows[0]?.cnt ?? 1) === 1;
      const availableBalanceKobo = singleWallet ? reconciliation.savingsKobo : Number(w.balance_kobo);
      const st = statsRes.rows[0];
      const linkedRule = rules.find((r) => r.savingsWalletId === w.id) ?? null;

      res.json({
        wallet: {
          id: w.id,
          name: w.name,
          category: w.category || 'Savings',
          description: w.description || '',
          accentColor: w.accent_color || 'green',
          targetKobo: Number(w.target_kobo),
          balanceKobo: availableBalanceKobo,
          status: w.status,
          createdAt: w.created_at,
        },
        stats: {
          availableBalanceKobo,
          totalAllocatedKobo: Number(st?.allocated_kobo ?? 0),
          totalMovedBackKobo: Number(st?.moved_back_kobo ?? 0),
          pendingKobo: Number(st?.pending_kobo ?? 0),
        },
        destinationCollectionAccount: caRes.rows[0]
          ? {
              accountNumber: caRes.rows[0].account_number,
              bankName: caRes.rows[0].bank_name,
              accountName: caRes.rows[0].account_name,
            }
          : null,
        linkedRule,
        transactions: txRes.rows.map(mapTxRow),
      });
    } catch (err) {
      next(err);
    }
  });

  const walletSchema = z.object({
    name: z.string().trim().min(2).max(100),
    category: z.enum(WALLET_CATEGORIES).optional().default('Savings'),
    description: z.string().trim().max(200).optional().default(''),
    accentColor: z.enum(WALLET_ACCENT_COLORS).optional().default('green'),
    targetKobo: z.number().int().min(0).max(1_000_000_000_000).optional().default(0),
    status: z.enum(['active', 'paused']).optional().default('active'),
  });

  app.post('/api/v1/wallets', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const parsed = walletSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: 'Invalid wallet details', details: parsed.error.issues });
      }
      const uid = req.authUser!.id;
      const d = parsed.data;
      const inserted = await db.query(
        `INSERT INTO savings_wallets (user_id, name, category, description, accent_color, target_kobo, balance_kobo, status)
         VALUES ($1, $2, $3, $4, $5, $6, 0, $7)
         RETURNING id, name, category, description, accent_color, target_kobo, balance_kobo, status, created_at`,
        [uid, d.name, d.category, d.description, d.accentColor, d.targetKobo, d.status],
      );
      const w = inserted.rows[0];
      res.status(201).json({
        wallet: {
          id: w.id,
          name: w.name,
          category: w.category,
          description: w.description || '',
          accentColor: w.accent_color || 'green',
          targetKobo: Number(w.target_kobo),
          balanceKobo: Number(w.balance_kobo),
          status: w.status,
          linkedRulesCount: 0,
          createdAt: w.created_at,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  app.put('/api/v1/wallets/:id', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      if (!isValidUuid(req.params.id)) return res.status(400).json({ error: 'Invalid wallet ID' });
      const parsed = walletSchema.partial().safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: 'Invalid wallet update', details: parsed.error.issues });
      }
      const uid = req.authUser!.id;
      const d = parsed.data;
      const updated = await db.query(
        `UPDATE savings_wallets
         SET name = COALESCE($1, name),
             category = COALESCE($2, category),
             description = COALESCE($3, description),
             accent_color = COALESCE($4, accent_color),
             target_kobo = COALESCE($5, target_kobo),
             status = COALESCE($6, status),
             updated_at = NOW()
         WHERE id = $7 AND user_id = $8
         RETURNING id, name, category, description, accent_color, target_kobo, balance_kobo, status, created_at`,
        [
          d.name ?? null,
          d.category ?? null,
          d.description ?? null,
          d.accentColor ?? null,
          d.targetKobo ?? null,
          d.status ?? null,
          req.params.id,
          uid,
        ],
      );
      if (updated.rows.length === 0) return res.status(404).json({ error: 'Wallet not found' });
      const w = updated.rows[0];
      res.json({
        wallet: {
          id: w.id,
          name: w.name,
          category: w.category,
          description: w.description || '',
          accentColor: w.accent_color || 'green',
          targetKobo: Number(w.target_kobo),
          balanceKobo: Number(w.balance_kobo),
          status: w.status,
          createdAt: w.created_at,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  app.delete('/api/v1/wallets/:id', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      if (!isValidUuid(req.params.id)) return res.status(400).json({ error: 'Invalid wallet ID' });
      const uid = req.authUser!.id;
      const force = req.query.force === 'true';
      const wRes = await db.query<{ balance_kobo: string }>(
        `SELECT balance_kobo FROM savings_wallets WHERE id = $1 AND user_id = $2`,
        [req.params.id, uid],
      );
      if (wRes.rows.length === 0) return res.status(404).json({ error: 'Wallet not found' });
      if (Number(wRes.rows[0].balance_kobo) > 0) {
        return res.status(409).json({
          error: 'Move remaining wallet funds back to your salary collection account before deleting this wallet.',
          code: 'WALLET_HAS_BALANCE',
        });
      }
      const pendingTxRes = await db.query<{ cnt: string }>(
        `SELECT COUNT(*) AS cnt FROM payment_transactions
         WHERE savings_wallet_id = $1 AND user_id = $2
           AND status IN ('pending', 'processing', 'unknown', 'reconciliation_required')`,
        [req.params.id, uid],
      );
      if (Number(pendingTxRes.rows[0]?.cnt ?? 0) > 0) {
        return res.status(409).json({
          error: 'Wait for pending wallet transactions to settle before deleting this wallet.',
          code: 'WALLET_PENDING_TRANSACTIONS',
        });
      }
      const ruleCountRes = await db.query<{ cnt: string }>(
        `SELECT COUNT(*) AS cnt FROM allocation_rules WHERE savings_wallet_id = $1 AND user_id = $2`,
        [req.params.id, uid],
      );
      const linkedRulesCount = Number(ruleCountRes.rows[0]?.cnt ?? 0);
      if (linkedRulesCount > 0 && !force) {
        return res.status(409).json({
          error: 'This wallet is linked to a split rule. Confirm deletion to permanently remove the wallet and its split rule.',
          code: 'DESTINATION_IN_USE',
          linkedRulesCount,
        });
      }
      await db.query(`DELETE FROM savings_wallets WHERE id = $1 AND user_id = $2`, [req.params.id, uid]);
      res.json({ deleted: true });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/v1/wallets/:id/withdraw-preview', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      if (!isValidUuid(req.params.id)) return res.status(400).json({ error: 'Invalid wallet ID' });
      const uid = req.authUser!.id;
      const amountKobo = Number(req.query.amountKobo || 0);
      if (!Number.isSafeInteger(amountKobo) || amountKobo <= 0) {
        return res.status(400).json({ error: 'amountKobo must be a positive integer.' });
      }
      const [wRes, caRes] = await Promise.all([
        db.query<{ id: string; name: string; balance_kobo: string }>(
          `SELECT id, name, balance_kobo FROM savings_wallets WHERE id = $1 AND user_id = $2`,
          [req.params.id, uid],
        ),
        db.query<{ account_number: string; bank_name: string }>(
          `SELECT account_number, bank_name FROM collection_accounts WHERE user_id = $1`,
          [uid],
        ),
      ]);
      if (wRes.rows.length === 0) return res.status(404).json({ error: 'Wallet not found' });
      const wallet = wRes.rows[0];
      const available = Number(wallet.balance_kobo);
      if (amountKobo > available) {
        return res.status(400).json({ error: 'Requested amount exceeds available wallet balance.' });
      }
      res.json({
        sourceWallet: { id: wallet.id, name: wallet.name, availableBalanceKobo: available },
        destinationAccount: caRes.rows[0]
          ? `${caRes.rows[0].bank_name} (${maskIdentityNumber(caRes.rows[0].account_number)})`
          : 'PaySplit Salary Collection Account',
        amountKobo,
        feeKobo: 0,
        netAmountKobo: amountKobo,
        remainingWalletBalanceKobo: available - amountKobo,
      });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/v1/wallets/:id/withdraw', requireAuth, sensitiveRateLimit, async (req: AuthenticatedRequest, res, next) => {
    try {
      if (!isValidUuid(req.params.id)) return res.status(400).json({ error: 'Invalid wallet ID' });
      const schema = z.object({
        amountKobo: z.number().int().positive(),
        idempotencyKey: z.string().trim().min(4).max(120).optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: 'Withdrawal amount must be a positive integer in kobo.' });
      }
      const headerIdemp = typeof req.headers['idempotency-key'] === 'string' ? req.headers['idempotency-key'] : undefined;
      const result = await splitService.withdrawFromWalletToCollection(
        req.authUser!.id,
        req.params.id,
        parsed.data.amountKobo,
        parsed.data.idempotencyKey || headerIdemp,
      );
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  // Backwards-compatible Savings Wallet endpoints
  app.get('/api/v1/savings', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const uid = req.authUser!.id;
      const reconciliation = await db.transaction((c) => reconcileUserBalances(c, uid));
      const walletRes = await db.query(
        `SELECT id, name, category, target_kobo, balance_kobo, status, created_at
         FROM savings_wallets WHERE user_id = $1 ORDER BY created_at ASC`,
        [uid],
      );
      const w = walletRes.rows[0];
      res.json({
        wallet: w
          ? {
              id: w.id,
              name: w.name,
              category: w.category || 'Savings',
              targetKobo: Number(w.target_kobo),
              balanceKobo: walletRes.rows.length === 1 ? reconciliation.savingsKobo : Number(w.balance_kobo),
              status: w.status,
              createdAt: w.created_at,
            }
          : null,
      });
    } catch (err) {
      next(err);
    }
  });

  app.put('/api/v1/savings', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const schema = z.object({
        name: z.string().trim().min(2).max(100).optional(),
        category: z.enum(WALLET_CATEGORIES).optional(),
        targetKobo: z.number().int().min(0).max(1_000_000_000_000).optional(),
        status: z.enum(['active', 'paused']).optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ error: 'Invalid savings wallet data' });
      const uid = req.authUser!.id;
      const d = parsed.data;
      const firstRes = await db.query<{ id: string }>(
        `SELECT id FROM savings_wallets WHERE user_id = $1 ORDER BY created_at ASC LIMIT 1`,
        [uid],
      );
      if (firstRes.rows.length === 0) return res.status(404).json({ error: 'Wallet not found' });
      const updated = await db.query(
        `UPDATE savings_wallets
         SET name = COALESCE($1, name),
             category = COALESCE($2, category),
             target_kobo = COALESCE($3, target_kobo),
             status = COALESCE($4, status),
             updated_at = NOW()
         WHERE id = $5 AND user_id = $6
         RETURNING id, name, category, target_kobo, balance_kobo, status, created_at`,
        [d.name ?? null, d.category ?? null, d.targetKobo ?? null, d.status ?? null, firstRes.rows[0].id, uid],
      );
      const reconciliation = await db.transaction((c) => reconcileUserBalances(c, uid));
      const w = updated.rows[0];
      res.json({
        wallet: {
          id: w.id,
          name: w.name,
          category: w.category,
          targetKobo: Number(w.target_kobo),
          balanceKobo: reconciliation.savingsKobo,
          status: w.status,
          createdAt: w.created_at,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/v1/savings/transactions', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const uid = req.authUser!.id;
      const rows = await db.query(
        `SELECT id, tx_type, destination_label, amount_kobo, status, provider_reference, created_at
         FROM payment_transactions
         WHERE user_id = $1 AND tx_type IN ('savings_transfer', 'wallet_withdrawal')
         ORDER BY created_at DESC`,
        [uid],
      );
      res.json({ transactions: rows.rows.map(mapTxRow) });
    } catch (err) {
      next(err);
    }
  });

  // Allocation Rules & Preview (max 1 rule per destination, priority 1-10, active/paused/draft lifecycle)
  app.get('/api/v1/rules', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const rules = await splitService.loadUserAllocationRules(db, req.authUser!.id);
      res.json({ rules });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/v1/rules/:id', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      if (!isValidUuid(req.params.id)) return res.status(400).json({ error: 'Invalid rule ID' });
      const uid = req.authUser!.id;
      const rules = await splitService.loadUserAllocationRules(db, uid);
      const rule = rules.find((r) => r.id === req.params.id);
      if (!rule) return res.status(404).json({ error: 'Rule not found' });

      const execRes = await db.query<{
        id: string;
        salary_cycle_id: string;
        amount_kobo: string;
        status: string;
        skip_reason: string;
        created_at: string;
        cycle_ref: string;
        gross_amount_kobo: string;
        received_at: string;
        tx_id: string | null;
        tx_status: string | null;
        provider_reference: string | null;
      }>(
        `SELECT a.id, a.salary_cycle_id, a.amount_kobo, a.status, a.skip_reason, a.created_at,
                sc.provider_reference AS cycle_ref, sc.gross_amount_kobo, sc.received_at,
                pt.id AS tx_id, pt.status AS tx_status, pt.provider_reference
         FROM allocations a
         JOIN salary_cycles sc ON sc.id = a.salary_cycle_id
         LEFT JOIN payment_transactions pt ON pt.allocation_id = a.id
         WHERE a.allocation_rule_id = $1 AND a.user_id = $2
         ORDER BY a.created_at DESC LIMIT 50`,
        [rule.id, uid],
      );

      const totalAllocatedKobo = execRes.rows
        .filter((e) => e.status === 'completed')
        .reduce((acc, e) => acc + Number(e.amount_kobo), 0);

      res.json({
        rule,
        totalAllocatedKobo,
        executions: execRes.rows.map((e) => ({
          id: e.id,
          salaryCycleId: e.salary_cycle_id,
          cycleReference: e.cycle_ref,
          cycleGrossAmountKobo: Number(e.gross_amount_kobo),
          amountKobo: Number(e.amount_kobo),
          status: e.status,
          skipReason: e.skip_reason ?? '',
          paymentTransactionId: e.tx_id,
          transferStatus: e.tx_status,
          providerReference: e.provider_reference,
          executedAt: e.created_at,
        })),
      });
    } catch (err) {
      next(err);
    }
  });

  const ruleSchema = z.object({
    name: z.string().trim().min(2).max(100),
    destinationType: z.enum(['beneficiary', 'savings']),
    beneficiaryId: z.string().uuid().nullable().optional(),
    savingsWalletId: z.string().uuid().nullable().optional(),
    ruleType: z.enum(['fixed', 'percentage']),
    fixedAmountKobo: z.number().int().positive().nullable().optional(),
    percentageBps: z.number().int().min(1).max(10000).nullable().optional(),
    priority: z.number().int().min(1, 'Priority must be between 1 and 10').max(10, 'Priority must be between 1 and 10').default(1),
    isActive: z.boolean().optional(),
    status: z.enum(['active', 'paused', 'draft']).optional(),
  });

  app.post('/api/v1/rules', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const parsed = ruleSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: 'Invalid allocation rule', details: parsed.error.issues });
      }
      const uid = req.authUser!.id;
      const d = parsed.data;
      const resolvedStatus: 'active' | 'paused' | 'draft' =
        d.status ?? (d.isActive === false ? 'paused' : 'active');
      const resolvedIsActive = resolvedStatus === 'active';

      let savingsWalletId: string | null = null;
      let beneficiaryId: string | null = null;

      if (d.destinationType === 'savings') {
        if (d.savingsWalletId) {
          const sw = await db.query<{ id: string }>(
            `SELECT id FROM savings_wallets WHERE id = $1 AND user_id = $2`,
            [d.savingsWalletId, uid],
          );
          if (sw.rows.length === 0) return res.status(404).json({ error: 'Selected wallet not found.' });
          savingsWalletId = sw.rows[0].id;
        } else {
          const sw = await db.query<{ id: string }>(
            `SELECT id FROM savings_wallets WHERE user_id = $1 ORDER BY created_at ASC LIMIT 1`,
            [uid],
          );
          savingsWalletId = sw.rows[0]?.id ?? null;
          if (!savingsWalletId) return res.status(400).json({ error: 'Savings wallet not found' });
        }

        const dupWallet = await db.query<{ id: string }>(
          `SELECT id FROM allocation_rules WHERE user_id = $1 AND savings_wallet_id = $2`,
          [uid, savingsWalletId],
        );
        if (dupWallet.rows.length > 0) {
          return res.status(409).json({
            error: 'Only one split rule is allowed per wallet destination. Edit or delete the existing rule instead.',
            code: 'RULE_EXISTS_FOR_DESTINATION',
            existingRuleId: dupWallet.rows[0].id,
          });
        }
      } else {
        if (!d.beneficiaryId) {
          return res.status(400).json({ error: 'Beneficiary is required for beneficiary rules.' });
        }
        const ben = await db.query<{ id: string }>(
          `SELECT id FROM beneficiaries WHERE id = $1 AND user_id = $2`,
          [d.beneficiaryId, uid],
        );
        if (ben.rows.length === 0) {
          return res.status(404).json({ error: 'Selected beneficiary does not exist.' });
        }
        beneficiaryId = ben.rows[0].id;

        const dupBen = await db.query<{ id: string }>(
          `SELECT id FROM allocation_rules WHERE user_id = $1 AND beneficiary_id = $2`,
          [uid, beneficiaryId],
        );
        if (dupBen.rows.length > 0) {
          return res.status(409).json({
            error: 'Only one split rule is allowed per beneficiary destination. Edit or delete the existing rule instead.',
            code: 'RULE_EXISTS_FOR_DESTINATION',
            existingRuleId: dupBen.rows[0].id,
          });
        }
      }

      if (d.ruleType === 'fixed' && (!d.fixedAmountKobo || d.fixedAmountKobo <= 0)) {
        return res.status(400).json({ error: 'Fixed rule requires a positive kobo amount.' });
      }
      if (d.ruleType === 'percentage' && (!d.percentageBps || d.percentageBps <= 0 || d.percentageBps > 10000)) {
        return res.status(400).json({ error: 'Percentage rule requires 1 to 10000 basis points.' });
      }

      if (resolvedIsActive && d.ruleType === 'percentage') {
        const existingRules = await splitService.loadUserAllocationRules(db, uid);
        const currentBps = existingRules
          .filter((r) => r.isActive && r.ruleType === 'percentage')
          .reduce((acc, r) => acc + (r.percentageBps ?? 0), 0);
        if (currentBps + (d.percentageBps ?? 0) > 10_000) {
          return res.status(400).json({
            error: 'Active percentage rules cannot exceed 100% combined.',
          });
        }
      }

      const inserted = await db.query<{ id: string }>(
        `INSERT INTO allocation_rules (
           user_id, name, destination_type, beneficiary_id, savings_wallet_id,
           rule_type, fixed_amount_kobo, percentage_bps, priority, is_active, status
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         RETURNING id`,
        [
          uid,
          d.name,
          d.destinationType,
          beneficiaryId,
          savingsWalletId,
          d.ruleType,
          d.ruleType === 'fixed' ? d.fixedAmountKobo : null,
          d.ruleType === 'percentage' ? d.percentageBps : null,
          d.priority,
          resolvedIsActive,
          resolvedStatus,
        ],
      );

      const rules = await splitService.loadUserAllocationRules(db, uid);
      res.status(201).json({
        rule: rules.find((r) => r.id === inserted.rows[0].id),
        rules,
      });
    } catch (err) {
      next(err);
    }
  });

  app.put('/api/v1/rules/:id', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      if (!isValidUuid(req.params.id)) return res.status(400).json({ error: 'Invalid rule ID' });
      const parsed = ruleSchema.partial().safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: 'Invalid rule update', details: parsed.error.issues });
      }
      const uid = req.authUser!.id;
      const existingRes = await db.query<{
        id: string;
        name: string;
        destination_type: 'beneficiary' | 'savings';
        beneficiary_id: string | null;
        savings_wallet_id: string | null;
        rule_type: 'fixed' | 'percentage';
        fixed_amount_kobo: string | null;
        percentage_bps: number | null;
        priority: number;
        is_active: boolean;
        status: 'active' | 'paused' | 'draft' | null;
      }>(`SELECT * FROM allocation_rules WHERE id = $1 AND user_id = $2`, [req.params.id, uid]);

      if (existingRes.rows.length === 0) return res.status(404).json({ error: 'Rule not found' });
      const cur = existingRes.rows[0];
      const d = parsed.data;

      const nextRuleType = d.ruleType ?? cur.rule_type;
      const nextDestType = d.destinationType ?? cur.destination_type;
      const curStatus = cur.status || (cur.is_active ? 'active' : 'paused');
      const nextStatus: 'active' | 'paused' | 'draft' =
        d.status ?? (d.isActive !== undefined ? (d.isActive ? 'active' : 'paused') : curStatus);
      const nextIsActive = nextStatus === 'active';

      let nextBenId = cur.beneficiary_id;
      let nextSavId = cur.savings_wallet_id;

      if (nextDestType === 'savings') {
        nextBenId = null;
        if (d.savingsWalletId) {
          const sw = await db.query<{ id: string }>(
            `SELECT id FROM savings_wallets WHERE id = $1 AND user_id = $2`,
            [d.savingsWalletId, uid],
          );
          if (sw.rows.length === 0) return res.status(404).json({ error: 'Wallet not found' });
          nextSavId = sw.rows[0].id;
        } else if (!nextSavId) {
          const sw = await db.query<{ id: string }>(
            `SELECT id FROM savings_wallets WHERE user_id = $1 ORDER BY created_at ASC LIMIT 1`,
            [uid],
          );
          nextSavId = sw.rows[0]?.id ?? null;
        }
        if (nextSavId) {
          const dupWallet = await db.query<{ id: string }>(
            `SELECT id FROM allocation_rules WHERE user_id = $1 AND savings_wallet_id = $2 AND id <> $3`,
            [uid, nextSavId, req.params.id],
          );
          if (dupWallet.rows.length > 0) {
            return res.status(409).json({
              error: 'Only one split rule is allowed per wallet destination.',
              code: 'RULE_EXISTS_FOR_DESTINATION',
              existingRuleId: dupWallet.rows[0].id,
            });
          }
        }
      } else {
        nextSavId = null;
        if (d.beneficiaryId) {
          const ben = await db.query<{ id: string }>(`SELECT id FROM beneficiaries WHERE id = $1 AND user_id = $2`, [
            d.beneficiaryId,
            uid,
          ]);
          if (ben.rows.length === 0) return res.status(404).json({ error: 'Beneficiary not found' });
          nextBenId = ben.rows[0].id;
        }
        if (!nextBenId) {
          return res.status(400).json({ error: 'Beneficiary is required for beneficiary rules.' });
        }
        const dupBen = await db.query<{ id: string }>(
          `SELECT id FROM allocation_rules WHERE user_id = $1 AND beneficiary_id = $2 AND id <> $3`,
          [uid, nextBenId, req.params.id],
        );
        if (dupBen.rows.length > 0) {
          return res.status(409).json({
            error: 'Only one split rule is allowed per beneficiary destination.',
            code: 'RULE_EXISTS_FOR_DESTINATION',
            existingRuleId: dupBen.rows[0].id,
          });
        }
      }

      const nextFixed =
        nextRuleType === 'fixed'
          ? d.fixedAmountKobo ?? (cur.fixed_amount_kobo ? Number(cur.fixed_amount_kobo) : null)
          : null;
      const nextBps =
        nextRuleType === 'percentage'
          ? d.percentageBps ?? cur.percentage_bps
          : null;

      if (nextRuleType === 'fixed' && (!nextFixed || nextFixed <= 0)) {
        return res.status(400).json({ error: 'Fixed rule requires a positive kobo amount.' });
      }
      if (nextRuleType === 'percentage' && (!nextBps || nextBps <= 0 || nextBps > 10_000)) {
        return res.status(400).json({ error: 'Percentage rule requires 1 to 10000 basis points.' });
      }

      if (nextIsActive && nextRuleType === 'percentage') {
        const existingRules = await splitService.loadUserAllocationRules(db, uid);
        const otherBps = existingRules
          .filter((r) => r.id !== cur.id && r.isActive && r.ruleType === 'percentage')
          .reduce((acc, r) => acc + (r.percentageBps ?? 0), 0);
        if (otherBps + (nextBps ?? 0) > 10_000) {
          return res.status(400).json({
            error: 'Active percentage rules cannot exceed 100% combined.',
          });
        }
      }

      await db.query(
        `UPDATE allocation_rules
         SET name = $1, destination_type = $2, beneficiary_id = $3, savings_wallet_id = $4,
             rule_type = $5, fixed_amount_kobo = $6, percentage_bps = $7, priority = $8, is_active = $9, status = $10,
             updated_at = NOW()
         WHERE id = $11 AND user_id = $12`,
        [
          d.name ?? cur.name,
          nextDestType,
          nextBenId,
          nextSavId,
          nextRuleType,
          nextFixed,
          nextBps,
          d.priority ?? cur.priority,
          nextIsActive,
          nextStatus,
          req.params.id,
          uid,
        ],
      );

      const rules = await splitService.loadUserAllocationRules(db, uid);
      res.json({ rule: rules.find((r) => r.id === req.params.id), rules });
    } catch (err) {
      next(err);
    }
  });

  app.delete('/api/v1/rules/:id', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      if (!isValidUuid(req.params.id)) return res.status(400).json({ error: 'Invalid rule ID' });
      const del = await db.query(`DELETE FROM allocation_rules WHERE id = $1 AND user_id = $2 RETURNING id`, [
        req.params.id,
        req.authUser!.id,
      ]);
      if (del.rows.length === 0) return res.status(404).json({ error: 'Rule not found' });
      res.json({ deleted: true });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/v1/allocations/preview', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const schema = z.object({
        grossSalaryKobo: z.number().int().positive(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: 'grossSalaryKobo must be a positive integer.' });
      }
      const rules = await splitService.loadUserAllocationRules(db, req.authUser!.id);
      const preview = calculateAllocations(parsed.data.grossSalaryKobo, rules);
      res.json(preview);
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/v1/allocations/eligible', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const uid = req.authUser!.id;
      const [cyclesRes, rules, reconciliation] = await Promise.all([
        db.query<{
          id: string;
          provider_reference: string;
          gross_amount_kobo: string;
          status: string;
          received_at: string;
        }>(
          `SELECT id, provider_reference, gross_amount_kobo, status, received_at
           FROM salary_cycles
           WHERE user_id = $1 AND status IN ('received', 'partially_completed', 'failed')
           ORDER BY received_at ASC`,
          [uid],
        ),
        splitService.loadUserAllocationRules(db, uid),
        db.transaction((c) => reconcileUserBalances(c, uid)),
      ]);
      const nextCycle = cyclesRes.rows[0] ?? null;
      const preview = nextCycle
        ? calculateAllocations(Number(nextCycle.gross_amount_kobo), rules)
        : null;
      res.json({
        eligibleCycles: cyclesRes.rows.map((c) => ({
          id: c.id,
          providerReference: c.provider_reference,
          grossAmountKobo: Number(c.gross_amount_kobo),
          status: c.status,
          receivedAt: c.received_at,
        })),
        collectionBalanceKobo: reconciliation.collectionKobo,
        nextCyclePreview: preview,
      });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/v1/allocations/run-now', requireAuth, sensitiveRateLimit, async (req: AuthenticatedRequest, res, next) => {
    try {
      const uid = req.authUser!.id;
      await assertUserKycVerified(uid, 'manual_split_execution', 'salary_cycle', '', getClientIp(req));

      const requestedCycleId =
        typeof req.body?.salaryCycleId === 'string' && isValidUuid(req.body.salaryCycleId)
          ? req.body.salaryCycleId
          : null;

      const cycleRes = requestedCycleId
        ? await db.query<{ id: string }>(
            `SELECT id FROM salary_cycles WHERE id = $1 AND user_id = $2`,
            [requestedCycleId, uid],
          )
        : await db.query<{ id: string }>(
            `SELECT id FROM salary_cycles
             WHERE user_id = $1 AND status IN ('received', 'partially_completed', 'failed')
             ORDER BY received_at ASC LIMIT 1`,
            [uid],
          );

      if (cycleRes.rows.length === 0) {
        return res.status(409).json({
          error: 'No eligible unsplit or pending salary deposit is available to process.',
          code: 'NO_ELIGIBLE_CYCLE',
        });
      }

      const result = await splitService.processSalaryCycle(cycleRes.rows[0].id, uid, 'manual');
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  // Salary Cycles
  app.get('/api/v1/salary-cycles', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const rows = await db.query(
        `SELECT id, provider_reference, sender_name, sender_bank, gross_amount_kobo,
                allocated_amount_kobo, remaining_amount_kobo, status, failure_reason, received_at, processed_at
         FROM salary_cycles WHERE user_id = $1 ORDER BY received_at DESC`,
        [req.authUser!.id],
      );
      res.json({ cycles: rows.rows.map(mapCycleRow) });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/v1/salary-cycles/:id', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      if (!isValidUuid(req.params.id)) return res.status(400).json({ error: 'Invalid cycle ID' });
      const uid = req.authUser!.id;
      const cycleRes = await db.query(
        `SELECT id, provider_reference, sender_name, sender_bank, gross_amount_kobo,
                allocated_amount_kobo, remaining_amount_kobo, status, failure_reason, received_at, processed_at
         FROM salary_cycles WHERE id = $1 AND user_id = $2`,
        [req.params.id, uid],
      );
      if (cycleRes.rows.length === 0) return res.status(404).json({ error: 'Salary cycle not found' });

      const allocRes = await db.query(
        `SELECT a.id, a.rule_name, a.destination_type, a.rule_type, a.percentage_bps,
                a.amount_kobo, a.priority, a.status, a.skip_reason, pt.id AS payment_transaction_id,
                pt.status AS transfer_status, pt.provider_reference, pt.failure_reason, pt.retry_count
         FROM allocations a
         LEFT JOIN payment_transactions pt ON pt.allocation_id = a.id
         WHERE a.salary_cycle_id = $1 AND a.user_id = $2
         ORDER BY a.priority ASC`,
        [req.params.id, uid],
      );

      res.json({
        cycle: mapCycleRow(cycleRes.rows[0]),
        allocations: allocRes.rows.map((a) => ({
          id: a.id,
          ruleName: a.rule_name,
          destinationType: a.destination_type,
          ruleType: a.rule_type,
          percentageBps: a.percentage_bps,
          amountKobo: Number(a.amount_kobo),
          priority: Number(a.priority),
          status: a.status,
          skipReason: a.skip_reason ?? '',
          paymentTransactionId: a.payment_transaction_id,
          transferStatus: a.transfer_status,
          providerReference: a.provider_reference,
          failureReason: a.failure_reason,
          retryCount: Number(a.retry_count ?? 0),
        })),
      });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/v1/salary-cycles/:id/process', requireAuth, sensitiveRateLimit, async (req: AuthenticatedRequest, res, next) => {
    try {
      if (!isValidUuid(req.params.id)) return res.status(400).json({ error: 'Invalid cycle ID' });
      const result = await splitService.processSalaryCycle(req.params.id, req.authUser!.id, 'manual');
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  // Transactions, Search/Pagination & Receipts (JSON + PDF)
  app.get('/api/v1/transactions', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const uid = req.authUser!.id;
      const status = typeof req.query.status === 'string' ? req.query.status.trim() : '';
      const txType = typeof req.query.txType === 'string' ? req.query.txType.trim() : '';
      const scope = typeof req.query.scope === 'string' ? req.query.scope.trim() : '';
      const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
      const from = typeof req.query.from === 'string' ? req.query.from.trim() : '';
      const to = typeof req.query.to === 'string' ? req.query.to.trim() : '';
      const limit = Math.min(100, Math.max(1, Number(req.query.limit || 25) || 25));
      const offset = Math.max(0, Number(req.query.offset || 0) || 0);

      const clauses = ['user_id = $1'];
      const params: unknown[] = [uid];

      if (status) {
        params.push(status);
        clauses.push(`status = $${params.length}`);
      }
      if (txType) {
        params.push(txType);
        clauses.push(`tx_type = $${params.length}`);
      }
      if (scope === 'wallet') {
        clauses.push(`tx_type IN ('savings_transfer', 'wallet_withdrawal')`);
      } else if (scope === 'beneficiary') {
        clauses.push(`tx_type IN ('beneficiary_transfer', 'reversal')`);
      }
      if (q) {
        params.push(`%${q}%`);
        clauses.push(`(destination_label ILIKE $${params.length} OR COALESCE(provider_reference, '') ILIKE $${params.length} OR tx_type ILIKE $${params.length})`);
      }
      if (from) {
        params.push(from);
        clauses.push(`created_at >= $${params.length}::timestamptz`);
      }
      if (to) {
        params.push(to);
        clauses.push(`created_at <= $${params.length}::timestamptz`);
      }

      const whereSql = clauses.join(' AND ');
      const countRes = await db.query<{ cnt: string }>(
        `SELECT COUNT(*) AS cnt FROM payment_transactions WHERE ${whereSql}`,
        params,
      );
      const total = Number(countRes.rows[0]?.cnt ?? 0);

      const pageParams = [...params, limit, offset];
      const rows = await db.query(
        `SELECT id, salary_cycle_id, tx_type, destination_label, amount_kobo, currency,
                status, provider, provider_reference, failure_reason, retry_count, created_at, updated_at
         FROM payment_transactions
         WHERE ${whereSql}
         ORDER BY created_at DESC
         LIMIT $${pageParams.length - 1} OFFSET $${pageParams.length}`,
        pageParams,
      );

      res.json({ transactions: rows.rows.map(mapTxRow), total, limit, offset });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/v1/transactions/:id', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      if (!isValidUuid(req.params.id)) return res.status(400).json({ error: 'Invalid transaction ID' });
      const uid = req.authUser!.id;
      const txRes = await db.query(
        `SELECT pt.*, lt.reference AS ledger_reference
         FROM payment_transactions pt
         LEFT JOIN ledger_transactions lt ON lt.id = pt.ledger_transaction_id
         WHERE pt.id = $1 AND pt.user_id = $2`,
        [req.params.id, uid],
      );
      if (txRes.rows.length === 0) return res.status(404).json({ error: 'Transaction not found' });
      const tx = txRes.rows[0];

      let ledgerEntries: Array<Record<string, unknown>> = [];
      if (tx.ledger_transaction_id) {
        const entriesRes = await db.query(
          `SELECT le.direction, le.amount_kobo, fa.account_type
           FROM ledger_entries le
           JOIN financial_accounts fa ON fa.id = le.financial_account_id
           WHERE le.ledger_transaction_id = $1`,
          [tx.ledger_transaction_id],
        );
        ledgerEntries = entriesRes.rows.map((e) => ({
          accountType: e.account_type,
          direction: e.direction,
          amountKobo: Number(e.amount_kobo),
        }));
      }

      res.json({
        transaction: {
          ...mapTxRow(tx),
          idempotencyKey: tx.idempotency_key,
          ledgerReference: tx.ledger_reference,
          ledgerEntries,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/v1/transactions/:id/reverse', requireAuth, sensitiveRateLimit, async (req: AuthenticatedRequest, res, next) => {
    try {
      if (!isValidUuid(req.params.id)) return res.status(400).json({ error: 'Invalid transaction ID' });
      await splitService.reverseFailedTransferToCollection(req.params.id, req.authUser!.id);
      res.json({ reversed: true });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/v1/transactions/:id/receipt', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      if (!isValidUuid(req.params.id)) return res.status(400).json({ error: 'Invalid transaction ID' });
      const uid = req.authUser!.id;
      const format = req.query.format === 'pdf' ? 'pdf' : 'json';
      const txRes = await db.query(
        `SELECT pt.*, u.first_name, u.last_name, u.email
         FROM payment_transactions pt
         JOIN users u ON u.id = pt.user_id
         WHERE pt.id = $1 AND pt.user_id = $2`,
        [req.params.id, uid],
      );
      if (txRes.rows.length === 0) return res.status(404).json({ error: 'Transaction not found' });
      const t = txRes.rows[0];
      const receipt = {
        receiptNumber: `PS-RCT-${String(t.id).slice(0, 8).toUpperCase()}`,
        issuedAt: new Date().toISOString(),
        accountHolder: `${String(t.first_name || '')} ${String(t.last_name || '')}`.trim() || String(t.email || ''),
        accountEmail: String(t.email || ''),
        transactionId: String(t.id),
        providerReference: String(t.provider_reference || t.idempotency_key),
        txType: String(t.tx_type),
        destination: String(t.destination_label),
        amountKobo: Number(t.amount_kobo),
        formattedAmount: formatNgnFromKobo(Number(t.amount_kobo)),
        currency: String(t.currency || 'NGN'),
        status: String(t.status),
        provider: String(t.provider || 'paystack'),
        timestamp: String(t.created_at),
      };

      if (format === 'pdf') {
        const pdfBuffer = await generateReceiptPdfBuffer(receipt);
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `attachment; filename="paysplit-receipt-${String(t.id).slice(0, 8)}.pdf"`);
        return res.send(pdfBuffer);
      }

      return res.json({ receipt });
    } catch (err) {
      next(err);
    }
  });

  // Statements (JSON, CSV, or PDF download)
  app.get('/api/v1/statements', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const uid = req.authUser!.id;
      const format = req.query.format === 'csv' ? 'csv' : req.query.format === 'pdf' ? 'pdf' : 'json';
      const from = typeof req.query.from === 'string' ? req.query.from.trim() : '';
      const to = typeof req.query.to === 'string' ? req.query.to.trim() : '';

      const clauses = ['user_id = $1'];
      const params: unknown[] = [uid];
      if (from) {
        params.push(from);
        clauses.push(`created_at >= $${params.length}::timestamptz`);
      }
      if (to) {
        params.push(to);
        clauses.push(`created_at <= $${params.length}::timestamptz`);
      }

      const [reconciliation, userRes, rows] = await Promise.all([
        db.transaction((c) => reconcileUserBalances(c, uid)),
        db.query<{ first_name: string; last_name: string; email: string }>(
          `SELECT first_name, last_name, email FROM users WHERE id = $1`,
          [uid],
        ),
        db.query(
          `SELECT id, tx_type, destination_label, amount_kobo, currency, status, provider_reference, created_at
           FROM payment_transactions WHERE ${clauses.join(' AND ')} ORDER BY created_at DESC`,
          params,
        ),
      ]);

      const generatedAt = new Date().toISOString();

      if (format === 'csv') {
        const header = 'Transaction ID,Date,Type,Destination,Amount (NGN),Status,Reference\n';
        const lines = rows.rows.map((r) => {
          const ngn = (Number(r.amount_kobo) / 100).toFixed(2);
          return [
            r.id,
            new Date(String(r.created_at)).toISOString(),
            r.tx_type,
            `"${String(r.destination_label).replaceAll('"', '""')}"`,
            ngn,
            r.status,
            r.provider_reference || '',
          ].join(',');
        });
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', 'attachment; filename="paysplit-statement.csv"');
        return res.send(header + lines.join('\n'));
      }

      if (format === 'pdf') {
        const u = userRes.rows[0];
        const pdfBuffer = await generateStatementPdfBuffer({
          accountHolder: u ? `${u.first_name} ${u.last_name}`.trim() || u.email : 'PaySplit User',
          accountEmail: u?.email || '',
          generatedAt,
          fromDate: from || undefined,
          toDate: to || undefined,
          reconciliation,
          transactions: rows.rows.map((r) => ({
            id: String(r.id),
            txType: String(r.tx_type),
            destinationLabel: String(r.destination_label),
            amountKobo: Number(r.amount_kobo),
            status: String(r.status),
            providerReference: String(r.provider_reference || ''),
            createdAt: String(r.created_at),
          })),
        });
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', 'attachment; filename="paysplit-statement.pdf"');
        return res.send(pdfBuffer);
      }

      return res.json({
        generatedAt,
        reconciliation,
        transactions: rows.rows.map(mapTxRow),
      });
    } catch (err) {
      next(err);
    }
  });

  // Notifications
  app.get('/api/v1/notifications', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const rows = await db.query(
        `SELECT id, category, title, message, read_at, email_status, created_at
         FROM notifications WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50`,
        [req.authUser!.id],
      );
      res.json({
        notifications: rows.rows.map((n) => ({
          id: n.id,
          category: n.category,
          title: n.title,
          message: n.message,
          readAt: n.read_at,
          emailStatus: n.email_status,
          createdAt: n.created_at,
        })),
      });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/v1/notifications/:id/read', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      if (!isValidUuid(req.params.id)) return res.status(400).json({ error: 'Invalid notification ID' });
      await db.query(`UPDATE notifications SET read_at = NOW() WHERE id = $1 AND user_id = $2`, [
        req.params.id,
        req.authUser!.id,
      ]);
      res.json({ success: true });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/v1/notifications/read-all', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      await db.query(`UPDATE notifications SET read_at = NOW() WHERE user_id = $1 AND read_at IS NULL`, [
        req.authUser!.id,
      ]);
      res.json({ success: true });
    } catch (err) {
      next(err);
    }
  });

  // Audit logs
  app.get('/api/v1/audit-logs', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const rows = await db.query(
        `SELECT id, actor_type, actor_email, ip_address, action, resource_type, resource_id, metadata, created_at
         FROM audit_logs WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50`,
        [req.authUser!.id],
      );
      res.json({ logs: rows.rows });
    } catch (err) {
      next(err);
    }
  });

  // Admin Authentication & Compliance Portal (isolated from user authentication)
  const requireAdmin = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      const authHeader = req.headers.authorization;
      if (!authHeader || !authHeader.startsWith('Bearer ')) {
        return res.status(401).json({ error: 'Admin authentication required' });
      }
      const token = authHeader.slice('Bearer '.length).trim();
      const payload = verifyLocalToken(token);
      if (!payload) {
        return res.status(401).json({ error: 'Invalid or expired admin token' });
      }
      if (payload.role !== 'admin') {
        return res.status(403).json({ error: 'Admin privileges required' });
      }

      if (payload.sub !== 'env-admin') {
        const aRes = await db.query<{
          id: string;
          email: string;
          display_name: string;
          token_version: number;
        }>(`SELECT id, email, display_name, token_version FROM admin_accounts WHERE id = $1`, [payload.sub]);
        if (aRes.rows.length === 0) {
          return res.status(401).json({ error: 'Admin account not found' });
        }
        if ((payload.tokenVersion ?? 1) !== Number(aRes.rows[0].token_version ?? 1)) {
          return res.status(401).json({ error: 'Admin session revoked. Please sign in again.' });
        }
      }

      req.authUser = {
        id: payload.sub,
        authProvider: 'local',
        authProviderId: payload.sub,
        email: payload.email,
        firstName: 'Admin',
        lastName: 'Operator',
      };
      return next();
    } catch {
      return res.status(401).json({ error: 'Admin authentication verification failed' });
    }
  };

  app.get('/api/v1/admin/status', async (_req, res, next) => {
    try {
      const passcodeEnvConfigured = Boolean(process.env.ADMIN_PASSCODE?.trim());
      const countRes = await db.query<{ cnt: string }>(`SELECT COUNT(*) AS cnt FROM admin_accounts`);
      const count = Number(countRes.rows[0]?.cnt ?? 0);
      res.json({
        passcodeEnvConfigured,
        bootstrapped: passcodeEnvConfigured || count > 0,
      });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/v1/admin/bootstrap', authRateLimit, async (req, res, next) => {
    try {
      if (process.env.NODE_ENV === 'production') {
        return res.status(404).json({ error: 'Admin bootstrap is disabled in production.' });
      }
      if (process.env.DEV_ADMIN_BOOTSTRAP?.trim() !== 'true') {
        return res.status(403).json({ error: 'Development admin bootstrap is not enabled.' });
      }
      if (process.env.ADMIN_PASSCODE?.trim()) {
        return res.status(409).json({ error: 'Admin access is already configured via ADMIN_PASSCODE.' });
      }
      const schema = z.object({
        email: z.string().email().max(255),
        password: z.string().min(10, 'Admin password must be at least 10 characters').max(128),
        displayName: z.string().trim().min(2).max(80).optional().default('PaySplit Admin'),
        firstName: z.string().trim().min(1).max(80).optional(),
        lastName: z.string().trim().min(1).max(80).optional(),
        phone: z.string().trim().max(20).optional().default(''),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: 'Invalid admin setup payload', details: parsed.error.issues });
      }
      const email = parsed.data.email.toLowerCase();
      const passwordHash = await hashPassword(parsed.data.password);
      const splitParts = parsed.data.displayName.split(/\s+/);
      const firstName = parsed.data.firstName || splitParts[0] || 'PaySplit';
      const lastName = parsed.data.lastName || splitParts.slice(1).join(' ') || 'Admin';
      const displayName = parsed.data.displayName || `${firstName} ${lastName}`.trim();
      const admin = await db.transaction(async (client) => {
        await client.query('LOCK TABLE admin_accounts IN EXCLUSIVE MODE');
        const existing = await client.query<{ cnt: string }>('SELECT COUNT(*) AS cnt FROM admin_accounts');
        if (Number(existing.rows[0]?.cnt ?? 0) > 0) return null;
        const inserted = await client.query<{
          id: string;
          email: string;
          display_name: string;
          first_name: string;
          last_name: string;
          phone: string;
          token_version: number;
        }>(
          `INSERT INTO admin_accounts (email, password_hash, display_name, first_name, last_name, phone, token_version)
           VALUES ($1, $2, $3, $4, $5, $6, 1)
           RETURNING id, email, display_name, first_name, last_name, phone, token_version`,
          [email, passwordHash, displayName, firstName, lastName, parsed.data.phone],
        );
        return inserted.rows[0] ?? null;
      });
      if (!admin) {
        return res.status(409).json({ error: 'An admin account has already been claimed.' });
      }
      const token = signLocalToken({
        sub: admin.id,
        email: admin.email,
        role: 'admin',
        tokenVersion: Number(admin.token_version ?? 1),
      });
      res.status(201).json({
        token,
        admin: {
          id: admin.id,
          email: admin.email,
          displayName: admin.display_name,
          firstName: admin.first_name,
          lastName: admin.last_name,
          phone: admin.phone,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/v1/admin/login', authRateLimit, async (req, res, next) => {
    try {
      const schema = z.object({
        email: z.string().email().optional(),
        passcode: z.string().min(1),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: 'Invalid admin credentials format' });
      }

      const envPasscode = process.env.ADMIN_PASSCODE?.trim();
      if (envPasscode) {
        const expectedHash = crypto.createHash('sha256').update(envPasscode).digest();
        const providedHash = crypto.createHash('sha256').update(parsed.data.passcode).digest();
        if (!crypto.timingSafeEqual(expectedHash, providedHash)) {
          return res.status(401).json({ error: 'Invalid admin passcode' });
        }
        const adminEmail = parsed.data.email?.toLowerCase() || 'admin@paysplit.local';
        const token = signLocalToken({ sub: 'env-admin', email: adminEmail, role: 'admin', tokenVersion: 1 });
        return res.json({
          token,
          admin: { id: 'env-admin', email: adminEmail, displayName: 'PaySplit Compliance Admin' },
        });
      }

      const adminRes = parsed.data.email
        ? await db.query<{ id: string; email: string; password_hash: string; display_name: string; token_version: number }>(
            `SELECT id, email, password_hash, display_name, token_version FROM admin_accounts WHERE email = $1`,
            [parsed.data.email.toLowerCase()],
          )
        : await db.query<{ id: string; email: string; password_hash: string; display_name: string; token_version: number }>(
            `SELECT id, email, password_hash, display_name, token_version FROM admin_accounts ORDER BY created_at ASC LIMIT 1`,
          );

      const admin = adminRes.rows[0];
      if (!admin || !(await verifyPassword(parsed.data.passcode, admin.password_hash))) {
        return res.status(401).json({ error: 'Invalid admin credentials' });
      }
      const token = signLocalToken({
        sub: admin.id,
        email: admin.email,
        role: 'admin',
        tokenVersion: Number(admin.token_version ?? 1),
      });
      return res.json({
        token,
        admin: { id: admin.id, email: admin.email, displayName: admin.display_name },
      });
    } catch (err) {
      return next(err);
    }
  });

  app.post('/api/v1/admin/logout', requireAdmin, async (req: AuthenticatedRequest, res) => {
    if (req.authUser?.id && req.authUser.id !== 'env-admin') {
      await db.query(
        `UPDATE admin_accounts SET token_version = token_version + 1, updated_at = NOW() WHERE id = $1`,
        [req.authUser.id],
      ).catch(() => undefined);
    }
    res.json({ success: true });
  });

  app.post('/api/v1/admin/forgot-password', authRateLimit, async (req, res, next) => {
    try {
      if (process.env.ADMIN_PASSCODE?.trim()) {
        return res.status(400).json({ error: 'Admin password is managed by ADMIN_PASSCODE env variable.' });
      }
      const schema = z.object({ email: z.string().email() });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ error: 'Valid admin email required' });

      const email = parsed.data.email.toLowerCase();
      const aRes = await db.query<{ id: string; email: string }>(
        `SELECT id, email FROM admin_accounts WHERE email = $1`,
        [email],
      );
      let sandboxResetToken: string | undefined;
      if (aRes.rows.length > 0) {
        const resetToken = generateResetToken();
        await db.query(
          `UPDATE admin_accounts
           SET password_reset_token_hash = $1,
               password_reset_expires_at = NOW() + INTERVAL '30 minutes',
               updated_at = NOW()
           WHERE id = $2`,
          [hashKycValue(resetToken), aRes.rows[0].id],
        );
        if (!notifications.isEmailConfigured() && process.env.NODE_ENV !== 'production') {
          sandboxResetToken = resetToken;
        }
      }
      return res.json({
        sent: true,
        ...(sandboxResetToken ? { sandboxResetToken } : {}),
        message: 'If that admin account exists, reset instructions were generated.',
      });
    } catch (err) {
      return next(err);
    }
  });

  app.post('/api/v1/admin/reset-password', authRateLimit, async (req, res, next) => {
    try {
      const schema = z.object({
        email: z.string().email(),
        resetToken: z.string().trim().min(12).max(128),
        newPassword: z.string().min(10, 'Admin password must be at least 10 characters').max(128),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: 'Invalid admin password reset payload', details: parsed.error.issues });
      }
      const email = parsed.data.email.toLowerCase();
      const aRes = await db.query<{
        id: string;
        password_reset_token_hash: string;
        password_reset_expires_at: string | null;
      }>(`SELECT id, password_reset_token_hash, password_reset_expires_at FROM admin_accounts WHERE email = $1`, [
        email,
      ]);
      const admin = aRes.rows[0];
      const expired =
        !admin?.password_reset_expires_at ||
        new Date(admin.password_reset_expires_at).getTime() <= Date.now();
      if (
        !admin ||
        !admin.password_reset_token_hash ||
        expired ||
        !timingSafeHexEquals(hashKycValue(parsed.data.resetToken), admin.password_reset_token_hash)
      ) {
        return res.status(400).json({ error: 'Invalid or expired admin reset token.' });
      }

      const passwordHash = await hashPassword(parsed.data.newPassword);
      await db.query(
        `UPDATE admin_accounts
         SET password_hash = $1,
             password_reset_token_hash = '',
             password_reset_expires_at = NULL,
             token_version = token_version + 1,
             updated_at = NOW()
         WHERE id = $2`,
        [passwordHash, admin.id],
      );
      return res.json({ reset: true });
    } catch (err) {
      return next(err);
    }
  });

  app.get('/api/v1/admin/me', requireAdmin, async (req: AuthenticatedRequest, res, next) => {
    try {
      if (req.authUser!.id === 'env-admin') {
        return res.json({
          admin: {
            id: 'env-admin',
            email: req.authUser!.email,
            displayName: 'PaySplit Compliance Admin',
            firstName: 'Compliance',
            lastName: 'Admin',
            phone: '',
            managedByEnv: true,
          },
        });
      }
      const aRes = await db.query<{
        id: string;
        email: string;
        display_name: string;
        first_name: string;
        last_name: string;
        phone: string;
        created_at: string;
      }>(
        `SELECT id, email, display_name, first_name, last_name, phone, created_at FROM admin_accounts WHERE id = $1`,
        [req.authUser!.id],
      );
      const a = aRes.rows[0];
      return res.json({
        admin: {
          id: a.id,
          email: a.email,
          displayName: a.display_name,
          firstName: a.first_name || a.display_name.split(/\s+/)[0] || '',
          lastName: a.last_name || a.display_name.split(/\s+/).slice(1).join(' ') || '',
          phone: a.phone || '',
          createdAt: a.created_at,
          managedByEnv: false,
        },
      });
    } catch (err) {
      return next(err);
    }
  });

  app.put('/api/v1/admin/me', requireAdmin, async (req: AuthenticatedRequest, res, next) => {
    try {
      if (req.authUser!.id === 'env-admin') {
        return res.status(400).json({ error: 'Environment-managed admin profile cannot be modified via API.' });
      }
      const schema = z
        .object({
          displayName: z.string().trim().min(2).max(80).optional(),
          firstName: z.string().trim().min(1).max(80).optional(),
          lastName: z.string().trim().min(1).max(80).optional(),
          phone: z.string().trim().max(20).optional(),
          currentPassword: z.string().optional(),
          newPassword: z.string().min(10, 'Admin password must be at least 10 characters').max(128).optional(),
          confirmPassword: z.string().optional(),
        })
        .refine(
          (d) => d.confirmPassword === undefined || d.confirmPassword === d.newPassword,
          { message: 'New passwords do not match', path: ['confirmPassword'] },
        );
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({
          error: parsed.error.issues[0]?.message || 'Invalid admin profile update',
          details: parsed.error.issues,
        });
      }
      const curAdminRes = await db.query<{
        password_hash: string;
        first_name: string;
        last_name: string;
        display_name: string;
      }>(`SELECT password_hash, first_name, last_name, display_name FROM admin_accounts WHERE id = $1`, [
        req.authUser!.id,
      ]);
      const curAdmin = curAdminRes.rows[0];
      if (!curAdmin) return res.status(404).json({ error: 'Admin account not found' });

      if (parsed.data.newPassword && parsed.data.currentPassword !== undefined) {
        if (!(await verifyPassword(parsed.data.currentPassword, curAdmin.password_hash))) {
          return res.status(401).json({ error: 'Current password is incorrect.' });
        }
      }

      const nextFirst = parsed.data.firstName ?? curAdmin.first_name;
      const nextLast = parsed.data.lastName ?? curAdmin.last_name;
      const computedDisplayName =
        parsed.data.displayName ??
        (parsed.data.firstName || parsed.data.lastName ? `${nextFirst} ${nextLast}`.trim() : null);

      const passwordHash = parsed.data.newPassword ? await hashPassword(parsed.data.newPassword) : null;
      const updated = await db.query<{
        id: string;
        email: string;
        display_name: string;
        first_name: string;
        last_name: string;
        phone: string;
      }>(
        `UPDATE admin_accounts
         SET display_name = COALESCE($1, display_name),
             first_name = COALESCE($2, first_name),
             last_name = COALESCE($3, last_name),
             phone = COALESCE($4, phone),
             password_hash = COALESCE($5, password_hash),
             updated_at = NOW()
         WHERE id = $6
         RETURNING id, email, display_name, first_name, last_name, phone`,
        [
          computedDisplayName,
          parsed.data.firstName ?? null,
          parsed.data.lastName ?? null,
          parsed.data.phone ?? null,
          passwordHash,
          req.authUser!.id,
        ],
      );
      const a = updated.rows[0];
      return res.json({
        admin: {
          id: a.id,
          email: a.email,
          displayName: a.display_name,
          firstName: a.first_name,
          lastName: a.last_name,
          phone: a.phone,
        },
      });
    } catch (err) {
      return next(err);
    }
  });

  async function computeAdminOverview() {
    const [userCountsRes, salarySumRes, recentUsersRes, recentCyclesRes] = await Promise.all([
      db.query<{
        total_users: string;
        verified_users: string;
        unverified_users: string;
        pending_review_users: string;
      }>(
        `SELECT
           COUNT(*) AS total_users,
           COUNT(*) FILTER (WHERE COALESCE(k.status, 'unverified') = 'verified') AS verified_users,
           COUNT(*) FILTER (WHERE COALESCE(k.status, 'unverified') <> 'verified') AS unverified_users,
           COUNT(*) FILTER (WHERE COALESCE(k.status, 'unverified') IN ('pending', 'requires_review', 'in_progress')) AS pending_review_users
         FROM users u
         LEFT JOIN kyc_records k ON k.user_id = u.id`,
      ),
      db.query<{ total_salary_paid_kobo: string; total_cycles: string }>(
        `SELECT COALESCE(SUM(gross_amount_kobo), 0) AS total_salary_paid_kobo, COUNT(*) AS total_cycles FROM salary_cycles`,
      ),
      db.query(
        `SELECT u.id, u.email, u.first_name, u.last_name, COALESCE(k.status, 'unverified') AS kyc_status, u.created_at
         FROM users u LEFT JOIN kyc_records k ON k.user_id = u.id
         ORDER BY u.created_at DESC LIMIT 6`,
      ),
      db.query(
        `SELECT sc.id, sc.user_id, sc.provider_reference, sc.gross_amount_kobo, sc.status, sc.received_at,
                u.first_name, u.last_name, u.email
         FROM salary_cycles sc
         JOIN users u ON u.id = sc.user_id
         ORDER BY sc.received_at DESC LIMIT 6`,
      ),
    ]);
    const uc = userCountsRes.rows[0];
    const ss = salarySumRes.rows[0];
    return {
      totalUsers: Number(uc?.total_users ?? 0),
      verifiedUsers: Number(uc?.verified_users ?? 0),
      unverifiedUsers: Number(uc?.unverified_users ?? 0),
      pendingReviewUsers: Number(uc?.pending_review_users ?? 0),
      totalSalaryPaidKobo: Number(ss?.total_salary_paid_kobo ?? 0),
      totalCycles: Number(ss?.total_cycles ?? 0),
      recentUsers: recentUsersRes.rows.map((u) => ({
        id: u.id,
        email: u.email,
        firstName: u.first_name,
        lastName: u.last_name,
        kycStatus: u.kyc_status,
        createdAt: u.created_at,
      })),
      recentSalaryPayments: recentCyclesRes.rows.map((c) => ({
        id: c.id,
        userId: c.user_id,
        userName: `${c.first_name || ''} ${c.last_name || ''}`.trim() || String(c.email),
        userEmail: c.email,
        providerReference: c.provider_reference,
        grossAmountKobo: Number(c.gross_amount_kobo),
        status: c.status,
        receivedAt: c.received_at,
      })),
    };
  }

  app.get('/api/v1/admin/overview', requireAdmin, async (_req, res, next) => {
    try {
      const overview = await computeAdminOverview();
      res.json({ overview });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/v1/admin/transactions', requireAdmin, async (req, res, next) => {
    try {
      const status = typeof req.query.status === 'string' ? req.query.status.trim() : '';
      const txType = typeof req.query.txType === 'string' ? req.query.txType.trim() : '';
      const userId = typeof req.query.userId === 'string' && isValidUuid(req.query.userId) ? req.query.userId : '';
      const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
      const from = typeof req.query.from === 'string' ? req.query.from.trim() : '';
      const to = typeof req.query.to === 'string' ? req.query.to.trim() : '';
      const limit = Math.min(100, Math.max(1, Number(req.query.limit || 25) || 25));
      const offset = Math.max(0, Number(req.query.offset || 0) || 0);

      const clauses: string[] = [];
      const params: unknown[] = [];

      if (status) {
        params.push(status);
        clauses.push(`pt.status = $${params.length}`);
      }
      if (txType) {
        params.push(txType);
        clauses.push(`pt.tx_type = $${params.length}`);
      }
      if (userId) {
        params.push(userId);
        clauses.push(`pt.user_id = $${params.length}`);
      }
      if (q) {
        params.push(`%${q}%`);
        clauses.push(
          `(pt.destination_label ILIKE $${params.length} OR COALESCE(pt.provider_reference, '') ILIKE $${params.length} OR u.email ILIKE $${params.length} OR u.first_name ILIKE $${params.length})`,
        );
      }
      if (from) {
        params.push(from);
        clauses.push(`pt.created_at >= $${params.length}::timestamptz`);
      }
      if (to) {
        params.push(to);
        clauses.push(`pt.created_at <= $${params.length}::timestamptz`);
      }

      const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
      const [countRes, rows] = await Promise.all([
        db.query<{ cnt: string }>(
          `SELECT COUNT(*) AS cnt FROM payment_transactions pt JOIN users u ON u.id = pt.user_id ${whereSql}`,
          params,
        ),
        db.query(
          `SELECT pt.id, pt.user_id, pt.salary_cycle_id, pt.tx_type, pt.destination_label,
                  pt.amount_kobo, pt.currency, pt.status, pt.provider, pt.provider_reference,
                  pt.failure_reason, pt.retry_count, pt.created_at, pt.updated_at,
                  u.email AS user_email, u.first_name AS user_first_name, u.last_name AS user_last_name
           FROM payment_transactions pt
           JOIN users u ON u.id = pt.user_id
           ${whereSql}
           ORDER BY pt.created_at DESC
           LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
          [...params, limit, offset],
        ),
      ]);

      res.json({
        total: Number(countRes.rows[0]?.cnt ?? 0),
        limit,
        offset,
        transactions: rows.rows.map((r) => ({
          ...mapTxRow(r),
          userId: r.user_id,
          userEmail: r.user_email,
          userName: `${r.user_first_name || ''} ${r.user_last_name || ''}`.trim() || String(r.user_email),
        })),
      });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/v1/admin/test-runs', requireAdmin, async (_req, res, next) => {
    try {
      const rows = await db.query<{
        id: string;
        user_id: string;
        actor_email: string;
        resource_id: string;
        metadata: { reference?: string; amountKobo?: number } | null;
        created_at: string;
        user_email: string;
        first_name: string;
        last_name: string;
        cycle_status: string | null;
        allocated_amount_kobo: string | null;
        remaining_amount_kobo: string | null;
      }>(
        `SELECT al.id, al.user_id, al.actor_email, al.resource_id, al.metadata, al.created_at,
                u.email AS user_email, u.first_name, u.last_name,
                sc.status AS cycle_status, sc.allocated_amount_kobo, sc.remaining_amount_kobo
         FROM audit_logs al
         JOIN users u ON u.id = al.user_id
         LEFT JOIN salary_cycles sc ON sc.id::text = al.resource_id
         WHERE al.action = 'admin_test_salary_payin'
         ORDER BY al.created_at DESC LIMIT 40`,
      );
      res.json({
        testRuns: rows.rows.map((r) => ({
          id: r.id,
          userId: r.user_id,
          targetUserName: `${r.first_name || ''} ${r.last_name || ''}`.trim() || r.user_email,
          targetUserEmail: r.user_email,
          adminEmail: r.actor_email,
          salaryCycleId: r.resource_id,
          reference: r.metadata?.reference ?? '',
          amountKobo: Number(r.metadata?.amountKobo ?? 0),
          cycleStatus: r.cycle_status ?? 'unknown',
          allocatedAmountKobo: Number(r.allocated_amount_kobo ?? 0),
          remainingAmountKobo: Number(r.remaining_amount_kobo ?? 0),
          createdAt: r.created_at,
        })),
      });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/v1/admin/users', requireAdmin, async (req, res, next) => {
    try {
      const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
      const kycStatus = typeof req.query.kycStatus === 'string' ? req.query.kycStatus.trim() : '';
      const limit = Math.min(100, Math.max(1, Number(req.query.limit || 50) || 50));
      const offset = Math.max(0, Number(req.query.offset || 0) || 0);

      const clauses: string[] = [];
      const params: unknown[] = [];

      if (q) {
        params.push(`%${q}%`);
        clauses.push(`(u.email ILIKE $${params.length} OR u.first_name ILIKE $${params.length} OR u.last_name ILIKE $${params.length})`);
      }
      if (kycStatus) {
        params.push(kycStatus);
        clauses.push(`COALESCE(k.status, 'unverified') = $${params.length}`);
      }

      const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
      const pageParams = [...params, limit, offset];

      const [overview, rows] = await Promise.all([
        computeAdminOverview(),
        db.query(
          `SELECT
             u.id, u.email, u.first_name, u.last_name, u.phone, u.country, u.email_verified,
             u.onboarding_completed, u.created_at,
             k.status AS kyc_status, k.kyc_region, k.ng_id_type, k.nin_masked, k.bvn_masked,
             k.document_type, k.document_masked, k.liveness_status, k.rejection_reason, k.verified_at,
             ca.account_number AS collection_account_number, ca.bank_name AS collection_bank_name, ca.status AS collection_status,
             (SELECT COUNT(*) FROM savings_wallets sw WHERE sw.user_id = u.id) AS wallet_count,
             (SELECT COUNT(*) FROM beneficiaries b WHERE b.user_id = u.id) AS beneficiary_count,
             (SELECT COUNT(*) FROM allocation_rules ar WHERE ar.user_id = u.id) AS rule_count,
             (SELECT COUNT(*) FROM salary_cycles sc WHERE sc.user_id = u.id) AS cycle_count
           FROM users u
           LEFT JOIN kyc_records k ON k.user_id = u.id
           LEFT JOIN collection_accounts ca ON ca.user_id = u.id
           ${whereSql}
           ORDER BY u.created_at DESC
           LIMIT $${pageParams.length - 1} OFFSET $${pageParams.length}`,
          pageParams,
        ),
      ]);

      res.json({
        overview,
        users: rows.rows.map((r) => {
          const ks = String(r.kyc_status ?? 'unverified');
          const cs = r.collection_status ?? null;
          return {
            id: r.id,
            email: r.email,
            firstName: r.first_name,
            lastName: r.last_name,
            phone: r.phone,
            country: r.country,
            emailVerified: Boolean(r.email_verified),
            onboardingCompleted: Boolean(r.onboarding_completed),
            createdAt: r.created_at,
            kycStatus: ks,
            kycRegion: r.kyc_region ?? 'NG',
            ngIdType: r.ng_id_type ?? 'both',
            ninMasked: r.nin_masked ?? '',
            bvnMasked: r.bvn_masked ?? '',
            documentType: r.document_type ?? '',
            documentMasked: r.document_masked ?? '',
            livenessStatus: r.liveness_status ?? 'not_started',
            rejectionReason: r.rejection_reason ?? '',
            verifiedAt: r.verified_at,
            collectionAccountNumber: r.collection_account_number ?? null,
            collectionBankName: r.collection_bank_name ?? null,
            collectionStatus: cs,
            isEligibleForTestPayin: ks === 'verified' && cs === 'active',
            walletCount: Number(r.wallet_count ?? 0),
            beneficiaryCount: Number(r.beneficiary_count ?? 0),
            ruleCount: Number(r.rule_count ?? 0),
            cycleCount: Number(r.cycle_count ?? 0),
          };
        }),
      });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/v1/admin/users/:id', requireAdmin, async (req, res, next) => {
    try {
      if (!isValidUuid(req.params.id)) return res.status(400).json({ error: 'Invalid user ID' });
      const uid = req.params.id;
      const userRes = await db.query(
        `SELECT id, email, first_name, last_name, phone, country, email_verified, onboarding_completed, created_at
         FROM users WHERE id = $1`,
        [uid],
      );
      if (userRes.rows.length === 0) return res.status(404).json({ error: 'User not found' });

      const [kycRes, caRes, spRes, walletsRes, bensRes, rules, cyclesRes, allocsRes, reconciliation] =
        await Promise.all([
          db.query(
            `SELECT status, kyc_region, ng_id_type, provider_code, nin_masked, bvn_masked, document_type, document_masked,
                    dob, liveness_status, liveness_confidence, provider, rejection_reason, verified_at, updated_at
             FROM kyc_records WHERE user_id = $1`,
            [uid],
          ),
          db.query(
            `SELECT id, provider, account_number, account_name, bank_name, bank_slug, status, created_at
             FROM collection_accounts WHERE user_id = $1`,
            [uid],
          ),
          db.query(
            `SELECT employer_name, expected_salary_kobo, pay_day_of_month, auto_split_enabled, next_expected_date
             FROM salary_profiles WHERE user_id = $1`,
            [uid],
          ),
          db.query(
            `SELECT id, name, category, target_kobo, balance_kobo, status, created_at
             FROM savings_wallets WHERE user_id = $1 ORDER BY created_at ASC`,
            [uid],
          ),
          db.query(
            `SELECT id, name, category, relationship, bank_code, bank_name, account_number, account_name, is_verified, is_active
             FROM beneficiaries WHERE user_id = $1 ORDER BY created_at DESC`,
            [uid],
          ),
          splitService.loadUserAllocationRules(db, uid),
          db.query(
            `SELECT id, provider_reference, sender_name, sender_bank, gross_amount_kobo,
                    allocated_amount_kobo, remaining_amount_kobo, status, failure_reason, received_at, processed_at
             FROM salary_cycles WHERE user_id = $1 ORDER BY received_at DESC LIMIT 20`,
            [uid],
          ),
          db.query(
            `SELECT a.id, a.salary_cycle_id, a.rule_name, a.destination_type, a.rule_type,
                    a.percentage_bps, a.amount_kobo, a.priority, a.status, a.skip_reason,
                    pt.status AS transfer_status, pt.provider_reference, pt.failure_reason
             FROM allocations a
             LEFT JOIN payment_transactions pt ON pt.allocation_id = a.id
             WHERE a.user_id = $1
             ORDER BY a.created_at DESC, a.priority ASC`,
            [uid],
          ),
          db.transaction((c) => reconcileUserBalances(c, uid)),
        ]);

      const u = userRes.rows[0];
      const k = kycRes.rows[0];
      res.json({
        user: {
          id: u.id,
          email: u.email,
          firstName: u.first_name,
          lastName: u.last_name,
          phone: u.phone,
          country: u.country,
          emailVerified: Boolean(u.email_verified),
          onboardingCompleted: Boolean(u.onboarding_completed),
          createdAt: u.created_at,
        },
        kyc: k
          ? {
              status: k.status,
              kycRegion: k.kyc_region,
              ngIdType: k.ng_id_type ?? 'both',
              providerCode: k.provider_code ?? '',
              ninMasked: k.nin_masked,
              bvnMasked: k.bvn_masked,
              documentType: k.document_type,
              documentMasked: k.document_masked,
              dob: k.dob,
              livenessStatus: k.liveness_status,
              livenessConfidence: k.liveness_confidence !== null ? Number(k.liveness_confidence) : null,
              provider: k.provider,
              rejectionReason: k.rejection_reason,
              verifiedAt: k.verified_at,
              updatedAt: k.updated_at,
            }
          : null,
        collectionAccount: caRes.rows[0] ?? null,
        salaryProfile: spRes.rows[0] ?? null,
        reconciliation,
        wallets: walletsRes.rows.map((w) => ({
          id: w.id,
          name: w.name,
          category: w.category || 'Savings',
          targetKobo: Number(w.target_kobo),
          balanceKobo: walletsRes.rows.length === 1 ? reconciliation.savingsKobo : Number(w.balance_kobo),
          status: w.status,
          createdAt: w.created_at,
        })),
        beneficiaries: bensRes.rows.map((b) => ({
          id: b.id,
          name: b.name,
          category: b.category || 'Other',
          relationship: b.relationship,
          bankCode: b.bank_code,
          bankName: b.bank_name,
          accountNumberMasked: maskIdentityNumber(String(b.account_number)),
          accountName: b.account_name,
          isVerified: Boolean(b.is_verified),
          isActive: b.is_active,
        })),
        rules,
        cycles: cyclesRes.rows.map((c) => ({
          ...mapCycleRow(c),
          allocations: allocsRes.rows
            .filter((a) => a.salary_cycle_id === c.id)
            .map((a) => ({
              id: a.id,
              ruleName: a.rule_name,
              destinationType: a.destination_type,
              ruleType: a.rule_type,
              percentageBps: a.percentage_bps,
              amountKobo: Number(a.amount_kobo),
              priority: Number(a.priority),
              status: a.status,
              skipReason: a.skip_reason ?? '',
              transferStatus: a.transfer_status,
              providerReference: a.provider_reference,
              failureReason: a.failure_reason,
            })),
        })),
      });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/v1/admin/users/:id/kyc', requireAdmin, async (req: AuthenticatedRequest, res, next) => {
    try {
      if (!isValidUuid(req.params.id)) return res.status(400).json({ error: 'Invalid user ID' });
      const schema = z.object({
        status: z.enum(KYC_STATUS_VALUES),
        rejectionReason: z.string().trim().max(300).optional().default(''),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: 'Invalid KYC decision payload', details: parsed.error.issues });
      }
      const uid = req.params.id;
      const { status, rejectionReason } = parsed.data;
      if ((status === 'rejected' || status === 'reverification_required') && !rejectionReason) {
        return res.status(400).json({ error: 'Please provide a reason when rejecting or requesting re-verification.' });
      }

      const uRes = await db.query<{ email: string }>(`SELECT email FROM users WHERE id = $1`, [uid]);
      if (uRes.rows.length === 0) return res.status(404).json({ error: 'User not found' });

      await db.query(
        `INSERT INTO kyc_records (user_id, status, liveness_status, rejection_reason, verified_at)
         VALUES ($1, $2, CASE WHEN $2 = 'verified' THEN 'passed' ELSE 'submitted' END, $3, CASE WHEN $2 = 'verified' THEN NOW() ELSE NULL END)
         ON CONFLICT (user_id) DO UPDATE SET
           status = EXCLUDED.status,
           liveness_status = CASE WHEN EXCLUDED.status = 'verified' THEN 'passed' ELSE kyc_records.liveness_status END,
           rejection_reason = EXCLUDED.rejection_reason,
           verified_at = CASE WHEN EXCLUDED.status = 'verified' THEN NOW() ELSE NULL END,
           updated_at = NOW()`,
        [uid, status, status === 'verified' ? '' : rejectionReason],
      );
      if (status === 'verified') {
        await enqueueHeldSalaryCycles(uid);
      }

      await db.query(
        `INSERT INTO audit_logs (user_id, actor_type, actor_email, ip_address, action, resource_type, resource_id, metadata)
         VALUES ($1, 'admin', $2, $3, 'admin_kyc_decision', 'kyc_record', $4, $5::jsonb)`,
        [uid, req.authUser!.email, getClientIp(req), uid, JSON.stringify({ status, rejectionReason })],
      );

      await notifications.notifyUser({
        userId: uid,
        email: uRes.rows[0].email,
        category: status === 'verified' ? 'kyc_verified' : 'kyc_rejected',
        title: status === 'verified' ? 'KYC Approved' : 'KYC Status Updated',
        message:
          status === 'verified'
            ? 'Compliance review completed. Your PaySplit account is verified and disbursements are enabled.'
            : `Your KYC status was updated to ${status.replace('_', ' ')}${rejectionReason ? `: ${rejectionReason}` : '.'}`,
      });

      res.json({ userId: uid, status, rejectionReason: status === 'verified' ? '' : rejectionReason });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/v1/admin/users/:id/test-payin', requireAdmin, sensitiveRateLimit, async (req: AuthenticatedRequest, res, next) => {
    try {
      if (!isValidUuid(req.params.id)) return res.status(400).json({ error: 'Invalid user ID' });
      const schema = z.object({
        amountKobo: z.number().int().positive().max(1_000_000_000_000),
        senderName: z.string().trim().min(2).max(100).optional().default('Sandbox Employer Payroll'),
        senderBank: z.string().trim().min(2).max(100).optional().default('Sandbox Clearing Bank'),
        triggerAutoSplit: z.boolean().optional().default(true),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: 'Invalid test pay-in payload', details: parsed.error.issues });
      }
      const uid = req.params.id;
      const kycRes = await db.query<{ status: string }>(`SELECT status FROM kyc_records WHERE user_id = $1`, [uid]);
      const kycStatus = kycRes.rows[0]?.status ?? 'unverified';
      if (kycStatus !== 'verified') {
        return res.status(403).json({
          error: 'Sandbox salary pay-in for split testing requires a KYC-verified user.',
          code: 'KYC_NOT_VERIFIED',
          kycStatus,
        });
      }

      const caRes = await db.query<{ id: string; account_number: string; status: string }>(
        `SELECT id, account_number, status FROM collection_accounts WHERE user_id = $1`,
        [uid],
      );
      if (caRes.rows.length === 0 || caRes.rows[0].status !== 'active') {
        return res.status(400).json({
          error: 'User must have an active dedicated collection account before receiving a test salary pay-in.',
        });
      }

      const reference = `ADMIN_PAYIN_${Date.now()}_${crypto.randomInt(1000, 9999)}`;
      const result = await splitService.recordIncomingSalaryPayment({
        userId: uid,
        collectionAccountId: caRes.rows[0].id,
        providerReference: reference,
        grossAmountKobo: parsed.data.amountKobo,
        senderName: parsed.data.senderName,
        senderBank: parsed.data.senderBank,
        triggerAutoSplit: parsed.data.triggerAutoSplit,
      });

      await db.query(
        `INSERT INTO audit_logs (user_id, actor_type, actor_email, ip_address, action, resource_type, resource_id, metadata)
         VALUES ($1, 'admin', $2, $3, 'admin_test_salary_payin', 'salary_cycle', $4, $5::jsonb)`,
        [
          uid,
          req.authUser!.email,
          getClientIp(req),
          result.salaryCycleId,
          JSON.stringify({ reference, amountKobo: parsed.data.amountKobo }),
        ],
      );

      const reconciliation = await db.transaction((c) => reconcileUserBalances(c, uid));
      res.status(201).json({ ...result, reference, reconciliation });
    } catch (err) {
      next(err);
    }
  });

  // Payment Webhook (Paystack HMAC-SHA512 + retry-safe idempotency + KYC gating + official transaction verify)
  app.post('/api/v1/webhooks/payments', async (req: AuthenticatedRequest, res, next) => {
    let webhookId: string | undefined;
    try {
      const sig =
        (req.headers['x-paystack-signature'] as string | undefined) ||
        (req.headers['paystack-signature'] as string | undefined);
      const rawBody = req.rawBody ?? JSON.stringify(req.body ?? {});

      if (!paymentProvider.verifyWebhookSignature(rawBody, sig)) {
        return res.status(401).json({ error: 'Invalid webhook signature' });
      }

      const event = req.body as {
        event?: string;
        data?: {
          id?: number | string;
          reference?: string;
          amount?: number;
          reason?: string;
          transfer_code?: string;
          authorization?: {
            receiver_bank_account_number?: string;
            sender_name?: string;
            sender_bank?: string;
          };
        };
      };

      const eventType = event.event || 'unknown';
      const eventId = `${eventType}:${event.data?.reference || event.data?.id || ''}`;

      if (!event.data?.reference && !event.data?.id) {
        return res.status(400).json({ error: 'Malformed webhook event' });
      }

      const inserted = await db.query<{ id: string }>(
        `INSERT INTO webhook_events (provider, provider_event_id, event_type, signature_valid, payload, status)
         VALUES ($1, $2, $3, TRUE, $4::jsonb, 'received')
         ON CONFLICT (provider, provider_event_id) DO NOTHING
         RETURNING id`,
        [paymentProvider.providerName, eventId, eventType, JSON.stringify(event)],
      );

      webhookId = inserted.rows[0]?.id;
      if (!webhookId) {
        // Allow retry ONLY if previous delivery failed transiently
        const retryClaim = await db.query<{ id: string }>(
          `UPDATE webhook_events
           SET status = 'received', error_message = ''
           WHERE provider = $1 AND provider_event_id = $2 AND status = 'failed'
           RETURNING id`,
          [paymentProvider.providerName, eventId],
        );
        if (retryClaim.rows.length === 0) {
          return res.status(200).json({ received: true, duplicate: true });
        }
        webhookId = retryClaim.rows[0].id;
      }

      let webhookStatus: 'processed' | 'ignored' = 'processed';
      let webhookError = '';

      if (eventType === 'charge.success' && event.data?.reference) {
        const verified = await paymentProvider.verifyIncomingPayment(event.data.reference);
        const receiverAcc =
          verified.receiverAccountNumber || event.data.authorization?.receiver_bank_account_number || '';
        const isDedicatedChannel = verified.channel === 'dedicated_nuban';

        if (verified.status === 'success' && isDedicatedChannel && receiverAcc) {
          const caRes = await db.query<{ id: string; user_id: string }>(
            `SELECT id, user_id FROM collection_accounts
             WHERE account_number = $1 AND status = 'active'`,
            [receiverAcc],
          );

          if (caRes.rows.length > 0) {
            const targetUid = caRes.rows[0].user_id;
            const kycRes = await db.query<{ status: string }>(
              `SELECT status FROM kyc_records WHERE user_id = $1`,
              [targetUid],
            );
            const kycStatus = kycRes.rows[0]?.status ?? 'unverified';
            await splitService.recordIncomingSalaryPayment({
              userId: targetUid,
              collectionAccountId: caRes.rows[0].id,
              providerReference: verified.reference,
              grossAmountKobo: verified.amountKobo,
              senderName: verified.senderName,
              senderBank: verified.senderBank,
              receivedAt: verified.paidAt,
            });
            if (kycStatus !== 'verified') {
              const uEmailRes = await db.query<{ email: string }>(`SELECT email FROM users WHERE id = $1`, [targetUid]);
              if (uEmailRes.rows[0]?.email) {
                await notifications.notifyUser({
                  userId: targetUid,
                  email: uEmailRes.rows[0].email,
                  category: 'kyc_blocked_deposit',
                  title: 'Incoming Salary Held Pending KYC',
                  message: `Your verified incoming payment (${verified.reference}) has been recorded and held. Complete KYC before salary allocations or beneficiary disbursements can proceed.`,
                });
              }
            }
          } else {
            webhookStatus = 'ignored';
          }
        } else {
          webhookStatus = 'ignored';
        }
      } else if (
        (eventType === 'transfer.success' || eventType === 'transfer.failed' || eventType === 'transfer.reversed') &&
        event.data?.reference
      ) {
        const txRes = await db.query<{
          id: string;
          allocation_id: string;
          user_id: string;
          salary_cycle_id: string;
          amount_kobo: string;
          destination_label: string;
          status: string;
        }>(
          `SELECT id, allocation_id, user_id, salary_cycle_id, amount_kobo, destination_label, status
           FROM payment_transactions WHERE provider_reference = $1`,
          [event.data.reference],
        );

        if (txRes.rows.length > 0) {
          const tx = txRes.rows[0];
          const verifiedTransfer = await paymentProvider.verifyTransfer(event.data.reference);
          if (verifiedTransfer.status === 'successful' && tx.status !== 'successful') {
            await splitService.settleBeneficiaryTransferSuccess(
              tx.id,
              tx.allocation_id,
              tx.user_id,
              tx.salary_cycle_id,
              Number(tx.amount_kobo),
              tx.destination_label,
              verifiedTransfer.reference,
              verifiedTransfer.transferCode,
            );
            await splitService.recomputeCycleStatus(tx.salary_cycle_id);
          } else if (verifiedTransfer.status === 'failed' && tx.status !== 'successful') {
            await splitService.markBeneficiaryTransferFailed(
              tx.id,
              tx.allocation_id,
              verifiedTransfer.failureReason || event.data.reason || 'Transfer failed',
            );
            await splitService.recomputeCycleStatus(tx.salary_cycle_id);
          }
        }
      }

      await db.query(
        `UPDATE webhook_events SET status = $1, error_message = $2, processed_at = NOW() WHERE id = $3`,
        [webhookStatus, webhookError, webhookId],
      );
      return res.status(200).json({ received: true, processed: webhookStatus === 'processed', status: webhookStatus });
    } catch (err) {
      if (webhookId) {
        const msg = err instanceof Error ? err.message : 'Webhook processing failed';
        await db.query(`UPDATE webhook_events SET status = 'failed', error_message = $1 WHERE id = $2`, [msg, webhookId]).catch(() => undefined);
      }
      return next(err);
    }
  });

  // Dojah KYC Webhook (retry-safe idempotency + expanded status mapping)
  app.post('/api/v1/webhooks/kyc', async (req: AuthenticatedRequest, res, next) => {
    let webhookId: string | undefined;
    try {
      const sig =
        (req.headers['x-dojah-signature'] as string | undefined) ||
        (req.headers['dojah-signature'] as string | undefined);
      const rawBody = req.rawBody ?? JSON.stringify(req.body ?? {});

      const ngProvider = verificationRouter.resolve('NG');
      if (!ngProvider.verifyWebhookSignature(rawBody, sig)) {
        return res.status(401).json({ error: 'Invalid KYC webhook signature' });
      }

      const payload = req.body as {
        reference_id?: string;
        verification_status?: string;
        event?: string;
      };
      const eventId = `dojah:${payload.reference_id || ''}:${payload.verification_status || ''}`;
      const inserted = await db.query<{ id: string }>(
        `INSERT INTO webhook_events (provider, provider_event_id, event_type, signature_valid, payload, status)
         VALUES ('dojah', $1, $2, TRUE, $3::jsonb, 'received')
         ON CONFLICT (provider, provider_event_id) DO NOTHING
         RETURNING id`,
        [eventId, payload.event || 'kyc.update', JSON.stringify(payload)],
      );

      webhookId = inserted.rows[0]?.id;
      if (!webhookId) {
        const retryClaim = await db.query<{ id: string }>(
          `UPDATE webhook_events SET status = 'received', error_message = ''
           WHERE provider = 'dojah' AND provider_event_id = $1 AND status = 'failed'
           RETURNING id`,
          [eventId],
        );
        if (retryClaim.rows.length === 0) {
          return res.status(200).json({ received: true, duplicate: true });
        }
        webhookId = retryClaim.rows[0].id;
      }

      if (payload.reference_id) {
        const status = ngProvider.parseWebhookStatus(payload.verification_status ?? '');
        const updated = await db.query<{ user_id: string }>(
          `UPDATE kyc_records
           SET status = $1,
               verified_at = CASE WHEN $1 = 'verified' THEN NOW() ELSE verified_at END,
               updated_at = NOW()
           WHERE provider_reference = $2
           RETURNING user_id`,
          [status, payload.reference_id],
        );
        if (status === 'verified' && updated.rows[0]?.user_id) {
          await enqueueHeldSalaryCycles(updated.rows[0].user_id);
        }
      }

      await db.query(`UPDATE webhook_events SET status = 'processed', processed_at = NOW() WHERE id = $1`, [
        webhookId,
      ]);
      return res.status(200).json({ received: true });
    } catch (err) {
      if (webhookId) {
        const msg = err instanceof Error ? err.message : 'KYC webhook processing failed';
        await db.query(`UPDATE webhook_events SET status = 'failed', error_message = $1 WHERE id = $2`, [msg, webhookId]).catch(() => undefined);
      }
      return next(err);
    }
  });

  // Safe centralized error handler (never leaks stack traces or raw provider secrets)
  app.use((err: unknown, _req: AuthenticatedRequest, res: Response, _next: NextFunction) => {
    if (err instanceof KycNotVerifiedError) {
      return res.status(403).json({
        error: err.message,
        code: 'KYC_NOT_VERIFIED',
        kycStatus: err.kycStatus,
      });
    }
    if (err instanceof ProviderCredentialsMissingError) {
      return res.status(503).json({
        error: err.message,
        code: 'PROVIDER_CREDENTIALS_MISSING',
        provider: err.provider,
        missingVars: err.missingVars,
      });
    }
    if (err instanceof ProviderApiError) {
      return res.status(502).json({
        error: err.message,
        code: 'PROVIDER_API_ERROR',
        provider: err.provider,
        providerCode: err.providerCode,
      });
    }
    if (err instanceof DomainValidationError) {
      return res.status(400).json({
        error: err.message,
        details: err.details,
      });
    }
    if (err instanceof DomainConflictError) {
      return res.status(409).json({
        error: err.message,
        code: err.code,
      });
    }

    const pgErr = err as { code?: string };
    if (pgErr?.code === '23505') {
      return res.status(409).json({ error: 'A duplicate record already exists.' });
    }

    logger.error('unhandled_api_error', {
      message: err instanceof Error ? err.message : 'Unknown error',
    });
    return res.status(500).json({ error: 'An internal server error occurred.' });
  });

  return app;
}

function computeSalaryScheduleMeta(payDay: number, hasCurrentMonthCycle: boolean): {
  nextExpectedDate: string;
  isExpectedDateAwaited: boolean;
} {
  const now = new Date();
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth();
  const clampedDay = (y: number, m: number, d: number) => {
    const lastDay = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
    return Math.min(d, lastDay);
  };
  const thisMonthExpected = new Date(Date.UTC(year, month, clampedDay(year, month, payDay)));
  const todayUtc = new Date(Date.UTC(year, month, now.getUTCDate()));
  const isExpectedDateAwaited = todayUtc >= thisMonthExpected && !hasCurrentMonthCycle;

  let target = thisMonthExpected;
  if (target < todayUtc || (target.getTime() === todayUtc.getTime() && hasCurrentMonthCycle)) {
    const nextMonth = month + 1;
    const nextYear = year + Math.floor(nextMonth / 12);
    const normMonth = nextMonth % 12;
    target = new Date(Date.UTC(nextYear, normMonth, clampedDay(nextYear, normMonth, payDay)));
  }
  return {
    nextExpectedDate: target.toISOString().slice(0, 10),
    isExpectedDateAwaited,
  };
}

function computeNextPayDate(payDay: number): string {
  return computeSalaryScheduleMeta(payDay, false).nextExpectedDate;
}

function mapCycleRow(c: Record<string, unknown>) {
  return {
    id: c.id,
    providerReference: c.provider_reference,
    senderName: c.sender_name,
    senderBank: c.sender_bank,
    grossAmountKobo: Number(c.gross_amount_kobo),
    allocatedAmountKobo: Number(c.allocated_amount_kobo),
    remainingAmountKobo: Number(c.remaining_amount_kobo),
    status: c.status,
    failureReason: c.failure_reason,
    receivedAt: c.received_at,
    processedAt: c.processed_at,
  };
}

function mapTxRow(t: Record<string, unknown>) {
  return {
    id: t.id,
    salaryCycleId: t.salary_cycle_id,
    txType: t.tx_type,
    destinationLabel: t.destination_label,
    amountKobo: Number(t.amount_kobo),
    currency: t.currency ?? 'NGN',
    status: t.status,
    provider: t.provider ?? 'paystack',
    providerReference: t.provider_reference ?? '',
    failureReason: t.failure_reason ?? '',
    retryCount: Number(t.retry_count ?? 0),
    createdAt: t.created_at,
    updatedAt: t.updated_at,
  };
}
