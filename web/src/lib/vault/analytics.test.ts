import { describe, expect, it } from 'vitest';
import type { Transaction } from '../types';
import { buildBucketBreakdown, matchTransactionBucket } from './analytics';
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
});
