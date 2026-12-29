import { describe, expect, it } from 'vitest';
import type { Account, MerchantRule, SubscriptionItem, Transaction } from '../types';
import { DEFAULT_BUCKETS } from './defaults';
import {
  applyMerchantRulesToTransactions,
  applyTransactionPatch,
  buildMonthCalendarGrid,
  buildSplitTransactions,
  countRuleMatches,
  escapeCsvField,
  exportTransactionsToCsv,
  extractSplitBaseHash,
  getBillsForMonth,
  summarizeRecurringBurn,
} from './ledger';

const bucketMap = new Map(DEFAULT_BUCKETS.map((b) => [b.id, b]));

function makeTx(overrides: Partial<Transaction> = {}): Transaction {
  return {
    id: 'tx-1',
    date: '2026-03-14',
    merchant: "BJ's Wholesale Club",
    amount: 112.69,
    currency: 'USD',
    direction: 'debit',
    bucketId: 'groceries',
    source: 'BofA Card PDF',
    accountId: 'acc-1',
    note: 'Weekend run',
    importedHash: '2026-03-14|debit|112.69|USD|bjswholesaleclub',
    createdAt: '2026-03-14T10:00:00.000Z',
    ...overrides,
  };
}

describe('Ledger Split Transactions & Dedup Hash Preservation', () => {
  it('atomically splits a transaction into N legs, preserves metadata, and suffixes importedHash', () => {
    const original = makeTx();
    let seq = 0;
    const splits = buildSplitTransactions(
      original,
      [
        { amount: 82.69, bucketId: 'groceries', note: 'Produce & staples' },
        { amount: 30.0, bucketId: 'shopping', note: 'Household goods' },
      ],
      () => `split-id-${++seq}`,
    );

    expect(splits).toHaveLength(2);
    expect(splits[0]).toMatchObject({
      id: 'split-id-1',
      date: '2026-03-14',
      merchant: "BJ's Wholesale Club",
      amount: 82.69,
      currency: 'USD',
      direction: 'debit',
      bucketId: 'groceries',
      source: 'BofA Card PDF',
      accountId: 'acc-1',
      note: 'Produce & staples',
      importedHash: '2026-03-14|debit|112.69|USD|bjswholesaleclub|split-1',
    });
    expect(splits[1]).toMatchObject({
      id: 'split-id-2',
      amount: 30,
      bucketId: 'shopping',
      note: 'Household goods',
      importedHash: '2026-03-14|debit|112.69|USD|bjswholesaleclub|split-2',
    });

    // Recovering base hash prevents future statement re-imports from duplicating the original row
    expect(extractSplitBaseHash(splits[0].importedHash!)).toBe(original.importedHash);
    expect(extractSplitBaseHash(splits[1].importedHash!)).toBe(original.importedHash);
    expect(extractSplitBaseHash(`${original.importedHash}|split-1|split-2`)).toBe(
      original.importedHash,
    );
  });

  it('rejects splits whose sum differs from original by more than 0.01 or with fewer than 2 legs', () => {
    const original = makeTx({ amount: 100 });
    expect(() =>
      buildSplitTransactions(original, [{ amount: 100, bucketId: 'groceries' }]),
    ).toThrow(/at least 2/i);

    expect(() =>
      buildSplitTransactions(original, [
        { amount: 60, bucketId: 'groceries' },
        { amount: 39.5, bucketId: 'shopping' },
      ]),
    ).toThrow(/must equal/i);

    // Within 0.01 tolerance passes cleanly
    const ok = buildSplitTransactions(original, [
      { amount: 33.33, bucketId: 'groceries' },
      { amount: 33.33, bucketId: 'food-dining' },
      { amount: 33.33, bucketId: 'shopping' },
    ]);
    expect(ok).toHaveLength(3);
  });

  it('applies transaction patches cleanly while preserving importedHash and deduplicating extra tags', () => {
    const original = makeTx({ extraBucketIds: ['shopping', 'travel'] });
    const patched = applyTransactionPatch(original, {
      merchant: "BJ's Wholesale",
      amount: 112.5,
      bucketId: 'shopping',
      note: '  Updated note  ',
      isSubscription: false,
    });

    expect(patched.merchant).toBe("BJ's Wholesale");
    expect(patched.amount).toBe(112.5);
    expect(patched.bucketId).toBe('shopping');
    expect(patched.extraBucketIds).toEqual(['travel']);
    expect(patched.note).toBe('Updated note');
    expect(patched.importedHash).toBe(original.importedHash);
  });
});

