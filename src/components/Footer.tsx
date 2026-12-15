import React from 'react';
import { Link } from 'react-router-dom';

export function Footer() {
  const year = new Date().getFullYear();

  return (
    <footer className="border-t border-line bg-surface py-8">
      <div className="mx-auto max-w-7xl px-4 sm:px-6">
        <div className="flex flex-col gap-6 md:flex-row md:items-start md:justify-between">
          <div className="max-w-md">
            <Link to="/?from=logo" className="font-display text-lg font-bold tracking-tight text-ink">
              PaySplit
            </Link>
            <p className="mt-2 text-sm leading-relaxed text-ink-3">
              Smarter salary management. Automatically allocate your income according to your financial priorities.
            </p>
          </div>
          <nav aria-label="Footer navigation" className="grid grid-cols-2 gap-x-8 gap-y-3 text-sm sm:grid-cols-3">
            <Link to="/" className="text-ink-2 hover:text-brand-text">Home</Link>
            <Link to="/dashboard" className="text-ink-2 hover:text-brand-text">Dashboard</Link>
            <a href="/#workflow" className="text-ink-2 hover:text-brand-text">How it works</a>
            <span className="text-ink-3" aria-label="Help / Support, coming soon">Help / Support (coming soon)</span>
            <span className="text-ink-3" aria-label="Privacy Policy, coming soon">Privacy Policy (coming soon)</span>
            <span className="text-ink-3" aria-label="Terms of Service, coming soon">Terms of Service (coming soon)</span>
          </nav>
        </div>
        <p className="mt-6 border-t border-line pt-4 text-xs text-ink-3">
          © {year} PaySplit. All rights reserved.
        </p>
      </div>
    </footer>
  );
}
