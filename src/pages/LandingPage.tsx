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
      {/* 3-Zone Top Bar */}
      <header className="sticky top-0 z-30 bg-surface border-b border-line">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-6">
          <Link to="/" className="flex items-center gap-2.5 whitespace-nowrap shrink-0" aria-label="PaySplit home">
            <span
              className="flex h-8 w-8 items-center justify-center rounded-lg bg-brand-solid text-on-brand"
              aria-hidden="true"
            >
              <Split className="h-4 w-4" />
            </span>
            <span className="font-display text-lg font-bold tracking-tight text-ink">Paysplit</span>
          </Link>

          <nav className="hidden md:flex items-center gap-7 text-sm font-medium text-ink-2" aria-label="Marketing">
            <a href="#workflow" className="py-2 hover:text-brand-text transition-colors whitespace-nowrap shrink-0">
              How It Works
            </a>
            <a href="#ledger" className="py-2 hover:text-brand-text transition-colors whitespace-nowrap shrink-0">
              Ledger Architecture
            </a>
            <a href="#compliance" className="py-2 hover:text-brand-text transition-colors whitespace-nowrap shrink-0">
              Nigerian KYC
            </a>
            <Link to="/admin" className="py-2 hover:text-brand-text transition-colors whitespace-nowrap shrink-0">
              Admin Portal
            </Link>
          </nav>

          <div className="shrink-0 flex items-center gap-2.5">
            <ThemeToggle compact />
            {!isAuthenticated && (
              <Link
                to="/login"
                className="hidden sm:inline-flex items-center gap-1 px-3 py-2 text-xs font-semibold text-ink-2 hover:text-ink whitespace-nowrap"
              >
                Login →
              </Link>
            )}
            <Link
              to={isAuthenticated ? '/dashboard' : '/register'}
              className={`${btnPrimarySmCls} shrink-0`}
            >
              {isAuthenticated ? 'Open Dashboard' : 'Get Started'}
              <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
            </Link>
          </div>
        </div>
      </header>

      <main className="flex-1">
        {/* Hero — dark financial cockpit aesthetic */}
        <section className="relative overflow-hidden bg-[#060d13] text-white">
          <div
            className="pointer-events-none absolute -right-24 -top-24 h-96 w-96 rounded-full bg-brand/20 blur-3xl"
            aria-hidden="true"
          />
          <div
            className="pointer-events-none absolute -bottom-32 -left-24 h-80 w-80 rounded-full bg-brand-strong/20 blur-3xl"
            aria-hidden="true"
          />
          <div className="relative max-w-7xl mx-auto px-4 sm:px-6 pt-14 pb-16">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-center">
              <div className="lg:col-span-6 flex flex-col justify-center">
                <p className="text-xs font-semibold uppercase tracking-widest text-brand-300 mb-4">
                  Automated Salary Distribution · Double-Entry Ledger
                </p>
                <h1 className="text-4xl sm:text-5xl font-bold tracking-tight leading-[1.12] [text-wrap:balance]">
                  We automate salary partitions that ignite{' '}
                  <span className="text-brand-400">financial clarity.</span>
                </h1>
                <p className="mt-5 text-base sm:text-lg text-white/75 leading-relaxed max-w-xl">
                  Receive your monthly salary into a dedicated Paystack virtual collection account.
                  PaySplit verifies the credit, enforces NIN identity checks and international document/liveness review, and calculates
                  fixed and percentage rules in integer kobo, and settles wallets and beneficiaries automatically.
                </p>

                <div className="mt-8 flex flex-wrap items-center gap-4">
                  <Link
                    to={isAuthenticated ? '/dashboard' : '/register'}
                    className="inline-flex min-h-11 items-center gap-2 whitespace-nowrap rounded-lg bg-brand px-6 py-3 text-sm font-semibold text-[#0a1e2e] transition-colors hover:bg-brand-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-300"
                  >
                    {isAuthenticated ? 'Go to Workspace' : 'Start Salary Setup'}
                    <ArrowRight className="w-4 h-4" aria-hidden="true" />
                  </Link>
                  <Link
                    to="/login"
                    className="inline-flex min-h-11 items-center gap-2 whitespace-nowrap rounded-lg border border-white/25 px-6 py-3 text-sm font-semibold text-white transition-colors hover:bg-white/10"
                  >
                    Sign In
                  </Link>
                </div>
              </div>

              <div className="lg:col-span-6">
                <div className="relative rounded-2xl overflow-hidden border border-white/15 bg-[#0f2b3e]/80 shadow-2xl p-6 space-y-5">
                  <div className="flex items-center justify-between border-b border-white/10 pb-4">
                    <div>
                      <div className="text-xs text-white/60">Dedicated Collection NUBAN</div>
                      <div className="mt-1 font-mono text-lg font-bold tracking-wider text-white tabular-nums">
                        9918472610 · Wema / Paystack
                      </div>
                    </div>
                    <span className="text-xs font-semibold text-brand-300">Auto-Split Active</span>
                  </div>
                  <div className="grid grid-cols-2 gap-4">
                    <div className="rounded-xl bg-white/5 border border-white/10 p-4">
                      <div className="text-xs text-white/60">Incoming Salary Credit</div>
                      <div className="mt-1.5 text-2xl font-bold font-mono tabular-nums text-white">
                        ₦600,000.00
                      </div>
                    </div>
                    <div className="rounded-xl bg-white/5 border border-white/10 p-4">
                      <div className="text-xs text-white/60">Distributed via 4 Rules</div>
                      <div className="mt-1.5 text-2xl font-bold font-mono tabular-nums text-brand-300">
                        ₦410,000.00
                      </div>
                    </div>
                  </div>
                  <div className="space-y-2.5 text-xs">
                    <div className="flex items-center justify-between rounded-lg bg-white/5 px-3.5 py-2.5">
                      <span className="text-white/85">P1 · Emergency Savings Wallet (10%)</span>
                      <span className="font-mono font-semibold text-brand-300 tabular-nums">₦60,000.00</span>
                    </div>
                    <div className="flex items-center justify-between rounded-lg bg-white/5 px-3.5 py-2.5">
                      <span className="text-white/85">P2 · Mother Support (GTBank)</span>
                      <span className="font-mono font-semibold text-white tabular-nums">₦100,000.00</span>
                    </div>
                    <div className="flex items-center justify-between rounded-lg bg-white/5 px-3.5 py-2.5">
                      <span className="text-white/85">P3 · Rent Wallet + Brother</span>
                      <span className="font-mono font-semibold text-white tabular-nums">₦250,000.00</span>
                    </div>
                    <div className="flex items-center justify-between px-3.5 pt-1 text-white/70">
                      <span>Unallocated Remainder (Salary Account)</span>
                      <span className="font-mono font-semibold text-white tabular-nums">₦190,000.00</span>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            {/* 4-Column Example Salary Split Strip */}
            <div className="mt-12 bg-surface text-ink border border-line rounded-2xl p-6 shadow-lg">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 pb-5 border-b border-line">
                <div>
                  <h2 className="text-base font-semibold text-ink">
                    Deterministic Monthly Split Preview: ₦600,000.00
                  </h2>
                  <p className="text-sm text-ink-3">
                    Evaluated strictly in integer kobo (60,000,000 kobo) with floor rounding and zero unrecorded balance.
                  </p>
                </div>
                <span className="text-xs font-mono text-ink-3 tabular-nums">
                  60,000,000 kobo · 4 Priority Rules
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6 pt-5">
                <div>
                  <div className="text-xs text-ink-3">10% · Designated Beneficiary</div>
                  <div className="mt-1 text-xl font-bold font-mono tabular-nums text-ink">₦60,000.00</div>
                  <div className="mt-1 text-xs text-ink-3">Priority 1 · Percentage rule</div>
                </div>
                <div>
                  <div className="text-xs text-ink-3">Fixed · Mother</div>
                  <div className="mt-1 text-xl font-bold font-mono tabular-nums text-ink">₦100,000.00</div>
                  <div className="mt-1 text-xs text-ink-3">Priority 2 · Bank NUBAN</div>
                </div>
                <div>
                  <div className="text-xs text-ink-3">Fixed · Brother + Savings</div>
                  <div className="mt-1 text-xl font-bold font-mono tabular-nums text-ink">₦250,000.00</div>
                  <div className="mt-1 text-xs text-ink-3">₦50k Brother · ₦200k Wallet</div>
                </div>
                <div>
                  <div className="text-xs text-ink-3">Retained Collection Balance</div>
                  <div className="mt-1 text-xl font-bold font-mono tabular-nums text-brand-text">₦190,000.00</div>
                  <div className="mt-1 text-xs text-ink-3">Available after settlement</div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Core Capabilities */}
        <section id="workflow" className="bg-surface border-b border-line py-16">
          <div className="max-w-7xl mx-auto px-4 sm:px-6">
            <h2 className="text-2xl sm:text-3xl font-bold text-ink">
              Built around financial correctness and compliance
            </h2>
            <p className="mt-2 text-ink-2 max-w-2xl">
              Every salary cycle passes through verified collection events, backend KYC authorization, and double-entry ledger reconciliation before disbursements settle.
            </p>

            <div className="mt-10 grid grid-cols-1 md:grid-cols-2 gap-6">
              <div className="p-6 border border-line rounded-2xl bg-app">
                <div className="flex items-center gap-3 text-brand-text">
                  <Landmark className="w-5 h-5" aria-hidden="true" />
                  <h3 className="text-base font-semibold text-ink">
                    01. Dedicated Paystack Virtual Collection Account
                  </h3>
                </div>
                <p className="mt-3 text-sm text-ink-2 leading-relaxed">
                  Each verified user receives a dedicated NUBAN collection account through Paystack. Inbound salary deposits are validated by HMAC-SHA512 signatures and API verification before triggering allocations.
                </p>
              </div>

              <div id="compliance" className="p-6 border border-line rounded-2xl bg-app scroll-mt-20">
                <div className="flex items-center gap-3 text-brand-text">
                  <ShieldCheck className="w-5 h-5" aria-hidden="true" />
                  <h3 className="text-base font-semibold text-ink">
                    02. Nigeria &amp; International KYC Gate
                  </h3>
                </div>
                <p className="mt-3 text-sm text-ink-2 leading-relaxed">
                  Configure wallets, beneficiaries, and rules immediately, while external payouts, collection accounts, and wallet-to-salary movements remain blocked by backend checks until identity and liveness verification is approved.
                </p>
              </div>

              <div id="ledger" className="p-6 border border-line rounded-2xl bg-app scroll-mt-20">
                <div className="flex items-center gap-3 text-brand-text">
                  <BookOpenCheck className="w-5 h-5" aria-hidden="true" />
                  <h3 className="text-base font-semibold text-ink">
                    03. Double-Entry Integer Kobo Ledger
                  </h3>
                </div>
                <p className="mt-3 text-sm text-ink-2 leading-relaxed">
                  Every salary credit, wallet deposit, external transfer, withdrawal, and reversal writes balanced debit and credit ledger entries inside atomic transactions.
                </p>
              </div>

              <div className="p-6 border border-line rounded-2xl bg-app">
                <div className="flex items-center gap-3 text-brand-text">
                  <Split className="w-5 h-5" aria-hidden="true" />
                  <h3 className="text-base font-semibold text-ink">
                    04. Idempotent Execution &amp; Safe Retries
                  </h3>
                </div>
                <p className="mt-3 text-sm text-ink-2 leading-relaxed">
                  Duplicate webhook notifications and repeated manual triggers never double-pay destinations. Unfundable priority rules are skipped cleanly while excess balance stays in your salary account.
                </p>
              </div>
            </div>
          </div>
        </section>
      </main>

      <footer className="bg-app border-t border-line py-8">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-ink-3">
          <span>PaySplit · Automated Salary Allocation Platform (Sandbox Environment)</span>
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