describe('Merchant Auto-Rules Engine', () => {
  it('applies custom rules across non-transfer transactions and skips internal transfers', () => {
    const txs: Transaction[] = [
      makeTx({ id: 't1', merchant: 'Whole Foods Market', bucketId: 'other' }),
      makeTx({ id: 't2', merchant: 'Whole Foods Transfer', bucketId: 'transfers' }),
      makeTx({ id: 't3', merchant: 'Claude.ai Pro', bucketId: 'other' }),
      makeTx({ id: 't4', merchant: 'Whole Foods Market', bucketId: 'groceries' }), // already categorized
    ];

    const rules: MerchantRule[] = [
      { pattern: 'whole foods', bucketId: 'groceries' },
      { pattern: 'claude.ai', bucketId: 'subscriptions', isSubscription: true },
    ];

    expect(countRuleMatches(rules[0], txs, bucketMap)).toBe(2);
    const updated = applyMerchantRulesToTransactions(txs, rules, bucketMap);

    expect(updated).toBe(2);
    expect(txs[0].bucketId).toBe('groceries');
    expect(txs[1].bucketId).toBe('transfers'); // untouched!
    expect(txs[2].bucketId).toBe('subscriptions');
    expect(txs[2].isSubscription).toBe(true);
    expect(txs[3].bucketId).toBe('groceries');
  });
});

describe('RFC 4180 CSV Ledger Export', () => {
  it('escapes commas, double quotes, and newlines per RFC 4180', () => {
    expect(escapeCsvField('Plain')).toBe('Plain');
    expect(escapeCsvField('Hello, World')).toBe('"Hello, World"');
    expect(escapeCsvField('Say "Hi"')).toBe('"Say ""Hi"""');
    expect(escapeCsvField('Line1\nLine2')).toBe('"Line1\nLine2"');
  });

  it('exports Category, Subcategory, Account, and escaped fields accurately', () => {
    const accounts: Account[] = [
      {
        id: 'acc-1',
        name: 'Chase Sapphire ···4421',
        institution: 'Chase',
        type: 'credit_card',
        currency: 'USD',
        color: '#3B82F6',
        createdAt: '2026-01-01',
        updatedAt: '2026-01-01',
      },
    ];
    const txs: Transaction[] = [
      makeTx({
        date: '2026-03-10',
        merchant: 'Blue Bottle, "SoMa"',
        bucketId: 'beverages-coffee',
        accountId: 'acc-1',
        source: 'Chase CSV',
        amount: 7.5,
        note: 'Oat latte\nwith tip',
      }),
      makeTx({
        id: 'tx-2',
        date: '2026-03-11',
        merchant: 'Trader Joes',
        bucketId: 'groceries',
        accountId: undefined,
        source: 'Manual',
        amount: 45,
        note: undefined,
      }),
    ];

    const csv = exportTransactionsToCsv(txs, DEFAULT_BUCKETS, accounts);
    const rows = csv.split('\r\n');

    expect(rows[0]).toBe(
      'Date,Merchant,Category,Subcategory,Account,Source,Direction,Currency,Amount,Note',
    );
    expect(rows[1]).toBe(
      '2026-03-10,"Blue Bottle, ""SoMa""",Beverages,Coffee,Chase Sapphire ···4421,Chase CSV,debit,USD,7.50,"Oat latte\nwith tip"',
    );
    expect(rows[2]).toBe(
      '2026-03-11,Trader Joes,Groceries,,,Manual,debit,USD,45.00,',
    );
  });
});

