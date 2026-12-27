import type { Currency } from '../../lib/types';
import { formatMoney } from '../../lib/vault/analytics';

export const SERIES_PALETTE = [
  '#2A78D6', // Blue (primary portfolio)
  '#EB6834', // Orange (benchmark / #2)
  '#10B981', // Emerald (#3)
  '#E59A00', // Amber (#4)
  '#E06C9F', // Rose (#5)
  '#14B8A6', // Teal (#6)
  '#7C6AE6', // Indigo (#7)
];

export const OTHER_COLOR = '#8C95A6';
export const CASH_COLOR = '#CBD5E1';

export function buildHoldingColorMap(
  holdings: { ticker: string; open: boolean; value: number }[],
): Map<string, string> {
  const map = new Map<string, string>();
  const open = holdings.filter((h) => h.open).sort((a, b) => b.value - a.value);
  open.forEach((h, i) => {
    map.set(h.ticker, i < SERIES_PALETTE.length ? SERIES_PALETTE[i] : OTHER_COLOR);
  });
  for (const h of holdings) {
    if (!map.has(h.ticker)) map.set(h.ticker, OTHER_COLOR);
  }
  return map;
}

export function fmtSignedMoney(amount: number, currency: Currency, decimals?: number): string {
  const sign = amount > 0.004 ? '+' : amount < -0.004 ? '−' : '';
  return `${sign}${formatMoney(Math.abs(amount), currency, decimals !== undefined ? { decimals } : undefined)}`;
}

export function fmtPct(v: number | null | undefined, digits = 1): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  const pct = v * 100;
  const sign = pct < -0.0001 ? '−' : '';
  return `${sign}${Math.abs(pct).toFixed(digits)}%`;
}

export function fmtSignedPct(v: number | null | undefined, digits = 1): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  const pct = v * 100;
  const sign = pct > 0.0001 ? '+' : pct < -0.0001 ? '−' : '';
  return `${sign}${Math.abs(pct).toFixed(digits)}%`;
}

export function fmtCompactAxis(v: number, currency: Currency): string {
  const sym = currency === 'INR' ? '₹' : '$';
  const abs = Math.abs(v);
  const sign = v < 0 ? '−' : '';
  if (abs >= 1e6) {
    return `${sign}${sym}${(abs / 1e6).toFixed(abs >= 1e7 ? 0 : 1).replace(/\.0$/, '')}M`;
  }
  if (abs >= 1e4) {
    return `${sign}${sym}${(abs / 1e3).toFixed(0)}K`;
  }
  if (abs >= 1e3) {
    return `${sign}${sym}${(abs / 1e3).toFixed(1).replace(/\.0$/, '')}K`;
  }
  return `${sign}${sym}${Math.round(abs)}`;
}

export function fmtShortDate(iso: string, includeYear = true): string {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, d || 1, 12));
  return dt.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    ...(includeYear ? { year: 'numeric' } : {}),
    timeZone: 'UTC',
  });
}

export function fmtAxisMonth(iso: string, spanDays: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, d || 1, 12));
  if (spanDays <= 120) {
    return dt.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
  }
  const mon = dt.toLocaleDateString('en-US', { month: 'short', timeZone: 'UTC' });
  return m === 1 || spanDays > 300 ? `${mon} '${String(y).slice(-2)}` : mon;
}
