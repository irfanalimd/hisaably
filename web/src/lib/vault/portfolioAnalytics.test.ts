import { describe, expect, it } from 'vitest';
import { parseExtractedText } from '../parsers/pipeline';
import type { InvestmentActivity, InvestmentHolding, MarketPriceSeries } from '../types';
import { summarizeNetWorth } from './analytics';
import {
  applyLiveMarketPricesToHoldings,
  collectMarketRequestSymbols,
  computeMarketStartDate,
  getLiveUsdInrRate,
  lookupHistoricalUsdInrRate,
  mapQuotesToCanonical,
  USD_INR_FX_SYMBOL,
} from './marketPrices';
import { normalizeVaultData } from './normalize';
import {
  analyzePortfolio,
  computeReturnStats,
  computeXirr,
  deriveHoldingsFromActivities,
  getRangeStartIndex,
} from './portfolioAnalytics';

const SYNTHETIC_ROBINHOOD_BROKERAGE_CSV = [
  '"Activity Date","Process Date","Settle Date","Instrument","Description","Trans Code","Quantity","Price","Amount"',
  '"1/2/2025","1/2/2025","1/2/2025","","ACH Deposit","ACH","","","$1,000.00"',
  '"1/3/2025","1/3/2025","1/3/2025","VOO","Vanguard S&P 500 ETF\nCUSIP: 000000000","Buy","1.0","$500.00","($500.00)"',
  '"1/3/2025","1/3/2025","1/3/2025","AAPL","Apple Inc.\nCUSIP: 000000000","Buy","2.0","$200.00","($400.00)"',
  '"1/15/2025","1/15/2025","1/15/2025","","Gold Subscription Fee","GOLD","","","($5.00)"',
  '"1/16/2025","1/16/2025","1/16/2025","","Gold Plan Credit","GMPC","","","$5.00"',
  '"2/3/2025","2/3/2025","2/3/2025","","Credit Card Cash Back","XENT_CC","","","$25.00"',
  '"3/31/2025","3/31/2025","3/31/2025","VOO","Cash Div: 1 share at 1.75","CDIV","","","$1.75"',
  '"3/31/2025","3/31/2025","3/31/2025","VOO","Foreign Tax Withheld","NRAT","","","($0.25)"',
  '"4/1/2025","4/1/2025","4/1/2025","","Interest Payment","INT","","","$1.50"',
  '"6/2/2025","6/2/2025","6/2/2025","VOO","Vanguard S&P 500 ETF\nCUSIP: 000000000","Buy","0.5","$550.00","($275.00)"',
  '"6/2/2025","6/2/2025","6/2/2025","AAPL","Apple Inc.\nCUSIP: 000000000","Sell","1.0","$240.00","$240.00"',
  '""',
  '"","","","","","","","","","Synthetic fixture disclaimer row."',
].join('\n');

const SYNTHETIC_ROBINHOOD_GOLD_CARD_CSV = [
  'Date,Time,Cardholder,Amount,Points,Balance,Status,Type,Merchant,Description',
  '2025-06-05,"1:12 PM","Test User",14.50,43,120.00,Posted,Purchase,"Blue Bottle Coffee","BLUE BOTTLE SAN FRANCISCO CA"',
  '2025-06-01,"9:00 AM","Test User",-100.00,0,105.50,Posted,Payment,Payment,"PAYMENT - THANK YOU"',
].join('\n');

