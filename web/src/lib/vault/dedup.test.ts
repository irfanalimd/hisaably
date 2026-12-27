import { describe, expect, it } from 'vitest';
import type { Transaction } from '../types';
import { deduplicateTransactions, isDraftDuplicateOfExisting } from './dedup';
import { normalizeVaultData } from './normalize';
import { parseExtractedText } from '../parsers/pipeline';
import { classifyMerchant } from '../parsers/categorizer';

describe('Automatic Deduplication, Chase Income Healing & Investments Accuracy', () => {
  it('automatically collapses Food duplicates with drifted merchant names & ±1d post-date shifts while preserving legitimate #2 occurrences and splits', () => {
    const txs: Transaction[] = [
      // Duplicate Food pair: drifted merchant name ("Halal Eatz" vs "Halal Eatz Burlington Ma") + 1-day post-date shift
      {
        id: 'food-old',
        date: '2026-11-12',
        merchant: 'Halal Eatz Burlington Ma',
        amount: 16.04,
        currency: 'USD',
        direction: 'debit',
        bucketId: 'other',
        source: 'BofA PDF',
        createdAt: '2026-11-15T00:00:00Z',
      },
      {
        id: 'food-new',
        date: '2026-11-12',
        merchant: 'Halal Eatz',
        amount: 16.04,
        currency: 'USD',
        direction: 'debit',
        bucketId: 'food-dining',
        source: 'Robinhood Gold Card CSV',
        accountId: 'acc-rh',
        importedHash: '2026-11-12|debit|16.04|USD|halaleatz',
        createdAt: '2026-12-20T00:00:00Z',
      },
      // Legitimate same-day identical charges from SAME statement (#1 and #2) MUST BOTH SURVIVE!
      {
        id: 'mbta-1',
        date: '2026-12-20',
        merchant: 'MBTA',
        amount: 2.4,
        currency: 'USD',
        direction: 'debit',
        bucketId: 'transport',
        source: 'Robinhood Gold Card CSV',
        importedHash: '2026-12-20|debit|2.40|USD|mbta',
        createdAt: '2026-12-21T00:00:00Z',
      },
      {
        id: 'mbta-2',
        date: '2026-12-20',
        merchant: 'MBTA',
        amount: 2.4,
        currency: 'USD',
        direction: 'debit',
        bucketId: 'transport',
        source: 'Robinhood Gold Card CSV',
        importedHash: '2026-12-20|debit|2.40|USD|mbta#2',
        createdAt: '2026-12-21T00:00:00Z',
      },
      // Same-day debit + identical refund credit MUST BOTH SURVIVE!
      {
        id: 'spot-debit',
        date: '2026-06-06',
        merchant: 'Spothero',
        amount: 8.99,
        currency: 'USD',
        direction: 'debit',
        bucketId: 'transport',
        source: 'Robinhood Gold Card CSV',
        createdAt: '2026-06-07T00:00:00Z',
      },
      {
        id: 'spot-credit',
        date: '2026-06-06',
        merchant: 'Refund: Spothero',
        amount: 8.99,
        currency: 'USD',
        direction: 'credit',
        bucketId: 'transport',
        source: 'Robinhood Gold Card CSV',
        createdAt: '2026-06-07T00:00:00Z',
      },
      // Atomic split legs with same amount MUST BOTH SURVIVE!
      {
        id: 'split-1',
        date: '2026-05-19',
        merchant: "BJ's Wholesale Club",
        amount: 50,
        currency: 'USD',
        direction: 'debit',
        bucketId: 'groceries',
        source: 'Robinhood Gold Card CSV',
        importedHash: '2026-05-19|debit|100.00|USD|bjswholesaleclub|split-1',
        createdAt: '2026-05-20T00:00:00Z',
      },
      {
        id: 'split-2',
        date: '2026-05-19',
        merchant: "BJ's Wholesale Club",
        amount: 50,
        currency: 'USD',
        direction: 'debit',
        bucketId: 'shopping',
        source: 'Robinhood Gold Card CSV',
        importedHash: '2026-05-19|debit|100.00|USD|bjswholesaleclub|split-2',
        createdAt: '2026-05-20T00:00:00Z',
      },
    ];

    const res = deduplicateTransactions(txs);
    expect(res.removedCount).toBe(1);
    expect(res.transactions.map((t) => t.id)).not.toContain('food-old');
    expect(res.transactions.map((t) => t.id)).toContain('food-new');
    expect(res.transactions.map((t) => t.id)).toContain('mbta-1');
    expect(res.transactions.map((t) => t.id)).toContain('mbta-2');
    expect(res.transactions.map((t) => t.id)).toContain('spot-debit');
    expect(res.transactions.map((t) => t.id)).toContain('spot-credit');
    expect(res.transactions.map((t) => t.id)).toContain('split-1');
    expect(res.transactions.map((t) => t.id)).toContain('split-2');

    // Draft check catches drifted merchant & ±1d date shift before saving
    expect(
      isDraftDuplicateOfExisting(
        {
          date: '2026-11-13',
          merchant: 'HALAL EATZ BURLINGTON MA',
          amount: 16.04,
          currency: 'USD',
          direction: 'debit',
          source: 'BofA Card PDF',
        },
        res.transactions,
      ),
    ).toBe(true);
  });

  it('auto-heals plain Chase Payroll (no DES:), strips poisoned "pmnt sent" investment rules, and stops Robinhood Card payoffs from inflating Investments', () => {
    const healed = normalizeVaultData({
      merchantRules: [
        { pattern: 'pmnt sent', bucketId: 'investments' },
        { pattern: 'halal eatz', bucketId: 'food-dining' },
      ],
      transactions: [
        // Pre-PR#14 Chase Checking payroll wrongly stored as debit!
        {
          id: 'chase-pay-1',
          date: '2026-10-23',
          merchant: 'Berkshire Grey I Payroll',
          amount: 1500,
          currency: 'USD',
          direction: 'debit',
          bucketId: 'other',
          source: 'Chase Checking PDF',
          note: 'Berkshire Grey I Payroll PPD ID: 9111111101',
          createdAt: '2026-11-15T00:00:00Z',
        },
        // Non-brokerage transaction poisoned into investments by "pmnt sent" rule!
        {
          id: 'poisoned-1',
          date: '2026-11-05',
          merchant: 'Pmnt Sent 1105 Venmo Friend',
          amount: 600,
          currency: 'USD',
          direction: 'debit',
          bucketId: 'investments',
          source: 'BofA Checking PDF',
          createdAt: '2026-11-06T00:00:00Z',
        },
        // Robinhood Card payment wrongly in investments -> must heal to transfers!
        {
          id: 'rh-card-pay',
          date: '2026-11-28',
          merchant: 'Robinhood DES:Payment',
          amount: 1781.02,
          currency: 'USD',
          direction: 'debit',
          bucketId: 'investments',
          source: 'BofA Checking PDF',
          createdAt: '2026-11-29T00:00:00Z',
        },
        // Genuine brokerage deposit stays in investments!
        {
          id: 'rh-brok-1',
          date: '2026-05-12',
          merchant: 'Rh Brokerage Deposit Robinhood.com',
          amount: 500,
          currency: 'USD',
          direction: 'debit',
          bucketId: 'investments',
          source: 'BofA Checking PDF',
          createdAt: '2026-05-13T00:00:00Z',
        },
      ],
    });

    // Poisoned "pmnt sent" rule stripped, legitimate "halal eatz" rule kept
    expect(healed.merchantRules.map((r) => r.pattern)).toEqual(['halal eatz']);

    const chasePay = healed.transactions.find((t) => t.id === 'chase-pay-1')!;
    expect(chasePay.direction).toBe('credit');
    expect(chasePay.bucketId).toBe('income-salary');

    const poisoned = healed.transactions.find((t) => t.id === 'poisoned-1')!;
    expect(poisoned.bucketId).not.toBe('investments');

    const rhCard = healed.transactions.find((t) => t.id === 'rh-card-pay')!;
    expect(rhCard.bucketId).toBe('transfers');

    const rhBrok = healed.transactions.find((t) => t.id === 'rh-brok-1')!;
    expect(rhBrok.bucketId).toBe('investments');

    // Direct classifier checks: debit payroll is NEVER income-salary, Robinhood card payoff is NEVER investments
    expect(classifyMerchant('ROBINHOOD DES:PAYMENT', '', [], 'debit').bucketId).toBe('transfers');
    expect(classifyMerchant('RH*GOLD CARD', '', [], 'debit').bucketId).toBe('transfers');
  });

  it('parses Chase Combined PDF with omitted first year and *start* PDF.js markers cleanly', () => {
    const messyChasePdf = `
      JPMorgan Chase Bank, N.A.  Copyright 2025
      Statement Period: October 14 - November 12, 2026
      CONSOLIDATED BALANCE SUMMARY
      Chase Total Checking  000000727033931  $4,061.30  $2,446.09
      Chase Savings         000005076263997   3,582.14   2,082.16
      *start*CHECKING SUMMARY
      Beginning Balance $4,061.30
      Ending Balance $2,446.09
      *start*TRANSACTION DETAIL  Account 000000727033931
      10/23  Berkshire Grey I Payroll PPD ID: 9111111101  1,500.00  5,561.30
      11/06  Berkshire Grey I Payroll PPD ID: 9111111101  1,500.00  3,446.09
      10/29  10/29 Online Realtime Transfer To Bofa Checking 7825  -2,500.00  2,696.09
      *start*SAVINGS SUMMARY
      *start*TRANSACTION DETAIL
      11/12  Interest Payment  0.02  2,082.16
    `;
    const res = parseExtractedText('chase_oct_nov.pdf', messyChasePdf, false, 'local:pdf.js');
    expect(res.kind).toBe('chase_statement');
    expect(res.transactions).toHaveLength(4);
    // Must resolve year to 2026 (NOT 2025 from Copyright 2025!)
    expect(res.transactions[0]).toMatchObject({
      date: '2026-10-23',
      direction: 'credit',
      amount: 1500,
      bucketId: 'income-salary',
      selected: true,
    });
    expect(res.transactions[1]).toMatchObject({
      date: '2026-11-06',
      direction: 'credit',
      amount: 1500,
      bucketId: 'income-salary',
      selected: true,
    });
    expect(res.transactions[2]).toMatchObject({
      bucketId: 'transfers',
      selected: false,
    });
    expect(res.transactions[3]).toMatchObject({
      date: '2026-11-12',
      direction: 'credit',
      amount: 0.02,
      bucketId: 'income-other',
      selected: true,
    });
  });
});
