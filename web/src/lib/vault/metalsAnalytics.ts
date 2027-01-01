import type {
  Currency,
  MarketPriceSeries,
  PreciousMetalKind,
  PreciousMetalLot,
  UserPreferences,
} from '../types';

export const TROY_OZ_TO_GRAMS = 31.1034768;

/** Yahoo Finance futures spot symbols (USD per troy ounce) for precious metals. */
export const METAL_YAHOO_SYMBOLS: Record<PreciousMetalKind, string> = {
  gold: 'GC=F',
  silver: 'SI=F',
  platinum: 'PL=F',
  palladium: 'PA=F',
};

export const METAL_ORDER: PreciousMetalKind[] = ['gold', 'silver', 'platinum', 'palladium'];

export const METAL_LABELS: Record<PreciousMetalKind, string> = {
  gold: 'Gold',
  silver: 'Silver',
  platinum: 'Platinum',
  palladium: 'Palladium',
};

export const METAL_COLORS: Record<PreciousMetalKind, string> = {
  gold: '#D97706',
  silver: '#64748B',
  platinum: '#0EA5E9',
  palladium: '#8B5CF6',
};

export interface PurityPreset {
  label: string;
  factor: number;
}

export const METAL_PURITY_PRESETS: Record<PreciousMetalKind, PurityPreset[]> = {
  gold: [
    { label: '24K', factor: 0.999 },
    { label: '22K', factor: 0.916 },
    { label: '18K', factor: 0.75 },
    { label: '14K', factor: 0.585 },
  ],
  silver: [
    { label: '999', factor: 0.999 },
    { label: '925', factor: 0.925 },
    { label: '900', factor: 0.9 },
  ],
  platinum: [
    { label: '999', factor: 0.999 },
    { label: '950', factor: 0.95 },
    { label: '900', factor: 0.9 },
  ],
  palladium: [
    { label: '999', factor: 0.999 },
    { label: '950', factor: 0.95 },
  ],
};

export function gramsToOz(grams: number): number {
  return grams / TROY_OZ_TO_GRAMS;
}

export function ozToGrams(oz: number): number {
  return oz * TROY_OZ_TO_GRAMS;
}

export function resolvePurityFactor(
  metal: PreciousMetalKind,
  purity: string,
  explicitFactor?: number,
): number {
  if (
    typeof explicitFactor === 'number' &&
    Number.isFinite(explicitFactor) &&
    explicitFactor > 0 &&
    explicitFactor <= 1
  ) {
    return explicitFactor;
  }
  const clean = (purity || '').trim().toUpperCase();
  const preset = METAL_PURITY_PRESETS[metal]?.find((p) => p.label.toUpperCase() === clean);
  if (preset) return preset.factor;

  const karatMatch = /^(\d{1,2}(?:\.\d+)?)\s*K$/i.exec(clean);
  if (karatMatch) {
    const k = Number(karatMatch[1]);
    if (Number.isFinite(k) && k > 0 && k <= 24) return Math.min(1, k / 24);
  }
  const num = Number(clean);
  if (Number.isFinite(num)) {
    if (num > 0 && num <= 1) return num;
    if (num > 1 && num <= 100) return num / 100;
    if (num > 100 && num <= 1000) return num / 1000;
  }
  return METAL_PURITY_PRESETS[metal]?.[0]?.factor ?? 0.999;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

function isValidUsdInr(v: number | undefined): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 30 && v <= 200;
}

function convertSimple(amount: number, from: Currency, to: Currency, usdToInrRate: number): number {
  if (from === to) return amount;
  const r = usdToInrRate > 0 ? usdToInrRate : 85.5;
  return from === 'USD' ? amount * r : amount / r;
}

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

interface DayPoint {
  day: number;
  iso: string;
  price: number;
}

function buildSortedDayPoints(
  series: [string, number][] | undefined,
  validator?: (v: number) => boolean,
): DayPoint[] {
  if (!Array.isArray(series) || series.length === 0) return [];
  const pts: DayPoint[] = [];
  for (const [iso, raw] of series) {
    if (typeof iso !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) continue;
    if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) continue;
    if (validator && !validator(raw)) continue;
    pts.push({ day: isoToEpochDay(iso), iso, price: raw });
  }
  pts.sort((a, b) => a.day - b.day);
  return pts;
}

