import { describe, expect, it } from 'vitest';
import type {
  Account,
  InvestmentActivity,
  InvestmentHolding,
  MarketPriceSeries,
  NetWorthAccount,
  PreciousMetalLot,
  Transaction,
} from '../types';
import {
  buildBucketBreakdown,
  buildBudgetPacing,
  buildCashflowSeries,
  buildCashflowSummary,
  buildInstitutionEcosystem,
  buildPeriodDelta,
  buildSmartInsights,
  buildSpendStructure,
  buildTopMerchants,
  calculateLoanAmortization,
  classifyCashflowRole,
  filterTransactionsByAccount,
  matchTransactionBucket,
  resolveDateRange,
  resolvePreviousDateRange,
  summarizeNetWorth,
  summarizeWealthComposition,
} from './analytics';
import { DEFAULT_BUCKETS } from './defaults';

describe('Hierarchical Categories, Cross-Tagging & Non-Overlapping Charts', () => {
  const buckets = DEFAULT_BUCKETS;
  const bucketMap = new Map(buckets.map((b) => [b.id, b]));

  const sampleTxs: Transaction[] = [
    {
      id: '1',
      date: '2026-10-12',
      merchant: 'Blue Tokai Coffee',
      amount: 340,
      currency: 'INR',
      direction: 'debit',
      bucketId: 'beverages-coffee', // Subcategory under Beverages
      extraBucketIds: ['entertainment'], // Cross-tagged into Entertainment
      source: 'GPay',
      createdAt: '2026-10-12T10:00:00Z',
    },
    {
      id: '2',
      date: '2026-10-13',
      merchant: 'Swiggy',
      amount: 660,
      currency: 'INR',
      direction: 'debit',
      bucketId: 'food-delivery', // Subcategory under Food
      source: 'PhonePe',
      createdAt: '2026-10-13T12:00:00Z',
    },
  ];

  it('never double-counts cross-tagged expenses in chart breakdowns (sums strictly to 100%)', () => {
    const breakdown = buildBucketBreakdown(sampleTxs, buckets, {
      displayCurrency: 'INR',
      usdToInrRate: 85.5,
    });

    // Only Food (660) and Beverages (340) should have chart totals — Entertainment must NOT double-count Blue Tokai
    expect(breakdown).toHaveLength(2);
    const totalChartAmount = breakdown.reduce((s, item) => s + item.total, 0);
    const totalShare = breakdown.reduce((s, item) => s + item.share, 0);

    expect(totalChartAmount).toBe(1000);
    expect(totalShare).toBeCloseTo(100, 5);

    const food = breakdown.find((b) => b.bucket.id === 'food')!;
    const bev = breakdown.find((b) => b.bucket.id === 'beverages')!;

    expect(food.total).toBe(660);
    expect(food.subcategories[0].bucket.id).toBe('food-delivery');
    expect(bev.total).toBe(340);
    expect(bev.subcategories[0].bucket.id).toBe('beverages-coffee');
  });

  it('surfaces cross-tagged expenses in both primary and secondary filter views', () => {
    const coffee = sampleTxs[0];

    // Primary subcategory match
    expect(matchTransactionBucket(coffee, 'beverages-coffee', bucketMap)).toEqual({
      matched: true,
      isSecondary: false,
    });
    // Parent category match
    expect(matchTransactionBucket(coffee, 'beverages', bucketMap)).toEqual({
      matched: true,
      isSecondary: false,
    });
    // Secondary cross-category match (Entertainment!)
    expect(matchTransactionBucket(coffee, 'entertainment', bucketMap)).toEqual({
      matched: true,
      isSecondary: true,
    });
    // Unrelated category does not match
    expect(matchTransactionBucket(coffee, 'food', bucketMap)).toEqual({
      matched: false,
      isSecondary: false,
    });
  });

  it('computes Earned vs Spent vs Net cashflow, offsets card refunds, excludes card payoffs, and segregates rails', () => {
    const txs: Transaction[] = [
      {
        id: 'inc-1',
        date: '2026-05-22',
        merchant: 'Berkshire Grey Payroll',
        amount: 3000,
        currency: 'USD',
        direction: 'credit',
        bucketId: 'income-salary',
        source: 'BofA Checking PDF',
        createdAt: '2026-05-22T09:00:00Z',
      },
      {
        id: 'card-payoff',
        date: '2026-05-23',
        merchant: 'Chase Credit Crd Epay',
        amount: 900,
        currency: 'USD',
        direction: 'debit',
        bucketId: 'transfers',
        source: 'BofA Checking PDF',
        createdAt: '2026-05-23T09:00:00Z',
      },
      {
        id: 'rent',
        date: '2026-05-01',
        merchant: 'City Apartments Rent',
        amount: 1200,
        currency: 'USD',
        direction: 'debit',
        bucketId: 'housing',
        source: 'BofA Checking PDF',
        createdAt: '2026-05-01T09:00:00Z',
      },
      {
        id: 'shop',
        date: '2026-05-10',
        merchant: 'Amazon',
        amount: 200,
        currency: 'USD',
        direction: 'debit',
        bucketId: 'shopping',
        source: 'Chase Card PDF',
        createdAt: '2026-05-10T09:00:00Z',
      },
      {
        id: 'rh-invest',
        date: '2026-05-15',
        merchant: 'Robinhood Brokerage',
        amount: 500,
        currency: 'USD',
        direction: 'debit',
        bucketId: 'investments',
        source: 'BofA Checking PDF',
        createdAt: '2026-05-15T09:00:00Z',
      },
      {
        id: 'refund',
        date: '2026-05-12',
        merchant: 'Amazon Return',
        amount: 50,
        currency: 'USD',
        direction: 'credit',
        bucketId: 'shopping',
        source: 'Chase Card PDF',
        createdAt: '2026-05-12T09:00:00Z',
      },
    ];

    const prefs = { displayCurrency: 'USD' as const, usdToInrRate: 85.5 };
    const summary = buildCashflowSummary(txs, buckets, prefs);
    expect(summary.earned).toBe(3000);
    // $1200 rent + ($200 - $50 refund) = $1350; $500 Robinhood tracked under Invested; $900 card payoff excluded!
    expect(summary.spent).toBe(1350);
    expect(summary.invested).toBe(500);
    expect(summary.net).toBe(1650);
    expect(summary.savingsRate).toBeCloseTo(55, 1);
    expect(summary.excludedTransfers).toBe(900);

    const structure = buildSpendStructure(txs, buckets, prefs);
    expect(structure.fixed).toBe(1200);
    expect(structure.variable).toBe(150);
    expect(structure.rails).toHaveLength(2);
    expect(structure.rails[0]).toMatchObject({ id: 'checking_debit', total: 1200 });
    expect(structure.rails[1]).toMatchObject({ id: 'credit_card', total: 150 });

    const ytdRange = resolveDateRange('ytd', { billingCycleStartDay: 1, customRollingDays: 30 }, new Date(2026, 5, 15));
    const series = buildCashflowSeries(txs, buckets, ytdRange, prefs);
    expect(series.granularity).toBe('Monthly');
    const may = series.points.find((p) => p.key === '2026-05')!;
    expect(may).toMatchObject({ earned: 3000, spent: 1350, net: 1650 });
  });

  it('groups BofA, Chase, and Robinhood accounts into institution ecosystem summaries and filters by inst:', () => {
    const accounts: Account[] = [
      {
        id: 'bofa-chk',
        name: 'BofA Checking',
        institution: 'Bank of America',
        type: 'checking',
        currency: 'USD',
        color: '#10B981',
        currentBalance: 2128.82,
        createdAt: '2026-06-01T00:00:00Z',
        updatedAt: '2026-06-01T00:00:00Z',
      },
      {
        id: 'bofa-cc',
        name: 'BofA Credit Card ···1753',
        institution: 'Bank of America',
        type: 'credit_card',
        currency: 'USD',
        color: '#3B82F6',
        currentBalance: 56.49,
        creditLimit: 10000,
        createdAt: '2026-06-01T00:00:00Z',
        updatedAt: '2026-06-01T00:00:00Z',
      },
      {
        id: 'chase-chk',
        name: 'Chase Total Checking ···3931',
        institution: 'Chase',
        type: 'checking',
        currency: 'USD',
        color: '#0284C7',
        currentBalance: 2446.09,
        createdAt: '2026-06-01T00:00:00Z',
        updatedAt: '2026-06-01T00:00:00Z',
      },
      {
        id: 'chase-cc',
        name: 'Chase Sapphire Preferred ···0049',
        institution: 'Chase',
        type: 'credit_card',
        currency: 'USD',
        color: '#3B82F6',
        currentBalance: 705.87,
        creditLimit: 15300,
        createdAt: '2026-06-01T00:00:00Z',
        updatedAt: '2026-06-01T00:00:00Z',
      },
      {
        id: 'rh-gold',
        name: 'Robinhood Gold Card',
        institution: 'Robinhood',
        type: 'credit_card',
        currency: 'USD',
        color: '#D97706',
        currentBalance: 3239.97,
        createdAt: '2026-06-01T00:00:00Z',
        updatedAt: '2026-06-01T00:00:00Z',
      },
    ];
    const txs: Transaction[] = [
      {
        id: 't1',
        date: '2026-06-15',
        merchant: 'Delta Airlines',
        amount: 400,
        currency: 'USD',
        direction: 'debit',
        bucketId: 'travel',
        source: 'Robinhood Gold Card CSV',
        accountId: 'rh-gold',
        createdAt: '2026-06-15T00:00:00Z',
      },
      {
        id: 't2',
        date: '2026-06-29',
        merchant: 'Chase Travel',
        amount: 205.75,
        currency: 'USD',
        direction: 'debit',
        bucketId: 'travel',
        source: 'Chase Sapphire Preferred PDF',
        accountId: 'chase-cc',
        createdAt: '2026-06-29T00:00:00Z',
      },
    ];
    const prefs = { displayCurrency: 'USD' as const, usdToInrRate: 85.5 };
    const eco = buildInstitutionEcosystem(accounts, txs, buckets, prefs);
    expect(eco).toHaveLength(3);

    const chase = eco.find((e) => e.institution === 'Chase')!;
    expect(chase.cashAssets).toBeCloseTo(2446.09, 2);
    expect(chase.cardLiabilities).toBeCloseTo(705.87, 2);
    expect(chase.windowSpent).toBeCloseTo(205.75, 2);

    const rhFiltered = filterTransactionsByAccount(txs, 'inst:Robinhood', accounts);
    expect(rhFiltered).toHaveLength(1);
    expect(rhFiltered[0].merchant).toBe('Delta Airlines');
  });

  it('computes period-over-period deltas, top merchants (net of refunds), budget pacing, and smart insights', () => {
    const prefs = { displayCurrency: 'USD' as const, usdToInrRate: 85.5 };
    const range = resolveDateRange('30d', { billingCycleStartDay: 1, customRollingDays: 30 }, new Date(2026, 11, 26));
    const prevRange = resolvePreviousDateRange(range);
    expect(prevRange.days).toBe(30);
    expect(prevRange.end < range.start).toBe(true);

    const budgetedBuckets = buckets.map((b) =>
      b.id === 'food' ? { ...b, monthlyBudget: 100, budgetCurrency: 'USD' as const } : b,
    );

    const txs: Transaction[] = [
      // Current 30d window
      {
        id: 'c1',
        date: '2026-12-10',
        merchant: 'Amazon',
        amount: 200,
        currency: 'USD',
        direction: 'debit',
        bucketId: 'shopping',
        source: 'Robinhood Gold Card CSV',
        createdAt: '2026-12-10T00:00:00Z',
      },
      {
        id: 'c2',
        date: '2026-12-12',
        merchant: 'Refund: Amazon',
        amount: 50,
        currency: 'USD',
        direction: 'credit',
        bucketId: 'shopping',
        source: 'Robinhood Gold Card CSV',
        createdAt: '2026-12-12T00:00:00Z',
      },
      {
        id: 'c3',
        date: '2026-12-15',
        merchant: 'Halal Eatz',
        amount: 140,
        currency: 'USD',
        direction: 'debit',
        bucketId: 'food-dining',
        source: 'Robinhood Gold Card CSV',
        createdAt: '2026-12-15T00:00:00Z',
      },
      {
        id: 'c4',
        date: '2026-12-18',
        merchant: 'USPS',
        amount: 25,
        currency: 'USD',
        direction: 'debit',
        bucketId: 'other',
        source: 'Robinhood Gold Card CSV',
        createdAt: '2026-12-18T00:00:00Z',
      },
      // Previous 30d window
      {
        id: 'p1',
        date: '2026-11-10',
        merchant: 'Amazon',
        amount: 400,
        currency: 'USD',
        direction: 'debit',
        bucketId: 'shopping',
        source: 'Robinhood Gold Card CSV',
        createdAt: '2026-11-10T00:00:00Z',
      },
    ];

    const delta = buildPeriodDelta(txs, budgetedBuckets, range, prefs);
    // Current spend = (200-50) + 140 + 25 = 315; prev = 400 -> -21.25%
    expect(delta.current.spent).toBeCloseTo(315, 2);
    expect(delta.previous.spent).toBeCloseTo(400, 2);
    expect(delta.spentDeltaPct!).toBeCloseTo(-21.25, 1);

    const currTxs = txs.filter((t) => t.date >= range.start);
    const merchants = buildTopMerchants(currTxs, budgetedBuckets, prefs);
    expect(merchants[0]).toMatchObject({ merchant: 'Amazon', total: 150, count: 1 });

    const pacing = buildBudgetPacing(currTxs, budgetedBuckets, range, prefs, new Date(2026, 11, 26));
    expect(pacing.items[0]).toMatchObject({ status: 'over', spent: 140, budget: 100 });

    const ins = buildSmartInsights(txs, budgetedBuckets, [], range, prefs, new Date(2026, 11, 26));
    expect(ins.some((i) => i.id === 'triage-other')).toBe(true);
    expect(ins.some((i) => i.id === 'budget-food')).toBe(true);
  });
});

