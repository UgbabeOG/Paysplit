import React, { useEffect, useRef, useState } from 'react';
import {
  alertErrorCls,
  alertWarningCls,
  btnPrimaryCls,
  btnSecondarySmCls,
  fieldCls,
  labelCls,
} from '../components/ui.ts';
import { useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Camera,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  IdCard,
  RefreshCw,
  ShieldAlert,
} from 'lucide-react';
import { AppShell, LoadingRows, ModalFrame, StatusText } from '../components/AppShell.tsx';
import { usePaySplitAuth } from '../lib/authContext.tsx';
import { apiFetch } from '../lib/api.ts';
import { formatDateTime } from '../lib/format.ts';

interface KycStatusResponse {
  status: string;
  kycRegion: 'NG' | 'INTL';
  ngIdType?: 'bvn' | 'nin' | 'both';
  providerCode?: string;
  country: string;
  ninMasked: string;
  bvnMasked: string;
  documentType: string;
  documentMasked: string;
  dob: string;
  dobVerificationStatus?: 'not_returned' | 'verified' | 'mismatch';
  livenessStatus: string;
  livenessConfidence: number | null;
  provider: string;
  providerReference: string;
  rejectionReason: string;
  verifiedAt: string | null;
  ninjaConfigured: boolean;
}

interface ProfileResponse {
  firstName: string;
  lastName: string;
  phone: string;
  country: string;
  dateOfBirth: string;
}

function isValidDateOfBirth(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) &&
    date.toISOString().slice(0, 10) === value &&
    value <= new Date().toISOString().slice(0, 10);
}

const COUNTRY_OPTIONS = [
  { code: 'NG', label: 'Nigeria', dial: '+234' },
  { code: 'GH', label: 'Ghana', dial: '+233' },
  { code: 'KE', label: 'Kenya', dial: '+254' },
  { code: 'GB', label: 'United Kingdom', dial: '+44' },
  { code: 'US', label: 'United States', dial: '+1' },
  { code: 'CA', label: 'Canada', dial: '+1' },
  { code: 'DE', label: 'Germany', dial: '+49' },
];

