import type {
  AssetClass,
  Currency,
  InvestmentActivity,
  InvestmentHolding,
  MarketPriceSeries,
} from '../types';
import { convertCurrency } from './analytics';

const MARKET_CACHE_STORAGE_KEY = 'hisaably_market_cache_v1';
const VALID_TICKER_RE = /^[A-Z0-9][A-Z0-9.\-^=]{0,19}$/;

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
 * historical traded tickers so charts remain accurate across closed positions).
 * Never includes share counts, balances, or account identifiers.
 */
export function collectMarketRequestSymbols(
  holdings: InvestmentHolding[],
  activities: InvestmentActivity[],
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

  // 3. Always include S&P 500 benchmark (SPY) whenever the user has any holdings or activities
  if (querySymbols.length > 0) {
    register('SPY', 'etf');
  }

  return {
    querySymbols,
    canonicalSymbols: Array.from(canonicalSet),
    yahooToCanonical,
  };
}

/**
 * Picks the earliest investment activity date (or 1 year prior to today if only holdings exist).
 */
export function computeMarketStartDate(
  activities: InvestmentActivity[],
  todayIso: string,
): string {
  let earliest = '';
  for (const act of activities) {
    if (!act.date) continue;
    if (!earliest || act.date < earliest) earliest = act.date;
  }
  if (earliest) return earliest;

  const [y, m, d] = todayIso.split('-').map(Number);
  const dt = new Date(Date.UTC((y || 2025) - 1, (m || 1) - 1, d || 1));
  return dt.toISOString().slice(0, 10);
}

export function resolveQuoteCurrency(quote: MarketPriceSeries): Currency {
  return quote.currency?.toUpperCase() === 'INR' ? 'INR' : 'USD';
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
