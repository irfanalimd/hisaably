import { describe, expect, it } from 'vitest';
import type { Transaction, UserPreferences } from '../types';
import { DEFAULT_BUCKETS } from './defaults';
import {
  buildMonthlyCashflowTable,
  findPotentialDuplicates,
  formatMonthLabel,
  getAvailableMonths,
} from './audit';

const usdPrefs: Pick<UserPreferences, 'displayCurrency' | 'usdToInrRate'> = {
  displayCurrency: 'USD',
  usdToInrRate: 85.5,
};

function makeTx(overrides: Partial<Transaction> = {}): Transaction {
  return {
    id: 'tx-1',
    date: '2026-03-14',
    merchant: 'Trader Joes',
    amount: 64.5,
    currency: 'USD',
    direction: 'debit',
    bucketId: 'groceries',
    source: 'Chase Sapphire CSV',
    createdAt: '2026-03-14T10:00:00.000Z',
    ...overrides,
  };
}

describe('Monthly Cashflow Table Engine', () => {
  it('groups newest-first by YYYY-MM, excludes transfers, offsets refunds, tracks investments, and computes savings rate', () => {
    const txs: Transaction[] = [
      // March 2026: $5000 salary, $1200 rent, $200 shopping, $50 card refund -> spent $1350, $600 investment, $1000 transfer (ignored)
      makeTx({
        id: 'm1',
        date: '2026-03-01',
        merchant: 'Acme Corp Payroll',
        amount: 5000,
        direction: 'credit',
        bucketId: 'income-salary',
        source: 'BofA Checking PDF',
      }),
      makeTx({
        id: 'm2',
        date: '2026-03-02',
        merchant: 'Bilt Rent',
        amount: 1200,
        direction: 'debit',
        bucketId: 'housing',
      }),
      makeTx({
        id: 'm3',
        date: '2026-03-05',
        merchant: 'Amazon',
        amount: 200,
        direction: 'debit',
        bucketId: 'shopping',
        source: 'Chase Card PDF',
      }),
      makeTx({
        id: 'm4',
        date: '2026-03-08',
        merchant: 'Amazon Return',
        amount: 50,
        direction: 'credit',
        bucketId: 'shopping',
        source: 'Chase Card PDF',
      }),
      makeTx({
        id: 'm5',
        date: '2026-03-10',
        merchant: 'Robinhood Brokerage',
        amount: 600,
        direction: 'debit',
        bucketId: 'investments',
        source: 'BofA Checking PDF',
      }),
      makeTx({
        id: 'm6',
        date: '2026-03-12',
        merchant: 'Payment to Chase Card',
        amount: 1000,
        direction: 'debit',
        bucketId: 'transfers',
        source: 'BofA Checking PDF',
      }),

      // February 2026: $4000 salary, $2000 spend, $400 invested
      makeTx({
        id: 'f1',
        date: '2026-02-01',
        merchant: 'Acme Corp Payroll',
        amount: 4000,
        direction: 'credit',
        bucketId: 'income-salary',
        source: 'BofA Checking PDF',
      }),
      makeTx({
        id: 'f2',
        date: '2026-02-14',
        merchant: 'Whole Foods',
        amount: 2000,
        direction: 'debit',
        bucketId: 'groceries',
      }),
      makeTx({
        id: 'f3',
        date: '2026-02-20',
        merchant: 'Fidelity Brokerage',
        amount: 400,
        direction: 'debit',
        bucketId: 'investments',
      }),

      // January 2026: transfer-only month -> must NOT appear as an empty row
      makeTx({
        id: 'j1',
        date: '2026-01-15',
        merchant: 'Online Transfer to Sav',
        amount: 500,
        direction: 'debit',
        bucketId: 'transfers',
      }),
    ];

    const table = buildMonthlyCashflowTable(txs, DEFAULT_BUCKETS, usdPrefs, 12);

    expect(table.rows).toHaveLength(2);
    expect(table.rows[0].monthKey).toBe('2026-03');
    expect(table.rows[0].label).toBe('Mar 2026');
    expect(table.rows[0].earned).toBeCloseTo(5000, 2);
    expect(table.rows[0].spent).toBeCloseTo(1350, 2);
    expect(table.rows[0].invested).toBeCloseTo(600, 2);
    expect(table.rows[0].net).toBeCloseTo(3650, 2);
    expect(table.rows[0].savingsRate).toBeCloseTo(73, 2);
    expect(table.rows[0].txCount).toBe(5); // excludes the transfer

    expect(table.rows[1].monthKey).toBe('2026-02');
    expect(table.rows[1].earned).toBeCloseTo(4000, 2);
    expect(table.rows[1].spent).toBeCloseTo(2000, 2);
    expect(table.rows[1].invested).toBeCloseTo(400, 2);
    expect(table.rows[1].net).toBeCloseTo(2000, 2);
    expect(table.rows[1].savingsRate).toBeCloseTo(50, 2);

    // Totals & Averages
    expect(table.totals.earned).toBeCloseTo(9000, 2);
    expect(table.totals.spent).toBeCloseTo(3350, 2);
    expect(table.totals.invested).toBeCloseTo(1000, 2);
    expect(table.totals.net).toBeCloseTo(5650, 2);
    expect(table.totals.savingsRate).toBeCloseTo((5650 / 9000) * 100, 2);

    expect(table.averages.earned).toBeCloseTo(4500, 2);
    expect(table.averages.spent).toBeCloseTo(1675, 2);
    expect(table.averages.invested).toBeCloseTo(500, 2);
    expect(table.averages.net).toBeCloseTo(2825, 2);
  });

  it('respects monthsBack limit and returns null savingsRate when earned is 0', () => {
    const txs: Transaction[] = [
      makeTx({ id: 'a', date: '2026-04-05', amount: 100 }),
      makeTx({ id: 'b', date: '2026-03-05', amount: 200 }),
      makeTx({ id: 'c', date: '2026-02-05', amount: 300 }),
    ];

    const table = buildMonthlyCashflowTable(txs, DEFAULT_BUCKETS, usdPrefs, 2);
    expect(table.rows.map((r) => r.monthKey)).toEqual(['2026-04', '2026-03']);
    expect(table.rows[0].savingsRate).toBeNull();
    expect(table.totals.spent).toBeCloseTo(300, 2);
    expect(table.totals.savingsRate).toBeNull();
  });

  it('converts multi-currency transactions cleanly and lists available months newest-first', () => {
    const txs: Transaction[] = [
      makeTx({ id: 'u1', date: '2026-02-10', amount: 100, currency: 'USD' }),
      makeTx({ id: 'i1', date: '2026-02-11', amount: 8550, currency: 'INR' }), // = $100 USD
      makeTx({ id: 'u2', date: '2026-03-01', amount: 50, currency: 'USD' }),
    ];

    const table = buildMonthlyCashflowTable(txs, DEFAULT_BUCKETS, usdPrefs, 12);
    const feb = table.rows.find((r) => r.monthKey === '2026-02')!;
    expect(feb.spent).toBeCloseTo(200, 2);

    expect(getAvailableMonths(txs)).toEqual([
      { key: '2026-03', label: 'Mar 2026' },
      { key: '2026-02', label: 'Feb 2026' },
    ]);
    expect(formatMonthLabel('2026-12')).toBe('Dec 2026');
  });
});

