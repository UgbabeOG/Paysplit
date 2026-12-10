import React, { useState } from 'react';
import { alertErrorSmCls, alertSuccessCls, btnNavySmCls, btnPrimaryCls, btnPrimarySmCls, fieldBaseCls, fieldCls, labelCls } from '../components/ui.ts';
import { Link, useNavigate } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { SignIn, SignUp } from '@clerk/clerk-react';
import { usePaySplitAuth } from '../lib/authContext.tsx';
import { ApiError, apiFetch } from '../lib/api.ts';
import { nairaStringToKobo } from '../lib/format.ts';
import { ThemeToggle } from '../components/ThemeToggle.tsx';
import { Check, Split } from 'lucide-react';

const loginSchema = z.object({
  email: z.string().email('Enter a valid email address'),
  password: z.string().min(1, 'Password is required'),
});

const registerSchema = z.object({
  firstName: z.string().trim().min(1, 'First name is required'),
  lastName: z.string().trim().min(1, 'Last name is required'),
  email: z.string().email('Enter a valid email address'),
  phone: z.string().trim().min(7, 'Enter a valid phone number'),
  country: z.string().trim().min(2).max(2),
  password: z.string().min(8, 'Password must be at least 8 characters'),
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
        PaySplit
      </span>
    </Link>
  );
}

