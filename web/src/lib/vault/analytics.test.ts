import { describe, expect, it } from 'vitest';
import type { Transaction } from '../types';
import {
  buildBucketBreakdown,
  buildCashflowSeries,
  buildCashflowSummary,
  buildSpendStructure,
  matchTransactionBucket,
  resolveDateRange,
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
});