describe('Recurring Calendar & Segregated Burn Summary', () => {
  it('places monthly (clamped), quarterly, yearly, and weekly bills onto a Mon–Sun calendar grid', () => {
    const subs: SubscriptionItem[] = [
      {
        id: 's1',
        name: 'Rent',
        amount: 2400,
        currency: 'USD',
        cadence: 'monthly',
        nextBillDate: '2026-01-31',
        bucketId: 'housing',
        active: true,
      },
      {
        id: 's2',
        name: 'OpenAI Plus',
        amount: 20,
        currency: 'USD',
        cadence: 'monthly',
        nextBillDate: '2026-02-15',
        bucketId: 'subscriptions',
        active: true,
      },
      {
        id: 's3',
        name: 'Auto Insurance',
        amount: 300,
        currency: 'USD',
        cadence: 'quarterly',
        nextBillDate: '2025-11-10', // +3 months = Feb 2026
        bucketId: 'loans',
        active: true,
      },
      {
        id: 's4',
        name: 'Paused Sub',
        amount: 15,
        currency: 'USD',
        cadence: 'monthly',
        nextBillDate: '2026-02-15',
        bucketId: 'subscriptions',
        active: false,
      },
    ];

    // February 2026 (28 days, starts on Sunday Feb 1)
    const febBills = getBillsForMonth(subs, 2026, 1);
    expect(febBills.get('2026-02-28')?.map((s) => s.name)).toEqual(['Rent']); // clamped from 31st
    expect(febBills.get('2026-02-15')?.map((s) => s.name)).toEqual(['OpenAI Plus']);
    expect(febBills.get('2026-02-10')?.map((s) => s.name)).toEqual(['Auto Insurance']);

    const grid = buildMonthCalendarGrid(2026, 1, febBills, '2026-02-15');
    expect(grid.length % 7).toBe(0);
    // Feb 1 2026 is a Sunday -> 6 leading padding days (Mon Jan 26 .. Sat Jan 31)
    expect(grid[0].inMonth).toBe(false);
    expect(grid[6].iso).toBe('2026-02-01');
    expect(grid[6].inMonth).toBe(true);
    const feb15Cell = grid.find((c) => c.iso === '2026-02-15');
    expect(feb15Cell?.isToday).toBe(true);
    expect(feb15Cell?.bills).toHaveLength(1);

    const summary = summarizeRecurringBurn(subs, bucketMap, 'USD', 85.5);
    expect(summary.subscriptionsCount).toBe(1);
    expect(summary.fixedBillsCount).toBe(2);
    expect(summary.subscriptionsMonthly).toBeCloseTo(20, 2);
    expect(summary.fixedBillsMonthly).toBeCloseTo(2400 + 100, 2); // Rent + Quarterly 300/3
    expect(summary.totalMonthlyFixed).toBeCloseTo(2520, 2);
  });

  it('reopens a settled reimbursement to pending and clears settledAt when owedAmount is raised', () => {
    const settledDebit = makeTx({
      id: 'd-reimb',
      amount: 1000,
      currency: 'INR',
      direction: 'debit',
      reimbursement: {
        owedAmount: 500,
        settledAmount: 500,
        counterparty: 'Alex',
        status: 'settled',
        settledAt: '2026-03-16',
        settledByTxIds: ['c-1'],
      },
    });

    const patched = applyTransactionPatch(settledDebit, {
      reimbursement: {
        ...settledDebit.reimbursement!,
        owedAmount: 800,
      },
    });

    expect(patched.reimbursement?.owedAmount).toBe(800);
    expect(patched.reimbursement?.settledAmount).toBe(500);
    expect(patched.reimbursement?.status).toBe('pending');
    expect(patched.reimbursement?.settledAt).toBeUndefined();
    expect(patched.reimbursement?.settledByTxIds).toEqual(['c-1']);
  });
});
