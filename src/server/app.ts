import express, { type Express, type NextFunction, type Response } from 'express';
import { z } from 'zod';
import { type Database } from './db/client.ts';
import {
  createAuthMiddleware,
  isClerkConfigured,
  type AuthenticatedRequest,
} from './middleware/auth.ts';
import { createRateLimiter } from './middleware/rateLimit.ts';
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
import { NotificationService } from './providers/resend.ts';
import {
  encryptKycValue,
  hashKycValue,
  hashPassword,
  maskIdentityNumber,
  signLocalToken,
  verifyPassword,
} from './utils/crypto.ts';
import { logger } from './utils/logger.ts';

export interface AppDependencies {
  db: Database;
  paymentProvider: PaymentProvider;
  kycProvider: DojahKycProvider;
  notifications: NotificationService;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isValidUuid(value: string): boolean {
  return UUID_REGEX.test(value);
}

export function createPaySplitApp(deps: AppDependencies): Express {
  const { db, paymentProvider, kycProvider, notifications } = deps;
  const splitService = new SalarySplitService(db, paymentProvider, notifications);
  const requireAuth = createAuthMiddleware(db);

  const app = express();
  app.set('trust proxy', 1);

  // Scoped CORS middleware (no wildcard on authenticated routes)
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
    const hostHeader = req.headers['x-forwarded-host'] || req.headers.host;
    if (origin && (allowedOrigins.has(origin) || (hostHeader && origin.endsWith(String(hostHeader))))) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Credentials', 'true');
    }
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-Requested-With');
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
  const registerSchema = z.object({
    email: z.string().email().max(255),
    password: z.string().min(8).max(128),
    firstName: z.string().trim().min(1).max(80),
    lastName: z.string().trim().min(1).max(80),
    phone: z.string().trim().min(7).max(20).optional().default(''),
  });

  app.post('/api/v1/auth/register', authRateLimit, async (req, res, next) => {
    try {
      if (isClerkConfigured()) {
        return res.status(400).json({ error: 'Registration is managed by Clerk in this environment.' });
      }
      const parsed = registerSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: 'Invalid registration details', details: parsed.error.issues });
      }
      const data = parsed.data;
      const email = data.email.toLowerCase();

      const existing = await db.query<{ id: string }>(`SELECT id FROM users WHERE email = $1`, [email]);
      if (existing.rows.length > 0) {
        return res.status(409).json({ error: 'An account with this email already exists.' });
      }

      const passwordHash = await hashPassword(data.password);
      const user = await db.transaction(async (client) => {
        const inserted = await client.query<{
          id: string;
          email: string;
          first_name: string;
          last_name: string;
          phone: string;
        }>(
          `INSERT INTO users (
             auth_provider, auth_provider_id, email, password_hash, first_name, last_name, phone
           )
           VALUES ('local', $1, $2, $3, $4, $5, $6)
           RETURNING id, email, first_name, last_name, phone`,
          [`local:${email}`, email, passwordHash, data.firstName, data.lastName, data.phone],
        );
        const uid = inserted.rows[0].id;
        await ensureUserFinancialAccounts(client, uid);
        await client.query(`INSERT INTO kyc_records (user_id, status) VALUES ($1, 'unverified')`, [uid]);
        await client.query(`INSERT INTO salary_profiles (user_id) VALUES ($1)`, [uid]);
        await client.query(`INSERT INTO savings_wallets (user_id) VALUES ($1)`, [uid]);
        await client.query(
          `INSERT INTO audit_logs (user_id, action, resource_type, resource_id)
           VALUES ($1, 'user_registered', 'user', $2)`,
          [uid, uid],
        );
        return inserted.rows[0];
      });

      await notifications.notifyUser({
        userId: user.id,
        email: user.email,
        category: 'welcome',
        title: 'Welcome to PaySplit',
        message: `Hi ${user.first_name}, your PaySplit workspace is ready. Complete Nigerian KYC verification and create your dedicated collection account to start splitting your salary automatically.`,
      });