function lookupForwardFilled(pts: DayPoint[], day: number): number | null {
  if (pts.length === 0) return null;
  if (day < pts[0].day) return pts[0].price;
  if (day >= pts[pts.length - 1].day) return pts[pts.length - 1].price;
  let lo = 0;
  let hi = pts.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (pts[mid].day <= day) lo = mid + 1;
    else hi = mid - 1;
  }
  return hi >= 0 ? pts[hi].price : pts[0].price;
}

function readLiveFx(
  marketPrices: Record<string, MarketPriceSeries> | undefined,
  fallbackRate: number,
): { rate: number; isLive: boolean; points: DayPoint[]; asOf?: string } {
  const quote = marketPrices?.['INR=X'] ?? marketPrices?.['USDINR=X'];
  const points = buildSortedDayPoints(quote?.series, isValidUsdInr);
  if (quote && isValidUsdInr(quote.price)) {
    return {
      rate: round4(quote.price),
      isLive: true,
      points,
      asOf: quote.asOf || points[points.length - 1]?.iso,
    };
  }
  if (points.length > 0) {
    const last = points[points.length - 1];
    return { rate: round4(last.price), isLive: true, points, asOf: last.iso };
  }
  return { rate: fallbackRate > 0 ? fallbackRate : 85.5, isLive: false, points: [] };
}

function lookupFxForDate(
  fx: { rate: number; points: DayPoint[]; asOf?: string },
  dateIso: string,
): number {
  if (fx.points.length === 0 || !/^\d{4}-\d{2}-\d{2}$/.test(dateIso)) return fx.rate;
  const day = isoToEpochDay(dateIso);
  if (day > fx.points[fx.points.length - 1].day) return fx.rate;
  return lookupForwardFilled(fx.points, day) ?? fx.rate;
}

export interface MetalSpotQuote {
  metal: PreciousMetalKind;
  symbol: string;
  pricePerGram: number; // pure metal price per gram in displayCurrency
  prevPricePerGram: number;
  pricePerOz: number; // pure metal price per troy oz in displayCurrency
  dayPct: number;
  asOf: string;
  isLive: boolean;
}

export function getMetalSpotQuote(
  metal: PreciousMetalKind,
  marketPrices: Record<string, MarketPriceSeries> | undefined,
  displayCurrency: Currency,
  usdToInrRate: number,
): MetalSpotQuote | null {
  const symbol = METAL_YAHOO_SYMBOLS[metal];
  const quote = marketPrices?.[symbol];
  if (!quote || !Number.isFinite(quote.price) || quote.price <= 0) return null;

  const fx = displayCurrency === 'INR' ? readLiveFx(marketPrices, usdToInrRate).rate : 1;
  const prevOzUsd =
    Number.isFinite(quote.previousClose) && quote.previousClose > 0
      ? quote.previousClose
      : quote.price;

  const pricePerOz = quote.price * fx;
  const pricePerGram = (quote.price / TROY_OZ_TO_GRAMS) * fx;
  const prevPricePerGram = (prevOzUsd / TROY_OZ_TO_GRAMS) * fx;
  const dayPct = prevPricePerGram > 0 ? pricePerGram / prevPricePerGram - 1 : 0;

  return {
    metal,
    symbol,
    pricePerGram: round4(pricePerGram),
    prevPricePerGram: round4(prevPricePerGram),
    pricePerOz: round2(pricePerOz),
    dayPct,
    asOf: quote.asOf || '',
    isLive: true,
  };
}

export interface PreciousMetalsValueSummary {
  totalValue: number;
  totalCost: number;
  gain: number;
  gainPct: number;
  lotCount: number;
  hasLivePrices: boolean;
}

/**
 * Lightweight valuation helper shared by Net Worth, Overview, Query Engine, and snapshots.
 * Falls back cleanly to lot cost when live metal quotes are unavailable so totals never zero out.
 */
