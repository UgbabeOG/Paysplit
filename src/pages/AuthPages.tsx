import React, { useRef, useState } from 'react';
import {
  alertErrorSmCls,
  alertSuccessCls,
  btnPrimaryCls,
  btnSecondarySmCls,
  fieldCls,
  labelCls,
} from '../components/ui.ts';
import { Link, useNavigate } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { SignIn, SignUp } from '@clerk/clerk-react';
import { usePaySplitAuth } from '../lib/authContext.tsx';
import { ApiError, apiFetch } from '../lib/api.ts';
import { nairaStringToKobo } from '../lib/format.ts';
import { ThemeToggle } from '../components/ThemeToggle.tsx';
import {
  ArrowRight,
  Check,
  CheckCircle2,
  Eye,
  EyeOff,
  Landmark,
  Mail,
  Split,
  Users,
  Wallet,
} from 'lucide-react';

const loginSchema = z.object({
  email: z.string().email('Enter a valid email address'),
  password: z.string().min(1, 'Password is required'),
});

const registerSchema = z
  .object({
    firstName: z.string().trim().min(1, 'First name is required'),
    lastName: z.string().trim().min(1, 'Last name is required'),
    email: z.string().email('Enter a valid email address'),
    phone: z.string().trim().min(7, 'Enter a valid phone number'),
    country: z.string().trim().min(2).max(2),
    password: z.string().min(8, 'Password must be at least 8 characters'),
    confirmPassword: z.string().min(8, 'Please confirm your password'),
  })
  .refine((d) => d.password === d.confirmPassword, {
    message: 'Passwords do not match',
    path: ['confirmPassword'],
  });

function AuthBrandLink({ dark = false }: { dark?: boolean }) {
  return (
    <Link to="/" className="flex items-center gap-2.5" aria-label="PaySplit home">
      <span
        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-brand-solid text-on-brand"
        aria-hidden="true"
      >
        <Split className="h-4 w-4" />
      </span>
      <span className={`font-display text-xl font-bold tracking-tight ${dark ? 'text-white' : 'text-ink'}`}>
        Paysplit
      </span>
    </Link>
  );
}

function AuthShell({ children, wide = false }: { children: React.ReactNode; wide?: boolean }) {
  return (
    <div className="min-h-screen bg-app text-ink lg:grid lg:grid-cols-2">
      <aside
        className="relative hidden overflow-hidden bg-hero p-10 text-white lg:flex lg:flex-col lg:justify-between"
        aria-label="About PaySplit"
      >
        <div
          className="pointer-events-none absolute -right-24 -top-24 h-96 w-96 rounded-full bg-brand/20 blur-3xl"
          aria-hidden="true"
        />
        <div
          className="pointer-events-none absolute -bottom-32 -left-24 h-80 w-80 rounded-full bg-brand-strong/20 blur-3xl"
          aria-hidden="true"
        />
        <div className="relative">
          <AuthBrandLink dark />
        </div>
        <div className="relative max-w-lg">
          <h2 className="text-4xl font-bold leading-[1.15] [text-wrap:balance]">
            We automate salary partitions that ignite <span className="text-brand-400">financial clarity.</span>
          </h2>
          <p className="mt-4 text-base leading-relaxed text-white/80">
            One salary credit, split deterministically across savings wallets, obligations, and beneficiaries — backed by an immutable double-entry ledger.
          </p>
          <ul className="mt-8 space-y-3 text-sm text-white/85">
            {[
              'Dedicated NUBAN collection account for every verified user',
              'Integer-kobo allocations with zero unrecorded balance',
              'BVN, NIN, or International ID + liveness check before payout',
            ].map((item) => (
              <li key={item} className="flex items-start gap-2.5">
                <Check className="mt-0.5 h-4 w-4 shrink-0 text-brand-300" aria-hidden="true" />
                {item}
              </li>
            ))}
          </ul>
        </div>
        <p className="relative text-xs text-white/60">Sandbox &amp; test mode — no real funds are moved.</p>
      </aside>

      <main className="flex items-center justify-center p-4 sm:p-6">
        <div
          className={`w-full ${wide ? 'max-w-2xl' : 'max-w-md'} rounded-2xl border border-line bg-surface p-6 shadow-sm sm:p-8`}
        >
          <div className="flex items-center justify-between gap-2">
            <AuthBrandLink />
            <ThemeToggle compact />
          </div>
          {children}
        </div>
      </main>
    </div>
  );
}