describe('Robinhood Brokerage CSV vs Gold Card CSV Disambiguation & Parsing', () => {
  it('strictly distinguishes Robinhood Brokerage Activity CSV from Robinhood Gold Card CSV', () => {
    const brokerageRes = parseExtractedText(
      'robinhood_activity_2025.csv',
      SYNTHETIC_ROBINHOOD_BROKERAGE_CSV,
      false,
      'local:csv',
    );
    expect(brokerageRes.kind).toBe('robinhood_brokerage_csv');
    expect(brokerageRes.kindLabel).toBe('Robinhood Brokerage Activity');
    expect(brokerageRes.transactions).toHaveLength(0);
    expect(brokerageRes.warnings).toHaveLength(0);
    expect(brokerageRes.accountHint).toMatchObject({
      institution: 'Robinhood',
      suggestedName: 'Robinhood Brokerage',
      type: 'brokerage',
      currency: 'USD',
    });

    const acts = brokerageRes.investmentActivities ?? [];
    expect(acts).toHaveLength(11);

    // Check multiline description stripping & ETF inference
    const firstVooBuy = acts.find((a) => a.ticker === 'VOO' && a.kind === 'buy' && a.date === '2025-01-03')!;
    expect(firstVooBuy).toMatchObject({
      name: 'Vanguard S&P 500 ETF',
      assetClass: 'etf',
      quantity: 1,
      price: 500,
      amount: -500,
    });

    // Cashback deposit detection
    const cashback = acts.find((a) => a.transCode === 'XENT_CC')!;
    expect(cashback).toMatchObject({ kind: 'deposit', amount: 25, cashback: true });

    // Gold fee + fee credit offset
    const goldFee = acts.find((a) => a.transCode === 'GOLD')!;
    const goldCredit = acts.find((a) => a.transCode === 'GMPC')!;
    expect(goldFee).toMatchObject({ kind: 'fee', amount: -5 });
    expect(goldCredit).toMatchObject({ kind: 'fee', amount: 5 });

    // Meanwhile Robinhood Gold Card CSV still parses strictly as credit card transactions
    const cardRes = parseExtractedText(
      'robinhood_gold_2025.csv',
      SYNTHETIC_ROBINHOOD_GOLD_CARD_CSV,
      false,
      'local:csv',
    );
    expect(cardRes.kind).toBe('robinhood_card_csv');
    expect(cardRes.transactions).toHaveLength(2);
    expect(cardRes.investmentActivities).toBeUndefined();
  });

  it('produces identical importedHash on re-upload and deduplicates cleanly in normalizeVaultData', () => {
    const first = parseExtractedText(
      'rh_2025.csv',
      SYNTHETIC_ROBINHOOD_BROKERAGE_CSV,
      false,
      'local:csv',
    ).investmentActivities!;
    const second = parseExtractedText(
      'rh_2025_export_v2.csv',
      SYNTHETIC_ROBINHOOD_BROKERAGE_CSV,
      false,
      'local:csv',
    ).investmentActivities!;

    expect(second.map((a) => a.importedHash)).toEqual(first.map((a) => a.importedHash));

    // Legacy vault without investmentActivities normalizes cleanly
    const legacy = normalizeVaultData({ transactions: [] });
    expect(legacy.investmentActivities).toEqual([]);

    // Vault with duplicate activity rows collapses them losslessly
    const duplicated: InvestmentActivity[] = [...first, ...second].map((d, idx) => ({
      ...d,
      id: `id-${idx}`,
      createdAt: '2025-06-05T00:00:00Z',
    }));
    const normalized = normalizeVaultData({ investmentActivities: duplicated });
    expect(normalized.investmentActivities).toHaveLength(first.length);
  });

  it('parses generic trade-only brokerage CSV without deposit rows and synthesizes implied deposits', () => {
    const genericCsv = [
      'Date,Symbol,Action,Quantity,Price',
      '2025-01-10,MSFT,BUY,2,400.00',
      '2025-04-10,MSFT,BUY,1,460.00',
      '2025-06-10,MSFT,SELL,1,490.00',
    ].join('\n');

    const res = parseExtractedText('trades.csv', genericCsv, false, 'local:csv');
    expect(res.kind).toBe('brokerage_activity_csv');
    const acts: InvestmentActivity[] = (res.investmentActivities ?? []).map((d, i) => ({
      ...d,
      id: `g-${i}`,
      createdAt: '2025-06-10T00:00:00Z',
    }));
    expect(acts).toHaveLength(3);

    const analysis = analyzePortfolio(acts, { displayCurrency: 'USD' })!;
    expect(analysis.impliedDeposits).toBe(true);
    // Bought 800 + 460 = 1260, Sold 490 -> net implied invested = 770
    expect(analysis.summary.netInvested).toBeCloseTo(770, 2);
    // Average cost of 3 shares = 1260 / 3 = 420; sold 1 @ 490 -> realized gain = +70
    expect(analysis.summary.realized).toBeCloseTo(70, 2);
    // Remaining 2 shares marked at last trade price 490 = 980, cost = 840 -> unrealized = +140
    expect(analysis.summary.unrealized).toBeCloseTo(140, 2);
    expect(analysis.summary.cash).toBeCloseTo(0, 2);
    expect(analysis.hasBenchmark).toBe(false);
  });
});

