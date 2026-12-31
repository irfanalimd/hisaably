import { describe, expect, it } from 'vitest';
import type { InvestmentHolding, MarketPriceSeries, PreciousMetalLot } from '../types';
import { collectMarketRequestSymbols, computeMarketStartDate, USD_INR_FX_SYMBOL } from './marketPrices';
import {
  analyzePreciousMetals,
  getMetalSpotQuote,
  gramsToOz,
  METAL_YAHOO_SYMBOLS,
  ozToGrams,
  resolvePurityFactor,
  summarizePreciousMetalsValue,
  TROY_OZ_TO_GRAMS,
} from './metalsAnalytics';

const SYNTHETIC_METAL_PRICES: Record<string, MarketPriceSeries> = {
  [METAL_YAHOO_SYMBOLS.gold]: {
    symbol: 'GC=F',
    name: 'Gold Futures',
    type: 'FUTURE',
    currency: 'USD',
    price: TROY_OZ_TO_GRAMS * 100, // $100 / pure gram exact
    previousClose: TROY_OZ_TO_GRAMS * 98,
    asOf: '2026-06-15',
    series: [
      ['2026-03-02', TROY_OZ_TO_GRAMS * 90],
      ['2026-04-06', TROY_OZ_TO_GRAMS * 95],
      ['2026-06-15', TROY_OZ_TO_GRAMS * 100],
    ],
    splits: [],
  },
  [METAL_YAHOO_SYMBOLS.silver]: {
    symbol: 'SI=F',
    name: 'Silver Futures',
    type: 'FUTURE',
    currency: 'USD',
    price: TROY_OZ_TO_GRAMS * 1, // $1 / pure gram exact
    previousClose: TROY_OZ_TO_GRAMS * 0.95,
    asOf: '2026-06-15',
    series: [
      ['2026-04-06', TROY_OZ_TO_GRAMS * 0.9],
      ['2026-06-15', TROY_OZ_TO_GRAMS * 1],
    ],
    splits: [],
  },
  [USD_INR_FX_SYMBOL]: {
    symbol: USD_INR_FX_SYMBOL,
    name: 'USD/INR',
    type: 'CURRENCY',
    currency: 'INR',
    price: 90,
    previousClose: 89.5,
    asOf: '2026-06-15',
    series: [
      ['2026-03-02', 88],
      ['2026-04-06', 89],
      ['2026-06-15', 90],
    ],
    splits: [],
  },
};

const SYNTHETIC_LOTS: PreciousMetalLot[] = [
  {
    id: 'm-gold-1',
    date: '2026-03-02',
    metal: 'gold',
    name: '22K Gold Coin',
    weightGrams: 10,
    unit: 'g',
    purity: '22K',
    purityFactor: 0.916,
    costPaid: 70000,
    currency: 'INR',
    createdAt: '2026-03-02T00:00:00Z',
    updatedAt: '2026-03-02T00:00:00Z',
  },
  {
    id: 'm-silver-1',
    date: '2026-04-06',
    metal: 'silver',
    name: '999 Silver Bar',
    weightGrams: 100,
    unit: 'g',
    purity: '999',
    purityFactor: 0.999,
    costPaid: 8000,
    currency: 'INR',
    createdAt: '2026-04-06T00:00:00Z',
    updatedAt: '2026-04-06T00:00:00Z',
  },
];