export function LoginPage() {
  const { config, loginLocal } = usePaySplitAuth();
  const navigate = useNavigate();
  const [serverError, setServerError] = useState<string | null>(null);
  const [showPassword, setShowPassword] = useState(false);

  const form = useForm<z.infer<typeof loginSchema>>({
    resolver: zodResolver(loginSchema),
  });

  if (config?.authMode === 'clerk') {
    return (
      <div className="min-h-screen bg-app text-ink flex flex-col items-center justify-center p-6">
        <div className="mb-6 flex items-center gap-4">
          <AuthBrandLink />
          <ThemeToggle compact />
        </div>
        <SignIn routing="path" path="/login" fallbackRedirectUrl="/dashboard" />
      </div>
    );
  }

  const onSubmit = form.handleSubmit(async (values) => {
    setServerError(null);
    try {
      await loginLocal(values.email, values.password);
      navigate('/dashboard');
    } catch (err) {
      setServerError(err instanceof Error ? err.message : 'Unable to sign in');
    }
  });

  return (
    <AuthShell>
      <h1 className="mt-5 text-2xl font-bold text-ink">Welcome back!</h1>
      <p className="mt-1 text-sm text-ink-2">
        Please enter your details to sign in to your PaySplit account.
      </p>

      {serverError && (
        <div className={`mt-4 ${alertErrorSmCls}`} role="alert">
          {serverError}
        </div>
      )}

      <form onSubmit={onSubmit} className="mt-6 space-y-4">
        <div>
          <label htmlFor="login-email" className={labelCls}>
            Email address
          </label>
          <input
            id="login-email"
            type="email"
            autoComplete="email"
            {...form.register('email')}
            className={fieldCls}
            placeholder="ada@example.com"
          />
          {form.formState.errors.email && (
            <p className="mt-1 text-xs text-danger-text">{form.formState.errors.email.message}</p>
          )}
        </div>

        <div>
          <label htmlFor="login-password" className={labelCls}>
            Password
          </label>
          <div className="relative">
            <input
              id="login-password"
              type={showPassword ? 'text' : 'password'}
              autoComplete="current-password"
              {...form.register('password')}
              className={`${fieldCls} pr-10`}
              placeholder="Enter password"
            />
            <button
              type="button"
              onClick={() => setShowPassword((v) => !v)}
              className="absolute right-3 top-1/2 -translate-y-1/2 text-ink-3 hover:text-ink mt-0.5"
              aria-label={showPassword ? 'Hide password' : 'Show password'}
            >
              {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
            </button>
          </div>
          {form.formState.errors.password && (
            <p className="mt-1 text-xs text-danger-text">{form.formState.errors.password.message}</p>
          )}
          <div className="mt-2 text-right">
            <Link to="/forgot-password" className="text-xs font-medium text-brand-text hover:underline">
              Forgot password?
            </Link>
          </div>
        </div>

        <button
          type="submit"
          disabled={form.formState.isSubmitting}
          className={`${btnPrimaryCls} w-full`}
        >
          {form.formState.isSubmitting ? 'Signing in...' : 'Sign In'}
        </button>
      </form>

      <p className="mt-6 text-sm text-ink-2 text-center">
        New to PaySplit?{' '}
        <Link to="/register" className="font-medium text-brand-text hover:underline">
          Create an account
        </Link>
      </p>
    </AuthShell>
  );
}

export function RegisterPage() {
  const { config, registerLocal } = usePaySplitAuth();
  const navigate = useNavigate();
  const [serverError, setServerError] = useState<string | null>(null);
  const [showPassword, setShowPassword] = useState(false);

  const form = useForm<z.infer<typeof registerSchema>>({
    resolver: zodResolver(registerSchema),
    defaultValues: { country: 'NG' },
  });

  if (config?.authMode === 'clerk') {
    return (
      <div className="min-h-screen bg-app text-ink flex flex-col items-center justify-center p-6">
        <div className="mb-6 flex items-center gap-4">
          <AuthBrandLink />
          <ThemeToggle compact />
        </div>
        <SignUp routing="path" path="/register" fallbackRedirectUrl="/onboarding" />
      </div>
    );
  }

  const onSubmit = form.handleSubmit(async (values) => {
    setServerError(null);
    try {
      await registerLocal(values);
      navigate('/onboarding');
    } catch (err) {
      setServerError(err instanceof Error ? err.message : 'Unable to register');
    }
  });

  return (
    <AuthShell>
      <h1 className="mt-5 text-2xl font-bold text-ink">Create your PaySplit account</h1>
      <p className="mt-1 text-sm text-ink-2">
        Set up your collection account and automated salary rules in minutes.
      </p>

      {serverError && (
        <div className={`mt-4 ${alertErrorSmCls}`} role="alert">
          {serverError}
        </div>
      )}

      <form onSubmit={onSubmit} className="mt-6 space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label htmlFor="reg-first" className={labelCls}>
              First name
            </label>
            <input
              id="reg-first"
              type="text"
              autoComplete="given-name"
              {...form.register('firstName')}
              className={fieldCls}
            />
            {form.formState.errors.firstName && (
              <p className="mt-1 text-xs text-danger-text">{form.formState.errors.firstName.message}</p>
            )}
          </div>
          <div>
            <label htmlFor="reg-last" className={labelCls}>
              Last name
            </label>
            <input
              id="reg-last"
              type="text"
              autoComplete="family-name"
              {...form.register('lastName')}
              className={fieldCls}
            />
            {form.formState.errors.lastName && (
              <p className="mt-1 text-xs text-danger-text">{form.formState.errors.lastName.message}</p>
            )}
          </div>
        </div>

        <div>
          <label htmlFor="reg-email" className={labelCls}>
            Email address
          </label>
          <input
            id="reg-email"
            type="email"
            autoComplete="email"
            {...form.register('email')}
            className={fieldCls}
          />
          {form.formState.errors.email && (
            <p className="mt-1 text-xs text-danger-text">{form.formState.errors.email.message}</p>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label htmlFor="reg-country" className={labelCls}>
              Country
            </label>
            <select id="reg-country" {...form.register('country')} className={fieldCls}>
              <option value="NG">Nigeria (NG)</option>
              <option value="GH">Ghana (GH)</option>
              <option value="KE">Kenya (KE)</option>
              <option value="GB">United Kingdom (GB)</option>
              <option value="US">United States (US)</option>
              <option value="CA">Canada (CA)</option>
              <option value="DE">Germany (DE)</option>
            </select>
          </div>
          <div>
            <label htmlFor="reg-phone" className={labelCls}>
              Phone number
            </label>
            <input
              id="reg-phone"
              type="tel"
              autoComplete="tel"
              placeholder="+2348012345678"
              {...form.register('phone')}
              className={fieldCls}
            />
            {form.formState.errors.phone && (
              <p className="mt-1 text-xs text-danger-text">{form.formState.errors.phone.message}</p>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label htmlFor="reg-password" className={labelCls}>
              Password (8+ chars)
            </label>
            <div className="relative">
              <input
                id="reg-password"
                type={showPassword ? 'text' : 'password'}
                autoComplete="new-password"
                {...form.register('password')}
                className={`${fieldCls} pr-10`}
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-ink-3 hover:text-ink mt-0.5"
                aria-label={showPassword ? 'Hide password' : 'Show password'}
              >
                {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
            {form.formState.errors.password && (
              <p className="mt-1 text-xs text-danger-text">{form.formState.errors.password.message}</p>
            )}
          </div>

          <div>
            <label htmlFor="reg-confirm" className={labelCls}>
              Confirm password
            </label>
            <input
              id="reg-confirm"
              type={showPassword ? 'text' : 'password'}
              autoComplete="new-password"
              {...form.register('confirmPassword')}
              className={fieldCls}
            />
            {form.formState.errors.confirmPassword && (
              <p className="mt-1 text-xs text-danger-text">
                {form.formState.errors.confirmPassword.message}
              </p>
            )}
          </div>
        </div>

        <button
          type="submit"
          disabled={form.formState.isSubmitting}
          className={`${btnPrimaryCls} w-full`}
        >
          {form.formState.isSubmitting ? 'Creating account...' : 'Create Account'}
        </button>
      </form>

      <p className="mt-6 text-sm text-ink-2 text-center">
        Already have an account?{' '}
        <Link to="/login" className="font-medium text-brand-text hover:underline">
          Sign in
        </Link>
      </p>
    </AuthShell>
  );
}

/**
 * 6-box OTP Verification & Setup Wizard matching design 22.50.39.png and 22.56.35.png.
 */
export function OnboardingPage() {
  const { getAccessToken, user, updateSessionUser } = usePaySplitAuth();
  const navigate = useNavigate();

  const [otpDigits, setOtpDigits] = useState(['', '', '', '', '', '']);
  const otpRefs = useRef<Array<HTMLInputElement | null>>([]);
  const [emailVerified, setEmailVerified] = useState(Boolean(user?.emailVerified));
  const [verifyingCode, setVerifyingCode] = useState(false);
  const [verifyMsg, setVerifyMsg] = useState<string | null>(null);
  const [sandboxOtpHint, setSandboxOtpHint] = useState<string | null>(null);

  const [employerName, setEmployerName] = useState('');
  const [expectedSalary, setExpectedSalary] = useState('600000');
  const [payDay, setPayDay] = useState('25');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dvaStatus, setDvaStatus] = useState<string | null>(null);

  const code = otpDigits.join('');

  const handleOtpChange = (index: number, raw: string) => {
    const cleaned = raw.replace(/\D/g, '');
    if (!cleaned) {
      const next = [...otpDigits];
      next[index] = '';
      setOtpDigits(next);
      return;
    }
    if (cleaned.length > 1) {
      const split = cleaned.slice(0, 6).split('');
      const next = ['', '', '', '', '', ''];
      split.forEach((ch, idx) => {
        next[idx] = ch;
      });
      setOtpDigits(next);
      otpRefs.current[Math.min(5, split.length - 1)]?.focus();
      return;
    }
    const next = [...otpDigits];
    next[index] = cleaned;
    setOtpDigits(next);
    if (index < 5) {
      otpRefs.current[index + 1]?.focus();
    }
  };

  const handleOtpKeyDown = (index: number, e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Backspace' && !otpDigits[index] && index > 0) {
      otpRefs.current[index - 1]?.focus();
    }
  };

  const handleVerifyEmail = async (e: React.FormEvent) => {
    e.preventDefault();
    setVerifyMsg(null);
    setError(null);
    if (code.length !== 6) {
      setError('Enter the full 6-digit verification code sent to your email.');
      return;
    }
    setVerifyingCode(true);
    try {
      const token = await getAccessToken();
      await apiFetch('/api/v1/auth/verify-email', {
        method: 'POST',
        token,
        body: { code },
      });
      setEmailVerified(true);
      updateSessionUser({ emailVerified: true });
      setVerifyMsg('Email verified successfully.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to verify code');
    } finally {
      setVerifyingCode(false);
    }
  };

  const handleResendCode = async () => {
    setError(null);
    setVerifyMsg(null);
    try {
      const token = await getAccessToken();
      const res = await apiFetch<{ emailDeliveryMode?: string; sandboxCode?: string }>(
        '/api/v1/auth/resend-verification',
        {
          method: 'POST',
          token,
        },
      );
      if (res.sandboxCode) {
        setSandboxOtpHint(res.sandboxCode);
      }
      setVerifyMsg(
        res.emailDeliveryMode === 'in_app_sandbox'
          ? 'A new 6-digit verification code was delivered to your Notification Centre.'
          : 'A new 6-digit verification code was sent to your email address.',
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to resend verification code');
    }
  };

  const handleCompleteOnboarding = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const kobo = nairaStringToKobo(expectedSalary);
    if (kobo === null) {
      setError('Enter a valid monthly salary amount in Naira.');
      return;
    }

    setSaving(true);
    try {
      const token = await getAccessToken();
      await apiFetch('/api/v1/salary-profile', {
        method: 'PUT',
        token,
        body: {
          employerName: employerName.trim() || 'Primary Employer',
          expectedSalaryKobo: kobo,
          payDayOfMonth: Number(payDay) || 25,
          autoSplitEnabled: true,
        },
      });
      await apiFetch('/api/v1/me', {
        method: 'PUT',
        token,
        body: { onboardingCompleted: true },
      });

      try {
        await apiFetch('/api/v1/collection-accounts', { method: 'POST', token });
        navigate('/kyc');
      } catch (err) {
        if (err instanceof ApiError && err.code === 'PROVIDER_CREDENTIALS_MISSING') {
          setDvaStatus(err.message);
        } else {
          navigate('/kyc');
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save onboarding details');
    } finally {
      setSaving(false);
    }
  };

  if (!emailVerified) {
    return (
      <AuthShell>
        <div className="mt-6 text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-hero text-white">
            <Mail className="w-5 h-5" />
          </div>
          <h1 className="mt-4 text-2xl font-bold text-ink">Please check your email</h1>
          <p className="mt-1 text-sm text-ink-2">
            We sent a 6-digit verification code to <span className="font-medium text-ink">{user?.email}</span>
          </p>
        </div>

        {error && (
          <div className={`mt-4 ${alertErrorSmCls}`} role="alert">
            {error}
          </div>
        )}
        {verifyMsg && (
          <div className={`mt-4 ${alertSuccessCls}`}>
            {verifyMsg}
            {sandboxOtpHint && (
              <div className="mt-1 font-mono text-xs font-semibold">
                Sandbox verification code: {sandboxOtpHint}
              </div>
            )}
          </div>
        )}

        <form onSubmit={handleVerifyEmail} className="mt-6 space-y-5">
          <div className="flex justify-center gap-2 sm:gap-3" role="group" aria-label="6-digit OTP code">
            {otpDigits.map((digit, idx) => (
              <input
                key={idx}
                ref={(el) => {
                  otpRefs.current[idx] = el;
                }}
                type="text"
                inputMode="numeric"
                maxLength={6}
                aria-label={`Verification digit ${idx + 1}`}
                value={digit}
                onChange={(e) => handleOtpChange(idx, e.target.value)}
                onKeyDown={(e) => handleOtpKeyDown(idx, e)}
                className="h-12 w-11 sm:h-14 sm:w-12 rounded-xl border border-line-strong bg-surface text-center font-mono text-xl font-bold text-ink focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand tabular-nums"
              />
            ))}
          </div>

          <p className="text-center text-xs text-ink-3">
            Didn&apos;t receive a code?{' '}
            <button
              type="button"
              onClick={() => void handleResendCode()}
              className="font-semibold text-brand-text underline"
            >
              Click to resend
            </button>
          </p>

          <button type="submit" disabled={verifyingCode} className={`${btnPrimaryCls} w-full`}>
            {verifyingCode ? 'Verifying email...' : 'Verify email'}
          </button>
        </form>
      </AuthShell>
    );
  }

  return (
    <AuthShell wide>
      <div className="mt-5 flex items-center justify-between gap-4">
        <div>
          <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-success-text">
            <CheckCircle2 className="w-4 h-4" />
            Email Verified
          </div>
          <h1 className="mt-1 text-2xl font-bold text-ink">PaySplit Setup Checklist</h1>
          <p className="mt-1 text-sm text-ink-2">
            Configure your salary schedule and explore the four core building blocks before entering your workspace.
          </p>
        </div>
      </div>

      {/* Onboarding Guided Cards matching design 22.56.35.png */}
      <div className="mt-6 grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div className="rounded-xl border border-line bg-app p-4 flex items-start gap-3">
          <Landmark className="w-5 h-5 text-brand-text shrink-0 mt-0.5" />
          <div>
            <div className="text-sm font-semibold text-ink">1. Salary Collection Account</div>
            <p className="text-xs text-ink-3 mt-0.5">
              Verify KYC to unlock a dedicated Paystack NUBAN for employer deposits.
            </p>
          </div>
        </div>
        <div className="rounded-xl border border-line bg-app p-4 flex items-start gap-3">
          <Wallet className="w-5 h-5 text-brand-text shrink-0 mt-0.5" />
          <div>
            <div className="text-sm font-semibold text-ink">2. Internal Wallets</div>
            <p className="text-xs text-ink-3 mt-0.5">
              Organize rent, emergency, and savings vaults with optional targets.
            </p>
          </div>
        </div>
        <div className="rounded-xl border border-line bg-app p-4 flex items-start gap-3">
          <Users className="w-5 h-5 text-brand-text shrink-0 mt-0.5" />
          <div>
            <div className="text-sm font-semibold text-ink">3. External Beneficiaries</div>
            <p className="text-xs text-ink-3 mt-0.5">
              Save verified NUBAN bank accounts for family, rent, or obligations.
            </p>
          </div>
        </div>
        <div className="rounded-xl border border-line bg-app p-4 flex items-start gap-3">
          <Split className="w-5 h-5 text-brand-text shrink-0 mt-0.5" />
          <div>
            <div className="text-sm font-semibold text-ink">4. Split Rules</div>
            <p className="text-xs text-ink-3 mt-0.5">
              Set prioritized fixed or percentage rules executed automatically on payday.
            </p>
          </div>
        </div>
      </div>

      {error && (
        <div className={`mt-4 ${alertErrorSmCls}`} role="alert">
          {error}
        </div>
      )}

      {dvaStatus && (
        <div className="mt-4 p-4 rounded-xl bg-warning-soft border border-warning-line text-sm text-warning-text">
          <p className="font-medium">Salary schedule saved</p>
          <p className="mt-1">{dvaStatus}</p>
          <button
            type="button"
            onClick={() => navigate('/kyc')}
            className="mt-3 px-4 py-2 text-xs font-semibold text-on-brand bg-brand-solid rounded-lg"
          >
            Continue to KYC Verification
          </button>
        </div>
      )}

      <form onSubmit={handleCompleteOnboarding} className="mt-6 pt-5 border-t border-line space-y-4">
        <div>
          <label htmlFor="onb-employer" className={labelCls}>
            Employer name
          </label>
          <input
            id="onb-employer"
            type="text"
            value={employerName}
            onChange={(e) => setEmployerName(e.target.value)}
            placeholder="e.g. Talent Nation Technologies"
            className={fieldCls}
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label htmlFor="onb-salary" className={labelCls}>
              Expected monthly salary (₦)
            </label>
            <input
              id="onb-salary"
              type="text"
              value={expectedSalary}
              onChange={(e) => setExpectedSalary(e.target.value)}
              className={`${fieldCls} font-mono tabular-nums`}
            />
          </div>

          <div>
            <label htmlFor="onb-payday" className={labelCls}>
              Expected monthly pay day (1–31)
            </label>
            <input
              id="onb-payday"
              type="number"
              min={1}
              max={31}
              value={payDay}
              onChange={(e) => setPayDay(e.target.value)}
              className={`${fieldCls} font-mono tabular-nums`}
            />
          </div>
        </div>

        <div className="pt-2 flex flex-wrap items-center justify-between gap-3">
          <Link to="/dashboard" className={btnSecondarySmCls}>
            Go to Dashboard
          </Link>
          <button type="submit" disabled={saving} className={btnPrimaryCls}>
            {saving ? 'Saving...' : 'Save & Continue to KYC'}
            <ArrowRight className="w-4 h-4" />
          </button>
        </div>
      </form>
    </AuthShell>
  );
}

export function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ message: string; sandboxResetToken?: string } | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setResult(null);
    setSubmitting(true);
    try {
      const res = await apiFetch<{ message: string; sandboxResetToken?: string }>(
        '/api/v1/auth/forgot-password',
        {
          method: 'POST',
          body: { email: email.trim() },
        },
      );
      setResult(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to issue password reset');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AuthShell>
      <h1 className="mt-5 text-2xl font-bold text-ink">Reset your password</h1>
      <p className="mt-1 text-sm text-ink-2">
        Enter your account email address to receive a single-use password reset code.
      </p>

      {error && (
        <div className={`mt-4 ${alertErrorSmCls}`} role="alert">
          {error}
        </div>
      )}

      {result && (
        <div className={`mt-4 ${alertSuccessCls} space-y-2`}>
          <p>{result.message}</p>
          {result.sandboxResetToken && (
            <div className="text-xs font-mono bg-surface p-2 rounded border border-success-line break-all">
              Sandbox Reset Code: {result.sandboxResetToken}
            </div>
          )}
          <Link
            to={`/reset-password?email=${encodeURIComponent(email.trim())}${
              result.sandboxResetToken ? `&token=${encodeURIComponent(result.sandboxResetToken)}` : ''
            }`}
            className="inline-block text-xs font-semibold text-brand-text hover:underline"
          >
            Continue to Set New Password →
          </Link>
        </div>
      )}

      <form onSubmit={handleSubmit} className="mt-6 space-y-4">
        <div>
          <label htmlFor="fp-email" className={labelCls}>
            Email address
          </label>
          <input
            id="fp-email"
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="ada@example.com"
            className={fieldCls}
          />
        </div>
        <button type="submit" disabled={submitting} className={`${btnPrimaryCls} w-full`}>
          {submitting ? 'Sending...' : 'Request Reset Code'}
        </button>
      </form>

      <p className="mt-6 text-sm text-ink-2 text-center">
        Remembered your password?{' '}
        <Link to="/login" className="font-medium text-brand-text hover:underline">
          Back to Sign in
        </Link>
      </p>
    </AuthShell>
  );
}

export function ResetPasswordPage() {
  const navigate = useNavigate();
  const initialParams = new URLSearchParams(typeof window !== 'undefined' ? window.location.search : '');
  const [email, setEmail] = useState(initialParams.get('email') || '');
  const [resetToken, setResetToken] = useState(initialParams.get('token') || '');
  const [newPassword, setNewPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (newPassword.length < 8) {
      setError('Password must be at least 8 characters.');
      return;
    }
    setSubmitting(true);
    try {
      await apiFetch('/api/v1/auth/reset-password', {
        method: 'POST',
        body: { email: email.trim(), resetToken: resetToken.trim(), newPassword },
      });
      navigate('/login');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reset password');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AuthShell>
      <h1 className="mt-5 text-2xl font-bold text-ink">Set new password</h1>
      <p className="mt-1 text-sm text-ink-2">
        Enter your email, reset code, and a new password (minimum 8 characters).
      </p>

      {error && (
        <div className={`mt-4 ${alertErrorSmCls}`} role="alert">
          {error}
        </div>
      )}

      <form onSubmit={handleSubmit} className="mt-6 space-y-4">
        <div>
          <label htmlFor="rp-email" className={labelCls}>Email address</label>
          <input
            id="rp-email"
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className={fieldCls}
          />
        </div>
        <div>
          <label htmlFor="rp-token" className={labelCls}>Reset Code</label>
          <input
            id="rp-token"
            type="text"
            required
            value={resetToken}
            onChange={(e) => setResetToken(e.target.value)}
            className={`${fieldCls} font-mono`}
          />
        </div>
        <div>
          <label htmlFor="rp-pass" className={labelCls}>New Password</label>
          <input
            id="rp-pass"
            type="password"
            autoComplete="new-password"
            required
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            className={fieldCls}
          />
        </div>
        <button type="submit" disabled={submitting} className={`${btnPrimaryCls} w-full`}>
          {submitting ? 'Updating Password...' : 'Update Password'}
        </button>
      </form>
    </AuthShell>
  );
}
