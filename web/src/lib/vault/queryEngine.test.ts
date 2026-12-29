import { describe, expect, it } from 'vitest';
import { createSimplifiedBuckets } from './categories';
import { createEmptyVault } from './defaults';
import { answerVaultQueryLocal } from './queryEngine';

describe('Local-First Ask Hisaably Query Engine', () => {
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

    const combo = answerVaultQueryLocal('Food & Coffee YTD', vault, '30d', oct20);
    expect(combo.headline).toContain('Food & Coffee');
    expect(combo.metric).toContain('900');
    expect(combo.rows).toHaveLength(2);
  });

  it('answers institution, card, and account queries (Robinhood, Chase, BofA) without double-counting transfers', () => {
    const ecoVault = createEmptyVault();
    ecoVault.preferences.displayCurrency = 'USD';
    ecoVault.accounts = [
      {
        id: 'bofa-chk',
        name: 'BofA Checking',
        institution: 'Bank of America',
        type: 'checking',
        currency: 'USD',
        color: '#10B981',
        currentBalance: 2500,
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-10-01T00:00:00Z',
      },
      {
        id: 'chase-sapphire',
        name: 'Chase Sapphire Preferred ···0049',
        institution: 'Chase',
        type: 'credit_card',
        last4: '0049',
        currency: 'USD',
        color: '#3B82F6',
        currentBalance: 450,
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-10-01T00:00:00Z',
      },
      {
        id: 'rh-gold',
        name: 'Robinhood Gold Card',
        institution: 'Robinhood',
        type: 'credit_card',
        currency: 'USD',
        color: '#D97706',
        currentBalance: 600,
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-10-01T00:00:00Z',
      },
    ];
    ecoVault.transactions = [
      {
        id: 'rh-1',
        date: '2026-04-10',
        merchant: "BJ's Wholesale Club",
        amount: 120,
        currency: 'USD',
        direction: 'debit',
        bucketId: 'groceries',
        source: 'Robinhood Gold Card CSV',
        accountId: 'rh-gold',
        createdAt: '2026-04-10T00:00:00Z',
      },
      {
        id: 'rh-2',
        date: '2026-10-12',
        merchant: 'Apple',
        amount: 280,
        currency: 'USD',
        direction: 'debit',
        bucketId: 'shopping',
        source: 'Robinhood Gold Card CSV',
        accountId: 'rh-gold',
        createdAt: '2026-10-12T00:00:00Z',
      },
      {
        id: 'rh-pay',
        date: '2026-10-15',
        merchant: 'Robinhood Gold Card Payment',
        amount: 400,
        currency: 'USD',
        direction: 'credit',
        bucketId: 'transfers',
        source: 'Robinhood Gold Card CSV',
        accountId: 'rh-gold',
        createdAt: '2026-10-15T00:00:00Z',
      },
      {
        id: 'chase-1',
        date: '2026-10-10',
        merchant: 'Chase Travel',
        amount: 310,
        currency: 'USD',
        direction: 'debit',
        bucketId: 'travel',
        source: 'Chase Sapphire Preferred PDF',
        accountId: 'chase-sapphire',
        createdAt: '2026-10-10T00:00:00Z',
      },
      {
        id: 'chase-2',
        date: '2026-10-11',
        merchant: 'Annual Hotel Credit',
        amount: 50,
        currency: 'USD',
        direction: 'credit',
        bucketId: 'travel',
        source: 'Chase Sapphire Preferred PDF',
        accountId: 'chase-sapphire',
        createdAt: '2026-10-11T00:00:00Z',
      },
      {
        id: 'bofa-1',
        date: '2026-10-05',
        merchant: 'City Apartments Rent',
        amount: 1500,
        currency: 'USD',
        direction: 'debit',
        bucketId: 'housing',
        source: 'BofA Checking PDF',
        accountId: 'bofa-chk',
        createdAt: '2026-10-05T00:00:00Z',
      },
      {
        id: 'bofa-xfer',
        date: '2026-10-06',
        merchant: 'Chase Credit Crd Epay',
        amount: 310,
        currency: 'USD',
        direction: 'debit',
        bucketId: 'transfers',
        source: 'BofA Checking PDF',
        accountId: 'bofa-chk',
        createdAt: '2026-10-06T00:00:00Z',
      },
    ];

    // Robinhood YTD spend (both April + Oct charges = $400, excludes $400 payment transfer)
    const rhYtd = answerVaultQueryLocal(
      'how much did I spend on Robinhood this year?',
      ecoVault,
      '30d',
      oct20,
    );
    expect(rhYtd.headline).toContain('Robinhood');
    expect(rhYtd.headline).toContain('YTD');
    expect(rhYtd.metric).toBe('$400.00');
    expect(rhYtd.rows).toHaveLength(2);

    // Chase spending (offsets $50 hotel credit -> $260)
    const chase = answerVaultQueryLocal('Chase spending', ecoVault, '30d', oct20);
    expect(chase.headline).toContain('Chase');
    expect(chase.metric).toBe('$260.00');

    // BofA alias matches Bank of America Checking ($1500 rent, excludes $310 Chase payoff transfer)
    const bofa = answerVaultQueryLocal('BofA', ecoVault, '30d', oct20);
    expect(bofa.headline).toContain('Bank of America');
    expect(bofa.metric).toBe('$1,500.00');
    expect(bofa.detail).toContain('excluded $310.00 transfers');

    // Scoped institution + category combo
    const rhGroceries = answerVaultQueryLocal('Robinhood groceries YTD', ecoVault, '30d', oct20);
    expect(rhGroceries.headline).toContain('Robinhood');
    expect(rhGroceries.headline).toContain('Groceries');
    expect(rhGroceries.metric).toBe('$120.00');

    // Net worth includes linked account balances ($2500 assets - $1050 card liabilities = $1450)
    const nw = answerVaultQueryLocal('Net worth snapshot', ecoVault, '30d', oct20);
    expect(nw.metric).toBe('$1,450.00');
    expect(nw.rows.some((r) => r.label === 'BofA Checking')).toBe(true);
  });

  it('answers Owed to Me queries and excludes owed share from category/top spend queries', () => {
    const base = createEmptyVault();
    base.preferences.displayCurrency = 'INR';
    base.transactions = [
      {
        id: 'r1',
        date: '2026-10-12',
        merchant: 'City Diner',
        amount: 1200,
        currency: 'INR',
        direction: 'debit',
        bucketId: 'food-dining',
        source: 'ICICI Checking',
        reimbursement: { owedAmount: 800, counterparty: 'Alex', status: 'pending' },
        createdAt: '2026-10-12T12:00:00Z',
      },
      {
        id: 'r2',
        date: '2026-10-15',
        merchant: 'Corner Cafe',
        amount: 500,
        currency: 'INR',
        direction: 'debit',
        bucketId: 'food-dining',
        source: 'GPay',
        reimbursement: { owedAmount: 500, counterparty: 'Sam', status: 'pending' },
        createdAt: '2026-10-15T12:00:00Z',
      },
      {
        id: 'r3',
        date: '2026-10-16',
        merchant: 'Alex Payback',
        amount: 300,
        currency: 'INR',
        direction: 'credit',
        bucketId: 'transfers',
        source: 'UPI',
        settlesReimbursementTxId: 'r1',
        createdAt: '2026-10-16T12:00:00Z',
      },
    ];
    // Simulate partial payback already recorded on r1 -> Alex owes 500, Sam owes 500
    base.transactions[0].reimbursement = {
      owedAmount: 800,
      counterparty: 'Alex',
      status: 'pending',
      settledAmount: 300,
      settledByTxIds: ['r3'],
    };

    const oct20 = new Date(2026, 9, 20);
    const who = answerVaultQueryLocal('Who owes me money?', base, '30d', oct20);
    expect(who.headline).toBe('Owed to Me');
    expect(who.metric).toContain('1,000');
    expect(who.rows).toHaveLength(2);

    const alex = answerVaultQueryLocal('How much does Alex owe me?', base, '30d', oct20);
    expect(alex.headline).toBe('Alex owes you');
    expect(alex.metric).toContain('500');
    expect(alex.rows[0].label).toBe('City Diner');

    // Category spend should count only your ₹400 share of City Diner (Corner Cafe fully excluded)
    const dining = answerVaultQueryLocal('Dining Out spend this month', base, '30d', oct20);
    expect(dining.metric).toContain('400');
    expect(dining.rows).toHaveLength(1);

    const top = answerVaultQueryLocal('Top expenses this month', base, '30d', oct20);
    expect(top.metric).toContain('400');
    expect(top.rows).toHaveLength(1);

    // Settled empty state
    const settledVault = createEmptyVault();
    settledVault.preferences.displayCurrency = 'USD';
    const empty = answerVaultQueryLocal('Who owes me money?', settledVault, '30d', oct20);
    expect(empty.metric).toBe('$0.00');
    expect(empty.detail).toContain('All settled up');
  });

  it('matches compound simplified category names, synonyms, and nested coffee without double-counting', () => {
    const simpleVault = createEmptyVault();
    simpleVault.preferences.displayCurrency = 'INR';
    simpleVault.buckets = [
      ...createSimplifiedBuckets(),
      {
        id: 'beverages-coffee',
        name: 'Coffee & Tea',
        color: '#38BDF8',
        icon: 'coffee',
        kind: 'expense',
        parentId: 'food',
      },
    ];
    simpleVault.transactions = [
      {
        id: 's1',
        date: '2026-10-10',
        merchant: 'Corner Cafe',
        amount: 250,
        currency: 'INR',
        direction: 'debit',
        bucketId: 'beverages-coffee',
        source: 'UPI',
        createdAt: '2026-10-10T10:00:00Z',
      },
      {
        id: 's2',
        date: '2026-10-11',
        merchant: 'Spice Kitchen',
        amount: 600,
        currency: 'INR',
        direction: 'debit',
        bucketId: 'food',
        source: 'UPI',
        createdAt: '2026-10-11T10:00:00Z',
      },
      {
        id: 's3',
        date: '2026-10-05',
        merchant: 'Apartment Rent',
        amount: 15000,
        currency: 'INR',
        direction: 'debit',
        bucketId: 'housing',
        source: 'ICICI Checking',
        createdAt: '2026-10-05T10:00:00Z',
      },
    ];

    const oct20 = new Date(2026, 9, 20);

    const food = answerVaultQueryLocal('How much did I spend on food?', simpleVault, '30d', oct20);
    expect(food.headline).toContain('Food & Drinks');
    expect(food.metric).toContain('850');

    const home = answerVaultQueryLocal('home spending', simpleVault, '30d', oct20);
    expect(home.headline).toContain('Bills & Home');
    expect(home.metric).toContain('15,000');

    const rent = answerVaultQueryLocal('rent this month', simpleVault, '30d', oct20);
    expect(rent.headline).toContain('Bills & Home');
    expect(rent.metric).toContain('15,000');

    const combo = answerVaultQueryLocal('Food & Coffee this month', simpleVault, '30d', oct20);
    expect(combo.metric).toContain('850');
    expect(combo.detail).toContain('600');
    expect(combo.detail).toContain('250');
    expect(combo.detail).toContain('2 expenses');
  });
});