describe('Portfolio Analytics Engine (Cost Basis, TWR, XIRR, Benchmark, Drawdown)', () => {
  it('computes exact holdings, P&L, cash, dividends, fees, local VOO benchmark, and derived holdings', () => {
    const drafts = parseExtractedText(
      'rh_2025.csv',
      SYNTHETIC_ROBINHOOD_BROKERAGE_CSV,
      false,
      'local:csv',
    ).investmentActivities!;
    const activities: InvestmentActivity[] = drafts.map((d, i) => ({
      ...d,
      id: `a-${i}`,
      createdAt: '2025-06-05T00:00:00Z',
    }));

    const analysis = analyzePortfolio(activities, { displayCurrency: 'USD' })!;
    expect(analysis).not.toBeNull();
    expect(analysis.impliedDeposits).toBe(false);
    // VOO has 2 distinct trade dates (1/3 @ 500, 6/2 @ 550) -> acts as local S&P 500 proxy
    expect(analysis.hasBenchmark).toBe(true);
    expect(analysis.benchmarkTicker).toBe('VOO');

    // Net deposits: 1000 ACH + 25 XENT_CC = 1025
    expect(analysis.summary.netInvested).toBeCloseTo(1025, 2);
    expect(analysis.summary.cashback).toBeCloseTo(25, 2);
    expect(analysis.summary.dividends).toBeCloseTo(1.75, 2);
    expect(analysis.summary.divtax).toBeCloseTo(-0.25, 2);
    expect(analysis.summary.interest).toBeCloseTo(1.5, 2);
    expect(analysis.summary.fees).toBeCloseTo(0, 2); // -5 GOLD + 5 GMPC

    // Cash: +1000 - 500 - 400 - 5 + 5 + 25 + 1.75 - 0.25 + 1.50 - 275 + 240 = 93.00
    expect(analysis.summary.cash).toBeCloseTo(93, 2);

    // VOO: 1.5 shares @ 550 = 825, cost = 775 -> unrealized = +50
    // AAPL: 1 share remaining @ 240 = 240, avg cost = 200 -> unrealized = +40, realized on 1 sold share = +40
    expect(analysis.summary.unrealized).toBeCloseTo(90, 2);
    expect(analysis.summary.realized).toBeCloseTo(40, 2);
    expect(analysis.summary.investedValue).toBeCloseTo(1065, 2);
    expect(analysis.summary.value).toBeCloseTo(1158, 2);
    expect(analysis.summary.totalGain).toBeCloseTo(133, 2);
    expect(analysis.summary.positions).toBe(2);
    expect(analysis.summary.twr).toBeGreaterThan(0.1);
    expect(analysis.summary.xirr).not.toBeNull();

    // Derive open holdings and verify user-edited mark price is respected
    const derived = deriveHoldingsFromActivities(activities);
    expect(derived).toHaveLength(2);
    const voo = derived.find((h) => h.symbol === 'VOO')!;
    expect(voo).toMatchObject({ quantity: 1.5, currentPrice: 550, marketValue: 825, costBasis: 775 });

    const editedHoldings: InvestmentHolding[] = derived.map((d, idx) => ({
      ...d,
      id: `h-${idx}`,
      currentPrice: d.symbol === 'VOO' ? 600 : d.currentPrice,
      marketValue: d.symbol === 'VOO' ? 900 : d.marketValue,
      updatedAt: '2025-06-10T00:00:00Z',
    }));
    const marked = analyzePortfolio(activities, {
      displayCurrency: 'USD',
      existingHoldings: editedHoldings,
    })!;
    expect(marked.asOf).toBe('2025-06-10');
    expect(marked.holdings.find((h) => h.ticker === 'VOO')!.value).toBeCloseTo(900, 2);
  });

  it('computes XIRR, return stats, and range indices accurately', () => {
    // Invest $1,000 for exactly 1 year -> $1,100 => 10% XIRR
    const xirr = computeXirr([
      { date: '2025-01-01', amount: -1000 },
      { date: '2026-01-01', amount: 1100 },
    ]);
    expect(xirr).not.toBeNull();
    expect(xirr!).toBeCloseTo(0.1, 3);

    // Degenerate single-sign flow returns null
    expect(computeXirr([{ date: '2025-01-01', amount: -1000 }])).toBeNull();

    const daily = [0.01, -0.005, 0.02, -0.01, 0.015];
    const stats = computeReturnStats(daily)!;
    expect(stats.best).toBeCloseTo(0.02, 5);
    expect(stats.worst).toBeCloseTo(-0.01, 5);
    expect(stats.winrate).toBeCloseTo(0.6, 5);
    expect(stats.maxdd).toBeLessThan(0);

    const dates = ['2024-01-02', '2024-06-03', '2025-01-02', '2025-06-02', '2025-11-03'];
    expect(getRangeStartIndex(dates, '2025-11-03', 'ALL')).toBe(0);
    expect(getRangeStartIndex(dates, '2025-11-03', 'YTD')).toBe(1);
  });
});

