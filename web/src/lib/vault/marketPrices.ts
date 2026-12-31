import type {
  AssetClass,
  Currency,
  InvestmentActivity,
  InvestmentHolding,
  MarketPriceSeries,
  PreciousMetalLot,
} from '../types';
import { convertCurrency } from './analytics';
import { METAL_YAHOO_SYMBOLS } from './metalsAnalytics';

const MARKET_CACHE_STORAGE_KEY = 'hisaably_market_cache_v1';
const VALID_TICKER_RE = /^[A-Z0-9][A-Z0-9.\-^=]{0,19}$/;

/** Yahoo Finance symbol for daily & spot USD→INR FX rates. */
export const USD_INR_FX_SYMBOL = 'INR=X';

const KNOWN_CRYPTO_TICKERS = new Set([
  'BTC',
  'ETH',
  'SOL',
  'DOGE',
  'ADA',
  'XRP',
  'LTC',
  'AVAX',
  'MATIC',
  'POL',
  'LINK',
  'DOT',
  'UNI',
  'BCH',
  'SHIB',
  'XLM',
  'ATOM',
  'NEAR',
  'SUI',
  'PEPE',
  'ARB',
  'OP',
  'AAVE',
  'COMP',
  'ETC',
  'FIL',
  'HBAR',
  'ICP',
  'TON',
  'TRX',
  'BNB',
]);

export interface LocalMarketCache {
  lastMarketRefreshDate: string; // YYYY-MM-DD
  lastMarketRefreshAt: string; // ISO timestamp
  startDate: string; // YYYY-MM-DD
  quotes: Record<string, MarketPriceSeries>;
}

export function isValidMarketTicker(symbol: string): boolean {
  const s = symbol.trim().toUpperCase();
  return VALID_TICKER_RE.test(s);
}

/**
 * Maps a canonical vault ticker to a Yahoo Finance symbol.
 * Crypto tickers like BTC -> BTC-USD while keeping equities/ETFs (including BRK.B) canonical
 * for the backend proxy to normalize safely.
 */
export function toYahooSymbol(ticker: string, assetClass?: AssetClass): string {
  const sym = ticker.trim().toUpperCase();
  if (!sym) return '';
  if (
    (assetClass === 'crypto' || KNOWN_CRYPTO_TICKERS.has(sym)) &&
    !sym.includes('-') &&
    !sym.includes('.')
  ) {
    return `${sym}-USD`;
  }
  return sym;
}

export interface MarketSymbolPlan {
  querySymbols: string[];
  canonicalSymbols: string[];
  yahooToCanonical: Map<string, string[]>;
}

/**
 * Builds the list of public ticker symbols to fetch (open holdings + SPY benchmark +
 * historical traded tickers, optional precious metal spot futures, and INR=X only when
 * cross-currency USD/INR conversion or live FX auto-sync is needed).
 * Never includes share counts, gram weights, balances, or account identifiers.
 */