export function summarizePreciousMetalsValue(
  lots: PreciousMetalLot[],
  marketPrices: Record<string, MarketPriceSeries> | undefined,
  prefs: Pick<UserPreferences, 'displayCurrency' | 'usdToInrRate'>,
): PreciousMetalsValueSummary {
  if (!lots || lots.length === 0) {
    return {
      totalValue: 0,
      totalCost: 0,
      gain: 0,
      gainPct: 0,
      lotCount: 0,
      hasLivePrices: false,
    };
  }

  const fx = readLiveFx(marketPrices, prefs.usdToInrRate);
  const spotCache = new Map<PreciousMetalKind, MetalSpotQuote | null>();
  let totalValue = 0;
  let totalCost = 0;
  let hasLivePrices = false;

  for (const lot of lots) {
    const pureGrams =
      Math.max(0, lot.weightGrams) * resolvePurityFactor(lot.metal, lot.purity, lot.purityFactor);
    const costInDisplay =
      lot.currency === prefs.displayCurrency
        ? lot.costPaid
        : prefs.displayCurrency === 'INR' && lot.currency === 'USD'
          ? lot.costPaid * lookupFxForDate(fx, lot.date)
          : convertSimple(lot.costPaid, lot.currency, prefs.displayCurrency, fx.rate);

    let spot = spotCache.get(lot.metal);
    if (spot === undefined) {
      spot = getMetalSpotQuote(lot.metal, marketPrices, prefs.displayCurrency, prefs.usdToInrRate);
      spotCache.set(lot.metal, spot);
    }

    if (spot) {
      hasLivePrices = true;
      totalValue += pureGrams * spot.pricePerGram;
    } else {
      totalValue += costInDisplay;
    }
    totalCost += costInDisplay;
  }

  const gain = totalValue - totalCost;
  const gainPct = totalCost > 0 ? (gain / totalCost) * 100 : 0;

  return {
    totalValue: round2(totalValue),
    totalCost: round2(totalCost),
    gain: round2(gain),
    gainPct,
    lotCount: lots.length,
    hasLivePrices,
  };
}

export interface AnalyzedMetalHolding {
  metal: PreciousMetalKind;
  label: string;
  color: string;
  totalGrams: number;
  pureGrams: number;
  value: number;
  cost: number;
  avgCostPerPureGram: number;
  livePricePerGram: number | null;
  gain: number;
  gainPct: number | null;
  dayChange: number;
  dayPct: number;
  weightShare: number;
  lotCount: number;
}

export interface AnalyzedMetalLotRow {
  lot: PreciousMetalLot;
  pureGrams: number;
  costInDisplay: number;
  currentValue: number;
  gain: number;
  gainPct: number | null;
  dayChange: number;
  effectiveRatePerGram: number;
  isLivePriced: boolean;
}

export interface PreciousMetalsAnalysis {
  currency: Currency;
  asOf: string;
  firstDate: string;
  hasLivePrices: boolean;
  spotFxRate: number;
  spotFxIsLive: boolean;
  rates: Record<PreciousMetalKind, MetalSpotQuote | null>;
  summary: {
    value: number;
    cost: number;
    gain: number;
    gainPct: number | null;
    dayChange: number;
    dayPct: number;
    lotCount: number;
  };
  byMetal: AnalyzedMetalHolding[];
  lots: AnalyzedMetalLotRow[];
  series: {
    dates: string[];
    value: number[];
    invested: number[];
  };
}

function buildWeekdayGrid(firstIso: string, lastIso: string): string[] {
  const start = isoToEpochDay(firstIso);
  const end = isoToEpochDay(lastIso);
  if (end <= start) return [firstIso];
  const grid: string[] = [];
  for (let day = start; day <= end; day++) {
    const dow = new Date(day * 86_400_000).getUTCDay();
    if (dow !== 0 && dow !== 6) grid.push(epochDayToIso(day));
  }
  if (grid.length === 0 || grid[0] > firstIso) grid.unshift(firstIso);
  if (grid[grid.length - 1] < lastIso) grid.push(lastIso);
  return grid;
}