export function KycPage() {
  const { getAccessToken, user, updateSessionUser } = usePaySplitAuth();
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [country, setCountry] = useState(user?.country || 'NG');
  const [phone, setPhone] = useState(user?.phone || '');
  const [firstName, setFirstName] = useState(user?.firstName || '');
  const [lastName, setLastName] = useState(user?.lastName || '');
  const [kycRegion, setKycRegion] = useState<'NG' | 'INTL'>((user?.country || 'NG') === 'NG' ? 'NG' : 'INTL');
  const [documentType, setDocumentType] = useState<'passport' | 'national_id' | 'drivers_license'>('passport');
  const [documentNumber, setDocumentNumber] = useState('');
  const [dob, setDob] = useState('');
  const [nin, setNin] = useState('');

  const [selfieDataUrl, setSelfieDataUrl] = useState<string | null>(null);
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error' | 'warning'; text: string } | null>(null);
  const [outcomeModal, setOutcomeModal] = useState<{
    status: string;
    message: string;
    providerCode?: string;
  } | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const { data, isLoading, refetch } = useQuery({
    queryKey: ['kyc-status'],
    queryFn: async () => {
      const token = await getAccessToken();
      return apiFetch<KycStatusResponse>('/api/v1/kyc/status', { token });
    },
  });

  const profileQuery = useQuery({
    queryKey: ['me'],
    queryFn: async () => {
      const token = await getAccessToken();
      return apiFetch<ProfileResponse>('/api/v1/me', { token });
    },
  });

  useEffect(() => {
    if (profileQuery.data) {
      setFirstName(profileQuery.data.firstName || '');
      setLastName(profileQuery.data.lastName || '');
      setCountry(profileQuery.data.country || 'NG');
      setPhone(profileQuery.data.phone || '');
      setDob(profileQuery.data.dateOfBirth || '');
      setKycRegion((profileQuery.data.country || 'NG') === 'NG' ? 'NG' : 'INTL');
    }
  }, [profileQuery.data]);

  useEffect(() => {
    if (data) {
      setKycRegion(data.kycRegion === 'INTL' ? 'INTL' : 'NG');
      if (!profileQuery.data?.dateOfBirth && data.dob) setDob(data.dob);
      if (data.status === 'verified') {
        setStep(3);
      }
    }
  }, [data, profileQuery.data?.dateOfBirth]);

  useEffect(() => {
    return () => {
      streamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  const stopCamera = () => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    setCameraActive(false);
  };

  const startCamera = async () => {
    setCameraError(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraError('Camera capture is not supported in this browser.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } },
        audio: false,
      });
      streamRef.current = stream;
      setCameraActive(true);
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }
    } catch {
      setCameraError(
        'Camera permission was denied or no camera device was found. Allow camera access to complete facial liveness capture.',
      );
    }
  };

  const captureSelfie = () => {
    if (!videoRef.current) return;
    const canvas = document.createElement('canvas');
    canvas.width = videoRef.current.videoWidth || 640;
    canvas.height = videoRef.current.videoHeight || 480;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(videoRef.current, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.88);
    setSelfieDataUrl(dataUrl);
    stopCamera();
  };

  const handleSaveProfileStep = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    if (!firstName.trim() || !lastName.trim()) {
      setFeedback({ type: 'error', text: 'Enter your first and last name as shown on your identity document.' });
      return;
    }
    if (!isValidDateOfBirth(dob)) {
      setFeedback({ type: 'error', text: 'Enter a valid date of birth that is not in the future.' });
      return;
    }
    if (!phone.trim() || phone.trim().length < 7) {
      setFeedback({ type: 'error', text: 'Enter a valid mobile phone number for verification alerts.' });
      return;
    }
    try {
      const token = await getAccessToken();
      const profile = await apiFetch<ProfileResponse & { email: string; id: string }>('/api/v1/me', {
        method: 'PUT',
        token,
        body: {
          firstName: firstName.trim(),
          lastName: lastName.trim(),
          country,
          phone: phone.trim(),
          dateOfBirth: dob,
        },
      });
      updateSessionUser(profile);
      await queryClient.invalidateQueries({ queryKey: ['me'] });
      setKycRegion(country === 'NG' ? 'NG' : 'INTL');
      setStep(2);
    } catch (err) {
      setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'Unable to save country and phone' });
    }
  };

  const handleValidateIdentityStep = (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    if (kycRegion === 'INTL' && documentNumber.trim().length < 4) {
      setFeedback({ type: 'error', text: 'Enter a valid government ID or passport number.' });
      return;
    }
    if (!isValidDateOfBirth(dob)) {
      setFeedback({ type: 'error', text: 'Enter a valid date of birth that is not in the future.' });
      return;
    }
    setStep(3);
  };

  const handleSubmitAllKyc = async () => {
    setFeedback(null);
    if (kycRegion === 'NG' && !/^\d{11}$/.test(nin.trim())) {
      setFeedback({ type: 'error', text: 'Enter your 11-digit NIN.' });
      return;
    }
    if (kycRegion === 'INTL' && !selfieDataUrl) {
      setFeedback({ type: 'error', text: 'Capture a live camera selfie inside the oval frame before submitting.' });
      return;
    }

    setSubmitting(true);
    try {
      const token = await getAccessToken();
      const body =
        kycRegion === 'NG'
          ? {
              kycRegion: 'NG',
              ngIdType: 'nin',
              nin: nin.trim(),
              dob,
            }
          : {
              kycRegion: 'INTL',
              country,
              documentType,
              documentNumber: documentNumber.trim(),
              dob,
              selfieBase64: selfieDataUrl,
            };

      const res = await apiFetch<{
        status: string;
        providerCode?: string;
        ninMasked?: string;
        message?: string;
        rejectionReason?: string;
      }>('/api/v1/kyc/initiate', {
        method: 'POST',
        token,
        body,
      });

      await queryClient.invalidateQueries({ queryKey: ['kyc-status'] });
      await queryClient.invalidateQueries({ queryKey: ['dashboard'] });

      setOutcomeModal({
        status: res.status,
        providerCode: res.providerCode,
        message:
          res.status === 'verified'
            ? kycRegion === 'NG'
              ? 'Your NIN and profile-name match were verified. Liveness is not collected for this check.'
              : 'Your identity and liveness verification have been approved. Collection accounts and salary disbursements are now unlocked.'
            : res.message ||
              res.rejectionReason ||
              `Your submission status is ${res.status.replaceAll('_', ' ')}.`,
      });
    } catch (err) {
      await refetch();
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'KYC submission failed',
      });
    } finally {
      if (kycRegion === 'NG') setNin('');
      setSubmitting(false);
    }
  };

  const handleRefreshStatus = async () => {
    setFeedback(null);
    try {
      const token = await getAccessToken();
      const res = await apiFetch<{ status: string }>('/api/v1/kyc/callback', { method: 'POST', token });
      await refetch();
      setFeedback({ type: 'success', text: `Verification status refreshed: ${res.status}` });
    } catch (err) {
      setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'Unable to refresh status' });
    }
  };

  const selectedCountryObj = COUNTRY_OPTIONS.find((c) => c.code === country) ?? COUNTRY_OPTIONS[0];

  const stepsMeta = [
    { id: 1 as const, label: 'Profile Basics' },
    { id: 2 as const, label: 'Identity Verification' },
    { id: 3 as const, label: kycRegion === 'NG' ? 'NIN Verification' : 'Biometrics Liveness' },
  ];

  return (
    <AppShell
      title="Complete KYC"
      breadcrumb="Dashboard / Onboarding & Compliance"
      action={
        data?.kycRegion === 'NG' && data.providerReference && data.livenessStatus === 'submitted' ? (
          <button type="button" onClick={handleRefreshStatus} className={btnSecondarySmCls}>
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh Provider Status
          </button>
        ) : null
      }
    >
      {isLoading && <LoadingRows count={4} />}

      {data && (
        <div className="space-y-6">
          {/* Top Compliance Status Strip */}
          <div className="rounded-2xl border border-line bg-surface p-4 sm:p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div className="flex items-start gap-3">
              {data.status === 'verified' ? (
                <CheckCircle2 className="w-5 h-5 text-success-text shrink-0 mt-0.5" />
              ) : (
                <ShieldAlert className="w-5 h-5 text-warning-text shrink-0 mt-0.5" />
              )}
              <div>
                <div className="flex items-center gap-3 flex-wrap">
                  <span className="text-sm font-semibold text-ink">Verification Status:</span>
                  <StatusText status={data.status} />
                  {data.providerCode && (
                    <span className="text-xs font-mono text-ink-3">Code: {data.providerCode}</span>
                  )}
                </div>
                <p className="text-xs text-ink-3 mt-1">
                  {data.status === 'verified'
                    ? `Verified via ${data.provider.toUpperCase()} (${data.kycRegion})${
                        data.verifiedAt ? ` on ${formatDateTime(data.verifiedAt)}` : ''
                      }. Virtual collection account and external payouts are active.`
                    : 'External transfers, virtual collection accounts, and wallet-to-salary movements remain blocked until KYC verification is approved.'}
                </p>
                {data.rejectionReason && (
                  <p className="mt-1.5 text-xs font-medium text-danger-text">{data.rejectionReason}</p>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-4 text-xs border-t md:border-t-0 pt-3 md:pt-0 border-line shrink-0">
              {data.kycRegion === 'NG' ? (
                <>
                  <div>
                    <div className="text-ink-3">NIN Verification</div>
                    <div className="font-mono font-medium text-ink">
                      {data.ninMasked || 'Not submitted'}
                    </div>
                  </div>
                </>
              ) : (
                <div>
                  <div className="text-ink-3">Document</div>
                  <div className="font-mono font-medium text-ink">
                    {data.documentMasked || 'Not submitted'}
                  </div>
                </div>
              )}
              <div>
                <div className="text-ink-3">Liveness</div>
                {data.kycRegion === 'NG' ? (
                  <div className="font-medium text-ink">Not required</div>
                ) : (
                  <StatusText status={data.livenessStatus} />
                )}
              </div>
            </div>
          </div>

          {/* Main 2-Column Stepper Card matching design 22.53.01.png & 22.53.20.png */}
          <div className="rounded-2xl border border-line bg-surface p-4 sm:p-6">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
              {/* Left Vertical Stepper Panel */}
              <div className="lg:col-span-4 rounded-xl bg-gradient-to-b from-brand-soft/80 to-surface dark:from-raised dark:to-surface border border-line p-6 flex flex-col items-center justify-between text-center">
                <div className="w-16 h-16 rounded-2xl bg-surface border border-line flex items-center justify-center shadow-xs mt-2">
                  <IdCard className="w-8 h-8 text-brand-text" />
                </div>

                <div className="my-8 space-y-6 w-full max-w-[220px]">
                  {stepsMeta.map((s) => {
                    const completed = step > s.id || data.status === 'verified';
                    const active = step === s.id;
                    return (
                      <button
                        key={s.id}
                        type="button"
                        onClick={() => setStep(s.id)}
                        className="w-full flex flex-col items-center gap-1.5 group"
                      >
                        <span
                          className={`flex h-6 w-6 items-center justify-center rounded-full border text-xs transition-colors ${
                            completed
                              ? 'bg-ink text-surface border-ink'
                              : active
                                ? 'bg-brand-solid text-on-brand border-brand-solid'
                                : 'bg-surface text-ink-3 border-line-strong'
                          }`}
                        >
                          {completed || active ? <Check className="w-3.5 h-3.5" /> : s.id}
                        </span>
                        <span
                          className={`text-sm font-medium ${
                            active
                              ? 'text-brand-text font-semibold'
                              : completed
                                ? 'text-ink'
                                : 'text-ink-3 group-hover:text-ink-2'
                          }`}
                        >
                          {s.label}
                        </span>
                      </button>
                    );
                  })}
                </div>

                <p className="text-xs text-ink-3 leading-relaxed">
                  {kycRegion === 'NG'
                    ? 'Your NIN is sent securely to Ninja for a registry and profile-name check. PaySplit keeps only a masked copy.'
                    : 'International identity details and a live selfie are submitted for compliance review.'}
                </p>
              </div>

              {/* Right Active Step Panel */}
              <div className="lg:col-span-8 rounded-xl border border-line bg-surface p-6 flex flex-col">
                <div className="flex items-center justify-between text-xs pb-4 border-b border-line">
                  <button
                    type="button"
                    disabled={step === 1}
                    onClick={() => setStep(step === 3 ? 2 : 1)}
                    className="inline-flex items-center gap-1 font-medium text-ink-2 hover:text-ink disabled:opacity-40"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" />
                    Previous
                  </button>
                  <span className="text-ink-3">Step {step} of 3</span>
                  <button
                    type="button"
                    onClick={() => navigate('/dashboard')}
                    className="inline-flex items-center gap-1 font-medium text-brand-text hover:underline"
                  >
                    Skip to Dashboard
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </div>

                {feedback && (
                  <div
                    className={`mt-4 p-3 rounded-lg border text-sm ${
                      feedback.type === 'success'
                        ? 'bg-success-soft border-success-line text-success-text'
                        : feedback.type === 'warning'
                          ? 'bg-warning-soft border-warning-line text-warning-text'
                          : 'bg-danger-soft border-danger-line text-danger-text'
                    }`}
                    role="alert"
                  >
                    {feedback.text}
                  </div>
                )}

                {step === 1 && (
                  <form onSubmit={handleSaveProfileStep} className="mt-6 flex-1 flex flex-col justify-between space-y-6">
                    <div className="space-y-4">
                      <div>
                        <h2 className="text-xl font-bold text-ink">Profile Basics</h2>
                        <p className="mt-1 text-sm text-ink-3">
                          Confirm your profile details. Your name and date of birth should match your identity document.
                        </p>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <div>
                          <label htmlFor="kyc-first-name" className={labelCls}>First name</label>
                          <input
                            id="kyc-first-name"
                            value={firstName}
                            onChange={(e) => setFirstName(e.target.value)}
                            autoComplete="given-name"
                            maxLength={80}
                            className={fieldCls}
                            required
                          />
                        </div>
                        <div>
                          <label htmlFor="kyc-last-name" className={labelCls}>Last name</label>
                          <input
                            id="kyc-last-name"
                            value={lastName}
                            onChange={(e) => setLastName(e.target.value)}
                            autoComplete="family-name"
                            maxLength={80}
                            className={fieldCls}
                            required
                          />
                        </div>
                      </div>

                      <div>
                        <label htmlFor="kyc-profile-dob" className={labelCls}>Date of birth</label>
                        <input
                          id="kyc-profile-dob"
                          type="date"
                          value={dob}
                          max={new Date().toISOString().slice(0, 10)}
                          onChange={(e) => setDob(e.target.value)}
                          className={`${fieldCls} sm:w-64`}
                          required
                        />
                        <p className="mt-1 text-xs text-ink-3">
                          This is saved to your profile. The current Nigerian NIN provider response does not return a date of birth, so it is not marked provider-verified.
                        </p>
                      </div>

                      <div>
                        <label htmlFor="kyc-step-country" className={labelCls}>
                          Country
                        </label>
                        <select
                          id="kyc-step-country"
                          value={country}
                          onChange={(e) => {
                            setCountry(e.target.value);
                            setKycRegion(e.target.value === 'NG' ? 'NG' : 'INTL');
                          }}
                          className={fieldCls}
                        >
                          {COUNTRY_OPTIONS.map((c) => (
                            <option key={c.code} value={c.code}>
                              {c.label} ({c.code})
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label htmlFor="kyc-step-phone" className={labelCls}>
                          Mobile Phone Number ({selectedCountryObj.dial})
                        </label>
                        <input
                          id="kyc-step-phone"
                          type="tel"
                          value={phone}
                          onChange={(e) => setPhone(e.target.value)}
                          placeholder={`${selectedCountryObj.dial}8034567890`}
                          className={fieldCls}
                        />
                      </div>
                    </div>

                    <button type="submit" className={`${btnPrimaryCls} w-full`}>
                      Continue
                    </button>
                  </form>
                )}

                {step === 2 && (
                  <form onSubmit={handleValidateIdentityStep} className="mt-6 flex-1 flex flex-col justify-between space-y-6">
                    <div className="space-y-5">
                      <div>
                        <h2 className="text-xl font-bold text-ink">Select Verification Region</h2>
                        <p className="mt-1 text-sm text-ink-3">
                          Choose the verification route for your country.
                        </p>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <button
                          type="button"
                          onClick={() => setKycRegion('NG')}
                          className={`p-4 rounded-xl border text-left transition-colors flex items-center justify-between ${
                            kycRegion === 'NG'
                              ? 'border-ink bg-subtle'
                              : 'border-line bg-surface hover:bg-hover'
                          }`}
                        >
                          <div>
                            <div className="text-sm font-semibold text-ink">Nigeria Identity</div>
                            <div className="text-xs text-ink-3 mt-0.5">NIN registry and profile-name check</div>
                          </div>
                          <span
                            className={`h-4 w-4 rounded-full border-2 flex items-center justify-center ${
                              kycRegion === 'NG' ? 'border-ink' : 'border-line-strong'
                            }`}
                          >
                            {kycRegion === 'NG' && <span className="h-2 w-2 rounded-full bg-ink" />}
                          </span>
                        </button>

                        <button
                          type="button"
                          onClick={() => setKycRegion('INTL')}
                          className={`p-4 rounded-xl border text-left transition-colors flex items-center justify-between ${
                            kycRegion === 'INTL'
                              ? 'border-ink bg-subtle'
                              : 'border-line bg-surface hover:bg-hover'
                          }`}
                        >
                          <div>
                            <div className="text-sm font-semibold text-ink">International ID</div>
                            <div className="text-xs text-ink-3 mt-0.5">Passport / National ID</div>
                          </div>
                          <span
                            className={`h-4 w-4 rounded-full border-2 flex items-center justify-center ${
                              kycRegion === 'INTL' ? 'border-ink' : 'border-line-strong'
                            }`}
                          >
                            {kycRegion === 'INTL' && <span className="h-2 w-2 rounded-full bg-ink" />}
                          </span>
                        </button>
                      </div>

                      {kycRegion === 'NG' ? (
                        <div className="rounded-xl border border-line bg-app p-4">
                          <h3 className="text-sm font-semibold text-ink">Verify securely with Ninja</h3>
                          <p className="mt-1 text-sm text-ink-3">
                            Enter your NIN for a secure registry and profile-name check. PaySplit stores only a masked
                            NIN and the verification result; no selfie or liveness check is performed.
                          </p>
                        </div>
                      ) : (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                          <div>
                            <label htmlFor="kyc-doctype" className={labelCls}>
                              Document Type
                            </label>
                            <select
                              id="kyc-doctype"
                              value={documentType}
                              onChange={(e) =>
                                setDocumentType(e.target.value as 'passport' | 'national_id' | 'drivers_license')
                              }
                              className={fieldCls}
                            >
                              <option value="passport">International Passport</option>
                              <option value="national_id">National ID Card</option>
                              <option value="drivers_license">Driver&apos;s License</option>
                            </select>
                          </div>
                          <div>
                            <label htmlFor="kyc-docnum" className={labelCls}>
                              Document Number *
                            </label>
                            <input
                              id="kyc-docnum"
                              type="password"
                              value={documentNumber}
                              onChange={(e) => setDocumentNumber(e.target.value)}
                              placeholder="A12345678"
                              className={`${fieldCls} font-mono`}
                            />
                          </div>
                        </div>
                      )}

                    </div>

                    <button type="submit" className={`${btnPrimaryCls} w-full`}>
                      {kycRegion === 'NG' ? 'Continue to NIN Verification' : 'Continue to Biometrics Liveness'}
                    </button>
                  </form>
                )}

                {step === 3 && (
                  <div className="mt-6 flex-1 flex flex-col justify-between space-y-6">
                    {kycRegion === 'NG' ? (
                      <div className="space-y-4">
                        <div>
                          <h2 className="text-xl font-bold text-ink">Verify Nigerian NIN</h2>
                          <p className="mt-1 text-sm text-ink-3">
                            Ninja will compare your NIN with the first and last names on your PaySplit profile. Your full NIN is not retained by PaySplit.
                          </p>
                        </div>
                        <div>
                          <label htmlFor="kyc-nin" className={labelCls}>
                            11-digit NIN *
                          </label>
                          <input
                            id="kyc-nin"
                            type="password"
                            inputMode="numeric"
                            autoComplete="new-password"
                            maxLength={11}
                            value={nin}
                            onChange={(e) => setNin(e.target.value)}
                            placeholder="Enter your 11-digit NIN"
                            className={`${fieldCls} font-mono`}
                          />
                          <p className="mt-1 text-xs text-ink-3">
                            Use the name shown on your NIN record in your PaySplit profile.
                          </p>
                        </div>
                      </div>
                    ) : (
                    <div className="space-y-4">
                      <div>
                        <h2 className="text-xl font-bold text-ink">Biometrics Liveness Verification</h2>
                        <p className="mt-1 text-sm text-ink-3">
                          Position your face inside the oval guide and look directly into the camera frame.
                        </p>
                      </div>

                      {cameraError && (
                        <div className={alertErrorCls} role="alert">
                          {cameraError}
                        </div>
                      )}

                      <div className="rounded-2xl border border-line bg-app p-6 flex flex-col items-center justify-center gap-4">
                        {cameraActive ? (
                          <>
                            <div className="relative w-56 h-72 rounded-full overflow-hidden border-4 border-success bg-hero shadow-md">
                              <video
                                ref={videoRef}
                                autoPlay
                                playsInline
                                muted
                                className="w-full h-full object-cover"
                              />
                            </div>
                            <p className="text-xs text-ink-3">Position your face inside the oval</p>
                            <button
                              type="button"
                              onClick={captureSelfie}
                              className={`${btnPrimaryCls} w-full max-w-sm`}
                            >
                              Take Shot
                            </button>
                          </>
                        ) : selfieDataUrl ? (
                          <>
                            <div className="w-48 h-60 rounded-full overflow-hidden border-4 border-success shadow-sm">
                              <img
                                src={selfieDataUrl}
                                alt="Captured facial liveness frame"
                                className="w-full h-full object-cover"
                              />
                            </div>
                            <div className="flex items-center gap-3">
                              <button
                                type="button"
                                onClick={startCamera}
                                className={btnSecondarySmCls}
                              >
                                Retake Photo
                              </button>
                            </div>
                          </>
                        ) : (
                          <>
                            <div className="w-44 h-56 rounded-full border-2 border-dashed border-line-strong bg-surface flex flex-col items-center justify-center text-ink-3 gap-2">
                              <Camera className="w-8 h-8" />
                              <span className="text-xs">Live Selfie Required</span>
                            </div>
                            <button
                              type="button"
                              onClick={startCamera}
                              className={`${btnSecondarySmCls} px-5`}
                            >
                              <Camera className="w-4 h-4" />
                              Open Camera
                            </button>
                          </>
                        )}
                      </div>

                      {(data.status === 'reverification_required' || data.status === 'requires_review') && (
                        <div className={alertWarningCls}>
                          {data.status === 'reverification_required'
                            ? 'Re-verification is required before disbursements or wallet withdrawals can resume.'
                            : 'Your verification requires additional action or compliance review.'}
                        </div>
                      )}
                    </div>
                    )}

                    <button
                      type="button"
                      disabled={
                        submitting ||
                        (kycRegion === 'NG' && !/^\d{11}$/.test(nin.trim())) ||
                        (kycRegion === 'INTL' && !selfieDataUrl)
                      }
                      onClick={() => void handleSubmitAllKyc()}
                      className={`${btnPrimaryCls} w-full`}
                    >
                      {submitting
                        ? 'Starting Verification...'
                        : kycRegion === 'NG'
                          ? 'Verify NIN'
                          : 'Submit KYC Verification'}
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* KYC Outcome Modal matching design 22.54.09.png */}
      {outcomeModal && (
        <ModalFrame
          title={
            outcomeModal.status === 'verified'
              ? 'Identity Approved'
              : outcomeModal.status === 'rejected'
                ? 'NIN Not Verified'
                : outcomeModal.status === 'requires_review'
                  ? 'Review Required'
                  : 'Verification Submitted'
          }
          onClose={() => setOutcomeModal(null)}
          maxWidth="max-w-md"
        >
          <div className="text-center space-y-4">
            <div
              className={`mx-auto flex h-14 w-14 items-center justify-center rounded-full ${
                outcomeModal.status === 'verified'
                  ? 'bg-brand-solid text-on-brand'
                  : 'bg-warning-soft text-warning-text'
              }`}
            >
              {outcomeModal.status === 'verified' ? (
                <Check className="w-7 h-7" />
              ) : (
                <ShieldAlert className="w-7 h-7" />
              )}
            </div>
            <div>
              <StatusText status={outcomeModal.status} />
              <p className="mt-2 text-sm text-ink-2">{outcomeModal.message}</p>
              {outcomeModal.providerCode && (
                <p className="mt-1 font-mono text-xs text-ink-3">Provider Code: {outcomeModal.providerCode}</p>
              )}
            </div>
            <div className="pt-2 flex flex-col gap-2">
              <button
                type="button"
                onClick={() => {
                  setOutcomeModal(null);
                  navigate('/dashboard');
                }}
                className={`${btnPrimaryCls} w-full`}
              >
                Continue to Dashboard
              </button>
              <button
                type="button"
                onClick={() => {
                  setOutcomeModal(null);
                  navigate('/settings/salary');
                }}
                className={`${btnSecondarySmCls} w-full`}
              >
                Set Up Salary Collection Account
              </button>
            </div>
          </div>
        </ModalFrame>
      )}
    </AppShell>
  );
}