describe('Potential Duplicate Detection Engine', () => {
  it('catches accidental manual + imported duplicates and 1-day-apart pending/posted card holds', () => {
    const txs: Transaction[] = [
      // Manual + imported on same day with punctuation difference
      makeTx({
        id: 'd1',
        date: '2026-03-14',
        merchant: 'Blue Bottle Coffee',
        amount: 6.75,
        source: 'Manual',
        importedHash: undefined,
      }),
      makeTx({
        id: 'd2',
        date: '2026-03-14',
        merchant: 'BLUE BOTTLE COFFEE!',
        amount: 6.75,
        source: 'Chase Card CSV',
        importedHash: '2026-03-14|debit|6.75|USD|bluebottlecoffee',
      }),
      // Pending vs posted hold 1 day apart (within 0.01)
      makeTx({
        id: 'h1',
        date: '2026-03-10',
        merchant: 'Uber Trip',
        amount: 24.1,
        source: 'BofA Card PDF',
        importedHash: '2026-03-10|debit|24.10|USD|ubertrip',
      }),
      makeTx({
        id: 'h2',
        date: '2026-03-11',
        merchant: 'Uber *Trip',
        amount: 24.11,
        source: 'BofA Card CSV',
        importedHash: '2026-03-11|debit|24.11|USD|ubertrip',
      }),
    ];

    const groups = findPotentialDuplicates(txs);
    expect(groups).toHaveLength(2);
    expect(groups[0].transactions.map((t) => t.id).sort()).toEqual(['d1', 'd2']);
    expect(groups[1].transactions.map((t) => t.id).sort()).toEqual(['h1', 'h2']);
  });

  it('strictly ignores legitimate #2 / #3 occurrence pairs and |split- atomic split legs', () => {
    const txs: Transaction[] = [
      // Intentional same-day #1, #2, #3 coffee charges from same statement
      makeTx({
        id: 'occ-1',
        date: '2026-03-14',
        merchant: 'Starbucks',
        amount: 5.5,
        importedHash: '2026-03-14|debit|5.50|USD|starbucks',
      }),
      makeTx({
        id: 'occ-2',
        date: '2026-03-14',
        merchant: 'Starbucks',
        amount: 5.5,
        importedHash: '2026-03-14|debit|5.50|USD|starbucks#2',
      }),
      makeTx({
        id: 'occ-3',
        date: '2026-03-14',
        merchant: 'Starbucks',
        amount: 5.5,
        importedHash: '2026-03-14|debit|5.50|USD|starbucks#3',
      }),

      // Atomic equal split legs ($50 + $50 from a $100 Target receipt)
      makeTx({
        id: 'sp-1',
        date: '2026-03-12',
        merchant: 'Target',
        amount: 50,
        bucketId: 'groceries',
        importedHash: '2026-03-12|debit|100.00|USD|target|split-1',
      }),
      makeTx({
        id: 'sp-2',
        date: '2026-03-12',
        merchant: 'Target',
        amount: 50,
        bucketId: 'shopping',
        importedHash: '2026-03-12|debit|100.00|USD|target|split-2',
      }),
    ];

    expect(findPotentialDuplicates(txs)).toEqual([]);
  });

  it('does not flag transactions that differ in direction, currency, amount > 0.01, or dates > 1 day apart', () => {
    const txs: Transaction[] = [
      // Same day purchase + full refund -> opposite directions
      makeTx({ id: 'r1', date: '2026-03-14', merchant: 'Apple Store', amount: 99, direction: 'debit' }),
      makeTx({ id: 'r2', date: '2026-03-14', merchant: 'Apple Store', amount: 99, direction: 'credit' }),
      // Different currencies
      makeTx({ id: 'c1', date: '2026-03-14', merchant: 'Zara', amount: 100, currency: 'USD' }),
      makeTx({ id: 'c2', date: '2026-03-14', merchant: 'Zara', amount: 100, currency: 'INR' }),
      // Amount differs by 0.05
      makeTx({ id: 'a1', date: '2026-03-14', merchant: 'Chipotle', amount: 14.5 }),
      makeTx({ id: 'a2', date: '2026-03-14', merchant: 'Chipotle', amount: 14.55 }),
      // 2 days apart
      makeTx({ id: 'dt1', date: '2026-03-10', merchant: 'Sweetgreen', amount: 18 }),
      makeTx({ id: 'dt2', date: '2026-03-12', merchant: 'Sweetgreen', amount: 18 }),
    ];

    expect(findPotentialDuplicates(txs)).toEqual([]);
  });

  it('does not drag a legitimate #2 occurrence into a duplicate group when a 3rd manual dupe exists', () => {
    const txs: Transaction[] = [
      makeTx({
        id: 'legit-1',
        date: '2026-03-14',
        merchant: 'Dunkin',
        amount: 4.25,
        importedHash: '2026-03-14|debit|4.25|USD|dunkin',
      }),
      makeTx({
        id: 'legit-2',
        date: '2026-03-14',
        merchant: 'Dunkin',
        amount: 4.25,
        importedHash: '2026-03-14|debit|4.25|USD|dunkin#2',
      }),
      makeTx({
        id: 'manual-dupe',
        date: '2026-03-14',
        merchant: 'Dunkin',
        amount: 4.25,
        source: 'Manual',
        importedHash: undefined,
      }),
    ];

    const groups = findPotentialDuplicates(txs);
    expect(groups).toHaveLength(1);
    // Only the manual duplicate + 1 legit charge are paired; legit-2 stays protected!
    expect(groups[0].transactions).toHaveLength(2);
    expect(groups[0].transactions.some((t) => t.id === 'manual-dupe')).toBe(true);
  });
});