export function analyzePreciousMetals(
  lots: PreciousMetalLot[],
  opts: {
    displayCurrency: Currency;
    usdToInrRate: number;
    marketPrices?: Record<string, MarketPriceSeries>;
  },
): PreciousMetalsAnalysis {
  const { displayCurrency, usdToInrRate, marketPrices } = opts;
  const fx = readLiveFx(marketPrices, usdToInrRate);

  const rates: Record<PreciousMetalKind, MetalSpotQuote | null> = {
    gold: getMetalSpotQuote('gold', marketPrices, displayCurrency, usdToInrRate),
    silver: getMetalSpotQuote('silver', marketPrices, displayCurrency, usdToInrRate),
    platinum: getMetalSpotQuote('platinum', marketPrices, displayCurrency, usdToInrRate),
    palladium: getMetalSpotQuote('palladium', marketPrices, displayCurrency, usdToInrRate),
  };

  if (!lots || lots.length === 0) {
    const anyAsOf =
      rates.gold?.asOf || rates.silver?.asOf || rates.platinum?.asOf || rates.palladium?.asOf || '';
    return {
      currency: displayCurrency,
      asOf: anyAsOf,
      firstDate: '',
      hasLivePrices: Boolean(rates.gold || rates.silver || rates.platinum || rates.palladium),
      spotFxRate: fx.rate,
      spotFxIsLive: fx.isLive,
      rates,
      summary: {
        value: 0,
        cost: 0,
        gain: 0,
        gainPct: null,
        dayChange: 0,
        dayPct: 0,
        lotCount: 0,
      },
      byMetal: [],
      lots: [],
      series: { dates: [], value: [], invested: [] },
    };
  }

  const enriched: AnalyzedMetalLotRow[] = [];
  const metalAcc = new Map<
    PreciousMetalKind,
    {
      totalGrams: number;
      pureGrams: number;
      value: number;
      cost: number;
      dayChange: number;
      lotCount: number;
    }
  >();

  let totalValue = 0;
  let totalCost = 0;
  let totalDayChange = 0;
  let hasLivePrices = false;
  let firstDate = lots[0].date;
  let asOf = lots[0].date;

  for (const lot of lots) {
    if (lot.date < firstDate) firstDate = lot.date;
    if (lot.date > asOf) asOf = lot.date;

    const factor = resolvePurityFactor(lot.metal, lot.purity, lot.purityFactor);
    const pureGrams = Math.max(0, lot.weightGrams) * factor;
    const costInDisplay =
      lot.currency === displayCurrency
        ? lot.costPaid
        : displayCurrency === 'INR' && lot.currency === 'USD'
          ? lot.costPaid * lookupFxForDate(fx, lot.date)
          : convertSimple(lot.costPaid, lot.currency, displayCurrency, fx.rate);

    const spot = rates[lot.metal];
    const isLivePriced = Boolean(spot);
    const currentValue = spot ? pureGrams * spot.pricePerGram : costInDisplay;
    const dayChange = spot ? pureGrams * (spot.pricePerGram - spot.prevPricePerGram) : 0;
    const gain = currentValue - costInDisplay;
    const gainPct = costInDisplay > 0 ? gain / costInDisplay : null;
    const effectiveRatePerGram = spot
      ? spot.pricePerGram * factor
      : lot.weightGrams > 0
        ? costInDisplay / lot.weightGrams
        : 0;

    if (spot) {
      hasLivePrices = true;
      if (spot.asOf && spot.asOf > asOf) asOf = spot.asOf;
    }

    totalValue += currentValue;
    totalCost += costInDisplay;
    totalDayChange += dayChange;

    enriched.push({
      lot,
      pureGrams: round4(pureGrams),
      costInDisplay: round2(costInDisplay),
      currentValue: round2(currentValue),
      gain: round2(gain),
      gainPct,
      dayChange: round2(dayChange),
      effectiveRatePerGram: round2(effectiveRatePerGram),
      isLivePriced,
    });

    const prev = metalAcc.get(lot.metal) ?? {
      totalGrams: 0,
      pureGrams: 0,
      value: 0,
      cost: 0,
      dayChange: 0,
      lotCount: 0,
    };
    prev.totalGrams += lot.weightGrams;
    prev.pureGrams += pureGrams;
    prev.value += currentValue;
    prev.cost += costInDisplay;
    prev.dayChange += dayChange;
    prev.lotCount += 1;
    metalAcc.set(lot.metal, prev);
  }

  enriched.sort((a, b) => {
    if (a.lot.date !== b.lot.date) return a.lot.date < b.lot.date ? 1 : -1;
    return a.lot.name.localeCompare(b.lot.name);
  });

  const byMetal: AnalyzedMetalHolding[] = METAL_ORDER.filter((m) => metalAcc.has(m))
    .map((metal) => {
      const acc = metalAcc.get(metal)!;
      const spot = rates[metal];
      const gain = acc.value - acc.cost;
      return {
        metal,
        label: METAL_LABELS[metal],
        color: METAL_COLORS[metal],
        totalGrams: round4(acc.totalGrams),
        pureGrams: round4(acc.pureGrams),
        value: round2(acc.value),
        cost: round2(acc.cost),
        avgCostPerPureGram: acc.pureGrams > 0 ? round2(acc.cost / acc.pureGrams) : 0,
        livePricePerGram: spot ? round2(spot.pricePerGram) : null,
        gain: round2(gain),
        gainPct: acc.cost > 0 ? gain / acc.cost : null,
        dayChange: round2(acc.dayChange),
        dayPct: spot ? spot.dayPct : 0,
        weightShare: totalValue > 0 ? acc.value / totalValue : 0,
        lotCount: acc.lotCount,
      };
    })
    .sort((a, b) => b.value - a.value);

  // Build daily value vs cost curve from earliest lot date through asOf
  const metalSeries = new Map<PreciousMetalKind, DayPoint[]>();
  for (const metal of metalAcc.keys()) {
    const quote = marketPrices?.[METAL_YAHOO_SYMBOLS[metal]];
    const pts = buildSortedDayPoints(quote?.series);
    if (pts.length > 0) {
      metalSeries.set(metal, pts);
      const lastIso = pts[pts.length - 1].iso;
      if (lastIso > asOf) asOf = lastIso;
    }
  }

  const dates = buildWeekdayGrid(firstDate, asOf);
  const sValue: number[] = [];
  const sInvested: number[] = [];
  const lastDay = isoToEpochDay(asOf);

  const enrichedAsc = [...enriched].sort((a, b) =>
    a.lot.date < b.lot.date ? -1 : a.lot.date > b.lot.date ? 1 : 0,
  );

  for (const dIso of dates) {
    const dNum = isoToEpochDay(dIso);
    const fxRateDay =
      displayCurrency === 'INR'
        ? dNum >= lastDay
          ? fx.rate
          : lookupFxForDate(fx, dIso)
        : 1;

    let dayVal = 0;
    let dayInv = 0;
    for (const row of enrichedAsc) {
      if (row.lot.date > dIso) break;
      dayInv += row.costInDisplay;
      const pts = metalSeries.get(row.lot.metal);
      const spot = rates[row.lot.metal];
      if (dNum >= lastDay && spot) {
        dayVal += row.pureGrams * spot.pricePerGram;
      } else if (pts && pts.length > 0) {
        const ozUsd = lookupForwardFilled(pts, dNum);
        if (ozUsd !== null && ozUsd > 0) {
          dayVal += row.pureGrams * (ozUsd / TROY_OZ_TO_GRAMS) * fxRateDay;
        } else {
          dayVal += row.costInDisplay;
        }
      } else {
        dayVal += row.costInDisplay;
      }
    }
    sValue.push(round2(dayVal));
    sInvested.push(round2(dayInv));
  }

  const totalGain = totalValue - totalCost;
  const dayBase = totalValue - totalDayChange;

  return {
    currency: displayCurrency,
    asOf,
    firstDate,
    hasLivePrices,
    spotFxRate: fx.rate,
    spotFxIsLive: fx.isLive,
    rates,
    summary: {
      value: round2(totalValue),
      cost: round2(totalCost),
      gain: round2(totalGain),
      gainPct: totalCost > 0 ? totalGain / totalCost : null,
      dayChange: round2(totalDayChange),
      dayPct: dayBase > 0 ? totalDayChange / dayBase : 0,
      lotCount: lots.length,
    },
    byMetal,
    lots: enriched,
    series: {
      dates,
      value: sValue,
      invested: sInvested,
    },
  };
}