export function collectMarketRequestSymbols(
  holdings: InvestmentHolding[],
  activities: InvestmentActivity[],
  displayCurrency?: Currency,
  opts?: {
    metalLots?: PreciousMetalLot[];
    includeDefaultMetalSpots?: boolean;
    needsFx?: boolean;
  },
): MarketSymbolPlan {
  const yahooToCanonical = new Map<string, string[]>();
  const querySymbols: string[] = [];
  const canonicalSet = new Set<string>();

  const register = (canonicalRaw: string, assetClass?: AssetClass) => {
    const canonical = canonicalRaw.trim().toUpperCase();
    if (!canonical || !isValidMarketTicker(canonical)) return;
    if (assetClass === 'cash') return;

    const yahoo = toYahooSymbol(canonical, assetClass);
    if (!isValidMarketTicker(yahoo)) return;

    canonicalSet.add(canonical);
    const existing = yahooToCanonical.get(yahoo);
    if (existing) {
      if (!existing.includes(canonical)) existing.push(canonical);
    } else {
      yahooToCanonical.set(yahoo, [canonical]);
      querySymbols.push(yahoo);
    }
  };

  // 1. Prioritize all open holdings first
  for (const h of holdings) {
    if (h.quantity <= 1e-9 || h.assetClass === 'cash') continue;
    register(h.symbol, h.assetClass);
  }

  // 2. Include tickers from investment activities (open & closed so historical daily curves are accurate)
  const activityTickers = new Map<string, AssetClass | undefined>();
  for (const act of activities) {
    const sym = (act.ticker || '').trim().toUpperCase();
    if (!sym) continue;
    if (!activityTickers.has(sym) || act.assetClass) {
      activityTickers.set(sym, act.assetClass);
    }
  }
  for (const [sym, ac] of activityTickers.entries()) {
    register(sym, ac);
  }

  const hasEquitySymbols = querySymbols.length > 0;

  // 3. Always include S&P 500 benchmark (SPY) whenever the user has stock/crypto holdings or activities
  if (hasEquitySymbols) {
    register('SPY', 'etf');
  }

  // 4. Register precious metal spot symbols only when lots exist or Precious Metals tab is open
  const metalLots = opts?.metalLots ?? [];
  for (const lot of metalLots) {
    const sym = METAL_YAHOO_SYMBOLS[lot.metal];
    if (sym) register(sym);
  }
  if (opts?.includeDefaultMetalSpots) {
    register(METAL_YAHOO_SYMBOLS.gold);
    register(METAL_YAHOO_SYMBOLS.silver);
  }

  // 5. Include historical & spot USD->INR FX (INR=X) only when cross-currency INR/USD or INR metals need it
  const hasMetalRequest = metalLots.length > 0 || Boolean(opts?.includeDefaultMetalSpots);
  if (displayCurrency !== undefined) {
    const needsFx =
      Boolean(opts?.needsFx) ||
      (displayCurrency === 'INR' &&
        (hasMetalRequest ||
          holdings.some((h) => h.currency === 'USD') ||
          activities.some((a) => a.currency === 'USD'))) ||
      (displayCurrency === 'USD' &&
        (holdings.some((h) => h.currency === 'INR') ||
          activities.some((a) => a.currency === 'INR') ||
          metalLots.some((l) => l.currency === 'INR'))) ||
      activities.some(
        (a) =>
          (typeof a.fxRate === 'number' && a.fxRate > 0) ||
          (typeof a.costInr === 'number' && a.costInr > 0),
      );
    if (needsFx) {
      register(USD_INR_FX_SYMBOL);
    }
  } else if (opts?.needsFx) {
    register(USD_INR_FX_SYMBOL);
  }

  return {
    querySymbols,
    canonicalSymbols: Array.from(canonicalSet),
    yahooToCanonical,
  };
}

/**
 * Picks the earliest investment activity or metal lot date (or 1 year prior to today if none exist).
 */
export function computeMarketStartDate(
  activities: InvestmentActivity[],
  todayIso: string,
  metalLots: PreciousMetalLot[] = [],
): string {
  let earliest = '';
  for (const act of activities) {
    if (!act.date) continue;
    if (!earliest || act.date < earliest) earliest = act.date;
  }
  for (const lot of metalLots) {
    if (!lot.date) continue;
    if (!earliest || lot.date < earliest) earliest = lot.date;
  }
  if (earliest) return earliest;

  const [y, m, d] = todayIso.split('-').map(Number);
  const dt = new Date(Date.UTC((y || 2025) - 1, (m || 1) - 1, d || 1));
  return dt.toISOString().slice(0, 10);
}

export function resolveQuoteCurrency(quote: MarketPriceSeries): Currency {
  return quote.currency?.toUpperCase() === 'INR' ? 'INR' : 'USD';
}

function round4Fx(n: number): number {
  return Math.round(n * 10000) / 10000;
}

function isValidUsdInrRate(v: number | undefined): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 30 && v <= 200;
}

function isoToDayNumber(iso: string): number {
  const [y, m, d] = iso.split('-').map(Number);
  return Math.floor(Date.UTC(y, (m || 1) - 1, d || 1) / 86_400_000);
}

/**
 * Looks up the historical USD→INR FX rate for a given YYYY-MM-DD date from cached
 * Yahoo Finance INR=X series (falling back to the prior trading day on weekends/holidays).
 * Returns null if no FX series covers that date range (more than 10 days before series start).
 */
export function lookupHistoricalUsdInrRate(
  marketPrices: Record<string, MarketPriceSeries> | undefined,
  dateIso: string,
): number | null {
  if (!marketPrices || !/^\d{4}-\d{2}-\d{2}$/.test(dateIso)) return null;
  const quote = marketPrices[USD_INR_FX_SYMBOL] ?? marketPrices['USDINR=X'];
  if (!quote) return null;

  const valid: [string, number][] = [];
  if (Array.isArray(quote.series)) {
    for (const [d, rate] of quote.series) {
      if (typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) && isValidUsdInrRate(rate)) {
        valid.push([d, rate]);
      }
    }
  }
  valid.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));

  if (valid.length === 0) {
    if (isValidUsdInrRate(quote.price) && quote.asOf && dateIso >= quote.asOf) {
      return round4Fx(quote.price);
    }
    return null;
  }

  const first = valid[0];
  const last = valid[valid.length - 1];

  if (dateIso < first[0]) {
    const gapDays = isoToDayNumber(first[0]) - isoToDayNumber(dateIso);
    return gapDays <= 10 ? round4Fx(first[1]) : null;
  }

  if (dateIso > last[0]) {
    if (isValidUsdInrRate(quote.price) && quote.asOf && dateIso >= quote.asOf) {
      return round4Fx(quote.price);
    }
    return round4Fx(last[1]);
  }

  // Binary search for latest point with d <= dateIso
  let lo = 0;
  let hi = valid.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (valid[mid][0] <= dateIso) lo = mid + 1;
    else hi = mid - 1;
  }
  return hi >= 0 ? round4Fx(valid[hi][1]) : round4Fx(first[1]);
}

