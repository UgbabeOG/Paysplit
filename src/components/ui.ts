/**
 * Shared PaySplit UI class recipes.
 *
 * One source of truth for form fields, alerts, cards and buttons so spacing
 * and colour stay consistent across pages. Colours reference the semantic
 * design tokens in src/index.css (bg-surface, text-ink, border-line, ...)
 * which flip automatically with the light/dark theme.
 */

export const labelCls = 'block text-sm font-medium text-ink-2';
export const labelXsCls = 'block text-xs font-medium text-ink-2';

export const fieldBaseCls =
  'rounded-xl border border-line-strong bg-surface px-3.5 py-3 text-sm text-ink shadow-none placeholder:text-ink-3 focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/20 disabled:cursor-not-allowed disabled:opacity-60';

/** Standard form field (labelled, full width, 44px touch target). */
export const fieldCls = `mt-1 w-full min-h-11 ${fieldBaseCls}`;

/** Compact field for inline row editing. */
export const fieldSmCls =
  'rounded-lg border border-line-strong bg-surface px-3 py-1.5 text-sm text-ink shadow-none placeholder:text-ink-3 focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand disabled:cursor-not-allowed disabled:opacity-60';

export const btnPrimaryCls =
  'inline-flex min-h-11 items-center justify-center gap-2 whitespace-nowrap rounded-lg bg-brand-solid px-4 py-2.5 text-sm font-semibold text-on-brand transition-colors hover:bg-brand-solid-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 focus-visible:ring-offset-app disabled:cursor-not-allowed disabled:opacity-50';

export const btnNavyCls =
  'inline-flex min-h-11 items-center justify-center gap-2 whitespace-nowrap rounded-lg bg-navy px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-navy-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 focus-visible:ring-offset-app disabled:cursor-not-allowed disabled:opacity-50';

export const btnSecondaryCls =
  'inline-flex min-h-11 items-center justify-center gap-2 whitespace-nowrap rounded-lg border border-line bg-surface px-4 py-2.5 text-sm font-semibold text-ink-2 transition-colors hover:bg-hover hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 focus-visible:ring-offset-app disabled:cursor-not-allowed disabled:opacity-50';

export const btnDangerCls =
  'inline-flex min-h-11 items-center justify-center gap-2 whitespace-nowrap rounded-lg bg-danger-solid px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-danger-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 focus-visible:ring-offset-app disabled:cursor-not-allowed disabled:opacity-50';

export const btnPrimarySmCls =
  'inline-flex min-h-10 items-center justify-center gap-2 whitespace-nowrap rounded-lg bg-brand-solid px-3.5 py-2 text-xs font-semibold text-on-brand transition-colors hover:bg-brand-solid-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 focus-visible:ring-offset-app disabled:cursor-not-allowed disabled:opacity-50';

export const btnNavySmCls =
  'inline-flex min-h-10 items-center justify-center gap-2 whitespace-nowrap rounded-lg bg-navy px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-navy-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 focus-visible:ring-offset-app disabled:cursor-not-allowed disabled:opacity-50';

export const btnSecondarySmCls =
  'inline-flex min-h-10 items-center justify-center gap-2 whitespace-nowrap rounded-lg border border-line bg-surface px-3 py-2 text-xs font-semibold text-ink-2 transition-colors hover:bg-hover hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 focus-visible:ring-offset-app disabled:cursor-not-allowed disabled:opacity-50';

export const cardCls = 'rounded-[14px] border border-line bg-surface p-6';
export const cardClsSm = 'rounded-[14px] border border-line bg-surface p-4';

export const alertErrorCls =
  'rounded-lg border border-danger-line bg-danger-soft p-3 text-xs text-danger-text';
export const alertErrorSmCls =
  'rounded-lg border border-danger-line bg-danger-soft p-3 text-sm text-danger-text';
export const alertSuccessCls =
  'rounded-lg border border-success-line bg-success-soft p-3 text-xs text-success-text';
export const alertWarningCls =
  'rounded-lg border border-warning-line bg-warning-soft p-3 text-xs text-warning-text';

export const linkCls = 'font-medium text-brand-text hover:underline';