describe('Live Market Prices Integration, SPY Benchmark, Splits & Net Worth Sync', () => {
  it('extends daily performance curve through today, uses SPY benchmark, and computes live day change', () => {
    const drafts = parseExtractedText(
      'rh_2025.csv',
      SYNTHETIC_ROBINHOOD_BROKERAGE_CSV,
      false,
      'local:csv',
    ).investmentActivities!;
    const activities: InvestmentActivity[] = drafts.map((d, i) => ({
      ...d,
      id: `live-${i}`,
      createdAt: '2025-06-05T00:00:00Z',
    }));

    // Live quotes extend well past last CSV trade (2025-06-02) through 2025-09-15
    const marketPrices: Record<string, MarketPriceSeries> = {
      VOO: {
        symbol: 'VOO',
        name: 'Vanguard S&P 500 ETF',
        type: 'ETF',
        currency: 'USD',
        price: 600,
        previousClose: 590,
        asOf: '2025-09-15',
        series: [
          ['2025-01-03', 500],
          ['2025-03-31', 520],
          ['2025-06-02', 550],
          ['2025-09-12', 590],
          ['2025-09-15', 600],
        ],
        splits: [],
      },
      AAPL: {
        symbol: 'AAPL',
        name: 'Apple Inc.',
        type: 'EQUITY',
        currency: 'USD',
        price: 260,
        previousClose: 255,
        asOf: '2025-09-15',
        series: [
          ['2025-01-03', 200],
          ['2025-03-31', 215],
          ['2025-06-02', 240],
          ['2025-09-12', 255],
          ['2025-09-15', 260],
        ],
        splits: [],
      },
      SPY: {
        symbol: 'SPY',
        name: 'SPDR S&P 500 ETF Trust',
        type: 'ETF',
        currency: 'USD',
        price: 620,
        previousClose: 615,
        asOf: '2025-09-15',
        series: [
          ['2025-01-02', 580],
          ['2025-01-03', 585],
          ['2025-03-31', 595],
          ['2025-06-02', 605],
          ['2025-09-12', 615],
          ['2025-09-15', 620],
        ],
        splits: [],
      },
    };

    const analysis = analyzePortfolio(activities, {
      displayCurrency: 'USD',
      marketPrices,
    })!;

    // Extended through latest market date even though last CSV activity was 2025-06-02
    expect(analysis.dataThrough).toBe('2025-06-02');
    expect(analysis.asOf).toBe('2025-09-15');
    expect(analysis.hasLivePrices).toBe(true);
    expect(analysis.series.dates[analysis.series.dates.length - 1]).toBe('2025-09-15');

    // SPY from live market series is preferred as S&P 500 benchmark over local VOO proxy
    expect(analysis.hasBenchmark).toBe(true);
    expect(analysis.benchmarkTicker).toBe('SPY');
    expect(analysis.benchmarkLabel).toBe('S&P 500 (SPY)');
    expect(analysis.summary.benchValue).not.toBeNull();

    // Open positions valued at live prices:
    // VOO: 1.5 * 600 = 900 (day change = 1.5 * (600 - 590) = +15)
    // AAPL: 1.0 * 260 = 260 (day change = 1.0 * (260 - 255) = +5)
    // Cash: 93.00 -> Total portfolio value = 900 + 260 + 93 = 1253.00
    expect(analysis.summary.investedValue).toBeCloseTo(1160, 2);
    expect(analysis.summary.value).toBeCloseTo(1253, 2);
    expect(analysis.summary.dayChange).toBeCloseTo(20, 2);
    expect(analysis.summary.dayPct).toBeCloseTo(20 / (1253 - 20), 5);

    const voo = analysis.holdings.find((h) => h.ticker === 'VOO')!;
    expect(voo.dayChange).toBeCloseTo(15, 2);
    expect(voo.dayPct).toBeCloseTo(10 / 590, 5);
    expect(voo.spark).toEqual([500, 520, 550, 590, 600]);
  });

  it('applies Yahoo split adjustments cleanly without distorting pre-split buys or double-counting CSV splits', () => {
    const acts: InvestmentActivity[] = [
      {
        id: 'dep-1',
        date: '2025-01-02',
        kind: 'deposit',
        ticker: '',
        name: 'ACH Deposit',
        transCode: 'ACH',
        quantity: 0,
        amount: 1000,
        currency: 'USD',
        broker: 'Robinhood',
        importedHash: 'h-dep',
        createdAt: '2025-01-02T00:00:00Z',
      },
      {
        id: 'buy-1',
        date: '2025-01-03',
        kind: 'buy',
        ticker: 'SPLT',
        name: 'Split Corp',
        transCode: 'Buy',
        quantity: 2,
        price: 400,
        amount: -800,
        currency: 'USD',
        broker: 'Robinhood',
        importedHash: 'h-buy',
        createdAt: '2025-01-03T00:00:00Z',
      },
      {
        id: 'csv-split',
        date: '2025-03-03',
        kind: 'split',
        ticker: 'SPLT',
        name: '4-for-1 Stock Split',
        transCode: 'SPL',
        quantity: 6, // adds 6 shares to reach 8 post-split
        amount: 0,
        currency: 'USD',
        broker: 'Robinhood',
        importedHash: 'h-spl',
        createdAt: '2025-03-03T00:00:00Z',
      },
    ];

    // Yahoo closes are split-adjusted backwards (pre-split 400 -> 100)
    const marketPrices: Record<string, MarketPriceSeries> = {
      SPLT: {
        symbol: 'SPLT',
        name: 'Split Corp',
        type: 'EQUITY',
        currency: 'USD',
        price: 125,
        previousClose: 120,
        asOf: '2025-04-01',
        series: [
          ['2025-01-03', 100],
          ['2025-03-03', 110],
          ['2025-03-31', 120],
          ['2025-04-01', 125],
        ],
        splits: [['2025-03-03', 4]],
      },
    };

    const analysis = analyzePortfolio(acts, { displayCurrency: 'USD', marketPrices })!;
    const holding = analysis.holdings.find((h) => h.ticker === 'SPLT')!;
    // 2 pre-split shares * 4 = 8 post-split shares (CSV split row NOT double-counted)
    expect(holding.shares).toBeCloseTo(8, 6);
    expect(holding.cost).toBeCloseTo(800, 2);
    expect(holding.value).toBeCloseTo(1000, 2); // 8 * 125
    expect(holding.unrealized).toBeCloseTo(200, 2);
    // On purchase day 2025-01-03: 8 adjusted shares * 100 adjusted price + 200 cash = 1000 (no artificial jump!)
    expect(analysis.series.value[0]).toBeCloseTo(1000, 2);
  });

  it('maps crypto symbols to Yahoo format, updates holdings on daily refresh, and syncs Total Net Worth', () => {
    const initialHoldings: InvestmentHolding[] = [
      {
        id: 'h-voo',
        symbol: 'VOO',
        name: 'Vanguard S&P 500 ETF',
        assetClass: 'etf',
        quantity: 2,
        avgCost: 500,
        currentPrice: 500,
        marketValue: 1000,
        costBasis: 1000,
        currency: 'USD',
        broker: 'Robinhood',
        updatedAt: '2025-01-03T00:00:00Z',
      },
      {
        id: 'h-btc',
        symbol: 'BTC',
        name: 'Bitcoin',
        assetClass: 'crypto',
        quantity: 0.1,
        avgCost: 80000,
        currentPrice: 80000,
        marketValue: 8000,
        costBasis: 8000,
        currency: 'USD',
        broker: 'Robinhood',
        updatedAt: '2025-01-03T00:00:00Z',
      },
      {
        id: 'h-offline',
        symbol: 'PRIVATEFUND',
        name: 'Unlisted Private Fund',
        assetClass: 'other',
        quantity: 10,
        avgCost: 100,
        currentPrice: 110,
        marketValue: 1100,
        costBasis: 1000,
        currency: 'USD',
        broker: 'Manual',
        updatedAt: '2025-01-03T00:00:00Z',
      },
    ];

    const plan = collectMarketRequestSymbols(initialHoldings, []);
    expect(plan.querySymbols).toEqual(['VOO', 'BTC-USD', 'PRIVATEFUND', 'SPY']);
    expect(plan.yahooToCanonical.get('BTC-USD')).toEqual(['BTC']);
    expect(computeMarketStartDate([], '2025-09-15')).toBe('2024-09-15');

    // Mock API response (PRIVATEFUND missing -> offline/unquoted fallback!)
    const rawApiQuotes: Record<string, MarketPriceSeries> = {
      VOO: {
        symbol: 'VOO',
        name: 'Vanguard S&P 500 ETF',
        type: 'ETF',
        currency: 'USD',
        price: 575,
        previousClose: 570,
        asOf: '2025-09-15',
        series: [['2025-09-15', 575]],
        splits: [],
      },
      'BTC-USD': {
        symbol: 'BTC-USD',
        name: 'Bitcoin USD',
        type: 'CRYPTOCURRENCY',
        currency: 'USD',
        price: 95000,
        previousClose: 92000,
        asOf: '2025-09-15',
        series: [['2025-09-15', 95000]],
        splits: [],
      },
    };

    const canonicalPrices = mapQuotesToCanonical(rawApiQuotes, plan.yahooToCanonical);
    expect(canonicalPrices.BTC?.price).toBe(95000);

    const beforeNw = summarizeNetWorth([], initialHoldings, {
      displayCurrency: 'USD',
      usdToInrRate: 85.5,
    });
    expect(beforeNw.netWorth).toBeCloseTo(10100, 2);

    const { holdings: updatedHoldings, updatedCount } = applyLiveMarketPricesToHoldings(
      initialHoldings,
      canonicalPrices,
      85.5,
      '2025-09-15T16:00:00Z',
    );
    expect(updatedCount).toBe(2);
    expect(updatedHoldings.find((h) => h.symbol === 'VOO')?.marketValue).toBeCloseTo(1150, 2);
    expect(updatedHoldings.find((h) => h.symbol === 'BTC')?.marketValue).toBeCloseTo(9500, 2);
    // Unquoted holding preserves its local mark untouched
    expect(updatedHoldings.find((h) => h.symbol === 'PRIVATEFUND')?.marketValue).toBeCloseTo(1100, 2);

    // Total Net Worth immediately reflects live updated investment values (+150 VOO +1500 BTC = +1650)
    const afterNw = summarizeNetWorth([], updatedHoldings, {
      displayCurrency: 'USD',
      usdToInrRate: 85.5,
    });
    expect(afterNw.netWorth).toBeCloseTo(11750, 2);
    expect(afterNw.netWorth - beforeNw.netWorth).toBeCloseTo(1650, 2);
  });

  it('gracefully falls back to local trade prices when offline or marketPrices is empty', () => {
    const drafts = parseExtractedText(
      'rh_2025.csv',
      SYNTHETIC_ROBINHOOD_BROKERAGE_CSV,
      false,
      'local:csv',
    ).investmentActivities!;
    const activities: InvestmentActivity[] = drafts.map((d, i) => ({
      ...d,
      id: `off-${i}`,
      createdAt: '2025-06-05T00:00:00Z',
    }));

    const offline = analyzePortfolio(activities, {
      displayCurrency: 'USD',
      marketPrices: {},
    })!;
    expect(offline.hasLivePrices).toBe(false);
    expect(offline.asOf).toBe('2025-06-02');
    expect(offline.summary.value).toBeCloseTo(1158, 2);
  });
});