      const token = signLocalToken({ sub: user.id, email: user.email });
      return res.status(201).json({
        token,
        user: {
          id: user.id,
          email: user.email,
          firstName: user.first_name,
          lastName: user.last_name,
          phone: user.phone,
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
      }>(
        `SELECT id, email, password_hash, first_name, last_name, phone
         FROM users WHERE email = $1 AND auth_provider = 'local'`,
        [email],
      );

      const user = userRes.rows[0];
      if (!user || !user.password_hash || !(await verifyPassword(parsed.data.password, user.password_hash))) {
        return res.status(401).json({ error: 'Invalid email or password.' });
      }

      const token = signLocalToken({ sub: user.id, email: user.email });
      return res.json({
        token,
        user: {
          id: user.id,
          email: user.email,
          firstName: user.first_name,
          lastName: user.last_name,
          phone: user.phone,
        },
      });
    } catch (err) {
      return next(err);
    }
  });

  app.post('/api/v1/auth/logout', (_req, res) => {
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

  // Current user profile
  app.get('/api/v1/me', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const uid = req.authUser!.id;
      const userRes = await db.query<{
        id: string;
        email: string;
        first_name: string;
        last_name: string;
        phone: string;
        onboarding_completed: boolean;
        created_at: string;
      }>(
        `SELECT id, email, first_name, last_name, phone, onboarding_completed, created_at
         FROM users WHERE id = $1`,
        [uid],
      );
      const kycRes = await db.query<{ status: string; liveness_status: string }>(
        `SELECT status, liveness_status FROM kyc_records WHERE user_id = $1`,
        [uid],
      );
      const u = userRes.rows[0];
      res.json({
        id: u.id,
        email: u.email,
        firstName: u.first_name,
        lastName: u.last_name,
        phone: u.phone,
        onboardingCompleted: u.onboarding_completed,
        kycStatus: kycRes.rows[0]?.status ?? 'unverified',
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
        onboardingCompleted: z.boolean().optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: 'Invalid profile fields', details: parsed.error.issues });
      }
      const uid = req.authUser!.id;
      const d = parsed.data;
      const updated = await db.query<{
        id: string;
        email: string;
        first_name: string;
        last_name: string;
        phone: string;
        onboarding_completed: boolean;
      }>(
        `UPDATE users
         SET first_name = COALESCE($1, first_name),
             last_name = COALESCE($2, last_name),
             phone = COALESCE($3, phone),
             onboarding_completed = COALESCE($4, onboarding_completed),
             updated_at = NOW()
         WHERE id = $5
         RETURNING id, email, first_name, last_name, phone, onboarding_completed`,
        [d.firstName ?? null, d.lastName ?? null, d.phone ?? null, d.onboardingCompleted ?? null, uid],
      );
      const u = updated.rows[0];
      res.json({
        id: u.id,
        email: u.email,
        firstName: u.first_name,
        lastName: u.last_name,
        phone: u.phone,
        onboardingCompleted: u.onboarding_completed,
      });
    } catch (err) {
      next(err);
    }
  });

  // Dashboard
  app.get('/api/v1/dashboard', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const uid = req.authUser!.id;
      const reconciliation = await db.transaction((c) => reconcileUserBalances(c, uid));

      const [salaryProfileRes, kycRes, collectionRes, savingsRes, rules, cyclesRes, txRes, notifCountRes] =
        await Promise.all([
          db.query(
            `SELECT employer_name, expected_salary_kobo, pay_day_of_month, auto_split_enabled, next_expected_date
             FROM salary_profiles WHERE user_id = $1`,
            [uid],
          ),
          db.query(
            `SELECT status, nin_masked, bvn_masked, liveness_status, verified_at, rejection_reason
             FROM kyc_records WHERE user_id = $1`,
            [uid],
          ),
          db.query(
            `SELECT id, provider, account_number, account_name, bank_name, bank_slug, status
             FROM collection_accounts WHERE user_id = $1`,
            [uid],
          ),
          db.query(
            `SELECT id, name, target_kobo, status FROM savings_wallets WHERE user_id = $1`,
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
        ]);

      const sp = salaryProfileRes.rows[0];
      res.json({
        balances: {
          totalIncomingSalaryKobo: reconciliation.externalFundingKobo,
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
              payDayOfMonth: Number(sp.pay_day_of_month),
              autoSplitEnabled: Boolean(sp.auto_split_enabled),
              nextExpectedDate: computeNextPayDate(Number(sp.pay_day_of_month)),
            }
          : null,
        kyc: kycRes.rows[0]
          ? {
              status: kycRes.rows[0].status,
              ninMasked: kycRes.rows[0].nin_masked,
              bvnMasked: kycRes.rows[0].bvn_masked,
              livenessStatus: kycRes.rows[0].liveness_status,
              verifiedAt: kycRes.rows[0].verified_at,
              rejectionReason: kycRes.rows[0].rejection_reason,
            }
          : { status: 'unverified', livenessStatus: 'not_started' },
        collectionAccount: collectionRes.rows[0] ?? null,
        savingsWallet: savingsRes.rows[0]
          ? {
              ...savingsRes.rows[0],
              targetKobo: Number(savingsRes.rows[0].target_kobo),
              balanceKobo: reconciliation.savingsKobo,
            }
          : null,
        activeRules: rules.filter((r) => r.isActive),
        recentCycles: cyclesRes.rows.map(mapCycleRow),
        recentTransactions: txRes.rows.map(mapTxRow),
        unreadNotifications: Number(notifCountRes.rows[0]?.unread ?? 0),
      });
    } catch (err) {
      next(err);
    }
  });

  // Salary Profile
  app.get('/api/v1/salary-profile', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const uid = req.authUser!.id;
      const row = await db.query(
        `SELECT employer_name, expected_salary_kobo, pay_day_of_month, auto_split_enabled, next_expected_date
         FROM salary_profiles WHERE user_id = $1`,
        [uid],
      );
      const sp = row.rows[0];
      res.json({
        employerName: sp?.employer_name ?? '',
        expectedSalaryKobo: Number(sp?.expected_salary_kobo ?? 0),
        payDayOfMonth: Number(sp?.pay_day_of_month ?? 25),
        autoSplitEnabled: Boolean(sp?.auto_split_enabled ?? true),
        nextExpectedDate: computeNextPayDate(Number(sp?.pay_day_of_month ?? 25)),
      });
    } catch (err) {
      next(err);
    }
  });

  app.put('/api/v1/salary-profile', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const schema = z.object({
        employerName: z.string().trim().max(120),
        expectedSalaryKobo: z.number().int().min(0).max(1_000_000_000_000),
        payDayOfMonth: z.number().int().min(1).max(31),
        autoSplitEnabled: z.boolean(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: 'Invalid salary profile data', details: parsed.error.issues });
      }
      const uid = req.authUser!.id;
      const d = parsed.data;
      const nextDate = computeNextPayDate(d.payDayOfMonth);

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
        [uid, d.employerName, d.expectedSalaryKobo, d.payDayOfMonth, d.autoSplitEnabled, nextDate],
      );

      res.json({
        employerName: d.employerName,
        expectedSalaryKobo: d.expectedSalaryKobo,
        payDayOfMonth: d.payDayOfMonth,
        autoSplitEnabled: d.autoSplitEnabled,
        nextExpectedDate: nextDate,
      });
    } catch (err) {
      next(err);
    }
  });

  // Collection Accounts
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
      const existing = await db.query(`SELECT id, account_number, account_name, bank_name, bank_slug, currency, status FROM collection_accounts WHERE user_id = $1`, [uid]);
      if (existing.rows.length > 0) {
        const c = existing.rows[0];
        return res.json({
          collectionAccount: {
            id: c.id,
            accountNumber: c.account_number,
            accountName: c.account_name,
            bankName: c.bank_name,
            bankSlug: c.bank_slug,
            currency: c.currency,
            status: c.status,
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
        `INSERT INTO audit_logs (user_id, action, resource_type, resource_id)
         VALUES ($1, 'collection_account_created', 'collection_account', $2)`,
        [uid, saved.rows[0].id],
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
        if (verified.channel && verified.channel !== 'dedicated_nuban') {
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

  // KYC (Dojah Sandbox)
  app.get('/api/v1/kyc/status', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const uid = req.authUser!.id;
      const row = await db.query(
        `SELECT status, nin_masked, bvn_masked, dob, liveness_status, liveness_confidence,
                provider, provider_reference, rejection_reason, verified_at, updated_at
         FROM kyc_records WHERE user_id = $1`,
        [uid],
      );
      const k = row.rows[0];
      res.json({
        status: k?.status ?? 'unverified',
        ninMasked: k?.nin_masked ?? '',
        bvnMasked: k?.bvn_masked ?? '',
        dob: k?.dob ?? '',
        livenessStatus: k?.liveness_status ?? 'not_started',
        livenessConfidence: k?.liveness_confidence !== null && k?.liveness_confidence !== undefined ? Number(k.liveness_confidence) : null,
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

  const kycInitiateSchema = z.object({
    nin: z.string().regex(/^\d{11}$/, 'NIN must be exactly 11 digits'),
    bvn: z.string().regex(/^\d{11}$/, 'BVN must be exactly 11 digits'),
    dob: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date of birth must be YYYY-MM-DD'),
    selfieBase64: z.string().min(50, 'Live camera selfie capture is required for liveness verification'),
  });

  app.post('/api/v1/kyc/initiate', requireAuth, sensitiveRateLimit, async (req: AuthenticatedRequest, res, next) => {
    try {
      const parsed = kycInitiateSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: 'Invalid KYC submission', details: parsed.error.issues });
      }
      const uid = req.authUser!.id;
      const { nin, bvn, dob, selfieBase64 } = parsed.data;

      const userRes = await db.query<{ email: string; first_name: string; last_name: string }>(
        `SELECT email, first_name, last_name FROM users WHERE id = $1`,
        [uid],
      );
      const user = userRes.rows[0];

      // Always mask & AES-256-GCM encrypt NIN/BVN at rest; never log raw values
      const ninMasked = maskIdentityNumber(nin);
      const bvnMasked = maskIdentityNumber(bvn);
      const ninEncrypted = encryptKycValue(nin);
      const bvnEncrypted = encryptKycValue(bvn);
      const ninHash = hashKycValue(nin);
      const bvnHash = hashKycValue(bvn);

      await db.query(
        `INSERT INTO kyc_records (
           user_id, status, nin_masked, nin_encrypted, nin_hash,
           bvn_masked, bvn_encrypted, bvn_hash, dob, liveness_status, rejection_reason
         )
         VALUES ($1, 'pending', $2, $3, $4, $5, $6, $7, $8, 'submitted', '')
         ON CONFLICT (user_id) DO UPDATE SET
           status = 'pending',
           nin_masked = EXCLUDED.nin_masked,
           nin_encrypted = EXCLUDED.nin_encrypted,
           nin_hash = EXCLUDED.nin_hash,
           bvn_masked = EXCLUDED.bvn_masked,
           bvn_encrypted = EXCLUDED.bvn_encrypted,
           bvn_hash = EXCLUDED.bvn_hash,
           dob = EXCLUDED.dob,
           liveness_status = 'submitted',
           rejection_reason = '',
           updated_at = NOW()`,
        [uid, ninMasked, ninEncrypted, ninHash, bvnMasked, bvnEncrypted, bvnHash, dob],
      );

      await notifications.notifyUser({
        userId: uid,
        email: user.email,
        category: 'kyc_submitted',
        title: 'KYC Verification Submitted',
        message: `Your Nigerian identity verification (NIN ${ninMasked}, BVN ${bvnMasked}) and liveness selfie were received.`,
      });

      // Call real Dojah Sandbox APIs (throws ProviderCredentialsMissingError if keys absent — never fakes verification!)
      const bvnCheck = await kycProvider.verifyBvn({
        bvn,
        firstName: user.first_name,
        lastName: user.last_name,
        dob,
      });

      const ninSelfieCheck = await kycProvider.verifyNinWithSelfie({
        nin,
        selfieBase64,
        threshold: 85,
      });

      const verified = bvnCheck.matched && ninSelfieCheck.matched;
      const finalStatus = verified
        ? 'verified'
        : bvnCheck.matched || ninSelfieCheck.confidence >= 65
          ? 'requires_review'
          : 'rejected';
      const livenessStatus = ninSelfieCheck.matched ? 'passed' : 'failed';
      const rejectionReason = verified
        ? ''
        : !bvnCheck.matched
          ? 'BVN name/date-of-birth record did not match user profile.'
          : 'Selfie liveness match confidence fell below verification threshold.';

      await db.query(
        `UPDATE kyc_records
         SET status = $1,
             liveness_status = $2,
             liveness_confidence = $3,
             provider_reference = $4,
             rejection_reason = $5,
             verified_at = CASE WHEN $1 = 'verified' THEN NOW() ELSE NULL END,
             updated_at = NOW()
         WHERE user_id = $6`,
        [
          finalStatus,
          livenessStatus,
          ninSelfieCheck.confidence,
          ninSelfieCheck.referenceId || bvnCheck.referenceId,
          rejectionReason,
          uid,
        ],
      );

      await db.query(
        `INSERT INTO audit_logs (user_id, action, resource_type, resource_id, metadata)
         VALUES ($1, 'kyc_checked', 'kyc_record', $2, $3::jsonb)`,
        [uid, uid, JSON.stringify({ status: finalStatus, livenessStatus })],
      );

      await notifications.notifyUser({
        userId: uid,
        email: user.email,
        category: finalStatus === 'verified' ? 'kyc_verified' : 'kyc_rejected',
        title:
          finalStatus === 'verified'
            ? 'KYC Verification Approved'
            : finalStatus === 'requires_review'
              ? 'KYC Requires Additional Review'
              : 'KYC Verification Unsuccessful',
        message:
          finalStatus === 'verified'
            ? 'Your NIN, BVN, and liveness checks passed. Disbursements are now enabled.'
            : rejectionReason,
      });

      res.json({
        status: finalStatus,
        livenessStatus,
        livenessConfidence: ninSelfieCheck.confidence,
        ninMasked,
        bvnMasked,
        rejectionReason,
      });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/v1/kyc/callback', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const uid = req.authUser!.id;
      const kycRes = await db.query<{ provider_reference: string; status: string }>(
        `SELECT provider_reference, status FROM kyc_records WHERE user_id = $1`,
        [uid],
      );
      const ref = kycRes.rows[0]?.provider_reference;
      if (!ref) {
        return res.status(400).json({ error: 'No Dojah verification reference found for this user.' });
      }
      const statusResult = await kycProvider.getVerificationStatus(ref);
      const mapped =
        statusResult.status.toLowerCase() === 'completed'
          ? 'verified'
          : statusResult.status.toLowerCase() === 'failed'
            ? 'rejected'
            : 'pending';
      await db.query(
        `UPDATE kyc_records SET status = $1, verified_at = CASE WHEN $1 = 'verified' THEN NOW() ELSE verified_at END, updated_at = NOW() WHERE user_id = $2`,
        [mapped, uid],
      );
      res.json({ status: mapped, providerStatus: statusResult.status });
    } catch (err) {
      next(err);
    }
  });

  // Beneficiaries
  app.get('/api/v1/beneficiaries', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const uid = req.authUser!.id;
      const rows = await db.query(
        `SELECT id, name, relationship, bank_code, bank_name, account_number, account_name, is_active, created_at
         FROM beneficiaries WHERE user_id = $1 ORDER BY created_at DESC`,
        [uid],
      );
      res.json({
        beneficiaries: rows.rows.map((b) => ({
          id: b.id,
          name: b.name,
          relationship: b.relationship,
          bankCode: b.bank_code,
          bankName: b.bank_name,
          accountNumber: b.account_number,
          accountName: b.account_name,
          isActive: b.is_active,
          createdAt: b.created_at,
        })),
      });
    } catch (err) {
      next(err);
    }
  });

  const beneficiarySchema = z.object({
    name: z.string().trim().min(2).max(100),
    relationship: z.string().trim().max(60).optional().default(''),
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
      const inserted = await db.query(
        `INSERT INTO beneficiaries (user_id, name, relationship, bank_code, bank_name, account_number, account_name)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING id, name, relationship, bank_code, bank_name, account_number, account_name, is_active, created_at`,
        [uid, d.name, d.relationship, d.bankCode, d.bankName, d.accountNumber, d.accountName || d.name],
      );
      const b = inserted.rows[0];
      res.status(201).json({
        beneficiary: {
          id: b.id,
          name: b.name,
          relationship: b.relationship,
          bankCode: b.bank_code,
          bankName: b.bank_name,
          accountNumber: b.account_number,
          accountName: b.account_name,
          isActive: b.is_active,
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
      const updated = await db.query(
        `UPDATE beneficiaries
         SET name = COALESCE($1, name),
             relationship = COALESCE($2, relationship),
             bank_code = COALESCE($3, bank_code),
             bank_name = COALESCE($4, bank_name),
             account_number = COALESCE($5, account_number),
             account_name = COALESCE($6, account_name),
             is_active = COALESCE($7, is_active),
             updated_at = NOW()
         WHERE id = $8 AND user_id = $9
         RETURNING id, name, relationship, bank_code, bank_name, account_number, account_name, is_active, created_at`,
        [
          d.name ?? null,
          d.relationship ?? null,
          d.bankCode ?? null,
          d.bankName ?? null,
          d.accountNumber ?? null,
          d.accountName ?? null,
          d.isActive ?? null,
          req.params.id,
          uid,
        ],
      );
      if (updated.rows.length === 0) return res.status(404).json({ error: 'Beneficiary not found' });
      const b = updated.rows[0];
      res.json({
        beneficiary: {
          id: b.id,
          name: b.name,
          relationship: b.relationship,
          bankCode: b.bank_code,
          bankName: b.bank_name,
          accountNumber: b.account_number,
          accountName: b.account_name,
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
      const del = await db.query(`DELETE FROM beneficiaries WHERE id = $1 AND user_id = $2 RETURNING id`, [
        req.params.id,
        uid,
      ]);
      if (del.rows.length === 0) return res.status(404).json({ error: 'Beneficiary not found' });
      res.json({ deleted: true });
    } catch (err) {
      next(err);
    }
  });

  // Savings Wallet
  app.get('/api/v1/savings', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const uid = req.authUser!.id;
      const reconciliation = await db.transaction((c) => reconcileUserBalances(c, uid));
      const walletRes = await db.query(
        `SELECT id, name, target_kobo, status, created_at FROM savings_wallets WHERE user_id = $1`,
        [uid],
      );
      const w = walletRes.rows[0];
      res.json({
        wallet: {
          id: w.id,
          name: w.name,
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

  app.put('/api/v1/savings', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const schema = z.object({
        name: z.string().trim().min(2).max(100).optional(),
        targetKobo: z.number().int().min(0).max(1_000_000_000_000).optional(),
        status: z.enum(['active', 'paused']).optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ error: 'Invalid savings wallet data' });
      const uid = req.authUser!.id;
      const d = parsed.data;
      const updated = await db.query(
        `UPDATE savings_wallets
         SET name = COALESCE($1, name),
             target_kobo = COALESCE($2, target_kobo),
             status = COALESCE($3, status),
             updated_at = NOW()
         WHERE user_id = $4
         RETURNING id, name, target_kobo, status, created_at`,
        [d.name ?? null, d.targetKobo ?? null, d.status ?? null, uid],
      );
      const reconciliation = await db.transaction((c) => reconcileUserBalances(c, uid));
      const w = updated.rows[0];
      res.json({
        wallet: {
          id: w.id,
          name: w.name,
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
         WHERE user_id = $1 AND tx_type = 'savings_transfer'
         ORDER BY created_at DESC`,
        [uid],
      );
      res.json({ transactions: rows.rows.map(mapTxRow) });
    } catch (err) {
      next(err);
    }
  });

  // Allocation Rules & Preview
  app.get('/api/v1/rules', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const rules = await splitService.loadUserAllocationRules(db, req.authUser!.id);
      res.json({ rules });
    } catch (err) {
      next(err);
    }
  });

  const ruleSchema = z.object({
    name: z.string().trim().min(2).max(100),
    destinationType: z.enum(['beneficiary', 'savings']),
    beneficiaryId: z.string().uuid().nullable().optional(),
    ruleType: z.enum(['fixed', 'percentage']),
    fixedAmountKobo: z.number().int().positive().nullable().optional(),
    percentageBps: z.number().int().min(1).max(10000).nullable().optional(),
    priority: z.number().int().min(1).max(1000).default(1),
    isActive: z.boolean().default(true),
  });

  app.post('/api/v1/rules', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const parsed = ruleSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: 'Invalid allocation rule', details: parsed.error.issues });
      }
      const uid = req.authUser!.id;
      const d = parsed.data;

      let savingsWalletId: string | null = null;
      let beneficiaryId: string | null = null;

      if (d.destinationType === 'savings') {
        const sw = await db.query<{ id: string }>(`SELECT id FROM savings_wallets WHERE user_id = $1`, [uid]);
        savingsWalletId = sw.rows[0]?.id ?? null;
        if (!savingsWalletId) return res.status(400).json({ error: 'Savings wallet not found' });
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
      }

      if (d.ruleType === 'fixed' && (!d.fixedAmountKobo || d.fixedAmountKobo <= 0)) {
        return res.status(400).json({ error: 'Fixed rule requires a positive kobo amount.' });
      }
      if (d.ruleType === 'percentage' && (!d.percentageBps || d.percentageBps <= 0 || d.percentageBps > 10000)) {
        return res.status(400).json({ error: 'Percentage rule requires 1 to 10000 basis points.' });
      }

      // Validate combined percentage rules <= 100%
      if (d.isActive && d.ruleType === 'percentage') {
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
           rule_type, fixed_amount_kobo, percentage_bps, priority, is_active
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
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
          d.isActive,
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
      }>(`SELECT * FROM allocation_rules WHERE id = $1 AND user_id = $2`, [req.params.id, uid]);

      if (existingRes.rows.length === 0) return res.status(404).json({ error: 'Rule not found' });
      const cur = existingRes.rows[0];
      const d = parsed.data;

      const nextRuleType = d.ruleType ?? cur.rule_type;
      const nextDestType = d.destinationType ?? cur.destination_type;
      const nextIsActive = d.isActive ?? cur.is_active;

      let nextBenId = cur.beneficiary_id;
      let nextSavId = cur.savings_wallet_id;

      if (nextDestType === 'savings') {
        const sw = await db.query<{ id: string }>(`SELECT id FROM savings_wallets WHERE user_id = $1`, [uid]);
        nextSavId = sw.rows[0]?.id ?? null;
        nextBenId = null;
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
      }

      const nextFixed =
        nextRuleType === 'fixed'
          ? d.fixedAmountKobo ?? (cur.fixed_amount_kobo ? Number(cur.fixed_amount_kobo) : null)
          : null;
      const nextBps =
        nextRuleType === 'percentage'
          ? d.percentageBps ?? cur.percentage_bps
          : null;

      await db.query(
        `UPDATE allocation_rules
         SET name = $1, destination_type = $2, beneficiary_id = $3, savings_wallet_id = $4,
             rule_type = $5, fixed_amount_kobo = $6, percentage_bps = $7, priority = $8, is_active = $9,
             updated_at = NOW()
         WHERE id = $10 AND user_id = $11`,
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
                a.amount_kobo, a.priority, a.status, pt.id AS payment_transaction_id,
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

  // Transactions & Receipts
  app.get('/api/v1/transactions', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const uid = req.authUser!.id;
      const status = typeof req.query.status === 'string' ? req.query.status.trim() : '';
      const txType = typeof req.query.txType === 'string' ? req.query.txType.trim() : '';
      const from = typeof req.query.from === 'string' ? req.query.from.trim() : '';
      const to = typeof req.query.to === 'string' ? req.query.to.trim() : '';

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
      if (from) {
        params.push(from);
        clauses.push(`created_at >= $${params.length}::timestamptz`);
      }
      if (to) {
        params.push(to);
        clauses.push(`created_at <= $${params.length}::timestamptz`);
      }

      const rows = await db.query(
        `SELECT id, salary_cycle_id, tx_type, destination_label, amount_kobo, currency,
                status, provider, provider_reference, failure_reason, retry_count, created_at, updated_at
         FROM payment_transactions
         WHERE ${clauses.join(' AND ')}
         ORDER BY created_at DESC`,
        params,
      );

      res.json({ transactions: rows.rows.map(mapTxRow) });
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
      const txRes = await db.query(
        `SELECT pt.*, u.first_name, u.last_name, u.email
         FROM payment_transactions pt
         JOIN users u ON u.id = pt.user_id
         WHERE pt.id = $1 AND pt.user_id = $2`,
        [req.params.id, uid],
      );
      if (txRes.rows.length === 0) return res.status(404).json({ error: 'Transaction not found' });
      const t = txRes.rows[0];
      res.json({
        receipt: {
          receiptNumber: `PS-RCT-${String(t.id).slice(0, 8).toUpperCase()}`,
          issuedAt: new Date().toISOString(),
          accountHolder: `${t.first_name} ${t.last_name}`.trim() || t.email,
          accountEmail: t.email,
          transactionId: t.id,
          providerReference: t.provider_reference || t.idempotency_key,
          txType: t.tx_type,
          destination: t.destination_label,
          amountKobo: Number(t.amount_kobo),
          formattedAmount: formatNgnFromKobo(Number(t.amount_kobo)),
          currency: t.currency,
          status: t.status,
          provider: t.provider,
          timestamp: t.created_at,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  // Statements (JSON or CSV download)
  app.get('/api/v1/statements', requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const uid = req.authUser!.id;
      const format = req.query.format === 'csv' ? 'csv' : 'json';
      const reconciliation = await db.transaction((c) => reconcileUserBalances(c, uid));
      const rows = await db.query(
        `SELECT id, tx_type, destination_label, amount_kobo, currency, status, provider_reference, created_at
         FROM payment_transactions WHERE user_id = $1 ORDER BY created_at DESC`,
        [uid],
      );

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

      return res.json({
        generatedAt: new Date().toISOString(),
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
        `SELECT id, action, resource_type, resource_id, metadata, created_at
         FROM audit_logs WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50`,
        [req.authUser!.id],
      );
      res.json({ logs: rows.rows });
    } catch (err) {
      next(err);
    }
  });

  // Payment Webhook (Paystack HMAC-SHA512 + idempotency + official transaction verify)
  app.post('/api/v1/webhooks/payments', async (req: AuthenticatedRequest, res, next) => {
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

      if (inserted.rows.length === 0) {
        return res.status(200).json({ received: true, duplicate: true });
      }

      const webhookId = inserted.rows[0].id;

      let webhookStatus: 'processed' | 'ignored' = 'processed';

      if (eventType === 'charge.success' && event.data?.reference) {
        const verified = await paymentProvider.verifyIncomingPayment(event.data.reference);
        const receiverAcc =
          verified.receiverAccountNumber || event.data.authorization?.receiver_bank_account_number || '';
        const isDedicatedChannel = !verified.channel || verified.channel === 'dedicated_nuban';

        if (verified.status === 'success' && isDedicatedChannel && receiverAcc) {
          const caRes = await db.query<{ id: string; user_id: string }>(
            `SELECT id, user_id FROM collection_accounts
             WHERE account_number = $1 AND status = 'active'`,
            [receiverAcc],
          );

          if (caRes.rows.length > 0) {
            await splitService.recordIncomingSalaryPayment({
              userId: caRes.rows[0].user_id,
              collectionAccountId: caRes.rows[0].id,
              providerReference: verified.reference,
              grossAmountKobo: verified.amountKobo,
              senderName: verified.senderName,
              senderBank: verified.senderBank,
              receivedAt: verified.paidAt,
            });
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
          } else if (verifiedTransfer.status === 'failed' && tx.status !== 'successful') {
            await splitService.markBeneficiaryTransferFailed(
              tx.id,
              tx.allocation_id,
              verifiedTransfer.failureReason || event.data.reason || 'Transfer failed',
            );
          }
        }
      }

      await db.query(`UPDATE webhook_events SET status = $1, processed_at = NOW() WHERE id = $2`, [
        webhookStatus,
        webhookId,
      ]);
      return res.status(200).json({ received: true, processed: webhookStatus === 'processed', status: webhookStatus });
    } catch (err) {
      next(err);
    }
  });

  // Dojah KYC Webhook
  app.post('/api/v1/webhooks/kyc', async (req: AuthenticatedRequest, res, next) => {
    try {
      const sig =
        (req.headers['x-dojah-signature'] as string | undefined) ||
        (req.headers['dojah-signature'] as string | undefined);
      const rawBody = req.rawBody ?? JSON.stringify(req.body ?? {});

      if (!kycProvider.verifyWebhookSignature(rawBody, sig)) {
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
      if (inserted.rows.length === 0) {
        return res.status(200).json({ received: true, duplicate: true });
      }

      if (payload.reference_id) {
        const status =
          payload.verification_status?.toLowerCase() === 'completed'
            ? 'verified'
            : payload.verification_status?.toLowerCase() === 'failed'
              ? 'rejected'
              : 'pending';
        await db.query(
          `UPDATE kyc_records
           SET status = $1,
               verified_at = CASE WHEN $1 = 'verified' THEN NOW() ELSE verified_at END,
               updated_at = NOW()
           WHERE provider_reference = $2`,
          [status, payload.reference_id],
        );
      }

      await db.query(`UPDATE webhook_events SET status = 'processed', processed_at = NOW() WHERE id = $1`, [
        inserted.rows[0].id,
      ]);
      return res.status(200).json({ received: true });
    } catch (err) {
      next(err);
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
      });
    }
    if (err instanceof DomainValidationError) {
      return res.status(400).json({
        error: err.message,
        details: err.details,
      });
    }
    if (err instanceof DomainConflictError) {
      return res.status(409).json({ error: err.message });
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

function computeNextPayDate(payDay: number): string {
  const now = new Date();
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth();
  const clampedDay = (y: number, m: number, d: number) => {
    const lastDay = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
    return Math.min(d, lastDay);
  };
  let target = new Date(Date.UTC(year, month, clampedDay(year, month, payDay)));
  if (target <= now) {
    const nextMonth = month + 1;
    const nextYear = year + Math.floor(nextMonth / 12);
    const normMonth = nextMonth % 12;
    target = new Date(Date.UTC(nextYear, normMonth, clampedDay(nextYear, normMonth, payDay)));
  }
  return target.toISOString().slice(0, 10);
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
