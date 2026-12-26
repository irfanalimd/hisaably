import { describe, expect, it } from 'vitest';
import { createEmptyVault } from './defaults';
import { answerVaultQueryLocal } from './queryEngine';

describe('Local-First Ask Hisably Query Engine', () => {
  const vault = createEmptyVault();
  vault.transactions = [
    {
      id: '1',
      date: '2026-10-12',
      merchant: 'Blue Tokai Coffee',
      amount: 340,
      currency: 'INR',
      direction: 'debit',
      bucketId: 'beverages-coffee',
      extraBucketIds: ['entertainment'],
      source: 'GPay',
      createdAt: '2026-10-12T10:00:00Z',
    },
    {
      id: '2',
      date: '2026-10-14',
      merchant: 'Swiggy',
      amount: 560,
      currency: 'INR',
      direction: 'debit',
      bucketId: 'food-delivery',
      source: 'PhonePe',
      createdAt: '2026-10-14T12:00:00Z',
    },
  ];
  vault.subscriptions = [
    {
      id: 'sub-1',
      name: 'ChatGPT Plus',
      amount: 20,
      currency: 'USD',
      cadence: 'monthly',
      nextBillDate: '2026-10-28',
      bucketId: 'subscriptions',
      active: true,
    },
  ];

  const oct20 = new Date(2026, 9, 20);

  it('answers subcategory and cross-tagged category queries cleanly', () => {
    const coffee = answerVaultQueryLocal('How much on coffee this month?', vault, '30d', oct20);
    expect(coffee.metric).toContain('340');
    expect(coffee.rows).toHaveLength(1);

    const ent = answerVaultQueryLocal('entertainment spend this month', vault, '30d', oct20);
    expect(ent.metric).toContain('340');
    expect(ent.detail).toContain('cross-tagged');
  });

  it('answers overall breakdown without double-counting and lists subscriptions', () => {
    const overall = answerVaultQueryLocal('Where did my money go this month?', vault, '30d', oct20);
    expect(overall.metric).toContain('900');
    expect(overall.rows).toHaveLength(2);

    const subs = answerVaultQueryLocal('Which subscriptions am I paying for?', vault, '30d', oct20);
    expect(subs.rows[0].label).toBe('ChatGPT Plus');
  });
});