/**
 * Returns the live spot USD→INR FX rate from marketPrices when available,
 * otherwise falling back cleanly to the user's configured Settings rate.
 */
export function getLiveUsdInrRate(
  marketPrices: Record<string, MarketPriceSeries> | undefined,
  fallbackRate: number,
): { rate: number; isLive: boolean; asOf?: string } {
  const quote = marketPrices?.[USD_INR_FX_SYMBOL] ?? marketPrices?.['USDINR=X'];
  if (quote) {
    if (isValidUsdInrRate(quote.price)) {
      return {
        rate: round4Fx(quote.price),
        isLive: true,
        asOf: quote.asOf || undefined,
      };
    }
    if (Array.isArray(quote.series) && quote.series.length > 0) {
      for (let i = quote.series.length - 1; i >= 0; i--) {
        const [d, rate] = quote.series[i];
        if (isValidUsdInrRate(rate)) {
          return {
            rate: round4Fx(rate),
            isLive: true,
            asOf: d || quote.asOf || undefined,
          };
        }
      }
    }
  }
  return { rate: fallbackRate, isLive: false };
}

/**
 * Remaps Yahoo-keyed response quotes back onto canonical holding/activity tickers.
 */
export function mapQuotesToCanonical(
  fetchedQuotes: Record<string, MarketPriceSeries>,
  yahooToCanonical: Map<string, string[]>,
): Record<string, MarketPriceSeries> {
  const mapped: Record<string, MarketPriceSeries> = {};
  for (const [yahooSym, quote] of Object.entries(fetchedQuotes)) {
    const upper = yahooSym.trim().toUpperCase();
    const canonicals = yahooToCanonical.get(upper) ?? [upper];
    for (const c of canonicals) {
      mapped[c] = { ...quote, symbol: c };
    }
  }
  return mapped;
}

/**
 * Updates open holdings with live market prices (converting quote currency to each holding's
 * currency when needed). Returns a fresh array and count of actually changed holdings.
 */
export function applyLiveMarketPricesToHoldings(
  holdings: InvestmentHolding[],
  marketPrices: Record<string, MarketPriceSeries>,
  usdToInrRate: number,
  nowIso: string,
): { holdings: InvestmentHolding[]; updatedCount: number } {
  let updatedCount = 0;
  const next = holdings.map((h) => {
    if (h.quantity <= 1e-9 || h.assetClass === 'cash') return h;
    const sym = h.symbol.trim().toUpperCase();
    const quote = marketPrices[sym];
    if (!quote || !Number.isFinite(quote.price) || quote.price <= 0) return h;

    const quoteCurrency = resolveQuoteCurrency(quote);
    const converted = convertCurrency(quote.price, quoteCurrency, h.currency, usdToInrRate);
    const roundedPrice =
      converted < 1
        ? Math.round(converted * 10000) / 10000
        : Math.round(converted * 100) / 100;
    const roundedValue = Math.round(h.quantity * roundedPrice * 100) / 100;

    const changed =
      Math.abs(roundedPrice - h.currentPrice) > 1e-6 ||
      Math.abs(roundedValue - h.marketValue) > 1e-6;
    if (!changed) return h;

    updatedCount++;
    return {
      ...h,
      currentPrice: roundedPrice,
      marketValue: roundedValue,
      updatedAt: nowIso,
    };
  });

  return { holdings: next, updatedCount };
}

export function readLocalMarketCache(): LocalMarketCache | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(MARKET_CACHE_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<LocalMarketCache>;
    if (!parsed || typeof parsed !== 'object' || !parsed.quotes) return null;
    return {
      lastMarketRefreshDate: typeof parsed.lastMarketRefreshDate === 'string' ? parsed.lastMarketRefreshDate : '',
      lastMarketRefreshAt: typeof parsed.lastMarketRefreshAt === 'string' ? parsed.lastMarketRefreshAt : '',
      startDate: typeof parsed.startDate === 'string' ? parsed.startDate : '',
      quotes: parsed.quotes,
    };
  } catch {
    return null;
  }
}

export function writeLocalMarketCache(cache: LocalMarketCache): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(MARKET_CACHE_STORAGE_KEY, JSON.stringify(cache));
  } catch {
    // Ignore storage quota / private-browsing errors
  }
}