describe('Loan Amortization & Wealth Composition', () => {
  it('calculates 0% APR loan payoff cleanly with zero interest', () => {
    const res = calculateLoanAmortization(12000, 0, 500, new Date(2026, 0, 15), 24000);
    expect(res.negativeAmortization).toBe(false);
    expect(res.monthsRemaining).toBe(24);
    expect(res.payoffDate).toBe('2028-01-01');
    expect(res.totalInterestRemaining).toBe(0);
    expect(res.totalRemaining).toBe(12000);
    expect(res.progressPct).toBeCloseTo(50, 2);
  });

  it('calculates standard APR auto loan amortization accurately', () => {
    const res = calculateLoanAmortization(20000, 6, 500, new Date(2026, 5, 10), 25000);
    expect(res.negativeAmortization).toBe(false);
    expect(res.monthsRemaining).toBe(45);
    expect(res.payoffDate).toBe('2030-03-01');
    expect(res.totalInterestRemaining).toBeGreaterThan(2300);
    expect(res.totalInterestRemaining).toBeLessThan(2450);
    expect(res.totalRemaining).toBeCloseTo(20000 + res.totalInterestRemaining, 1);
    expect(res.progressPct).toBeCloseTo(20, 2);
  });

  it('detects negative amortization on high-APR loans when payment does not cover monthly interest', () => {
    const res = calculateLoanAmortization(10000, 24, 150, new Date(2026, 5, 10));
    expect(res.negativeAmortization).toBe(true);
    expect(res.monthsRemaining).toBe(0);
    expect(res.payoffDate).toBe('');
    expect(res.progressPct).toBeUndefined();
  });

  it('caps extreme low-principal-reduction schedules safely without infinite looping', () => {
    const res = calculateLoanAmortization(1_000_000, 12, 10_000.01, new Date(2026, 0, 1));
    expect(res.negativeAmortization).toBe(false);
    expect(res.monthsRemaining).toBe(600);
    expect(res.totalRemaining).toBeGreaterThan(1_000_000);
  });

  it('handles already paid-off balance cleanly', () => {
    const res = calculateLoanAmortization(0, 5.9, 450, new Date(2026, 5, 10), 18000);
    expect(res.negativeAmortization).toBe(false);
    expect(res.monthsRemaining).toBe(0);
    expect(res.totalInterestRemaining).toBe(0);
    expect(res.totalRemaining).toBe(0);
    expect(res.progressPct).toBe(100);
  });

  it('summarizes non-overlapping wealth composition across assets and liabilities', () => {
    const linked: Account[] = [
      {
        id: 'chk',
        name: 'Chase Checking',
        institution: 'Chase',
        type: 'checking',
        currency: 'USD',
        color: '#10B981',
        currentBalance: 5000,
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
      },
      {
        id: 'cc',
        name: 'Sapphire',
        institution: 'Chase',
        type: 'credit_card',
        currency: 'USD',
        color: '#3B82F6',
        currentBalance: 1000,
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
      },
      {
        id: 'car',
        name: 'Auto Loan',
        institution: 'Honda Financial',
        type: 'loan',
        currency: 'USD',
        color: '#F59E0B',
        currentBalance: 14000,
        apr: 5.5,
        monthlyPayment: 420,
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
      },
    ];
    const manual: NetWorthAccount[] = [
      {
        id: 'home',
        name: 'Condo Equity',
        kind: 'asset',
        category: 'property',
        balance: 20000,
        currency: 'USD',
        updatedAt: '2026-01-01T00:00:00Z',
      },
    ];
    const holdings: InvestmentHolding[] = [
      {
        id: 'voo',
        symbol: 'VOO',
        name: 'Vanguard S&P 500',
        assetClass: 'etf',
        quantity: 20,
        avgCost: 450,
        currentPrice: 500,
        costBasis: 9000,
        marketValue: 10000,
        currency: 'USD',
        broker: 'Robinhood',
        updatedAt: '2026-01-01T00:00:00Z',
      },
    ];
    const prefs = { displayCurrency: 'USD' as const, usdToInrRate: 85.5 };
    const comp = summarizeWealthComposition(manual, holdings, prefs, linked);

    expect(comp.totalAssets).toBe(35000);
    expect(comp.totalLiabilities).toBe(15000);
    expect(comp.grossTotal).toBe(50000);
    expect(comp.segments.reduce((s, x) => s + x.share, 0)).toBeCloseTo(100, 4);
    expect(comp.assetSegments.map((s) => s.id)).toEqual(['cash_banking', 'investments', 'other_assets']);
    expect(comp.liabilitySegments.map((s) => s.id)).toEqual(['credit_cards', 'loans']);
  });

  it('aggregates gold, silver, and precious_metal manual assets into a dedicated Gold & Metals segment', () => {
    const manual: NetWorthAccount[] = [
      {
        id: 'gold-1',
        name: '24K Gold Coins',
        kind: 'asset',
        category: 'gold',
        balance: 80000,
        currency: 'INR',
        weightGrams: 10,
        purity: '24K',
        updatedAt: '2026-01-01T00:00:00Z',
      },
      {
        id: 'silver-1',
        name: 'Silver Bars',
        kind: 'asset',
        category: 'silver',
        balance: 20000,
        currency: 'INR',
        weightGrams: 200,
        purity: '999',
        updatedAt: '2026-01-01T00:00:00Z',
      },
      {
        id: 'bank-1',
        name: 'Savings Account',
        kind: 'asset',
        category: 'bank',
        balance: 100000,
        currency: 'INR',
        updatedAt: '2026-01-01T00:00:00Z',
      },
    ];
    const prefs = { displayCurrency: 'INR' as const, usdToInrRate: 85.5 };
    const nw = summarizeNetWorth(manual, [], prefs);
    const comp = summarizeWealthComposition(manual, [], prefs);

    expect(nw.assets).toBe(200000);
    expect(nw.netWorth).toBe(200000);
    expect(comp.totalAssets).toBe(200000);
    expect(comp.grossTotal).toBe(200000);
    expect(comp.assetSegments.map((s) => s.id)).toEqual(['cash_banking', 'precious_metals']);
    const metals = comp.assetSegments.find((s) => s.id === 'precious_metals')!;
    expect(metals.label).toBe('Gold & Metals');
    expect(metals.amount).toBe(100000);
    expect(metals.share).toBeCloseTo(50, 4);
  });

  it('auto-syncs live preciousMetalLots into Net Worth and Gold & Metals alongside manual entries and stocks', () => {
    const manual: NetWorthAccount[] = [
      {
        id: 'heirloom-1',
        name: 'Family Gold Chain',
        kind: 'asset',
        category: 'gold',
        balance: 50000,
        currency: 'INR',
        updatedAt: '2026-01-01T00:00:00Z',
      },
    ];
    const metalLots: PreciousMetalLot[] = [
      {
        id: 'lot-gold-1',
        date: '2026-03-02',
        metal: 'gold',
        name: '24K Gold Coin',
        weightGrams: 10,
        unit: 'g',
        purity: '24K',
        purityFactor: 1,
        costPaid: 70000,
        currency: 'INR',
        createdAt: '2026-03-02T00:00:00Z',
        updatedAt: '2026-03-02T00:00:00Z',
      },
    ];
    const marketPrices: Record<string, MarketPriceSeries> = {
      'GC=F': {
        symbol: 'GC=F',
        name: 'Gold Futures',
        type: 'FUTURE',
        currency: 'USD',
        price: 3110.34768, // $100 / g
        previousClose: 3110.34768,
        asOf: '2026-06-15',
        series: [['2026-06-15', 3110.34768]],
        splits: [],
      },
      'INR=X': {
        symbol: 'INR=X',
        name: 'USD/INR',
        type: 'CURRENCY',
        currency: 'INR',
        price: 90,
        previousClose: 90,
        asOf: '2026-06-15',
        series: [['2026-06-15', 90]],
        splits: [],
      },
    };
    const prefs = { displayCurrency: 'INR' as const, usdToInrRate: 85 };

    // 10g * 1.0 * $100/g * ₹90/$ = 90,000 live + 50,000 manual heirloom = 140,000
    const nw = summarizeNetWorth(manual, [], prefs, [], [], metalLots, marketPrices);
    const comp = summarizeWealthComposition(manual, [], prefs, [], [], metalLots, marketPrices);

    expect(nw.preciousMetalsValue).toBeCloseTo(90000, 2);
    expect(nw.assets).toBeCloseTo(140000, 2);
    expect(nw.netWorth).toBeCloseTo(140000, 2);
    expect(comp.totalAssets).toBeCloseTo(140000, 2);
    expect(comp.assetSegments).toHaveLength(1);
    expect(comp.assetSegments[0].id).toBe('precious_metals');
    expect(comp.assetSegments[0].amount).toBeCloseTo(140000, 2);
  });

  it('includes holdings and uninvested brokerage cash in Total Net Worth, Wealth Composition, and Robinhood Ecosystem without double-counting', () => {
    const linked: Account[] = [
      {
        id: 'bofa-chk',
        name: 'BofA Checking',
        institution: 'Bank of America',
        type: 'checking',
        currency: 'USD',
        color: '#E31837',
        currentBalance: 4000,
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
      },
      {
        id: 'rh-card',
        name: 'Robinhood Gold Card',
        institution: 'Robinhood',
        type: 'credit_card',
        currency: 'USD',
        color: '#D97706',
        currentBalance: 1000,
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
      },
      {
        id: 'rh-brok-legacy',
        name: 'Robinhood Brokerage',
        institution: 'Robinhood',
        type: 'brokerage',
        currency: 'USD',
        color: '#10B981',
        currentBalance: 99999, // Must NOT double-count when Robinhood holdings/activities exist
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
      },
    ];
    const holdings: InvestmentHolding[] = [
      {
        id: 'h1',
        symbol: 'VOO',
        name: 'Vanguard S&P 500',
        assetClass: 'etf',
        quantity: 20,
        avgCost: 450,
        currentPrice: 500,
        costBasis: 9000,
        marketValue: 10000,
        currency: 'USD',
        broker: 'Robinhood',
        updatedAt: '2026-06-01T00:00:00Z',
      },
    ];
    const activities: InvestmentActivity[] = [
      {
        id: 'a1',
        date: '2026-01-10',
        kind: 'deposit',
        ticker: '',
        name: 'ACH Deposit',
        quantity: 0,
        amount: 11500,
        currency: 'USD',
        broker: 'Robinhood',
        transCode: 'ACH',
        importedHash: 'inv-a1',
        createdAt: '2026-01-10T00:00:00Z',
      },
      {
        id: 'a2',
        date: '2026-01-11',
        kind: 'buy',
        ticker: 'VOO',
        name: 'Vanguard S&P 500',
        quantity: 20,
        price: 450,
        amount: -9000,
        currency: 'USD',
        broker: 'Robinhood',
        transCode: 'BUY',
        importedHash: 'inv-a2',
        createdAt: '2026-01-11T00:00:00Z',
      },
    ]; // Uninvested brokerage cash = 11500 - 9000 = $2,500

    const prefs = { displayCurrency: 'USD' as const, usdToInrRate: 85.5 };
    const nw = summarizeNetWorth([], holdings, prefs, linked, activities);
    expect(nw.holdingsValue).toBe(10000);
    expect(nw.brokerageCash).toBe(2500);
    expect(nw.investmentsValue).toBe(12500);
    expect(nw.assets).toBe(16500); // 4000 checking + 10000 holdings + 2500 brokerage cash
    expect(nw.liabilities).toBe(1000); // 1000 RH Gold Card
    expect(nw.netWorth).toBe(15500);

    const comp = summarizeWealthComposition([], holdings, prefs, linked, activities);
    expect(comp.totalAssets).toBe(16500);
    expect(comp.totalLiabilities).toBe(1000);
    expect(comp.assetSegments.find((s) => s.id === 'investments')?.amount).toBe(12500);

    const eco = buildInstitutionEcosystem(linked, [], DEFAULT_BUCKETS, prefs, holdings, activities);
    const rh = eco.find((e) => e.institution === 'Robinhood');
    expect(rh?.investmentsValue).toBe(12500);
    expect(rh?.cardLiabilities).toBe(1000);
    expect(rh?.netPosition).toBe(11500);
  });

  it('applies Option A reimbursement exclusions and payback credit neutrality across analytics', () => {
    const prefs = { displayCurrency: 'INR' as const, usdToInrRate: 85.5 };
    const bucketMap = new Map(DEFAULT_BUCKETS.map((b) => [b.id, b]));
    const range = {
      mode: '30d' as const,
      start: '2026-10-01',
      end: '2026-10-31',
      label: 'Oct 2026',
      days: 31,
    };

    const txs: Transaction[] = [
      {
        id: 'reimb-salary',
        date: '2026-10-01',
        merchant: 'Employer Payroll',
        amount: 10000,
        currency: 'INR',
        direction: 'credit',
        bucketId: 'income-salary',
        source: 'ICICI Checking',
        createdAt: '2026-10-01T09:00:00Z',
      },
      {
        id: 'reimb-full',
        date: '2026-10-05',
        merchant: 'Corner Cafe',
        amount: 600,
        currency: 'INR',
        direction: 'debit',
        bucketId: 'food-dining',
        source: 'GPay',
        reimbursement: { owedAmount: 600, counterparty: 'Alex', status: 'pending' },
        createdAt: '2026-10-05T12:00:00Z',
      },
      {
        id: 'reimb-partial',
        date: '2026-10-08',
        merchant: 'City Diner',
        amount: 1200,
        currency: 'INR',
        direction: 'debit',
        bucketId: 'food-dining',
        source: 'ICICI Checking',
        reimbursement: { owedAmount: 800, counterparty: 'Sam', status: 'settled', settledAmount: 800, settledAt: '2026-10-09' },
        createdAt: '2026-10-08T19:00:00Z',
      },
      {
        id: 'reimb-payback',
        date: '2026-10-09',
        merchant: 'UPI Sam Payback',
        amount: 800,
        currency: 'INR',
        direction: 'credit',
        bucketId: 'other', // even if not categorized as transfer, link must force neutrality
        source: 'ICICI Checking',
        settlesReimbursementTxId: 'reimb-partial',
        createdAt: '2026-10-09T10:00:00Z',
      },
      {
        id: 'reimb-writeoff',
        date: '2026-10-12',
        merchant: 'Cinema Hall',
        amount: 500,
        currency: 'INR',
        direction: 'debit',
        bucketId: 'entertainment',
        source: 'GPay',
        reimbursement: {
          owedAmount: 500,
          counterparty: 'Priya',
          status: 'written_off',
          settledAmount: 200,
        },
        createdAt: '2026-10-12T18:00:00Z',
      },
    ];

    expect(classifyCashflowRole(txs[3], bucketMap)).toBe('transfer');

    // Spent = 0 (Corner Cafe) + 400 (City Diner your share) + 300 (Cinema Hall unpaid write-off) = 700
    const summary = buildCashflowSummary(txs, DEFAULT_BUCKETS, prefs);
    expect(summary.earned).toBe(10000);
    expect(summary.spent).toBe(700);
    expect(summary.excludedTransfers).toBe(800);

    const breakdown = buildBucketBreakdown(txs, DEFAULT_BUCKETS, prefs);
    expect(breakdown.find((b) => b.bucket.id === 'food')?.total).toBe(400);
    expect(breakdown.find((b) => b.bucket.id === 'entertainment')?.total).toBe(300);

    const series = buildCashflowSeries(txs, DEFAULT_BUCKETS, range, prefs);
    const totalSeriesSpent = series.points.reduce((s, p) => s + p.spent, 0);
    const totalSeriesEarned = series.points.reduce((s, p) => s + p.earned, 0);
    expect(totalSeriesSpent).toBe(700);
    expect(totalSeriesEarned).toBe(10000);

    const structure = buildSpendStructure(txs, DEFAULT_BUCKETS, prefs);
    expect(structure.totalSpent).toBe(700);
    expect(structure.excludedTransfers).toBe(800);

    const merchants = buildTopMerchants(txs, DEFAULT_BUCKETS, prefs);
    expect(merchants.map((m) => [m.merchant, m.total])).toEqual([
      ['City Diner', 400],
      ['Cinema Hall', 300],
    ]);
  });
});
