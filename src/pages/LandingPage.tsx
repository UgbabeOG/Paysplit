import React from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, ShieldCheck, Landmark, Split, BookOpenCheck } from 'lucide-react';
import { usePaySplitAuth } from '../lib/authContext.tsx';
import { ThemeToggle } from '../components/ThemeToggle.tsx';

export function LandingPage() {
  const { isAuthenticated } = usePaySplitAuth();

  return (
    <div className="min-h-screen bg-[var(--bg-app)] text-[var(--text-primary)] flex flex-col">
      {/* 3-Zone Top Bar Contract */}
      <header className="bg-white border-b border-slate-200">
        <div className="max-w-7xl mx-auto px-6 h-16 flex items-center justify-between gap-8">
          <Link to="/" className="text-xl font-bold tracking-tight text-[#0F172A] whitespace-nowrap shrink-0">
            PaySplit
          </Link>

          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600">
            <a href="#workflow" className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0">
              How It Works
            </a>
            <a href="#ledger" className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0">
              Ledger Architecture
            </a>
            <a href="#compliance" className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0">
              Nigerian KYC
            </a>
            <Link to="/login" className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0">
              Sign In
            </Link>
          </nav>

          <div className="shrink-0 flex items-center gap-2.5">
            <ThemeToggle />
            <Link
              to={isAuthenticated ? '/dashboard' : '/register'}
              className="px-4 py-2 text-sm font-medium text-white bg-[#0D7A5F] hover:bg-[#095C47] rounded-lg transition-colors whitespace-nowrap shrink-0 inline-flex items-center gap-2"
            >
              {isAuthenticated ? 'Open Dashboard' : 'Create Account'}
              <ArrowRight className="w-4 h-4" />
            </Link>
          </div>
        </div>
      </header>

      <main className="flex-1">
        {/* Hero Split */}
        <section className="max-w-7xl mx-auto px-6 pt-12 pb-16">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-stretch">
            <div className="lg:col-span-6 flex flex-col justify-center py-4">
              <p className="text-sm font-medium text-[#0D7A5F] mb-3">
                Automated NGN Salary Distribution · Double-Entry Ledger
              </p>
              <h1 className="text-4xl sm:text-5xl font-bold tracking-tight text-[#0F172A] leading-[1.12] [text-wrap:balance]">
                Route every incoming salary with deterministic precision.
              </h1>
              <p className="mt-5 text-base sm:text-lg text-slate-600 leading-relaxed max-w-xl">
                Receive your monthly salary into a dedicated Paystack virtual collection account.
                PaySplit verifies the credit, enforces Nigerian NIN and BVN compliance, calculates
                fixed and percentage allocations in integer kobo, and settles beneficiaries and
                savings automatically.
              </p>

              <div className="mt-8 flex flex-wrap items-center gap-4">
                <Link
                  to={isAuthenticated ? '/dashboard' : '/register'}
                  className="px-6 py-3 text-sm font-semibold text-white bg-[#0D7A5F] hover:bg-[#095C47] rounded-lg transition-colors whitespace-nowrap inline-flex items-center gap-2"
                >
                  {isAuthenticated ? 'Go to Workspace' : 'Start Salary Setup'}
                  <ArrowRight className="w-4 h-4" />
                </Link>
                <Link
                  to="/login"
                  className="px-6 py-3 text-sm font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap"
                >
                  Sign In to Existing Account
                </Link>
              </div>
            </div>

            <div className="lg:col-span-6">
              <div className="relative h-full min-h-[320px] rounded-xl overflow-hidden border border-slate-200 bg-slate-900">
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
          <div className="mt-12 bg-white border border-slate-200 rounded-xl p-6">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 pb-5 border-b border-slate-200">
              <div>
                <h2 className="text-base font-semibold text-slate-900">
                  Example Monthly Salary Split: ₦600,000.00
                </h2>
                <p className="text-sm text-slate-500">
                  Calculated in integer kobo (60,000,000 kobo) with floor rounding and zero unrecorded balance.
                </p>
              </div>
              <span className="text-xs font-mono text-slate-500 tabular-nums">
                60,000,000 kobo · 4 Active Rules
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6 pt-5">
              <div>
                <div className="text-xs text-slate-500">10% · Designated Beneficiary</div>
                <div className="mt-1 text-xl font-semibold font-mono tabular-nums text-slate-900">
                  ₦60,000.00
                </div>
                <div className="mt-1 text-xs text-slate-500">Priority 1 · Percentage rule</div>
              </div>
              <div>
                <div className="text-xs text-slate-500">Fixed · Mother</div>
                <div className="mt-1 text-xl font-semibold font-mono tabular-nums text-slate-900">
                  ₦100,000.00
                </div>
                <div className="mt-1 text-xs text-slate-500">Priority 2 · Bank NUBAN</div>
              </div>
              <div>
                <div className="text-xs text-slate-500">Fixed · Brother + Savings</div>
                <div className="mt-1 text-xl font-semibold font-mono tabular-nums text-slate-900">
                  ₦250,000.00
                </div>
                <div className="mt-1 text-xs text-slate-500">₦50k Brother · ₦200k Vault</div>
              </div>
              <div>
                <div className="text-xs text-slate-500">Retained Collection Balance</div>
                <div className="mt-1 text-xl font-semibold font-mono tabular-nums text-[#0D7A5F]">
                  ₦190,000.00
                </div>
                <div className="mt-1 text-xs text-slate-500">Available after settlement</div>
              </div>
            </div>
          </div>
        </section>

        {/* Core Capabilities */}
        <section id="workflow" className="bg-white border-y border-slate-200 py-16">
          <div className="max-w-7xl mx-auto px-6">
            <h2 className="text-2xl sm:text-3xl font-bold text-slate-900">
              Built around financial correctness and Nigerian compliance
            </h2>
            <p className="mt-2 text-slate-600 max-w-2xl">
              Every salary cycle passes through authenticated verification, KYC enforcement, and balanced ledger posting before a single transfer is initiated.
            </p>

            <div className="mt-10 grid grid-cols-1 md:grid-cols-2 gap-8">
              <div className="p-6 border border-slate-200 rounded-xl bg-[#F8FAFC]">
                <div className="flex items-center gap-3 text-[#0D7A5F]">
                  <Landmark className="w-5 h-5" />
                  <h3 className="text-base font-semibold text-slate-900">
                    01. Dedicated Paystack Virtual Collection Account
                  </h3>
                </div>
                <p className="mt-3 text-sm text-slate-600 leading-relaxed">
                  Each user receives a dedicated NUBAN collection account through Paystack. Inbound salary payments are validated by HMAC-SHA512 webhook signatures and server-side transaction verification before entering the ledger.
                </p>
              </div>

              <div id="compliance" className="p-6 border border-slate-200 rounded-xl bg-[#F8FAFC]">
                <div className="flex items-center gap-3 text-[#0D7A5F]">
                  <ShieldCheck className="w-5 h-5" />
                  <h3 className="text-base font-semibold text-slate-900">
                    02. Nigeria & International KYC Gate
                  </h3>
                </div>
                <p className="mt-3 text-sm text-slate-600 leading-relaxed">
                  Configure internal wallets, beneficiaries, and rules immediately, but payouts stay strictly blocked on the backend until Nigeria (NIN, BVN + liveness) or International (ID/passport + liveness) compliance passes. Identity numbers are encrypted with AES-256-GCM at rest.
                </p>
              </div>

              <div id="ledger" className="p-6 border border-slate-200 rounded-xl bg-[#F8FAFC]">
                <div className="flex items-center gap-3 text-[#0D7A5F]">
                  <BookOpenCheck className="w-5 h-5" />
                  <h3 className="text-base font-semibold text-slate-900">
                    03. Double-Entry Integer Kobo Ledger
                  </h3>
                </div>
                <p className="mt-3 text-sm text-slate-600 leading-relaxed">
                  Every inflow, clearing reservation, internal wallet deposit, beneficiary disbursement, and reversal records balanced debit and credit entries in integer kobo inside PostgreSQL transactions. Historical entries are immutable.
                </p>
              </div>

              <div className="p-6 border border-slate-200 rounded-xl bg-[#F8FAFC]">
                <div className="flex items-center gap-3 text-[#0D7A5F]">
                  <Split className="w-5 h-5" />
                  <h3 className="text-base font-semibold text-slate-900">
                    04. Idempotent Payouts & Safe Retries
                  </h3>
                </div>
                <p className="mt-3 text-sm text-slate-600 leading-relaxed">
                  Duplicate webhooks, process restarts, and repeated manual triggers never double-pay beneficiaries. Unfundable priority rules are skipped cleanly while unallocated funds remain safely in your salary account.
                </p>
              </div>
            </div>
          </div>
        </section>
      </main>

      <footer className="bg-white border-t border-slate-200 py-8">
        <div className="max-w-7xl mx-auto px-6 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-slate-500">
          <span>PaySplit · Sandbox & Test Mode Environment (No real funds are moved)</span>
          <div className="flex items-center gap-6">
            <Link to="/login" className="hover:text-slate-900">Sign In</Link>
            <Link to="/register" className="hover:text-slate-900">Register</Link>
            <Link to="/admin" className="hover:text-slate-900">Admin Portal</Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
