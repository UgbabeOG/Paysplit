export function formatNgn(kobo: number): string {
  const naira = (Number.isFinite(kobo) ? kobo : 0) / 100;
  return new Intl.NumberFormat('en-NG', {
    style: 'currency',
    currency: 'NGN',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(naira);
}

export function nairaStringToKobo(input: string): number | null {
  const cleaned = input.replace(/[,\s₦]/g, '').trim();
  if (!cleaned || !/^\d+(\.\d{1,2})?$/.test(cleaned)) {
    return null;
  }
  const [whole, frac = ''] = cleaned.split('.');
  const paddedFrac = (frac + '00').slice(0, 2);
  const kobo = Number(whole) * 100 + Number(paddedFrac);
  if (!Number.isSafeInteger(kobo) || kobo < 0) {
    return null;
  }
  return kobo;
}

export function koboToNairaInput(kobo: number): string {
  return ((Number.isFinite(kobo) ? kobo : 0) / 100).toFixed(2);
}

export function percentStringToBps(input: string): number | null {
  const cleaned = input.replace(/[%\s]/g, '').trim();
  if (!cleaned || !/^\d+(\.\d{1,2})?$/.test(cleaned)) {
    return null;
  }
  const [whole, frac = ''] = cleaned.split('.');
  const paddedFrac = (frac + '00').slice(0, 2);
  const bps = Number(whole) * 100 + Number(paddedFrac);
  if (!Number.isSafeInteger(bps) || bps <= 0 || bps > 10000) {
    return null;
  }
  return bps;
}

export function formatBpsAsPercent(bps: number | null | undefined): string {
  if (bps === null || bps === undefined) return '—';
  return `${(bps / 100).toFixed(bps % 100 === 0 ? 0 : 2)}%`;
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat('en-NG', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(date);
}

export function formatDateOnly(iso: string | null | undefined): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat('en-NG', {
    dateStyle: 'medium',
  }).format(date);
}

export function humanizeStatus(status: string): string {
  return status
    .replaceAll('_', ' ')
    .replace(/\b\w/g, (m) => m.toUpperCase());
}