describe('Historical USD→INR FX Support (INR=X & Purchase-Day Cost Basis)', () => {
  const fxMarketPrices: Record<string, MarketPriceSeries> = {
    [USD_INR_FX_SYMBOL]: {
      symbol: USD_INR_FX_SYMBOL,
      name: 'USD/INR',
      type: 'CURRENCY',
      currency: 'INR',
      price: 87.5,
      previousClose: 87.2,
      asOf: '2026-05-15',
      series: [
        ['2026-03-02', 84.5],
        ['2026-04-03', 85.8],
        ['2026-04-06', 86.0],
        ['2026-05-14', 87.2],
        ['2026-05-15', 87.5],
      ],
      splits: [],
    },
    ACME: {
      symbol: 'ACME',
      name: 'Acme Holdings Corp',
      type: 'EQUITY',
      currency: 'USD',
      price: 150,
      previousClose: 145,
      asOf: '2026-05-15',
      series: [
        ['2026-03-02', 100],
        ['2026-04-06', 120],
        ['2026-05-14', 145],
        ['2026-05-15', 150],
      ],
      splits: [],
    },
  };

  it('includes INR=X only when cross-currency USD/INR conversion is active', () => {
    const usdHoldings: InvestmentHolding[] = [
      {
        id: 'h-acme',
        symbol: 'ACME',
        name: 'Acme Holdings Corp',
        assetClass: 'equity',
        quantity: 2,
        avgCost: 100,
        currentPrice: 150,
        marketValue: 300,
        costBasis: 200,
        currency: 'USD',
        broker: 'Personal Portfolio',
        updatedAt: '2026-05-15T00:00:00Z',
      },
    ];

    const inrPlan = collectMarketRequestSymbols(usdHoldings, [], 'INR');
    expect(inrPlan.querySymbols).toContain(USD_INR_FX_SYMBOL);

    const usdPlan = collectMarketRequestSymbols(usdHoldings, [], 'USD');
    expect(usdPlan.querySymbols).not.toContain(USD_INR_FX_SYMBOL);
  });

  it('looks up exact day FX, falls back to prior trading day on weekends, and returns null outside range', () => {
    expect(lookupHistoricalUsdInrRate(fxMarketPrices, '2026-04-06')).toBe(86);
    expect(lookupHistoricalUsdInrRate(fxMarketPrices, '2026-04-05')).toBe(85.8);
    expect(lookupHistoricalUsdInrRate(fxMarketPrices, '2026-02-26')).toBe(84.5);
    expect(lookupHistoricalUsdInrRate(fxMarketPrices, '2025-12-01')).toBeNull();
    expect(lookupHistoricalUsdInrRate(fxMarketPrices, '2026-05-16')).toBe(87.5);

    expect(getLiveUsdInrRate(fxMarketPrices, 84)).toEqual({
      rate: 87.5,
      isLive: true,
      asOf: '2026-05-15',
    });
    expect(getLiveUsdInrRate({}, 84)).toEqual({ rate: 84, isLive: false });
  });

  it('uses explicit costInr and purchase-day INR=X for INR cost basis while leaving USD mode untouched', () => {
    const acts: InvestmentActivity[] = [
      {
        id: 'lot-1',
        date: '2026-03-02',
        kind: 'buy',
        ticker: 'ACME',
        name: 'Acme Holdings Corp',
        transCode: 'BUY',
        quantity: 2,
        price: 100,
        amount: -200,
        currency: 'USD',
        broker: 'Personal Portfolio',
        fxRate: 85,
        costInr: 17000,
        importedHash: 'inv|2026-03-02|buy|ACME|2.000000|-200.00|BUY|personalportfolio',
        createdAt: '2026-03-02T00:00:00Z',
      },
      {
        id: 'lot-2',
        date: '2026-04-06',
        kind: 'buy',
        ticker: 'ACME',
        name: 'Acme Holdings Corp',
        transCode: 'BUY',
        quantity: 1,
        price: 120,
        amount: -120,
        currency: 'USD',
        broker: 'Personal Portfolio',
        importedHash: 'inv|2026-04-06|buy|ACME|1.000000|-120.00|BUY|personalportfolio',
        createdAt: '2026-04-06T00:00:00Z',
      },
    ];

    const inr = analyzePortfolio(acts, {
      displayCurrency: 'INR',
      usdToInrRate: 84,
      marketPrices: fxMarketPrices,
    })!;

    // Cost: lot-1 saved 17000 + lot-2 120 * 86.0 = 10320 -> 27320 (NOT 320 * 87.5 = 28000)
    expect(inr.summary.netInvested).toBeCloseTo(27320, 2);
    expect(inr.summary.cash).toBeCloseTo(0, 2);
    // Current value: 3 * 150 * 87.5 = 39375
    expect(inr.summary.value).toBeCloseTo(39375, 2);
    expect(inr.summary.unrealized).toBeCloseTo(12055, 2);
    expect(inr.summary.totalGain).toBeCloseTo(12055, 2);
    // INR=X is never added as a holding
    expect(inr.holdings.map((h) => h.ticker)).toEqual(['ACME']);
    expect(inr.fxSummary).toEqual({
      spotRate: 87.5,
      spotIsLive: true,
      spotAsOf: '2026-05-15',
      usedHistoricalCost: true,
      totalUsdNetInvested: 320,
      weightedAvgBuyFx: 85.375,
      explicitInrCount: 1,
      marketFxCount: 1,
      fallbackFxCount: 0,
    });

    // Exact same activities in USD mode remain pure USD and omit fxSummary
    const usd = analyzePortfolio(acts, {
      displayCurrency: 'USD',
      usdToInrRate: 84,
      marketPrices: fxMarketPrices,
    })!;
    expect(usd.summary.netInvested).toBeCloseTo(320, 2);
    expect(usd.summary.value).toBeCloseTo(450, 2);
    expect(usd.summary.unrealized).toBeCloseTo(130, 2);
    expect(usd.fxSummary).toBeUndefined();
  });
});
