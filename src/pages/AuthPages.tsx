import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { SignIn, SignUp } from '@clerk/clerk-react';
import { usePaySplitAuth } from '../lib/authContext.tsx';
import { ApiError, apiFetch } from '../lib/api.ts';
import { nairaStringToKobo } from '../lib/format.ts';
import { ThemeToggle } from '../components/ThemeToggle.tsx';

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

export function LoginPage() {
  const { config, loginLocal } = usePaySplitAuth();
  const navigate = useNavigate();
  const [serverError, setServerError] = useState<string | null>(null);

  const form = useForm<z.infer<typeof loginSchema>>({
    resolver: zodResolver(loginSchema),
  });

  if (config?.authMode === 'clerk') {
    return (
      <div className="min-h-screen bg-[var(--bg-app)] text-[var(--text-primary)] flex flex-col items-center justify-center p-6">
        <div className="mb-6 flex items-center gap-4">
          <Link to="/" className="text-2xl font-bold text-[#0F172A]">PaySplit</Link>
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
    <div className="min-h-screen bg-[var(--bg-app)] text-[var(--text-primary)] flex items-center justify-center p-6">
      <div className="max-w-md w-full bg-white border border-slate-200 rounded-xl p-8">
        <div className="flex items-center justify-between gap-2">
          <Link to="/" className="text-xl font-bold tracking-tight text-[#0F172A]">
            PaySplit
          </Link>
          <ThemeToggle compact />
        </div>
        <h1 className="mt-4 text-2xl font-bold text-slate-900">Sign in to your account</h1>
        <p className="mt-1 text-sm text-slate-600">
          Access your salary collection account, allocation rules, and ledger history.
        </p>

        {serverError && (
          <div className="mt-4 p-3 rounded-lg bg-red-50 border border-red-200 text-sm text-[#DC2626]" role="alert">
            {serverError}
          </div>
        )}

        <form onSubmit={onSubmit} className="mt-6 space-y-4">
          <div>
            <label htmlFor="login-email" className="block text-sm font-medium text-slate-700">
              Email address
            </label>
            <input
              id="login-email"
              type="email"
              autoComplete="email"
              {...form.register('email')}
              className="mt-1 w-full px-3 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0D7A5F]"
              placeholder="ada@example.com"
            />
            {form.formState.errors.email && (
              <p className="mt-1 text-xs text-[#DC2626]">{form.formState.errors.email.message}</p>
            )}
          </div>

          <div>
            <label htmlFor="login-password" className="block text-sm font-medium text-slate-700">
              Password
            </label>
            <input
              id="login-password"
              type="password"
              autoComplete="current-password"
              {...form.register('password')}
              className="mt-1 w-full px-3 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0D7A5F]"
            />
            {form.formState.errors.password && (
              <p className="mt-1 text-xs text-[#DC2626]">{form.formState.errors.password.message}</p>
            )}
            <div className="mt-1.5 text-right">
              <Link to="/forgot-password" className="text-xs font-medium text-[#0D7A5F] hover:underline">
                Forgot password?
              </Link>
            </div>
          </div>

          <button
            type="submit"
            disabled={form.formState.isSubmitting}
            className="w-full py-2.5 px-4 text-sm font-semibold text-white bg-[#0D7A5F] hover:bg-[#095C47] disabled:opacity-50 rounded-lg transition-colors"
          >
            {form.formState.isSubmitting ? 'Signing in...' : 'Sign In'}
          </button>
        </form>

        <p className="mt-6 text-sm text-slate-600 text-center">
          New to PaySplit?{' '}
          <Link to="/register" className="font-medium text-[#0D7A5F] hover:underline">
            Create an account
          </Link>
        </p>
      </div>
    </div>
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
      <div className="min-h-screen bg-[var(--bg-app)] text-[var(--text-primary)] flex flex-col items-center justify-center p-6">
        <div className="mb-6 flex items-center gap-4">
          <Link to="/" className="text-2xl font-bold text-[#0F172A]">PaySplit</Link>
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
    <div className="min-h-screen bg-[var(--bg-app)] text-[var(--text-primary)] flex items-center justify-center p-6">
      <div className="max-w-md w-full bg-white border border-slate-200 rounded-xl p-8">
        <div className="flex items-center justify-between gap-2">
          <Link to="/" className="text-xl font-bold tracking-tight text-[#0F172A]">
            PaySplit
          </Link>
          <ThemeToggle compact />
        </div>
        <h1 className="mt-4 text-2xl font-bold text-slate-900">Create your PaySplit account</h1>
        <p className="mt-1 text-sm text-slate-600">
          Set up your collection account and automated salary rules in minutes.
        </p>

        {serverError && (
          <div className="mt-4 p-3 rounded-lg bg-red-50 border border-red-200 text-sm text-[#DC2626]" role="alert">
            {serverError}
          </div>
        )}

        <form onSubmit={onSubmit} className="mt-6 space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="reg-first" className="block text-sm font-medium text-slate-700">
                First name
              </label>
              <input
                id="reg-first"
                type="text"
                {...form.register('firstName')}
                className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0D7A5F]"
              />
              {form.formState.errors.firstName && (
                <p className="mt-1 text-xs text-[#DC2626]">{form.formState.errors.firstName.message}</p>
              )}
            </div>
            <div>
              <label htmlFor="reg-last" className="block text-sm font-medium text-slate-700">
                Last name
              </label>
              <input
                id="reg-last"
                type="text"
                {...form.register('lastName')}
                className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0D7A5F]"
              />
              {form.formState.errors.lastName && (
                <p className="mt-1 text-xs text-[#DC2626]">{form.formState.errors.lastName.message}</p>
              )}
            </div>
          </div>

          <div>
            <label htmlFor="reg-email" className="block text-sm font-medium text-slate-700">
              Email address
            </label>
            <input
              id="reg-email"
              type="email"
              {...form.register('email')}
              className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0D7A5F]"
            />
            {form.formState.errors.email && (
              <p className="mt-1 text-xs text-[#DC2626]">{form.formState.errors.email.message}</p>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="reg-country" className="block text-sm font-medium text-slate-700">
                Country
              </label>
              <select
                id="reg-country"
                {...form.register('country')}
                className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-[#0D7A5F]"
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
              <label htmlFor="reg-phone" className="block text-sm font-medium text-slate-700">
                Phone number
              </label>
              <input
                id="reg-phone"
                type="tel"
                placeholder="+2348012345678"
                {...form.register('phone')}
                className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0D7A5F]"
              />
              {form.formState.errors.phone && (
                <p className="mt-1 text-xs text-[#DC2626]">{form.formState.errors.phone.message}</p>
              )}
            </div>
          </div>

          <div>
            <label htmlFor="reg-password" className="block text-sm font-medium text-slate-700">
              Password (minimum 8 characters)
            </label>
            <input
              id="reg-password"
              type="password"
              {...form.register('password')}
              className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0D7A5F]"
            />
            {form.formState.errors.password && (
              <p className="mt-1 text-xs text-[#DC2626]">{form.formState.errors.password.message}</p>
            )}
          </div>

          <button
            type="submit"
            disabled={form.formState.isSubmitting}
            className="w-full py-2.5 px-4 text-sm font-semibold text-white bg-[#0D7A5F] hover:bg-[#095C47] disabled:opacity-50 rounded-lg transition-colors"
          >
            {form.formState.isSubmitting ? 'Creating account...' : 'Create Account'}
          </button>
        </form>

        <p className="mt-6 text-sm text-slate-600 text-center">
          Already have an account?{' '}
          <Link to="/login" className="font-medium text-[#0D7A5F] hover:underline">
            Sign in
          </Link>
        </p>
      </div>
    </div>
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
    <div className="min-h-screen bg-[var(--bg-app)] text-[var(--text-primary)] flex items-center justify-center p-6">
      <div className="max-w-xl w-full bg-white border border-slate-200 rounded-xl p-8">
        <div className="flex items-center justify-between gap-2">
          <div className="text-xs font-medium text-[#0D7A5F]">Step 1 of 3 · Account Setup</div>
          <ThemeToggle compact />
        </div>
        <h1 className="mt-2 text-2xl font-bold text-slate-900">Verify email & configure salary schedule</h1>
        <p className="mt-1 text-sm text-slate-600">
          Confirm your email address and tell PaySplit your expected payday so we can project upcoming cycles.
        </p>

        {!emailVerified && (
          <div className="mt-5 p-4 rounded-lg bg-[#F8FAFC] border border-slate-200 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-900">Email Verification (6-digit code)</span>
              <button
                type="button"
                onClick={handleResendCode}
                className="text-xs font-medium text-[#0D7A5F] hover:underline"
              >
                Resend Code
              </button>
            </div>
            <p className="text-xs text-slate-500">
              Enter the 6-digit code sent to {user?.email}. In sandbox mode without email keys, open Notifications after onboarding to view the code.
            </p>
            <div className="flex gap-2">
              <input
                type="text"
                inputMode="numeric"
                maxLength={6}
                value={verifyCode}
                onChange={(e) => setVerifyCode(e.target.value.replace(/\D/g, ''))}
                placeholder="123456"
                className="w-36 px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg bg-white"
              />
              <button
                type="button"
                onClick={handleVerifyEmail}
                className="px-4 py-2 text-xs font-semibold text-white bg-[#0F172A] rounded-lg"
              >
                Verify Email
              </button>
            </div>
          </div>
        )}

        {verifyMsg && (
          <div className="mt-4 p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-900">
            {verifyMsg}
          </div>
        )}

        {error && (
          <div className="mt-4 p-3 rounded-lg bg-red-50 border border-red-200 text-sm text-[#DC2626]" role="alert">
            {error}
          </div>
        )}

        {dvaStatus && (
          <div className="mt-4 p-4 rounded-lg bg-amber-50 border border-amber-200 text-sm text-amber-900">
            <p className="font-medium">Salary profile saved</p>
            <p className="mt-1">{dvaStatus} You can still configure beneficiaries, rules, and review KYC while configuring provider keys.</p>
            <button
              type="button"
              onClick={() => navigate('/kyc')}
              className="mt-3 px-4 py-2 text-xs font-semibold text-white bg-[#0D7A5F] rounded-lg"
            >
              Continue to KYC Verification
            </button>
          </div>
        )}

        <form onSubmit={handleCompleteOnboarding} className="mt-6 space-y-4">
          <div>
            <label htmlFor="onb-employer" className="block text-sm font-medium text-slate-700">
              Employer name
            </label>
            <input
              id="onb-employer"
              type="text"
              value={employerName}
              onChange={(e) => setEmployerName(e.target.value)}
              placeholder="e.g. Talent Nation Technologies"
              className="mt-1 w-full px-3 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0D7A5F]"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="onb-salary" className="block text-sm font-medium text-slate-700">
                Expected monthly salary (₦)
              </label>
              <input
                id="onb-salary"
                type="text"
                value={expectedSalary}
                onChange={(e) => setExpectedSalary(e.target.value)}
                className="mt-1 w-full px-3 py-2.5 text-sm font-mono tabular-nums border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0D7A5F]"
              />
            </div>

            <div>
              <label htmlFor="onb-payday" className="block text-sm font-medium text-slate-700">
                Monthly pay day (1–31)
              </label>
              <input
                id="onb-payday"
                type="number"
                min={1}
                max={31}
                value={payDay}
                onChange={(e) => setPayDay(e.target.value)}
                className="mt-1 w-full px-3 py-2.5 text-sm font-mono tabular-nums border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0D7A5F]"
              />
            </div>
          </div>

          <div className="pt-2 flex items-center justify-between gap-4">
            <Link to="/dashboard" className="text-sm text-slate-500 hover:text-slate-900">
              Skip to Dashboard
            </Link>
            <button
              type="submit"
              disabled={saving}
              className="px-6 py-2.5 text-sm font-semibold text-white bg-[#0D7A5F] hover:bg-[#095C47] disabled:opacity-50 rounded-lg transition-colors"
            >
              {saving ? 'Saving...' : 'Save & Continue'}
            </button>
          </div>
        </form>
      </div>
    </div>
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
    <div className="min-h-screen bg-[var(--bg-app)] text-[var(--text-primary)] flex items-center justify-center p-6">
      <div className="max-w-md w-full bg-white border border-slate-200 rounded-xl p-8">
        <div className="flex items-center justify-between gap-2">
          <Link to="/" className="text-xl font-bold tracking-tight text-[#0F172A]">
            PaySplit
          </Link>
          <ThemeToggle compact />
        </div>
        <h1 className="mt-4 text-2xl font-bold text-slate-900">Reset your password</h1>
        <p className="mt-1 text-sm text-slate-600">
          Enter your account email address to receive a single-use password reset code.
        </p>

        {error && (
          <div className="mt-4 p-3 rounded-lg bg-red-50 border border-red-200 text-sm text-[#DC2626]" role="alert">
            {error}
          </div>
        )}

        {result && (
          <div className="mt-4 p-4 rounded-lg bg-emerald-50 border border-emerald-200 text-sm text-emerald-900 space-y-2">
            <p>{result.message}</p>
            {result.sandboxResetToken && (
              <div className="text-xs font-mono bg-white p-2 rounded border border-emerald-200 break-all">
                Sandbox Reset Code: {result.sandboxResetToken}
              </div>
            )}
            <Link
              to={`/reset-password?email=${encodeURIComponent(email.trim())}${
                result.sandboxResetToken ? `&token=${encodeURIComponent(result.sandboxResetToken)}` : ''
              }`}
              className="inline-block text-xs font-semibold text-[#0D7A5F] hover:underline"
            >
              Continue to Set New Password →
            </Link>
          </div>
        )}

        <form onSubmit={handleSubmit} className="mt-6 space-y-4">
          <div>
            <label htmlFor="fp-email" className="block text-sm font-medium text-slate-700">
              Email address
            </label>
            <input
              id="fp-email"
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="ada@example.com"
              className="mt-1 w-full px-3 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0D7A5F]"
            />
          </div>
          <button
            type="submit"
            disabled={submitting}
            className="w-full py-2.5 px-4 text-sm font-semibold text-white bg-[#0D7A5F] hover:bg-[#095C47] disabled:opacity-50 rounded-lg"
          >
            {submitting ? 'Sending...' : 'Request Reset Code'}
          </button>
        </form>

        <p className="mt-6 text-sm text-slate-600 text-center">
          Remembered your password?{' '}
          <Link to="/login" className="font-medium text-[#0D7A5F] hover:underline">
            Back to Sign in
          </Link>
        </p>
      </div>
    </div>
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
    <div className="min-h-screen bg-[var(--bg-app)] text-[var(--text-primary)] flex items-center justify-center p-6">
      <div className="max-w-md w-full bg-white border border-slate-200 rounded-xl p-8">
        <div className="flex items-center justify-between gap-2">
          <Link to="/" className="text-xl font-bold tracking-tight text-[#0F172A]">
            PaySplit
          </Link>
          <ThemeToggle compact />
        </div>
        <h1 className="mt-4 text-2xl font-bold text-slate-900">Set new password</h1>
        <p className="mt-1 text-sm text-slate-600">
          Enter your email, reset code, and a new password (minimum 8 characters).
        </p>

        {error && (
          <div className="mt-4 p-3 rounded-lg bg-red-50 border border-red-200 text-sm text-[#DC2626]" role="alert">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="mt-6 space-y-4">
          <div>
            <label htmlFor="rp-email" className="block text-sm font-medium text-slate-700">Email address</label>
            <input
              id="rp-email"
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="mt-1 w-full px-3 py-2.5 text-sm border border-slate-300 rounded-lg"
            />
          </div>
          <div>
            <label htmlFor="rp-token" className="block text-sm font-medium text-slate-700">Reset Code</label>
            <input
              id="rp-token"
              type="text"
              required
              value={resetToken}
              onChange={(e) => setResetToken(e.target.value)}
              className="mt-1 w-full px-3 py-2.5 text-sm font-mono border border-slate-300 rounded-lg"
            />
          </div>
          <div>
            <label htmlFor="rp-pass" className="block text-sm font-medium text-slate-700">New Password</label>
            <input
              id="rp-pass"
              type="password"
              required
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              className="mt-1 w-full px-3 py-2.5 text-sm border border-slate-300 rounded-lg"
            />
          </div>
          <button
            type="submit"
            disabled={submitting}
            className="w-full py-2.5 px-4 text-sm font-semibold text-white bg-[#0D7A5F] hover:bg-[#095C47] disabled:opacity-50 rounded-lg"
          >
            {submitting ? 'Updating Password...' : 'Update Password'}
          </button>
        </form>
      </div>
    </div>
  );
}

