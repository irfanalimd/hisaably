import { inferSecurityAssetClass } from '../parsers/brokerageCsvParser';
import type {
  AssetClass,
  Currency,
  InvestmentActivity,
  InvestmentHolding,
  MarketPriceSeries,
} from '../types';
import { convertCurrency } from './analytics';
import { resolveQuoteCurrency } from './marketPrices';

export type PortfolioRangeKey = '1M' | '3M' | '6M' | 'YTD' | '1Y' | 'ALL';

export interface ReturnStats {
  total: number;
  cagr: number | null;
  vol: number;
  sharpe: number | null;
  sortino: number | null;
  maxdd: number;
  best: number;
  worst: number;
  winrate: number;
  beta: number | null;
  correlation: number | null;
}

export interface AnalyzedHolding {
  ticker: string;
  name: string;
  assetClass: AssetClass;
  typeLabel: 'ETF' | 'Stock' | 'Crypto' | 'Fund' | 'Bond';
  shares: number;
  price: number | null;
  value: number;
  cost: number;
  avgCost: number | null;
  unrealized: number;
  unrealizedPct: number | null;
  realized: number;
  dividends: number;
  totalPl: number;
  totalReturnOnCost: number | null;
  dayChange: number;
  dayPct: number;
  weight: number;
  open: boolean;
  spark: number[];
  broker: string;
  currency: Currency;
  tradeCount: number;
  lastTradeDate: string;
}

export interface MonthlyPortfolioPoint {
  month: string; // YYYY-MM
  ret: number | null;
  bench: number | null;
  deposits: number;
  dividends: number;
}

export interface PortfolioSummary {
  value: number;
  cash: number;
  investedValue: number;
  netInvested: number;
  totalGain: number;
  totalGainPct: number | null;
  dayChange: number;
  dayPct: number;
  unrealized: number;
  realized: number;
  dividends: number;
  divtax: number;
  fees: number;
  interest: number;
  cashback: number;
  otherCash: number;
  twr: number;
  benchTwr: number | null;
  xirr: number | null;
  benchValue: number | null;
  positions: number;
  closedPositions: number;
}

export interface PortfolioSeries {
  dates: string[];
  value: number[];
  invested: number[];
  cash: number[];
  benchValue: (number | null)[];
  twr: number[];
  benchTwr: number[];
  drawdown: number[];
  benchDrawdown: number[];
  byHolding: Record<string, number[]>;
}

export interface PortfolioFxSummary {
  spotRate: number;
  spotIsLive: boolean;
  spotAsOf?: string;
  usedHistoricalCost: boolean;
  totalUsdNetInvested: number;
  weightedAvgBuyFx: number | null;
  explicitInrCount: number;
  marketFxCount: number;
  fallbackFxCount: number;
}

export interface PortfolioAnalysis {
  firstDate: string;
  dataThrough: string;
  asOf: string;
  currency: Currency;
  hasLivePrices: boolean;
  hasBenchmark: boolean;
  benchmarkTicker: string | null;
  benchmarkLabel: string | null;
  impliedDeposits: boolean;
  fxSummary?: PortfolioFxSummary;
  summary: PortfolioSummary;
  stats: {
    portfolio: ReturnStats | null;
    benchmark: ReturnStats | null;
  };
  series: PortfolioSeries;
  monthly: MonthlyPortfolioPoint[];
  holdings: AnalyzedHolding[];
}

const BENCHMARK_CANDIDATES = ['SPY', 'VOO', 'IVV'];

function isoToEpochDay(iso: string): number {
  const [y, m, d] = iso.split('-').map(Number);
  return Math.floor(Date.UTC(y, (m || 1) - 1, d || 1) / 86_400_000);
}

