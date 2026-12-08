import React, { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Camera, CheckCircle2, ShieldAlert, RefreshCw } from 'lucide-react';
import { AppShell, LoadingRows, StatusText } from '../components/AppShell.tsx';
import { usePaySplitAuth } from '../lib/authContext.tsx';
import { ApiError, apiFetch } from '../lib/api.ts';
import { formatDateTime } from '../lib/format.ts';

interface KycStatusResponse {
  status: string;
  ninMasked: string;
  bvnMasked: string;
  dob: string;
  livenessStatus: string;
  livenessConfidence: number | null;
  provider: string;
  providerReference: string;
  rejectionReason: string;
  verifiedAt: string | null;
  dojahConfigured: boolean;
}

export function KycPage() {
  const { getAccessToken } = usePaySplitAuth();
  const queryClient = useQueryClient();

  const [nin, setNin] = useState('');
  const [bvn, setBvn] = useState('');
  const [dob, setDob] = useState('');
  const [selfieDataUrl, setSelfieDataUrl] = useState<string | null>(null);
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error' | 'warning'; text: string } | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const { data, isLoading, refetch } = useQuery({
    queryKey: ['kyc-status'],
    queryFn: async () => {
      const token = await getAccessToken();
      return apiFetch<KycStatusResponse>('/api/v1/kyc/status', { token });
    },
  });

  useEffect(() => {
    return () => {
      streamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, []);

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
      setCameraError('Camera permission was denied or no camera device was found. Please allow camera access for liveness verification.');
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
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    setCameraActive(false);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    if (!/^\d{11}$/.test(nin)) {
      setFeedback({ type: 'error', text: 'NIN must be exactly 11 digits.' });
      return;
    }
    if (!/^\d{11}$/.test(bvn)) {
      setFeedback({ type: 'error', text: 'BVN must be exactly 11 digits.' });
      return;
    }
    if (!dob) {
      setFeedback({ type: 'error', text: 'Date of birth is required.' });
      return;
    }
    if (!selfieDataUrl) {
      setFeedback({ type: 'error', text: 'Please capture a live liveness selfie using your camera before submitting.' });
      return;
    }

    setSubmitting(true);
    try {
      const token = await getAccessToken();
      const res = await apiFetch<{ status: string; rejectionReason?: string }>('/api/v1/kyc/initiate', {
        method: 'POST',
        token,
        body: {
          nin,
          bvn,
          dob,
          selfieBase64: selfieDataUrl,
        },
      });
      await queryClient.invalidateQueries({ queryKey: ['kyc-status'] });
      await queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      if (res.status === 'verified') {
        setFeedback({ type: 'success', text: 'Dojah KYC verification approved. Salary disbursements are now unlocked.' });
      } else {
        setFeedback({ type: 'warning', text: res.rejectionReason || `Verification status updated: ${res.status}` });
      }
    } catch (err) {
      await refetch();
      if (err instanceof ApiError && err.code === 'PROVIDER_CREDENTIALS_MISSING') {
        setFeedback({
          type: 'warning',
          text: `Your masked KYC details were encrypted and saved as pending. ${err.message}`,
        });
      } else {
        setFeedback({
          type: 'error',
          text: err instanceof Error ? err.message : 'KYC submission failed',
        });
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleRefreshDojah = async () => {
    setFeedback(null);
    try {
      const token = await getAccessToken();
      const res = await apiFetch<{ status: string }>('/api/v1/kyc/callback', { method: 'POST', token });
      await refetch();
      setFeedback({ type: 'success', text: `Dojah status refreshed: ${res.status}` });
    } catch (err) {
      setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'Unable to refresh status' });
    }
  };

  return (
    <AppShell
      title="Nigerian KYC Verification"
      breadcrumb="Compliance / Dojah Sandbox"
      action={
        data?.providerReference ? (
          <button
            type="button"
            onClick={handleRefreshDojah}
            className="px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg inline-flex items-center gap-1.5"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh Status
          </button>
        ) : null
      }
    >
      {isLoading && <LoadingRows count={4} />}

      {data && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-5 space-y-6">
            <div className="bg-white border border-slate-200 rounded-xl p-6">
              <div className="text-xs text-slate-500">Current Verification Status</div>
              <div className="mt-2 flex items-center gap-2">
                {data.status === 'verified' ? (
                  <CheckCircle2 className="w-5 h-5 text-[#16A34A]" />
                ) : (
                  <ShieldAlert className="w-5 h-5 text-[#D97706]" />
                )}
                <span className="text-lg font-semibold text-slate-900">
                  <StatusText status={data.status} />
                </span>
              </div>

              <div className="mt-5 space-y-3 text-sm border-t border-slate-100 pt-4">
                <div className="flex justify-between">
                  <span className="text-slate-500">NIN (Masked)</span>
                  <span className="font-mono text-slate-900">{data.ninMasked || 'Not submitted'}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">BVN (Masked)</span>
                  <span className="font-mono text-slate-900">{data.bvnMasked || 'Not submitted'}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Liveness Check</span>
                  <StatusText status={data.livenessStatus} />
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Dojah Sandbox Key</span>
                  <span className="text-xs font-medium text-slate-700">
                    {data.dojahConfigured ? 'Configured' : 'Awaiting DOJAH_APP_ID & DOJAH_SECRET_KEY'}
                  </span>
                </div>
                {data.verifiedAt && (
                  <div className="flex justify-between">
                    <span className="text-slate-500">Verified At</span>
                    <span className="text-xs text-slate-700">{formatDateTime(data.verifiedAt)}</span>
                  </div>
                )}
              </div>

              {data.rejectionReason && (
                <div className="mt-4 p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-[#DC2626]">
                  {data.rejectionReason}
                </div>
              )}
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-6">
              <h2 className="text-sm font-semibold text-slate-900">Verification Workflow</h2>
              <ol className="mt-3 space-y-2.5 text-xs text-slate-600">
                <li>1. Enter your 11-digit NIN, 11-digit BVN, and date of birth.</li>
                <li>2. Capture a live selfie via your device camera for Dojah facial liveness verification.</li>
                <li>3. PaySplit validates BVN demographics and NIN face match via Dojah Sandbox.</li>
                <li>4. Disbursements remain locked by backend policy until verification reaches Verified.</li>
              </ol>
            </div>
          </div>

          <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-6">
            <h2 className="text-base font-semibold text-slate-900">Submit Identity & Liveness Check</h2>
            <p className="mt-1 text-xs text-slate-500">
              NIN and BVN values are encrypted with AES-256-GCM at rest and never logged in plaintext.
            </p>

            {feedback && (
              <div
                className={`mt-4 p-3 rounded-lg border text-sm ${
                  feedback.type === 'success'
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                    : feedback.type === 'warning'
                      ? 'bg-amber-50 border-amber-200 text-amber-900'
                      : 'bg-red-50 border-red-200 text-[#DC2626]'
                }`}
                role="alert"
              >
                {feedback.text}
              </div>
            )}

            <form onSubmit={handleSubmit} className="mt-5 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="kyc-nin" className="block text-sm font-medium text-slate-700">
                    11-Digit NIN
                  </label>
                  <input
                    id="kyc-nin"
                    type="password"
                    inputMode="numeric"
                    maxLength={11}
                    value={nin}
                    onChange={(e) => setNin(e.target.value.replace(/\D/g, ''))}
                    placeholder="70123456789"
                    className="mt-1 w-full px-3 py-2.5 text-sm font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0D7A5F]"
                  />
                </div>
                <div>
                  <label htmlFor="kyc-bvn" className="block text-sm font-medium text-slate-700">
                    11-Digit BVN
                  </label>
                  <input
                    id="kyc-bvn"
                    type="password"
                    inputMode="numeric"
                    maxLength={11}
                    value={bvn}
                    onChange={(e) => setBvn(e.target.value.replace(/\D/g, ''))}
                    placeholder="22222222222"
                    className="mt-1 w-full px-3 py-2.5 text-sm font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0D7A5F]"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="kyc-dob" className="block text-sm font-medium text-slate-700">
                  Date of Birth
                </label>
                <input
                  id="kyc-dob"
                  type="date"
                  value={dob}
                  onChange={(e) => setDob(e.target.value)}
                  className="mt-1 w-full sm:w-64 px-3 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0D7A5F]"
                />
              </div>

              {/* Camera Liveness Capture */}
              <div className="pt-2">
                <span className="block text-sm font-medium text-slate-700 mb-2">
                  Live Selfie Liveness Capture
                </span>

                {cameraError && (
                  <div className="mb-3 p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-[#DC2626]">
                    {cameraError}
                  </div>
                )}

                <div className="border border-slate-200 rounded-xl p-4 bg-[#F8FAFC]">
                  {cameraActive ? (
                    <div className="space-y-3">
                      <video
                        ref={videoRef}
                        autoPlay
                        playsInline
                        muted
                        className="w-full max-h-64 rounded-lg bg-slate-900 object-cover"
                      />
                      <button
                        type="button"
                        onClick={captureSelfie}
                        className="px-4 py-2 text-xs font-semibold text-white bg-[#0D7A5F] hover:bg-[#095C47] rounded-lg"
                      >
                        Capture Selfie Photo
                      </button>
                    </div>
                  ) : selfieDataUrl ? (
                    <div className="flex items-center gap-4">
                      <img
                        src={selfieDataUrl}
                        alt="Captured live selfie"
                        className="w-24 h-24 rounded-lg object-cover border border-slate-200"
                      />
                      <div>
                        <p className="text-sm font-medium text-slate-900">Selfie captured</p>
                        <button
                          type="button"
                          onClick={startCamera}
                          className="mt-2 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg"
                        >
                          Retake Photo
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <p className="text-xs text-slate-600">
                        Use your device camera to capture a live selfie for Dojah facial liveness verification.
                      </p>
                      <button
                        type="button"
                        onClick={startCamera}
                        className="px-4 py-2 text-xs font-semibold text-slate-900 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg inline-flex items-center gap-2 whitespace-nowrap"
                      >
                        <Camera className="w-4 h-4" />
                        Open Camera
                      </button>
                    </div>
                  )}
                </div>
              </div>

              <div className="pt-2">
                <button
                  type="submit"
                  disabled={submitting || data.status === 'verified'}
                  className="px-6 py-2.5 text-sm font-semibold text-white bg-[#0D7A5F] hover:bg-[#095C47] disabled:opacity-50 rounded-lg transition-colors"
                >
                  {submitting
                    ? 'Verifying with Dojah...'
                    : data.status === 'verified'
                      ? 'KYC Verified'
                      : 'Submit KYC Verification'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </AppShell>
  );
}
