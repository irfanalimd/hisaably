import { describe, expect, it } from 'vitest';
import { parseExtractedText } from '../parsers/pipeline';
import type { InvestmentActivity, InvestmentHolding } from '../types';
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