/**
 * Split-screen auth layout from the design mockups: deep-navy brand panel on
 * large screens, centred form card on the pale app background otherwise.
 */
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
            One salary credit, split deterministically across savings, family, and bills — all recorded in an
            immutable double-entry ledger.
          </p>
          <ul className="mt-8 space-y-3 text-sm text-white/85">
            {[
              'Dedicated NUBAN collection account for every salary',
              'Integer-kobo allocations with zero unrecorded balance',
              'NIN, BVN and liveness checks before any payout',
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
          className={`w-full ${wide ? 'max-w-xl' : 'max-w-md'} rounded-xl border border-line bg-surface p-6 shadow-sm sm:p-8`}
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
        <h1 className="mt-4 text-2xl font-bold text-ink">Sign in to your account</h1>
        <p className="mt-1 text-sm text-ink-2">
          Access your salary collection account, allocation rules, and ledger history.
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
            <input
              id="login-password"
              type="password"
              autoComplete="current-password"
              {...form.register('password')}
              className={fieldCls}
            />
            {form.formState.errors.password && (
              <p className="mt-1 text-xs text-danger-text">{form.formState.errors.password.message}</p>
            )}
            <div className="mt-1.5 text-right">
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
        <h1 className="mt-4 text-2xl font-bold text-ink">Create your PaySplit account</h1>
        <p className="mt-1 text-sm text-ink-2">
          Set up your collection account and automated salary rules in minutes.
        </p>

        {serverError && (
          <div className={`mt-4 ${alertErrorSmCls}`} role="alert">
            {serverError}
          </div>
        )}

        <form onSubmit={onSubmit} className="mt-6 space-y-4">
          <div className="grid grid-cols-2 gap-3">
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
              <select
                id="reg-country"
                {...form.register('country')}
                className={fieldCls}
              >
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

          <div>
            <label htmlFor="reg-password" className={labelCls}>
              Password (minimum 8 characters)
            </label>
            <input
              id="reg-password"
              type="password"
              autoComplete="new-password"
              {...form.register('password')}
              className={fieldCls}
            />
            {form.formState.errors.password && (
              <p className="mt-1 text-xs text-danger-text">{form.formState.errors.password.message}</p>
            )}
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

export function OnboardingPage() {
  const { getAccessToken, user } = usePaySplitAuth();
  const navigate = useNavigate();
  const [employerName, setEmployerName] = useState('');
  const [expectedSalary, setExpectedSalary] = useState('600000');
  const [payDay, setPayDay] = useState('25');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dvaStatus, setDvaStatus] = useState<string | null>(null);
  const [verifyCode, setVerifyCode] = useState('');
  const [emailVerified, setEmailVerified] = useState(Boolean(user?.emailVerified));
  const [verifyMsg, setVerifyMsg] = useState<string | null>(null);

  const handleVerifyEmail = async () => {
    setVerifyMsg(null);
    setError(null);
    try {
      const token = await getAccessToken();
      await apiFetch('/api/v1/auth/verify-email', {
        method: 'POST',
        token,
        body: { code: verifyCode.trim() },
      });
      setEmailVerified(true);
      setVerifyMsg('Email verified successfully.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to verify code');
    }
  };

  const handleResendCode = async () => {
    setError(null);
    setVerifyMsg(null);
    try {
      const token = await getAccessToken();
      const res = await apiFetch<{ emailDeliveryMode?: string }>('/api/v1/auth/resend-verification', {
        method: 'POST',
        token,
      });
      setVerifyMsg(
        res.emailDeliveryMode === 'in_app_sandbox'
          ? 'A new 6-digit verification code was delivered to your in-app Notification Centre.'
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

      // Attempt Paystack DVA assignment if KYC is already verified; otherwise continue cleanly to KYC step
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

  return (
    <AuthShell wide>
        <p className="mt-4 text-xs font-semibold uppercase tracking-wide text-brand-text">Step 1 of 3 · Account Setup</p>
        <h1 className="mt-2 text-2xl font-bold text-ink">Verify email & configure salary schedule</h1>
        <p className="mt-1 text-sm text-ink-2">
          Confirm your email address and tell PaySplit your expected payday so we can project upcoming cycles.
        </p>

        {!emailVerified && (
          <div className="mt-5 p-4 rounded-lg bg-app border border-line space-y-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-ink">Email Verification (6-digit code)</span>
              <button
                type="button"
                onClick={handleResendCode}
                className="text-xs font-medium text-brand-text hover:underline"
              >
                Resend Code
              </button>
            </div>
            <p className="text-xs text-ink-3">
              Enter the 6-digit code sent to {user?.email}. In sandbox mode without email keys, open Notifications after onboarding to view the code.
            </p>
            <div className="flex gap-2">
              <input
                type="text"
                aria-label="6-digit verification code"
                inputMode="numeric"
                maxLength={6}
                value={verifyCode}
                onChange={(e) => setVerifyCode(e.target.value.replace(/\D/g, ''))}
                placeholder="123456"
                className={`${fieldBaseCls} w-36 font-mono`}
              />
              <button
                type="button"
                onClick={handleVerifyEmail}
                className={btnNavySmCls}
              >
                Verify Email
              </button>
            </div>
          </div>
        )}

        {verifyMsg && (
          <div className={`mt-4 ${alertSuccessCls}`}>
            {verifyMsg}
          </div>
        )}

        {error && (
          <div className={`mt-4 ${alertErrorSmCls}`} role="alert">
            {error}
          </div>
        )}

        {dvaStatus && (
          <div className="mt-4 p-4 rounded-lg bg-warning-soft border border-warning-line text-sm text-warning-text">
            <p className="font-medium">Salary profile saved</p>
            <p className="mt-1">{dvaStatus} You can still configure beneficiaries, rules, and review KYC while configuring provider keys.</p>
            <button
              type="button"
              onClick={() => navigate('/kyc')}
              className={`${btnPrimarySmCls} mt-3`}
            >
              Continue to KYC Verification
            </button>
          </div>
        )}

        <form onSubmit={handleCompleteOnboarding} className="mt-6 space-y-4">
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
                Monthly pay day (1–31)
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

          <div className="pt-2 flex items-center justify-between gap-4">
            <Link to="/dashboard" className="text-sm text-ink-3 hover:text-ink">
              Skip to Dashboard
            </Link>
            <button
              type="submit"
              disabled={saving}
              className={btnPrimaryCls}
            >
              {saving ? 'Saving...' : 'Save & Continue'}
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
        <h1 className="mt-4 text-2xl font-bold text-ink">Reset your password</h1>
        <p className="mt-1 text-sm text-ink-2">
          Enter your account email address to receive a single-use password reset code.
        </p>

        {error && (
          <div className={`mt-4 ${alertErrorSmCls}`} role="alert">
            {error}
          </div>
        )}

        {result && (
          <div className="mt-4 p-4 rounded-lg bg-success-soft border border-success-line text-sm text-success-text space-y-2">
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
          <button
            type="submit"
            disabled={submitting}
            className={`${btnPrimaryCls} w-full`}
          >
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
        <h1 className="mt-4 text-2xl font-bold text-ink">Set new password</h1>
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
          <button
            type="submit"
            disabled={submitting}
            className={`${btnPrimaryCls} w-full`}
          >
            {submitting ? 'Updating Password...' : 'Update Password'}
          </button>
        </form>
    </AuthShell>
  );
}