describe('Precious Metals Pricing & Analytics', () => {
  it('resolves purity factors and converts grams and troy ounces accurately', () => {
    expect(resolvePurityFactor('gold', '24K')).toBeCloseTo(0.999, 4);
    expect(resolvePurityFactor('gold', '22K')).toBeCloseTo(0.916, 4);
    expect(resolvePurityFactor('gold', '18K')).toBeCloseTo(0.75, 4);
    expect(resolvePurityFactor('silver', '999')).toBeCloseTo(0.999, 4);
    expect(resolvePurityFactor('silver', '925')).toBeCloseTo(0.925, 4);
    expect(gramsToOz(ozToGrams(2.5))).toBeCloseTo(2.5, 6);
  });

  it('computes live metal spot quotes in both INR and USD with pure market prices', () => {
    const goldInr = getMetalSpotQuote('gold', SYNTHETIC_METAL_PRICES, 'INR', 84)!;
    expect(goldInr.pricePerGram).toBeCloseTo(9000, 2);
    expect(goldInr.dayPct).toBeCloseTo(100 / 98 - 1, 5);
    expect(goldInr.isLive).toBe(true);

    const goldUsd = getMetalSpotQuote('gold', SYNTHETIC_METAL_PRICES, 'USD', 84)!;
    expect(goldUsd.pricePerGram).toBeCloseTo(100, 2);
    expect(goldUsd.pricePerOz).toBeCloseTo(TROY_OZ_TO_GRAMS * 100, 2);
  });

  it('computes totals, per-metal breakdown, historical curve, and offline cost fallback', () => {
    const res = analyzePreciousMetals(SYNTHETIC_LOTS, {
      displayCurrency: 'INR',
      usdToInrRate: 84,
      marketPrices: SYNTHETIC_METAL_PRICES,
    });

    // Gold: 9.16g * 9000 = 82,440 (cost 70,000 -> +12,440)
    // Silver: 99.9g * 90 = 8,991 (cost 8,000 -> +991)
    expect(res.hasLivePrices).toBe(true);
    expect(res.spotFxRate).toBe(90);
    expect(res.summary.value).toBeCloseTo(91431, 2);
    expect(res.summary.cost).toBeCloseTo(78000, 2);
    expect(res.summary.gain).toBeCloseTo(13431, 2);
    expect(res.byMetal.map((m) => m.metal)).toEqual(['gold', 'silver']);
    expect(res.series.dates[0]).toBe('2026-03-02');
    expect(res.series.dates[res.series.dates.length - 1]).toBe('2026-06-15');
    expect(res.series.value[res.series.value.length - 1]).toBeCloseTo(91431, 2);
    // On 2026-03-02 only gold held: 9.16g * $90/g * ₹88/$ = 72,547.20
    expect(res.series.value[0]).toBeCloseTo(9.16 * 90 * 88, 1);

    // Offline fallback preserves cost paid and never zeroes value
    const offline = summarizePreciousMetalsValue(SYNTHETIC_LOTS, {}, {
      displayCurrency: 'INR',
      usdToInrRate: 84,
    });
    expect(offline.hasLivePrices).toBe(false);
    expect(offline.totalValue).toBeCloseTo(78000, 2);
    expect(offline.gain).toBeCloseTo(0, 2);
  });

  it('requests metal and FX symbols only when needed, keeping US-only Robinhood requests isolated', () => {
    const usdHolding: InvestmentHolding[] = [
      {
        id: 'h-voo',
        symbol: 'VOO',
        name: 'Vanguard S&P 500 ETF',
        assetClass: 'etf',
        quantity: 1,
        avgCost: 500,
        currentPrice: 550,
        marketValue: 550,
        costBasis: 500,
        currency: 'USD',
        broker: 'Robinhood',
        updatedAt: '2026-06-15T00:00:00Z',
      },
    ];

    const usOnly = collectMarketRequestSymbols(usdHolding, [], 'USD', {
      metalLots: [],
      includeDefaultMetalSpots: false,
      needsFx: false,
    });
    expect(usOnly.querySymbols).toEqual(['VOO', 'SPY']);

    const metalsOnlyInr = collectMarketRequestSymbols([], [], 'INR', {
      metalLots: SYNTHETIC_LOTS,
    });
    expect(metalsOnlyInr.querySymbols).toContain('GC=F');
    expect(metalsOnlyInr.querySymbols).toContain('SI=F');
    expect(metalsOnlyInr.querySymbols).toContain('INR=X');
    expect(metalsOnlyInr.querySymbols).not.toContain('SPY');

    expect(computeMarketStartDate([], '2026-06-15', SYNTHETIC_LOTS)).toBe('2026-03-02');
  });
});