function epochDayToIso(day: number): string {
  const dt = new Date(day * 86_400_000);
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function buildWeekdayGrid(firstIso: string, lastIso: string): string[] {
  const start = isoToEpochDay(firstIso);
  const end = isoToEpochDay(lastIso);
  if (end <= start) return [firstIso];

  const grid: string[] = [];
  for (let day = start; day <= end; day++) {
    const dow = new Date(day * 86_400_000).getUTCDay();
    if (dow !== 0 && dow !== 6) {
      grid.push(epochDayToIso(day));
    }
  }
  if (grid.length === 0 || grid[0] > firstIso) {
    grid.unshift(firstIso);
  }
  if (grid[grid.length - 1] < lastIso) {
    grid.push(lastIso);
  }
  return grid;
}

function bisectLeft(arr: string[], target: string): number {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (arr[mid] < target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

interface PricePoint {
  day: number;
  price: number;
}

interface MarketPoint extends PricePoint {
  iso: string;
}

function lookupForwardFilledPrice(pts: MarketPoint[] | undefined, day: number): number | null {
  if (!pts || pts.length === 0) return null;
  if (day < pts[0].day) return null;
  const last = pts[pts.length - 1];
  if (day >= last.day) return last.price;

  let lo = 0;
  let hi = pts.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (pts[mid].day <= day) lo = mid + 1;
    else hi = mid - 1;
  }
  return hi >= 0 ? pts[hi].price : null;
}

function interpolatePrice(pts: PricePoint[] | undefined, day: number): number | null {
  if (!pts || pts.length === 0) return null;
  if (day <= pts[0].day) return pts[0].price;
  const last = pts[pts.length - 1];
  if (day >= last.day) return last.price;

  // Binary search for largest index with pts[i].day <= day
  let lo = 0;
  let hi = pts.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (pts[mid].day === day) return pts[mid].price;
    if (pts[mid].day < day) lo = mid + 1;
    else hi = mid - 1;
  }
  const left = pts[hi];
  const right = pts[lo];
  const span = right.day - left.day;
  if (span <= 0) return right.price;
  const t = (day - left.day) / span;
  return left.price + (right.price - left.price) * t;
}

/**
 * Money-weighted annualized return (XIRR) using bisection over [-99%, +1000%].
 * Direct port of `_xirr` from robinhood-portfolio-dashboard/portfolio.py.
 */
export function computeXirr(flows: { date: string; amount: number }[]): number | null {
  if (flows.length < 2) return null;
  let hasPos = false;
  let hasNeg = false;
  for (const f of flows) {
    if (f.amount > 0) hasPos = true;
    if (f.amount < 0) hasNeg = true;
  }
  if (!hasPos || !hasNeg) return null;

  const sorted = [...flows].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const t0 = isoToEpochDay(sorted[0].date);
  const terms = sorted.map((f) => ({
    years: (isoToEpochDay(f.date) - t0) / 365.0,
    amount: f.amount,
  }));

  if (terms[terms.length - 1].years <= 0) return null;

  const npv = (r: number) => {
    const base = 1 + r;
    if (base <= 0) return Number.NaN;
    let sum = 0;
    for (const term of terms) {
      sum += term.amount / Math.pow(base, term.years);
    }
    return sum;
  };

  let lo = -0.99;
  let hi = 10.0;
  let flo = npv(lo);
  let fhi = npv(hi);
  if (!Number.isFinite(flo) || !Number.isFinite(fhi) || flo * fhi > 0) {
    return null;
  }

  for (let iter = 0; iter < 200; iter++) {
    const mid = (lo + hi) / 2;
    const fm = npv(mid);
    if (!Number.isFinite(fm)) return null;
    if (Math.abs(fm) < 1e-7) return mid;
    if (flo * fm < 0) {
      hi = mid;
      fhi = fm;
    } else {
      lo = mid;
      flo = fm;
    }
  }
  return (lo + hi) / 2;
}

/**
 * Daily time-weighted return statistics (CAGR, volatility, Sharpe, Sortino, max drawdown,
 * best/worst day, win rate, plus optional beta & correlation against benchmark).
 */
export function computeReturnStats(
  returns: number[],
  benchReturns?: number[] | null,
): ReturnStats | null {
  const n = returns.length;
  if (n < 2) return null;

  let mean = 0;
  for (const r of returns) mean += r;
  mean /= n;

  let variance = 0;
  let downsideSq = 0;
  let idx = 1.0;
  let peak = 1.0;
  let mdd = 0.0;
  let best = -Infinity;
  let worst = Infinity;
  let wins = 0;

  for (const r of returns) {
    variance += (r - mean) * (r - mean);
    const dn = Math.min(r, 0);
    downsideSq += dn * dn;
    idx *= 1 + r;
    if (idx > peak) peak = idx;
    const dd = idx / peak - 1;
    if (dd < mdd) mdd = dd;
    if (r > best) best = r;
    if (r < worst) worst = r;
    if (r > 0) wins++;
  }

  const sd = Math.sqrt(variance / (n - 1));
  const vol = sd * Math.sqrt(252);
  const total = idx - 1;
  const years = n / 252;
  const cagr = years >= 1 && idx > 0 ? Math.pow(idx, 1 / years) - 1 : null;
  const ddSd = Math.sqrt(downsideSq / n) * Math.sqrt(252);
  const annRet = mean * 252;

  let beta: number | null = null;
  let correlation: number | null = null;

  if (benchReturns && benchReturns.length === n && n > 20) {
    let mb = 0;
    for (const br of benchReturns) mb += br;
    mb /= n;
    let covSum = 0;
    let vbSum = 0;
    let vpSum = 0;
    for (let i = 0; i < n; i++) {
      const dx = returns[i] - mean;
      const dy = benchReturns[i] - mb;
      covSum += dx * dy;
      vpSum += dx * dx;
      vbSum += dy * dy;
    }
    const vb = vbSum / (n - 1);
    const cov = covSum / (n - 1);
    if (vb > 1e-12) {
      beta = cov / vb;
    }
    const denom = Math.sqrt(vpSum * vbSum);
    if (denom > 1e-12) {
      correlation = covSum / denom;
    }
  }

  return {
    total,
    cagr,
    vol,
    sharpe: vol > 1e-12 ? annRet / vol : null,
    sortino: ddSd > 1e-12 ? annRet / ddSd : null,
    maxdd: mdd,
    best,
    worst,
    winrate: wins / n,
    beta,
    correlation,
  };
}

function assetClassToTypeLabel(ac: AssetClass): AnalyzedHolding['typeLabel'] {
  if (ac === 'etf') return 'ETF';
  if (ac === 'crypto') return 'Crypto';
  if (ac === 'mutual_fund') return 'Fund';
  if (ac === 'bond') return 'Bond';
  return 'Stock';
}

export function getRangeStartIndex(
  dates: string[],
  asOf: string,
  range: PortfolioRangeKey,
): number {
  if (dates.length === 0 || range === 'ALL') return 0;
  const [y, m, d] = asOf.split('-').map(Number);
  let cutoff: Date;
  if (range === 'YTD') {
    cutoff = new Date(Date.UTC(y, 0, 1));
  } else {
    const monthsBack = { '1M': 1, '3M': 3, '6M': 6, '1Y': 12 }[range];
    cutoff = new Date(Date.UTC(y, (m || 1) - 1 - monthsBack, d || 1));
  }
  const iso = cutoff.toISOString().slice(0, 10);
  const idx = dates.findIndex((dt) => dt >= iso);
  if (idx <= 0) return 0;
  return Math.max(0, idx - 1);
}

/**
 * Computes full portfolio analytics from imported InvestmentActivity rows strictly client-side
 * (100% E2EE). Optional `marketPrices` supply public daily close series & splits (plus SPY
 * benchmark) to extend valuation and charts through today; `existingHoldings` supply local
 * mark prices when offline or for unquoted tickers.
 */
export function analyzePortfolio(
  rawActivities: InvestmentActivity[],
  opts: {
    displayCurrency?: Currency;
    usdToInrRate?: number;
    existingHoldings?: InvestmentHolding[];
    brokerFilter?: string; // 'all' | broker name
    marketPrices?: Record<string, MarketPriceSeries>;
  } = {},
): PortfolioAnalysis | null {
  const filtered =
    opts.brokerFilter && opts.brokerFilter !== 'all'
      ? rawActivities.filter(
          (a) => a.broker.toLowerCase() === opts.brokerFilter!.toLowerCase(),
        )
      : rawActivities;

  if (filtered.length === 0) return null;

  const displayCurrency: Currency = opts.displayCurrency ?? filtered[0].currency ?? 'USD';
  const usdToInrRate = opts.usdToInrRate ?? 85.5;
  const toDisp = (amt: number, from: Currency) =>
    convertCurrency(amt, from, displayCurrency, usdToInrRate);

  const sorted = [...filtered].sort((a, b) => {
    if (a.date !== b.date) return a.date < b.date ? -1 : 1;
    // Process deposits before buys on the same day so cash doesn't dip negative artificially
    const rank = (k: InvestmentActivity['kind']) =>
      k === 'deposit' ? 0 : k === 'split' || k === 'shares_in' ? 1 : k === 'buy' ? 2 : 3;
    return rank(a.kind) - rank(b.kind);
  });

  // Synthesize implied deposits for trade-only logs (exact match with portfolio.py)
  const hasExplicitDeposits = sorted.some((e) => e.kind === 'deposit');
  const events: InvestmentActivity[] = hasExplicitDeposits ? sorted : [...sorted];
  if (!hasExplicitDeposits) {
    for (const e of sorted) {
      if (e.kind === 'buy' || e.kind === 'sell') {
        events.push({
          ...e,
          id: `implied-${e.id}`,
          kind: 'deposit',
          ticker: '',
          quantity: 0,
          price: undefined,
          amount: -e.amount,
          name: '(implied)',
        });
      }
    }
    events.sort((a, b) => {
      if (a.date !== b.date) return a.date < b.date ? -1 : 1;
      const rank = (k: InvestmentActivity['kind']) => (k === 'deposit' ? 0 : 1);
      return rank(a.kind) - rank(b.kind);
    });
  }

  const firstDate = events[0].date;
  const dataThrough = events[events.length - 1].date;

  // Extract optional historical & spot USD->INR FX series when displaying in INR (USD mode untouched)
  const hasUsdActivities = sorted.some((e) => e.currency === 'USD');
  const fxQuote = opts.marketPrices?.['INR=X'] ?? opts.marketPrices?.['USDINR=X'];
  const fxPoints: MarketPoint[] = [];
  if (displayCurrency === 'INR' && fxQuote && Array.isArray(fxQuote.series)) {
    for (const [dIso, rate] of fxQuote.series) {
      if (!dIso || !Number.isFinite(rate) || rate < 30 || rate > 200) continue;
      fxPoints.push({
        day: isoToEpochDay(dIso),
        iso: dIso,
        price: rate,
      });
    }
    fxPoints.sort((a, b) => a.day - b.day);
  }
  const hasLiveSpotPrice =
    displayCurrency === 'INR' &&
    Boolean(fxQuote && Number.isFinite(fxQuote.price) && fxQuote.price >= 30 && fxQuote.price <= 200);
  const spotIsLive = displayCurrency === 'INR' && (hasLiveSpotPrice || fxPoints.length > 0);
  const spotFx = hasLiveSpotPrice
    ? fxQuote!.price
    : displayCurrency === 'INR' && fxPoints.length > 0
      ? fxPoints[fxPoints.length - 1].price
      : usdToInrRate;
  const spotAsOf = spotIsLive
    ? fxQuote?.asOf || fxPoints[fxPoints.length - 1]?.iso || undefined
    : undefined;

  const fxOnDay = (dayNum: number): number => {
    if (displayCurrency !== 'INR' || fxPoints.length === 0) return spotFx;
    if (dayNum < fxPoints[0].day) return fxPoints[0].price;
    if (dayNum > fxPoints[fxPoints.length - 1].day) return spotFx;
    return lookupForwardFilledPrice(fxPoints, dayNum) ?? spotFx;
  };

  const hasHistoricalFxForDay = (dayNum: number): boolean =>
    fxPoints.length > 0 && dayNum >= fxPoints[0].day - 10;

  const toDispSpot = (amt: number, from: Currency) =>
    displayCurrency === 'INR' && from === 'USD' ? amt * spotFx : toDisp(amt, from);

  const tradeFxForEvent = (e: InvestmentActivity): number => {
    if (
      typeof e.costInr === 'number' &&
      Number.isFinite(e.costInr) &&
      e.costInr > 0 &&
      Math.abs(e.amount) > 0
    ) {
      return e.costInr / Math.abs(e.amount);
    }
    if (typeof e.fxRate === 'number' && Number.isFinite(e.fxRate) && e.fxRate > 0) {
      return e.fxRate;
    }
    if (!hasExplicitDeposits) {
      return fxOnDay(isoToEpochDay(e.date));
    }
    return spotFx;
  };

  const eventAmountInDisp = (e: InvestmentActivity): number => {
    if (displayCurrency === 'INR' && e.currency === 'USD') {
      if (typeof e.costInr === 'number' && Number.isFinite(e.costInr) && e.costInr > 0) {
        return e.amount < 0 ? -e.costInr : e.amount > 0 ? e.costInr : 0;
      }
      if (typeof e.fxRate === 'number' && Number.isFinite(e.fxRate) && e.fxRate > 0) {
        return e.amount * e.fxRate;
      }
      if (!hasExplicitDeposits) {
        return e.amount * fxOnDay(isoToEpochDay(e.date));
      }
      return e.amount * spotFx;
    }
    return toDisp(e.amount, e.currency);
  };

  let fxSummary: PortfolioFxSummary | undefined;
  if (displayCurrency === 'INR' && hasUsdActivities) {
    let totalUsdNetInvested = 0;
    let usdBuySum = 0;
    let inrBuySum = 0;
    let explicitInrCount = 0;
    let marketFxCount = 0;
    let fallbackFxCount = 0;

    for (const e of sorted) {
      if (e.currency !== 'USD') continue;
      if (hasExplicitDeposits) {
        if (e.kind === 'deposit') totalUsdNetInvested += e.amount;
      } else if (e.kind === 'buy' || e.kind === 'sell') {
        totalUsdNetInvested += -e.amount;
      }
      if (e.kind === 'buy') {
        const usdAmt = Math.abs(e.amount);
        usdBuySum += usdAmt;
        inrBuySum += Math.abs(eventAmountInDisp(e));
        const hasExplicit =
          (typeof e.costInr === 'number' && Number.isFinite(e.costInr) && e.costInr > 0) ||
          (typeof e.fxRate === 'number' && Number.isFinite(e.fxRate) && e.fxRate > 0);
        if (hasExplicit) {
          explicitInrCount++;
        } else if (!hasExplicitDeposits && hasHistoricalFxForDay(isoToEpochDay(e.date))) {
          marketFxCount++;
        } else {
          fallbackFxCount++;
        }
      }
    }

    fxSummary = {
      spotRate: round4(spotFx),
      spotIsLive,
      spotAsOf,
      usedHistoricalCost: explicitInrCount > 0 || marketFxCount > 0,
      totalUsdNetInvested: round2(totalUsdNetInvested),
      weightedAvgBuyFx: usdBuySum > 0 ? round4(inrBuySum / usdBuySum) : null,
      explicitInrCount,
      marketFxCount,
      fallbackFxCount,
    };
  }

  // Gather ticker metadata & trade-observed price curves
  const tickerMeta = new Map<
    string,
    {
      name: string;
      assetClass: AssetClass;
      broker: string;
      currency: Currency;
      tradeCount: number;
      lastTradeDate: string;
      lastTradePrice: number | null;
    }
  >();
  const rawPriceObs = new Map<string, Map<number, { sum: number; count: number }>>();

  for (const e of sorted) {
    if (!e.ticker) continue;
    const t = e.ticker;
    const prev = tickerMeta.get(t);
    const isTrade = e.kind === 'buy' || e.kind === 'sell';
    const pxDisp =
      displayCurrency === 'INR' && e.currency === 'USD'
        ? e.price && e.price > 0
          ? e.price * tradeFxForEvent(e)
          : isTrade && e.quantity > 0
            ? Math.abs(eventAmountInDisp(e)) / e.quantity
            : null
        : e.price && e.price > 0
          ? toDisp(e.price, e.currency)
          : isTrade && e.quantity > 0
            ? toDisp(Math.abs(e.amount) / e.quantity, e.currency)
            : null;

    if (!prev) {
      tickerMeta.set(t, {
        name: e.kind === 'dividend' ? t : e.name || t,
        assetClass: e.assetClass ?? inferSecurityAssetClass(t, e.name || t),
        broker: e.broker,
        currency: e.currency,
        tradeCount: isTrade ? 1 : 0,
        lastTradeDate: isTrade ? e.date : '',
        lastTradePrice: pxDisp,
      });
    } else {
      if (e.kind !== 'dividend' && e.name && e.name !== t) {
        prev.name = e.name;
        prev.assetClass = e.assetClass ?? inferSecurityAssetClass(t, e.name);
      }
      if (isTrade) {
        prev.tradeCount++;
        prev.lastTradeDate = e.date;
      }
      if (pxDisp !== null) {
        prev.lastTradePrice = pxDisp;
      }
    }

    if (pxDisp !== null && pxDisp > 0) {
      const day = isoToEpochDay(e.date);
      let dayMap = rawPriceObs.get(t);
      if (!dayMap) {
        dayMap = new Map();
        rawPriceObs.set(t, dayMap);
      }
      const acc = dayMap.get(day) ?? { sum: 0, count: 0 };
      acc.sum += pxDisp;
      acc.count += 1;
      dayMap.set(day, acc);
    }
  }

  // Respect user-edited currentPrice marks from vault.holdings if they differ from last trade price
  let asOf = dataThrough;
  const overrideMap = new Map<string, { price: number; date: string }>();
  if (opts.existingHoldings?.length) {
    for (const h of opts.existingHoldings) {
      const sym = h.symbol.trim().toUpperCase();
      const meta = tickerMeta.get(sym);
      if (!meta || h.currentPrice <= 0) continue;
      if (opts.brokerFilter && opts.brokerFilter !== 'all' && h.broker.toLowerCase() !== opts.brokerFilter.toLowerCase()) {
        continue;
      }
      const markDisp = toDispSpot(h.currentPrice, h.currency);
      const lastPx = meta.lastTradePrice;
      if (lastPx === null || Math.abs(markDisp - lastPx) > 0.005) {
        const markDate = (h.updatedAt || '').slice(0, 10);
        const effDate = markDate && markDate > dataThrough ? markDate : dataThrough;
        overrideMap.set(sym, { price: markDisp, date: effDate });
        if (effDate > asOf) asOf = effDate;
      }
    }
  }

  const priceCurves = new Map<string, PricePoint[]>();
  for (const [t, dayMap] of rawPriceObs.entries()) {
    const pts: PricePoint[] = Array.from(dayMap.entries())
      .map(([day, { sum, count }]) => ({ day, price: sum / count }))
      .sort((a, b) => a.day - b.day);
    const ov = overrideMap.get(t);
    if (ov) {
      const ovDay = isoToEpochDay(ov.date);
      const last = pts[pts.length - 1];
      if (last && last.day === ovDay) {
        last.price = ov.price;
      } else {
        pts.push({ day: ovDay, price: ov.price });
      }
    }
    priceCurves.set(t, pts);
  }
  for (const [sym, ov] of overrideMap.entries()) {
    if (!priceCurves.has(sym)) {
      priceCurves.set(sym, [{ day: isoToEpochDay(ov.date), price: ov.price }]);
    }
  }

  const tickers = Array.from(tickerMeta.keys()).sort();

  // Build normalized live market series, quotes, and split tables from public marketPrices
  const liveCurves = new Map<string, MarketPoint[]>();
  const liveQuotes = new Map<
    string,
    { price: number; previousClose: number; asOf: string; name: string }
  >();
  const liveSplits = new Map<string, { date: string; day: number; ratio: number }[]>();

  if (opts.marketPrices) {
    for (const [rawSym, quote] of Object.entries(opts.marketPrices)) {
      if (!quote || !Array.isArray(quote.series) || quote.series.length === 0) continue;
      const sym = rawSym.trim().toUpperCase();
      if (sym === 'INR=X' || sym === 'USDINR=X') continue;
      const qCurr = resolveQuoteCurrency(quote);
      const pts: MarketPoint[] = [];
      for (const [dIso, close] of quote.series) {
        if (!dIso || !Number.isFinite(close) || close <= 0) continue;
        const dDay = isoToEpochDay(dIso);
        const convPrice =
          displayCurrency === 'INR' && qCurr === 'USD'
            ? close * (spotAsOf && dIso >= spotAsOf ? spotFx : fxOnDay(dDay))
            : toDisp(close, qCurr);
        pts.push({
          day: dDay,
          iso: dIso,
          price: convPrice,
        });
      }
      if (pts.length === 0) continue;
      pts.sort((a, b) => a.day - b.day);
      liveCurves.set(sym, pts);

      const livePx =
        Number.isFinite(quote.price) && quote.price > 0
          ? toDispSpot(quote.price, qCurr)
          : pts[pts.length - 1].price;
      const livePrev =
        Number.isFinite(quote.previousClose) && quote.previousClose > 0
          ? toDispSpot(quote.previousClose, qCurr)
          : pts.length >= 2
            ? pts[pts.length - 2].price
            : livePx;
      liveQuotes.set(sym, {
        price: livePx,
        previousClose: livePrev,
        asOf: quote.asOf || pts[pts.length - 1].iso,
        name: quote.name || sym,
      });

      if (Array.isArray(quote.splits) && quote.splits.length > 0) {
        const spList = quote.splits
          .filter(([d, r]) => Boolean(d) && Number.isFinite(r) && r > 0)
          .map(([d, r]) => ({ date: d, day: isoToEpochDay(d), ratio: r }))
          .sort((a, b) => a.day - b.day);
        if (spList.length > 0) {
          liveSplits.set(sym, spList);
        }
      }
    }
  }

  // Prefer live market S&P 500 benchmark (SPY -> VOO -> IVV), then fall back to local trade proxy
  let benchmarkTicker: string | null = null;
  let benchmarkIsLive = false;
  for (const cand of BENCHMARK_CANDIDATES) {
    const lpts = liveCurves.get(cand);
    if (lpts && lpts.length >= 2) {
      benchmarkTicker = cand;
      benchmarkIsLive = true;
      break;
    }
  }
  if (!benchmarkTicker) {
    for (const cand of BENCHMARK_CANDIDATES) {
      const pts = priceCurves.get(cand);
      if (pts && pts.length >= 2) {
        benchmarkTicker = cand;
        break;
      }
    }
  }
  const hasBenchmark = benchmarkTicker !== null;
  const benchmarkLabel = benchmarkTicker ? `S&P 500 (${benchmarkTicker})` : null;

  const livePortfolioTickers = tickers.filter((t) => liveCurves.has(t));
  const hasLivePrices = livePortfolioTickers.length > 0 || benchmarkIsLive;

  // Extend `asOf` through the latest live market date
  if (hasLivePrices) {
    if (benchmarkIsLive && benchmarkTicker) {
      const bpts = liveCurves.get(benchmarkTicker)!;
      const bLast = bpts[bpts.length - 1].iso;
      if (bLast > asOf) asOf = bLast;
    }
    for (const t of livePortfolioTickers) {
      const pts = liveCurves.get(t)!;
      const lastIso = pts[pts.length - 1].iso;
      if (lastIso > asOf) asOf = lastIso;
    }
  }

  // Build daily evaluation grid: live trading-day calendar when available, else weekday grid
  let grid: string[];
  if (hasLivePrices) {
    if (benchmarkIsLive && benchmarkTicker) {
      const bDates = liveCurves
        .get(benchmarkTicker)!
        .map((p) => p.iso)
        .filter((d) => d >= firstDate);
      const lastBenchIso = bDates[bDates.length - 1] ?? firstDate;
      const extraLater = new Set<string>();
      for (const t of livePortfolioTickers) {
        for (const p of liveCurves.get(t)!) {
          if (p.iso > lastBenchIso) extraLater.add(p.iso);
        }
      }
      grid = [...bDates, ...Array.from(extraLater).sort()];
    } else {
      const dateSet = new Set<string>();
      for (const t of livePortfolioTickers) {
        for (const p of liveCurves.get(t)!) {
          if (p.iso >= firstDate) dateSet.add(p.iso);
        }
      }
      grid = Array.from(dateSet).sort();
    }
    if (grid.length === 0 || grid[0] > firstDate) {
      grid.unshift(firstDate);
    }
    if (grid[grid.length - 1] < asOf) {
      grid.push(asOf);
    }
  } else {
    grid = buildWeekdayGrid(firstDate, asOf);
  }
  const gridDays = grid.map(isoToEpochDay);

  const priceOn = (t: string, dNum: number): number | null => {
    const lpts = liveCurves.get(t);
    if (lpts) {
      const lp = lookupForwardFilledPrice(lpts, dNum);
      if (lp !== null) return lp;
    }
    return interpolatePrice(priceCurves.get(t), dNum);
  };

  // Market closes from Yahoo are split-adjusted backwards in time, so express pre-split
  // trade quantities in post-split units whenever live series & splits are present.
  const splitAdj = (t: string, tradeDateIso: string): number => {
    if (!liveCurves.has(t)) return 1;
    const sps = liveSplits.get(t);
    if (!sps || sps.length === 0) return 1;
    let factor = 1;
    for (const sp of sps) {
      if (sp.date > tradeDateIso) factor *= sp.ratio;
    }
    return factor;
  };

  const isSplitCoveredByLive = (t: string, eventDateIso: string): boolean => {
    if (!liveCurves.has(t)) return false;
    const sps = liveSplits.get(t);
    if (!sps || sps.length === 0) return false;
    const eDay = isoToEpochDay(eventDateIso);
    return sps.some((sp) => Math.abs(sp.day - eDay) <= 7);
  };

  // Map every event to its grid day index
  const byDay = new Map<number, InvestmentActivity[]>();
  for (const e of events) {
    const idx = Math.min(bisectLeft(grid, e.date), grid.length - 1);
    const list = byDay.get(idx);
    if (list) list.push(e);
    else byDay.set(idx, [e]);
  }

  const shares = new Map<string, number>();
  const cost = new Map<string, number>(); // average-cost basis in display currency
  const realized = new Map<string, number>();
  const divs = new Map<string, number>();
  let cash = 0;
  let netIn = 0;
  const totals = {
    bought: 0,
    sold: 0,
    dividends: 0,
    divtax: 0,
    fees: 0,
    interest: 0,
    cashback: 0,
    other: 0,
  };
  const monthlyCash = new Map<string, { deposits: number; withdrawals: number; dividends: number }>();
  const xflows: { date: string; amount: number }[] = [];

  const sValue: number[] = [];
  const sInvested: number[] = [];
  const sCash: number[] = [];
  const sBenchValue: (number | null)[] = [];
  const byHolding: Record<string, number[]> = {};
  for (const t of tickers) byHolding[t] = [];

  const twrR: number[] = [];
  const benchR: number[] = [];
  let benchUnits = 0;
  let prevV: number | null = null;
  let prevB: number | null = null;

  const ensureMonth = (ym: string) => {
    let m = monthlyCash.get(ym);
    if (!m) {
      m = { deposits: 0, withdrawals: 0, dividends: 0 };
      monthlyCash.set(ym, m);
    }
    return m;
  };

  for (let i = 0; i < grid.length; i++) {
    const dIso = grid[i];
    const dNum = gridDays[i];
    let flow = 0;

    for (const e of byDay.get(i) ?? []) {
      const t = e.ticker;
      const a = eventAmountInDisp(e);
      const ym = e.date.slice(0, 7);

      if (e.kind === 'buy') {
        const adjQty = e.quantity * splitAdj(t, e.date);
        shares.set(t, (shares.get(t) ?? 0) + adjQty);
        cost.set(t, (cost.get(t) ?? 0) + -a);
        cash += a;
        totals.bought += -a;
      } else if (e.kind === 'sell') {
        const adjQty = e.quantity * splitAdj(t, e.date);
        const curShares = shares.get(t) ?? 0;
        const curCost = cost.get(t) ?? 0;
        if (curShares > 1e-9) {
          const frac = Math.min(adjQty / curShares, 1.0);
          const basis = curCost * frac;
          realized.set(t, (realized.get(t) ?? 0) + (a - basis));
          cost.set(t, curCost - basis);
        }
        shares.set(t, Math.max(curShares - adjQty, 0));
        cash += a;
        totals.sold += a;
      } else if (e.kind === 'shares_in') {
        const adjQty = e.quantity * splitAdj(t, e.date);
        shares.set(t, (shares.get(t) ?? 0) + adjQty);
      } else if (e.kind === 'split') {
        if (!isSplitCoveredByLive(t, e.date)) {
          shares.set(t, (shares.get(t) ?? 0) + e.quantity);
        }
      } else if (e.kind === 'deposit') {
        cash += a;
        netIn += a;
        flow += a;
        xflows.push({ date: e.date, amount: -a });
        if (e.cashback) totals.cashback += a;
        const m = ensureMonth(ym);
        if (a >= 0) m.deposits += a;
        else m.withdrawals += a;
      } else if (e.kind === 'dividend') {
        cash += a;
        if (t) divs.set(t, (divs.get(t) ?? 0) + a);
        totals.dividends += a;
        ensureMonth(ym).dividends += a;
      } else if (e.kind === 'divtax') {
        cash += a;
        if (t) divs.set(t, (divs.get(t) ?? 0) + a);
        totals.divtax += a;
        ensureMonth(ym).dividends += a;
      } else if (e.kind === 'fee') {
        cash += a;
        totals.fees += a;
      } else if (e.kind === 'interest') {
        cash += a;
        totals.interest += a;
      } else {
        cash += a;
        totals.other += a;
      }
    }

    let holdingsSum = 0;
    for (const t of tickers) {
      const q = shares.get(t) ?? 0;
      const hv = q > 1e-9 ? q * (priceOn(t, dNum) ?? 0) : 0;
      holdingsSum += hv;
      byHolding[t].push(round2(hv));
    }

    const v = holdingsSum + cash;
    sValue.push(round2(v));
    sInvested.push(round2(netIn));
    sCash.push(round2(cash));

    const b = hasBenchmark ? priceOn(benchmarkTicker!, dNum) : null;
    if (b && b > 0) {
      benchUnits += flow / b;
      sBenchValue.push(round2(benchUnits * b));
    } else {
      sBenchValue.push(null);
    }

    if (prevV !== null && prevV > 0) {
      twrR.push((v - flow) / prevV - 1);
      benchR.push(b && prevB && prevB > 0 ? b / prevB - 1 : 0);
    } else if (prevV !== null) {
      twrR.push(0);
      benchR.push(0);
    }
    prevV = v;
    prevB = b;
    void dIso;
  }

  // Cumulative TWR indices & drawdowns
  const twrIdx: number[] = [0];
  const benchIdx: number[] = [0];
  const drawdown: number[] = [0];
  const benchDrawdown: number[] = [0];
  let accP = 1.0;
  let accB = 1.0;
  let peakP = 1.0;
  let peakB = 1.0;

  for (let j = 0; j < twrR.length; j++) {
    accP *= 1 + twrR[j];
    accB *= 1 + benchR[j];
    if (accP > peakP) peakP = accP;
    if (accB > peakB) peakB = accB;
    twrIdx.push(round6(accP - 1));
    benchIdx.push(round6(accB - 1));
    drawdown.push(round6(accP / peakP - 1));
    benchDrawdown.push(round6(accB / peakB - 1));
  }

  // Monthly time-weighted returns
  const mret = new Map<string, number>();
  const bret = new Map<string, number>();
  for (let j = 0; j < twrR.length; j++) {
    const ym = grid[j + 1].slice(0, 7);
    mret.set(ym, (1 + (mret.get(ym) ?? 0)) * (1 + twrR[j]) - 1);
    bret.set(ym, (1 + (bret.get(ym) ?? 0)) * (1 + benchR[j]) - 1);
  }

  const lastDayNum = gridDays[gridDays.length - 1];
  const prevDayNum = gridDays.length > 1 ? gridDays[gridDays.length - 2] : lastDayNum;
  const totalValue = sValue[sValue.length - 1] ?? 0;

  const xirr = computeXirr([...xflows, { date: asOf, amount: totalValue }]);

  const holdings: AnalyzedHolding[] = tickers.map((t) => {
    const meta = tickerMeta.get(t)!;
    const q = shares.get(t) ?? 0;
    const open = q > 1e-9;
    const liveCurve = liveCurves.get(t);
    const liveQuote = liveQuotes.get(t);
    const curve = priceCurves.get(t);
    const p = priceOn(t, lastDayNum) ?? (liveQuote ? liveQuote.price : null);
    const pp =
      liveQuote && liveQuote.previousClose > 0
        ? liveQuote.previousClose
        : priceOn(t, prevDayNum);
    const hv = open ? q * (p ?? 0) : 0;
    const c = open ? (cost.get(t) ?? 0) : 0;
    const avgCost = open && q > 1e-9 ? c / q : null;
    const unreal = open ? hv - c : 0;
    const real = realized.get(t) ?? 0;
    const dv = divs.get(t) ?? 0;
    const totalPl = unreal + real + dv;
    const dayChg = open && p !== null && pp !== null ? q * (p - pp) : 0;
    const dayPct = p !== null && pp !== null && pp > 0 ? p / pp - 1 : 0;

    // 90-day sparkline sampled from live market series when available, else grid
    const spark: number[] = [];
    if (liveCurve && liveCurve.length >= 2) {
      const slice = liveCurve.slice(-65);
      for (const pt of slice) spark.push(round2(pt.price));
    } else if (curve && curve.length >= 2) {
      const sparkStart = Math.max(0, gridDays.length - 65);
      for (let g = sparkStart; g < gridDays.length; g++) {
        const sp = interpolatePrice(curve, gridDays[g]);
        if (sp !== null) spark.push(round2(sp));
      }
    }

    return {
      ticker: t,
      name: meta.name,
      assetClass: meta.assetClass,
      typeLabel: assetClassToTypeLabel(meta.assetClass),
      shares: q,
      price: p !== null ? round2(p) : null,
      value: round2(hv),
      cost: round2(c),
      avgCost: avgCost !== null ? round2(avgCost) : null,
      unrealized: round2(unreal),
      unrealizedPct: c > 0 ? unreal / c : null,
      realized: round2(real),
      dividends: round2(dv),
      totalPl: round2(totalPl),
      totalReturnOnCost: c > 0 ? totalPl / c : null,
      dayChange: round2(dayChg),
      dayPct,
      weight: totalValue > 0 ? hv / totalValue : 0,
      open,
      spark,
      broker: meta.broker,
      currency: displayCurrency,
      tradeCount: meta.tradeCount,
      lastTradeDate: meta.lastTradeDate,
    };
  });

  holdings.sort((a, b) => {
    if (a.open !== b.open) return a.open ? -1 : 1;
    if (b.value !== a.value) return b.value - a.value;
    return b.totalPl - a.totalPl;
  });

  const openHoldings = holdings.filter((h) => h.open);
  const closedHoldings = holdings.filter((h) => !h.open);
  const investedValue = openHoldings.reduce((s, h) => s + h.value, 0);
  const totalUnrealized = openHoldings.reduce((s, h) => s + h.unrealized, 0);
  const totalRealized = holdings.reduce((s, h) => s + h.realized, 0);
  const dayChange = openHoldings.reduce((s, h) => s + h.dayChange, 0);
  const dayBase = totalValue - dayChange;

  const portStats = computeReturnStats(twrR, hasBenchmark ? benchR : null);
  const benchStats = hasBenchmark ? computeReturnStats(benchR) : null;
  if (benchStats) {
    benchStats.beta = 1.0;
    benchStats.correlation = 1.0;
  }

  const monthKeys = Array.from(new Set([...monthlyCash.keys(), ...mret.keys()])).sort();
  const monthly: MonthlyPortfolioPoint[] = monthKeys.map((ym) => {
    const mc = monthlyCash.get(ym);
    return {
      month: ym,
      ret: mret.has(ym) ? mret.get(ym)! : null,
      bench: hasBenchmark && bret.has(ym) ? bret.get(ym)! : null,
      deposits: round2((mc?.deposits ?? 0) + (mc?.withdrawals ?? 0)),
      dividends: round2(mc?.dividends ?? 0),
    };
  });

  const lastBenchVal = sBenchValue[sBenchValue.length - 1] ?? null;

  return {
    firstDate,
    dataThrough,
    asOf,
    currency: displayCurrency,
    hasLivePrices,
    hasBenchmark,
    benchmarkTicker,
    benchmarkLabel,
    impliedDeposits: !hasExplicitDeposits,
    ...(fxSummary ? { fxSummary } : {}),
    summary: {
      value: round2(totalValue),
      cash: round2(sCash[sCash.length - 1] ?? 0),
      investedValue: round2(investedValue),
      netInvested: round2(netIn),
      totalGain: round2(totalValue - netIn),
      totalGainPct: Math.abs(netIn) > 1e-6 ? (totalValue - netIn) / netIn : null,
      dayChange: round2(dayChange),
      dayPct: Math.abs(dayBase) > 1e-6 ? dayChange / dayBase : 0,
      unrealized: round2(totalUnrealized),
      realized: round2(totalRealized),
      dividends: round2(totals.dividends),
      divtax: round2(totals.divtax),
      fees: round2(totals.fees),
      interest: round2(totals.interest),
      cashback: round2(totals.cashback),
      otherCash: round2(totals.other),
      twr: twrIdx[twrIdx.length - 1] ?? 0,
      benchTwr: hasBenchmark ? (benchIdx[benchIdx.length - 1] ?? 0) : null,
      xirr,
      benchValue: lastBenchVal,
      positions: openHoldings.length,
      closedPositions: closedHoldings.length,
    },
    stats: {
      portfolio: portStats,
      benchmark: benchStats,
    },
    series: {
      dates: grid,
      value: sValue,
      invested: sInvested,
      cash: sCash,
      benchValue: sBenchValue,
      twr: twrIdx,
      benchTwr: benchIdx,
      drawdown,
      benchDrawdown,
      byHolding,
    },
    monthly,
    holdings,
  };
}

/**
 * Derives open InvestmentHolding snapshots per broker from activity logs so
 * Net Worth, Overview, and Ask Vault stay automatically in sync without double-counting.
 */
export function deriveHoldingsFromActivities(
  activities: InvestmentActivity[],
  existingHoldings: InvestmentHolding[] = [],
  marketPrices?: Record<string, MarketPriceSeries>,
): Omit<InvestmentHolding, 'id' | 'updatedAt'>[] {
  const byBroker = new Map<string, InvestmentActivity[]>();
  for (const act of activities) {
    const key = act.broker || 'Robinhood';
    const list = byBroker.get(key);
    if (list) list.push(act);
    else byBroker.set(key, [act]);
  }

  const out: Omit<InvestmentHolding, 'id' | 'updatedAt'>[] = [];
  for (const [broker, acts] of byBroker.entries()) {
    const currency: Currency = acts[0]?.currency ?? 'USD';
    const analysis = analyzePortfolio(acts, {
      displayCurrency: currency,
      existingHoldings,
      marketPrices,
    });
    if (!analysis) continue;
    for (const h of analysis.holdings) {
      if (!h.open || h.shares <= 1e-9) continue;
      const existing = existingHoldings.find(
        (ex) =>
          ex.symbol.toUpperCase() === h.ticker.toUpperCase() &&
          ex.broker.toLowerCase() === broker.toLowerCase(),
      );
      const hasLiveQuote = Boolean(marketPrices?.[h.ticker.toUpperCase()]?.price);
      const currentPrice =
        hasLiveQuote && h.price !== null && h.price > 0
          ? h.price
          : existing && existing.currentPrice > 0
            ? existing.currentPrice
            : (h.price ?? h.avgCost ?? 0);
      const avgCost = h.avgCost ?? currentPrice;
      const marketValue = round2(h.shares * currentPrice);
      const costBasis = round2(h.cost);
      out.push({
        symbol: h.ticker,
        name: h.name,
        assetClass: h.assetClass,
        quantity: round6(h.shares),
        avgCost: round2(avgCost),
        currentPrice: round2(currentPrice),
        marketValue,
        costBasis,
        currency,
        broker,
      });
    }
  }
  return out;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

function round6(n: number): number {
  return Math.round(n * 1_000_000) / 1_000_000;
}
