import React from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, ShieldCheck, Landmark, Split, BookOpenCheck } from 'lucide-react';
import { usePaySplitAuth } from '../lib/authContext.tsx';
import { ThemeToggle } from '../components/ThemeToggle.tsx';
import { btnPrimarySmCls } from '../components/ui.ts';

export function LandingPage() {
  const { isAuthenticated } = usePaySplitAuth();

  return (
    <div className="min-h-screen bg-app text-ink flex flex-col">
      {/* 3-Zone Top Bar Contract */}
      <header className="bg-surface border-b border-line">
        <div className="max-w-7xl mx-auto px-6 h-16 flex items-center justify-between gap-8">
          <Link to="/" className="flex items-center gap-2.5 whitespace-nowrap shrink-0" aria-label="PaySplit home">
            <span
              className="flex h-8 w-8 items-center justify-center rounded-lg bg-brand-solid text-on-brand"
              aria-hidden="true"
            >
              <Split className="h-4 w-4" />
            </span>
            <span className="font-display text-xl font-bold tracking-tight text-ink">PaySplit</span>
          </Link>

          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-ink-2" aria-label="Marketing">
            <a href="#workflow" className="py-2 hover:text-brand-text transition-colors whitespace-nowrap shrink-0">
              How It Works
            </a>
            <a href="#ledger" className="py-2 hover:text-brand-text transition-colors whitespace-nowrap shrink-0">
              Ledger Architecture
            </a>
            <a href="#compliance" className="py-2 hover:text-brand-text transition-colors whitespace-nowrap shrink-0">
              Nigerian KYC
            </a>
            <Link to="/login" className="py-2 hover:text-brand-text transition-colors whitespace-nowrap shrink-0">
              Sign In
            </Link>
          </nav>

          <div className="shrink-0 flex items-center gap-2.5">
            <ThemeToggle />
            <Link
              to={isAuthenticated ? '/dashboard' : '/register'}
              className={`${btnPrimarySmCls} shrink-0`}
            >
              {isAuthenticated ? 'Open Dashboard' : 'Create Account'}
              <ArrowRight className="w-4 h-4" aria-hidden="true" />
            </Link>
          </div>
        </div>
      </header>

      <main className="flex-1">
        {/* Hero — deep navy panel with brand-blue accents, per design spec */}
        <section className="relative overflow-hidden bg-hero text-white">
          <div
            className="pointer-events-none absolute -right-24 -top-24 h-96 w-96 rounded-full bg-brand/20 blur-3xl"
            aria-hidden="true"
          />
          <div
            className="pointer-events-none absolute -bottom-32 -left-24 h-80 w-80 rounded-full bg-brand-strong/20 blur-3xl"
            aria-hidden="true"
          />
          <div className="relative max-w-7xl mx-auto px-6 pt-14 pb-16">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-stretch">
              <div className="lg:col-span-6 flex flex-col justify-center py-4">
                <p className="text-sm font-semibold uppercase tracking-wide text-brand-300 mb-4">
                  Automated NGN Salary Distribution · Double-Entry Ledger
                </p>
                <h1 className="text-4xl sm:text-5xl font-bold tracking-tight leading-[1.12] [text-wrap:balance]">
                  Route every incoming salary with{' '}
                  <span className="text-brand-400">deterministic precision.</span>
                </h1>
                <p className="mt-5 text-base sm:text-lg text-white/80 leading-relaxed max-w-xl">
                  Receive your monthly salary into a dedicated Paystack virtual collection account.
                  PaySplit verifies the credit, enforces Nigerian NIN and BVN compliance, calculates
                  fixed and percentage allocations in integer kobo, and settles beneficiaries and
                  savings automatically.
                </p>

                <div className="mt-8 flex flex-wrap items-center gap-4">
                  <Link
                    to={isAuthenticated ? '/dashboard' : '/register'}
                    className="inline-flex min-h-11 items-center gap-2 whitespace-nowrap rounded-lg bg-brand px-6 py-3 text-sm font-semibold text-[#0a1e2e] transition-colors hover:bg-brand-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-300 focus-visible:ring-offset-2 focus-visible:ring-offset-hero"
                  >
                    {isAuthenticated ? 'Go to Workspace' : 'Start Salary Setup'}
                    <ArrowRight className="w-4 h-4" aria-hidden="true" />
                  </Link>
                  <Link
                    to="/login"
                    className="inline-flex min-h-11 items-center gap-2 whitespace-nowrap rounded-lg border border-white/30 px-6 py-3 text-sm font-semibold text-white transition-colors hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-300 focus-visible:ring-offset-2 focus-visible:ring-offset-hero"
                  >
                    Sign In to Existing Account
                  </Link>
                </div>
              </div>

              <div className="lg:col-span-6">
                <div className="relative h-full min-h-[320px] rounded-xl overflow-hidden border border-white/15 bg-hero">
                  <img
                    src="/src/assets/images/paysplit_landing_hero_1796746241963.jpg"
                    alt="Modern Lagos financial workspace overlooking the Ikoyi-Lekki skyline"
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover"
                    onError={(e) => {
                      e.currentTarget.style.display = 'none';
                    }}
                  />
                </div>
              </div>
            </div>

            {/* 4-Column Example Salary Split Strip below Hero */}
            <div className="mt-12 bg-surface text-ink border border-line rounded-xl p-6 shadow-lg">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 pb-5 border-b border-line">
                <div>
                  <h2 className="text-base font-semibold text-ink">
                    Example Monthly Salary Split: ₦600,000.00
                  </h2>
                  <p className="text-sm text-ink-3">
                    Calculated in integer kobo (60,000,000 kobo) with floor rounding and zero unrecorded balance.
                  </p>
                </div>
                <span className="text-xs font-mono text-ink-3 tabular-nums">
                  60,000,000 kobo · 4 Active Rules
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6 pt-5">
                <div>
                  <div className="text-xs text-ink-3">10% · Designated Beneficiary</div>
                  <div className="mt-1 text-xl font-semibold font-mono tabular-nums text-ink">
                    ₦60,000.00
                  </div>
                  <div className="mt-1 text-xs text-ink-3">Priority 1 · Percentage rule</div>
                </div>
                <div>
                  <div className="text-xs text-ink-3">Fixed · Mother</div>
                  <div className="mt-1 text-xl font-semibold font-mono tabular-nums text-ink">
                    ₦100,000.00
                  </div>
                  <div className="mt-1 text-xs text-ink-3">Priority 2 · Bank NUBAN</div>
                </div>
                <div>
                  <div className="text-xs text-ink-3">Fixed · Brother + Savings</div>
                  <div className="mt-1 text-xl font-semibold font-mono tabular-nums text-ink">
                    ₦250,000.00
                  </div>
                  <div className="mt-1 text-xs text-ink-3">₦50k Brother · ₦200k Vault</div>
                </div>
                <div>
                  <div className="text-xs text-ink-3">Retained Collection Balance</div>
                  <div className="mt-1 text-xl font-semibold font-mono tabular-nums text-brand-text">
                    ₦190,000.00
                  </div>
                  <div className="mt-1 text-xs text-ink-3">Available after settlement</div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Core Capabilities */}
        <section id="workflow" className="bg-surface border-b border-line py-16">
          <div className="max-w-7xl mx-auto px-6">
            <h2 className="text-2xl sm:text-3xl font-bold text-ink">
              Built around financial correctness and Nigerian compliance
            </h2>
            <p className="mt-2 text-ink-2 max-w-2xl">
              Every salary cycle passes through authenticated verification, KYC enforcement, and balanced ledger posting before a single transfer is initiated.
            </p>

            <div className="mt-10 grid grid-cols-1 md:grid-cols-2 gap-8">
              <div className="p-6 border border-line rounded-xl bg-app">
                <div className="flex items-center gap-3 text-brand-text">
                  <Landmark className="w-5 h-5" aria-hidden="true" />
                  <h3 className="text-base font-semibold text-ink">
                    01. Dedicated Paystack Virtual Collection Account
                  </h3>
                </div>
                <p className="mt-3 text-sm text-ink-2 leading-relaxed">
                  Each user receives a dedicated NUBAN collection account through Paystack. Inbound salary payments are validated by HMAC-SHA512 webhook signatures and server-side transaction verification before entering the ledger.
                </p>
              </div>

              <div id="compliance" className="p-6 border border-line rounded-xl bg-app scroll-mt-20">
                <div className="flex items-center gap-3 text-brand-text">
                  <ShieldCheck className="w-5 h-5" aria-hidden="true" />
                  <h3 className="text-base font-semibold text-ink">
                    02. Nigeria & International KYC Gate
                  </h3>
                </div>
                <p className="mt-3 text-sm text-ink-2 leading-relaxed">
                  Configure internal wallets, beneficiaries, and rules immediately, but payouts stay strictly blocked on the backend until Nigeria (NIN, BVN + liveness) or International (ID/passport + liveness) compliance passes. Identity numbers are encrypted with AES-256-GCM at rest.
                </p>
              </div>

              <div id="ledger" className="p-6 border border-line rounded-xl bg-app scroll-mt-20">
                <div className="flex items-center gap-3 text-brand-text">
                  <BookOpenCheck className="w-5 h-5" aria-hidden="true" />
                  <h3 className="text-base font-semibold text-ink">
                    03. Double-Entry Integer Kobo Ledger
                  </h3>
                </div>
                <p className="mt-3 text-sm text-ink-2 leading-relaxed">
                  Every inflow, clearing reservation, internal wallet deposit, beneficiary disbursement, and reversal records balanced debit and credit entries in integer kobo inside PostgreSQL transactions. Historical entries are immutable.
                </p>
              </div>

              <div className="p-6 border border-line rounded-xl bg-app">
                <div className="flex items-center gap-3 text-brand-text">
                  <Split className="w-5 h-5" aria-hidden="true" />
                  <h3 className="text-base font-semibold text-ink">
                    04. Idempotent Payouts & Safe Retries
                  </h3>
                </div>
                <p className="mt-3 text-sm text-ink-2 leading-relaxed">
                  Duplicate webhooks, process restarts, and repeated manual triggers never double-pay beneficiaries. Unfundable priority rules are skipped cleanly while unallocated funds remain safely in your salary account.
                </p>
              </div>
            </div>
          </div>
        </section>
      </main>

      <footer className="bg-app border-t border-line py-8">
        <div className="max-w-7xl mx-auto px-6 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-ink-3">
          <span>PaySplit · Sandbox & Test Mode Environment (No real funds are moved)</span>
          <nav className="flex items-center gap-6" aria-label="Footer">
            <Link to="/login" className="hover:text-brand-text">Sign In</Link>
            <Link to="/register" className="hover:text-brand-text">Register</Link>
            <Link to="/admin" className="hover:text-brand-text">Admin Portal</Link>
          </nav>
        </div>
      </footer>
    </div>
  );
}
