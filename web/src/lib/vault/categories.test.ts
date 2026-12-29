import { describe, expect, it } from 'vitest';
import { resolveCapturedCategory } from '../capture/captureInbox';
import type { VaultData } from '../types';
import {
  canSimplifyCategories,
  createSimplifiedBuckets,
  findMatchingSuggestedSubcategories,
  getAvailableSubcategorySuggestions,
  isFlowBucketKind,
  resolveBucketIdForVault,
  simplifyVaultCategories,
} from './categories';
import { DEFAULT_BUCKETS } from './defaults';
import { normalizeVaultData } from './normalize';

describe('Simplified 10-Category Architecture & On-Demand Subcategories', () => {
  it('creates exactly 10 spending categories + 3 flow categories with zero pre-created subcategories', () => {
    const simplified = createSimplifiedBuckets();
    const spending = simplified.filter((b) => !isFlowBucketKind(b.kind));
    const flows = simplified.filter((b) => isFlowBucketKind(b.kind));
    const subs = simplified.filter((b) => Boolean(b.parentId));

    expect(spending).toHaveLength(10);
    expect(flows.map((b) => b.id)).toEqual(['income', 'investments', 'transfers']);
    expect(subs).toHaveLength(0);
    expect(spending.map((b) => b.name)).toEqual([
      'Food & Drinks',
      'Groceries',
      'Bills & Home',
      'Transport',
      'Shopping',
      'Health',
      'Entertainment',
      'Subscriptions',
      'Travel',
      'Other',
    ]);
  });

  it('preserves exact IDs on full US vaults and falls back cleanly on simplified vaults', () => {
    // Full US vault (DEFAULT_BUCKETS) keeps exact subcategory IDs
    expect(resolveBucketIdForVault('beverages-coffee', DEFAULT_BUCKETS)).toBe('beverages-coffee');
    expect(resolveBucketIdForVault('loans-auto', DEFAULT_BUCKETS)).toBe('loans-auto');
    expect(resolveBucketIdForVault('income-salary', DEFAULT_BUCKETS)).toBe('income-salary');
    expect(resolveBucketIdForVault('utilities', DEFAULT_BUCKETS)).toBe('utilities');

    // Simplified 10-category vault maps cleanly to main parents
    const simple = createSimplifiedBuckets();
    expect(resolveBucketIdForVault('beverages-coffee', simple)).toBe('food');
    expect(resolveBucketIdForVault('beverages-drinks', simple)).toBe('food');
    expect(resolveBucketIdForVault('food-delivery', simple)).toBe('food');
    expect(resolveBucketIdForVault('food-dining', simple)).toBe('food');
    expect(resolveBucketIdForVault('utilities', simple)).toBe('housing');
    expect(resolveBucketIdForVault('loans', simple)).toBe('housing');
    expect(resolveBucketIdForVault('loans-auto', simple)).toBe('housing');
    expect(resolveBucketIdForVault('loans-mortgage', simple)).toBe('housing');
    expect(resolveBucketIdForVault('loans-other', simple)).toBe('housing');
    expect(resolveBucketIdForVault('income-salary', simple)).toBe('income');
    expect(resolveBucketIdForVault('income-other', simple)).toBe('income');
    expect(resolveBucketIdForVault('food-custom-late-night', simple)).toBe('food');
    expect(resolveBucketIdForVault('nonexistent-xyz', simple)).toBe('other');
  });

  it('surfaces on-demand subcategory suggestions and excludes ones already created', () => {
    const simple = createSimplifiedBuckets();
    const initialFoodSuggestions = getAvailableSubcategorySuggestions('food', simple);
    expect(initialFoodSuggestions.map((s) => s.name)).toContain('Coffee & Tea');

    const matches = findMatchingSuggestedSubcategories('coffee', simple);
    expect(matches).toHaveLength(1);
    expect(matches[0].parent.id).toBe('food');
    expect(matches[0].suggestion.preferredId).toBe('beverages-coffee');

    const withCoffee = [
      ...simple,
      {
        id: 'beverages-coffee',
        name: 'Coffee & Tea',
        color: '#38BDF8',
        icon: 'coffee',
        kind: 'expense' as const,
        parentId: 'food',
      },
    ];
    expect(getAvailableSubcategorySuggestions('food', withCoffee).map((s) => s.name)).not.toContain('Coffee & Tea');
    expect(findMatchingSuggestedSubcategories('coffee', withCoffee)).toHaveLength(0);
  });

  it('simplifies legacy vaults losslessly while keeping non-empty subcategories and custom user categories', () => {
    const legacyBuckets = structuredClone(DEFAULT_BUCKETS).map((b) =>
      b.id === 'food' ? { ...b, monthlyBudget: 15000, budgetCurrency: 'INR' as const } : b,
    );
    legacyBuckets.push(
      { id: 'pets', name: 'Pets', color: '#EC4899', icon: 'tag', kind: 'expense' },
      { id: 'beverages-matcha', name: 'Matcha', color: '#22C55E', icon: 'coffee', kind: 'expense', parentId: 'beverages' },
    );

    const vaultSlice: Pick<VaultData, 'buckets' | 'transactions' | 'subscriptions' | 'merchantRules'> = {
      buckets: legacyBuckets,
      transactions: [
        {
          id: 'tx-bev',
          date: '2026-11-01',
          merchant: 'Corner Tea Stall',
          amount: 120,
          currency: 'INR',
          direction: 'debit',
          bucketId: 'beverages',
          extraBucketIds: ['food', 'beverages'],
          source: 'Manual',
          createdAt: '2026-11-01T00:00:00Z',
        },
        {
          id: 'tx-util',
          date: '2026-11-02',
          merchant: 'City Broadband',
          amount: 999,
          currency: 'INR',
          direction: 'debit',
          bucketId: 'utilities',
          source: 'Manual',
          createdAt: '2026-11-02T00:00:00Z',
        },
        {
          id: 'tx-loan-auto',
          date: '2026-11-03',
          merchant: 'Auto Finance EMI',
          amount: 8500,
          currency: 'INR',
          direction: 'debit',
          bucketId: 'loans-auto',
          source: 'Manual',
          createdAt: '2026-11-03T00:00:00Z',
        },
        {
          id: 'tx-pet',
          date: '2026-11-04',
          merchant: 'Pet Clinic',
          amount: 700,
          currency: 'INR',
          direction: 'debit',
          bucketId: 'pets',
          source: 'Manual',
          createdAt: '2026-11-04T00:00:00Z',
        },
      ],
      subscriptions: [
        {
          id: 'sub-util',
          name: 'Fiber Plan',
          amount: 999,
          currency: 'INR',
          cadence: 'monthly',
          nextBillDate: '2026-12-02',
          bucketId: 'utilities',
          active: true,
        },
      ],
      merchantRules: [
        { pattern: 'local roasters', bucketId: 'beverages-coffee' },
      ],
    };

    expect(canSimplifyCategories(vaultSlice.buckets, vaultSlice.transactions)).toBe(true);

    const res = simplifyVaultCategories(vaultSlice);
    expect(canSimplifyCategories(res.buckets, res.transactions)).toBe(false);
    expect(res.removedBucketsCount).toBeGreaterThan(0);

    // Default roots renamed cleanly and existing monthlyBudget preserved
    const food = res.buckets.find((b) => b.id === 'food')!;
    expect(food.name).toBe('Food & Drinks');
    expect(food.monthlyBudget).toBe(15000);
    expect(res.buckets.find((b) => b.id === 'housing')?.name).toBe('Bills & Home');

    // Legacy roots removed
    expect(res.buckets.some((b) => b.id === 'beverages')).toBe(false);
    expect(res.buckets.some((b) => b.id === 'utilities')).toBe(false);
    expect(res.buckets.some((b) => b.id === 'loans')).toBe(false);

    // Empty starter subcategories removed
    expect(res.buckets.some((b) => b.id === 'food-dining')).toBe(false);
    expect(res.buckets.some((b) => b.id === 'beverages-coffee')).toBe(false);
    expect(res.buckets.some((b) => b.id === 'beverages-drinks')).toBe(false);
    expect(res.buckets.some((b) => b.id === 'income-salary')).toBe(false);

    // Non-empty starter subcategory and custom user categories preserved & cleanly re-parented
    expect(res.buckets.find((b) => b.id === 'loans-auto')?.parentId).toBe('housing');
    expect(res.buckets.find((b) => b.id === 'beverages-matcha')?.parentId).toBe('food');
    expect(res.buckets.some((b) => b.id === 'pets')).toBe(true);

    // Transactions remapped & duplicate/self cross-tags removed
    const txBev = res.transactions.find((t) => t.id === 'tx-bev')!;
    expect(txBev.bucketId).toBe('food');
    expect(txBev.extraBucketIds).toBeUndefined();
    expect(res.transactions.find((t) => t.id === 'tx-util')?.bucketId).toBe('housing');
    expect(res.transactions.find((t) => t.id === 'tx-loan-auto')?.bucketId).toBe('loans-auto');
    expect(res.transactions.find((t) => t.id === 'tx-pet')?.bucketId).toBe('pets');

    // Subscriptions & rules remapped cleanly
    expect(res.subscriptions[0].bucketId).toBe('housing');
    expect(res.merchantRules[0].bucketId).toBe('food');
  });

  it('does not resurrect deleted optional categories or starter subcategories in normalizeVaultData', () => {
    const simplifiedVault = normalizeVaultData({
      buckets: createSimplifiedBuckets(),
      transactions: [
        {
          id: 'tx-pay',
          date: '2026-11-01',
          merchant: 'Acme Corp Payroll',
          amount: 2000,
          currency: 'USD',
          direction: 'debit', // purposely wrong to trigger auto-heal
          bucketId: 'other',
          source: 'BofA Checking PDF',
          createdAt: '2026-11-01T00:00:00Z',
        },
        {
          id: 'tx-auto',
          date: '2026-11-05',
          merchant: 'Honda PMT Auto',
          amount: 350,
          currency: 'USD',
          direction: 'debit',
          bucketId: 'other',
          source: 'BofA Checking PDF',
          createdAt: '2026-11-05T00:00:00Z',
        },
      ],
    });

    expect(simplifiedVault.buckets.some((b) => b.id === 'loans')).toBe(false);
    expect(simplifiedVault.buckets.some((b) => b.id === 'beverages')).toBe(false);
    expect(simplifiedVault.buckets.some((b) => b.id === 'utilities')).toBe(false);
    expect(simplifiedVault.buckets.some((b) => b.id === 'loans-auto')).toBe(false);
    expect(simplifiedVault.buckets.some((b) => b.id === 'income-salary')).toBe(false);
    expect(simplifiedVault.buckets.some((b) => b.id === 'income-other')).toBe(false);

    // Auto-healed payroll & auto-loan resolve to existing simplified roots cleanly
    const healedPay = simplifiedVault.transactions.find((t) => t.id === 'tx-pay')!;
    expect(healedPay.direction).toBe('credit');
    expect(healedPay.bucketId).toBe('income');
    expect(simplifiedVault.transactions.find((t) => t.id === 'tx-auto')?.bucketId).toBe('housing');
  });

  it('routes Quick Capture captions and merchant fallbacks cleanly on a simplified 10-category vault', () => {
    const simple = createSimplifiedBuckets();
    expect(resolveCapturedCategory('chai', 'Street Stall', '', 'debit', simple, []).bucketId).toBe('food');
    expect(resolveCapturedCategory('snacks', 'Bakery', '', 'debit', simple, []).bucketId).toBe('food');
    expect(resolveCapturedCategory('wifi', 'Fiber Co', '', 'debit', simple, []).bucketId).toBe('housing');
    expect(resolveCapturedCategory('emi', 'Bank Loan', '', 'debit', simple, []).bucketId).toBe('housing');
    expect(resolveCapturedCategory(undefined, 'Blue Tokai Coffee', '', 'debit', simple, []).bucketId).toBe('food');
    expect(resolveCapturedCategory(undefined, 'Swiggy Order', '', 'debit', simple, []).bucketId).toBe('food');
  });
});
