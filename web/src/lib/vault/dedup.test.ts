import { describe, expect, it } from 'vitest';
import type { Transaction } from '../types';
import {
  canonicalMerchantCore,
  classifyIncomingTransactions,
  deduplicateTransactions,
  isDraftDuplicateOfExisting,
  merchantEquivalenceScore,
  promotePendingTransactionWithPosted,
} from './dedup';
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

  it('prevents false reductions across consecutive posted days, distinct accounts, and generic stopwords', () => {
    // 1. Consecutive posted days from the SAME source MUST ALL SURVIVE (daily commute / daily coffee)
    const consecutive: Transaction[] = [
      {
        id: 'mon-coffee',
        date: '2026-12-01',
        merchant: 'Starbucks',
        amount: 5.5,
        currency: 'USD',
        direction: 'debit',
        bucketId: 'beverages-coffee',
        source: 'Robinhood Gold Card CSV',
        importedHash: '2026-12-01|debit|5.50|USD|starbucks',
        createdAt: '2026-12-05T00:00:00Z',
      },
      {
        id: 'tue-coffee',
        date: '2026-12-02',
        merchant: 'Starbucks',
        amount: 5.5,
        currency: 'USD',
        direction: 'debit',
        bucketId: 'beverages-coffee',
        source: 'Robinhood Gold Card CSV',
        importedHash: '2026-12-02|debit|5.50|USD|starbucks',
        createdAt: '2026-12-05T00:00:00Z',
      },
      {
        id: 'wed-coffee',
        date: '2026-12-03',
        merchant: 'Starbucks',
        amount: 5.5,
        currency: 'USD',
        direction: 'debit',
        bucketId: 'beverages-coffee',
        source: 'Robinhood Gold Card CSV',
        importedHash: '2026-12-03|debit|5.50|USD|starbucks',
        createdAt: '2026-12-05T00:00:00Z',
      },
    ];
    expect(deduplicateTransactions(consecutive).removedCount).toBe(0);
    expect(isDraftDuplicateOfExisting(consecutive[1], [consecutive[0]])).toBe(false);

    // 2. Distinct accounts (different institutions OR different account types/last4 at same institution) MUST NOT collide
    const chaseLunch: Transaction = {
      id: 'chase-lunch',
      date: '2026-10-12',
      merchant: 'Chipotle',
      amount: 15,
      currency: 'USD',
      direction: 'debit',
      bucketId: 'food-dining',
      source: 'Chase Sapphire Preferred CSV',
      accountId: 'acc-chase-1111',
      account: 'chase:credit_card:1111',
      importedHash: '2026-10-12|debit|15.00|USD|chipotle',
      createdAt: '2026-10-13T00:00:00Z',
    };
    const bofaDinner: Transaction = {
      id: 'bofa-dinner',
      date: '2026-10-12',
      merchant: 'Chipotle',
      amount: 15,
      currency: 'USD',
      direction: 'debit',
      bucketId: 'food-dining',
      source: 'BofA Card CSV',
      accountId: 'acc-bofa-2222',
      account: 'bofa:credit_card:2222',
      importedHash: '2026-10-12|debit|15.00|USD|chipotle',
      createdAt: '2026-10-13T00:00:00Z',
    };
    const secondChaseCard: Transaction = {
      id: 'chase-freedom',
      date: '2026-10-12',
      merchant: 'Chipotle',
      amount: 15,
      currency: 'USD',
      direction: 'debit',
      bucketId: 'food-dining',
      source: 'Chase Freedom CSV',
      accountId: 'acc-chase-3333',
      account: 'chase:credit_card:3333',
      importedHash: '2026-10-12|debit|15.00|USD|chipotle',
      createdAt: '2026-10-13T00:00:00Z',
    };
    const chaseCheckingTx: Transaction = {
      id: 'chase-chk',
      date: '2026-10-12',
      merchant: 'Chipotle',
      amount: 15,
      currency: 'USD',
      direction: 'debit',
      bucketId: 'food-dining',
      source: 'Chase Checking CSV',
      accountId: 'acc-chase-4444',
      account: 'chase:checking:4444',
      importedHash: '2026-10-12|debit|15.00|USD|chipotle',
      createdAt: '2026-10-13T00:00:00Z',
    };
    expect(
      deduplicateTransactions([chaseLunch, bofaDinner, secondChaseCard, chaseCheckingTx]).removedCount,
    ).toBe(0);
    expect(isDraftDuplicateOfExisting(bofaDinner, [chaseLunch])).toBe(false);
    expect(isDraftDuplicateOfExisting(secondChaseCard, [chaseLunch])).toBe(false);
    expect(isDraftDuplicateOfExisting(chaseCheckingTx, [chaseLunch])).toBe(false);

    // 3. Generic stopwords, P2P recipients, & mid-word/brand-extension prefixes MUST NOT falsely match
    expect(merchantEquivalenceScore('Coffee', 'Blue Bottle Coffee')).toBe(0);
    expect(merchantEquivalenceScore('Market', 'Whole Foods Market')).toBe(0);
    expect(merchantEquivalenceScore('Apple', 'Pineapple Express')).toBe(0);
    expect(merchantEquivalenceScore('Apple', 'Applebees')).toBe(0);
    expect(merchantEquivalenceScore('Delta', 'Delta Dental')).toBe(0);
    expect(merchantEquivalenceScore('State', 'State Farm')).toBe(0);
    expect(merchantEquivalenceScore('United', 'UnitedHealth')).toBe(0);
    expect(merchantEquivalenceScore('Green', 'Greenwich Diner')).toBe(0);
    expect(merchantEquivalenceScore('Whole', 'Whole Foods')).toBe(0);
    expect(merchantEquivalenceScore('Zelle Payment To Alice', 'Zelle Payment To Bob')).toBe(0);
    expect(merchantEquivalenceScore('Venmo Payment To Alice', 'Venmo Payment To Bob')).toBe(0);
    expect(merchantEquivalenceScore('PayPal Payment Alice', 'PayPal Payment Bob')).toBe(0);
    expect(merchantEquivalenceScore('Boston Medical Center', 'Cambridge Medical Center')).toBe(0);
    expect(merchantEquivalenceScore("BJ's Wholesale Club", "BJ's Fuel")).toBe(0);
    expect(merchantEquivalenceScore('Uber', 'Uber Eats')).toBe(0);
    expect(canonicalMerchantCore('Retail Target')).toBe('retail target');

    // 4. Legitimate merchant drift MUST still match strongly
    expect(merchantEquivalenceScore('HALAL EATZ BURLINGTON MA', 'Halal Eatz')).toBeGreaterThanOrEqual(0.8);
    expect(merchantEquivalenceScore('APPLE.COM/BILL 866-712-7753 CA', 'Apple')).toBeGreaterThanOrEqual(0.8);
    expect(merchantEquivalenceScore('SQ *BLUE BOTTLE', 'Blue Bottle')).toBeGreaterThanOrEqual(0.8);
    expect(merchantEquivalenceScore('AMZN MKTP US*AB12CD', 'Amazon')).toBeGreaterThanOrEqual(0.8);
    expect(merchantEquivalenceScore('AMZN MKTP US*AB12CD', 'Amazon.com')).toBeGreaterThanOrEqual(0.8);
    expect(merchantEquivalenceScore('AMZN.COM/BILL WA', 'Amazon.com')).toBeGreaterThanOrEqual(0.8);
    expect(merchantEquivalenceScore('AMAZON RETA* VG6YD9N23 WWW.AMAZON.COWA', 'Amazon')).toBeGreaterThanOrEqual(0.8);
    expect(merchantEquivalenceScore('MBTA-550056829728-7022', 'MBTA')).toBeGreaterThanOrEqual(0.8);
    expect(canonicalMerchantCore('MBTA-550056829728-7022')).toBe('mbta');
  });

  it('closes all adversarial audit counterexamples (scoped split bases, pool dedup, survivor re-validation, status=posted notes, asymmetric account IDs)', () => {
    // Audit #1: Split Chipotle $15 on Chase 1111 MUST NOT block separate Chipotle $15 on BofA 2222
    const chaseSplitLegs: Transaction[] = [
      {
        id: 'cs-1', date: '2026-10-12', merchant: 'Chipotle', amount: 10, currency: 'USD',
        direction: 'debit', bucketId: 'food-dining', source: 'Chase Card CSV',
        accountId: 'acc-chase-1111', account: 'chase:credit_card:1111',
        importedHash: '2026-10-12|debit|15.00|USD|chipotle|split-1', createdAt: '2026-10-13T00:00:00Z',
      },
      {
        id: 'cs-2', date: '2026-10-12', merchant: 'Chipotle', amount: 5, currency: 'USD',
        direction: 'debit', bucketId: 'other', source: 'Chase Card CSV',
        accountId: 'acc-chase-1111', account: 'chase:credit_card:1111',
        importedHash: '2026-10-12|debit|15.00|USD|chipotle|split-2', createdAt: '2026-10-13T00:00:00Z',
      },
    ];
    const bofaChipotle = {
      date: '2026-10-12', merchant: 'Chipotle', amount: 15, currency: 'USD' as const,
      direction: 'debit' as const, source: 'BofA Card CSV',
      accountId: 'acc-bofa-2222', account: 'bofa:credit_card:2222',
      importedHash: '2026-10-12|debit|15.00|USD|chipotle',
    };
    expect(isDraftDuplicateOfExisting(bofaChipotle, chaseSplitLegs)).toBe(false);

    // Audit #2: Superseded pending draft must NOT double-insert posted replacement into pool
    const tripleBatch = [
      {
        date: '2026-05-22', merchant: 'Blue Bottle', amount: 6.5, currency: 'USD' as const,
        direction: 'debit' as const, source: 'Robinhood Gold Card CSV',
        account: 'robinhood:credit_card:default', note: 'Pending', status: 'pending' as const,
        importedHash: '2026-05-22|debit|6.50|USD|bluebottle', _fileIdx: 0,
      },
      {
        date: '2026-05-25', merchant: 'Blue Bottle', amount: 6.5, currency: 'USD' as const,
        direction: 'debit' as const, source: 'Robinhood Gold Card CSV',
        account: 'robinhood:credit_card:default', status: 'posted' as const,
        importedHash: '2026-05-25|debit|6.50|USD|bluebottle', _fileIdx: 1,
      },
      {
        date: '2026-05-25', merchant: 'Blue Bottle Coffee', amount: 6.5, currency: 'USD' as const,
        direction: 'debit' as const, source: 'Robinhood Gold Card PDF',
        account: 'robinhood:credit_card:default', status: 'posted' as const,
        importedHash: '2026-05-25|debit|6.50|USD|bluebottlecoffee', _fileIdx: 2,
      },
      {
        date: '2026-05-25', merchant: 'Blue Bottle Coffee', amount: 6.5, currency: 'USD' as const,
        direction: 'debit' as const, source: 'Robinhood Gold Card PDF',
        account: 'robinhood:credit_card:default', status: 'posted' as const,
        importedHash: '2026-05-25|debit|6.50|USD|bluebottlecoffee#2', _fileIdx: 2,
      },
    ];
    const tripleRes = classifyIncomingTransactions(tripleBatch, []);
    // Exactly 2 posted Blue Bottle charges survive (1st PDF matches single posted CSV, 2nd PDF survives!)
    expect(tripleBatch.filter((_, i) => !tripleRes.isDuplicate[i])).toHaveLength(2);

    // Audit #3A: Pending May 10 promoted to posted May 12 MUST NOT subsequently collapse posted May 13!
    const cascadePending: Transaction[] = [
      {
        id: 'p-10', date: '2026-05-10', merchant: 'Starbucks', amount: 5.5, currency: 'USD',
        direction: 'debit', bucketId: 'beverages-coffee', source: 'Robinhood Gold Card CSV',
        accountId: 'acc-rh', note: 'Pending', status: 'pending',
        importedHash: '2026-05-10|debit|5.50|USD|starbucks', createdAt: '2026-05-10T00:00:00Z',
      },
      {
        id: 'post-12', date: '2026-05-12', merchant: 'Starbucks', amount: 5.5, currency: 'USD',
        direction: 'debit', bucketId: 'other', source: 'Robinhood Gold Card CSV',
        accountId: 'acc-rh', status: 'posted',
        importedHash: '2026-05-12|debit|5.50|USD|starbucks', createdAt: '2026-05-12T00:00:00Z',
      },
      {
        id: 'post-13', date: '2026-05-13', merchant: 'Starbucks', amount: 5.5, currency: 'USD',
        direction: 'debit', bucketId: 'other', source: 'Robinhood Gold Card CSV',
        accountId: 'acc-rh', status: 'posted',
        importedHash: '2026-05-13|debit|5.50|USD|starbucks', createdAt: '2026-05-13T00:00:00Z',
      },
    ];
    expect(deduplicateTransactions(cascadePending).transactions).toHaveLength(2);

    // Audit #3B: Legacy bridge row adopting Chase accountId MUST NOT subsequently absorb BofA row!
    const bridgeTxs: Transaction[] = [
      {
        id: 'legacy-bridge', date: '2026-10-12', merchant: 'Chipotle', amount: 15, currency: 'USD',
        direction: 'debit', bucketId: 'food-dining', source: 'Imported CSV',
        importedHash: '2026-10-12|debit|15.00|USD|chipotle', createdAt: '2026-10-12T00:00:00Z',
      },
      {
        id: 'chase-chip', date: '2026-10-12', merchant: 'Chipotle', amount: 15, currency: 'USD',
        direction: 'debit', bucketId: 'other', source: 'Chase Card CSV',
        accountId: 'acc-chase-1111', account: 'chase:credit_card:1111',
        importedHash: '2026-10-12|debit|15.00|USD|chipotle', createdAt: '2026-10-13T00:00:00Z',
      },
      {
        id: 'bofa-chip', date: '2026-10-12', merchant: 'Chipotle', amount: 15, currency: 'USD',
        direction: 'debit', bucketId: 'other', source: 'BofA Card CSV',
        accountId: 'acc-bofa-2222', account: 'bofa:credit_card:2222',
        importedHash: '2026-10-12|debit|15.00|USD|chipotle', createdAt: '2026-10-13T00:00:00Z',
      },
    ];
    expect(deduplicateTransactions(bridgeTxs).transactions).toHaveLength(2);

    // Audit #5: Existing row with accountId only vs incoming row with account fingerprint only
    const rhExisting: Transaction = {
      id: 'rh-ex', date: '2026-10-12', merchant: 'Chipotle', amount: 15, currency: 'USD',
      direction: 'debit', bucketId: 'food-dining', source: 'Robinhood Gold Card CSV',
      accountId: 'acc-rh', importedHash: '2026-10-12|debit|15.00|USD|chipotle',
      createdAt: '2026-10-13T00:00:00Z',
    };
    const bofaNewCsv = {
      date: '2026-10-12', merchant: 'Chipotle', amount: 15, currency: 'USD' as const,
      direction: 'debit' as const, source: 'BofA Card CSV',
      account: 'bofa:credit_card:default', importedHash: '2026-10-12|debit|15.00|USD|chipotle',
    };
    expect(isDraftDuplicateOfExisting(bofaNewCsv, [rhExisting])).toBe(false);

    // Audit #6: "refund pending" note on a posted row MUST NOT widen same-source window to 3 days
    const postedWithRefundNote: Transaction[] = [
      {
        id: 'sb-mon', date: '2026-12-01', merchant: 'Starbucks', amount: 5.5, currency: 'USD',
        direction: 'debit', bucketId: 'beverages-coffee', source: 'Robinhood Gold Card CSV',
        note: 'refund pending', createdAt: '2026-12-01T00:00:00Z',
      },
      {
        id: 'sb-wed', date: '2026-12-03', merchant: 'Starbucks', amount: 5.5, currency: 'USD',
        direction: 'debit', bucketId: 'beverages-coffee', source: 'Robinhood Gold Card CSV',
        createdAt: '2026-12-03T00:00:00Z',
      },
    ];
    expect(deduplicateTransactions(postedWithRefundNote).removedCount).toBe(0);

    // Audit #7: Exact hash match in Step 1 skips wrong institution and matches the right one
    const dupPool: Transaction[] = [
      {
        id: 'ch-star', date: '2026-10-12', merchant: '***', amount: 15, currency: 'USD',
        direction: 'debit', bucketId: 'other', source: 'Chase Card CSV',
        accountId: 'acc-chase-1111', account: 'chase:credit_card:1111',
        importedHash: '2026-10-12|debit|15.00|USD|', createdAt: '2026-10-13T00:00:00Z',
      },
      {
        id: 'ba-star', date: '2026-10-12', merchant: '***', amount: 15, currency: 'USD',
        direction: 'debit', bucketId: 'other', source: 'BofA Card CSV',
        accountId: 'acc-bofa-2222', account: 'bofa:credit_card:2222',
        importedHash: '2026-10-12|debit|15.00|USD|', createdAt: '2026-10-13T00:00:00Z',
      },
    ];
    expect(
      isDraftDuplicateOfExisting(
        {
          date: '2026-10-12', merchant: '***', amount: 15, currency: 'USD',
          direction: 'debit', source: 'BofA Card CSV',
          accountId: 'acc-bofa-2222', account: 'bofa:credit_card:2222',
          importedHash: '2026-10-12|debit|15.00|USD|',
        },
        dupPool,
      ),
    ).toBe(true);

    // Audit #11: Two files containing posted replacements for the SAME vault pending row only emit ONE upgradeTargetId
    const vaultPending: Transaction[] = [
      {
        id: 'vp-1', date: '2026-12-04', merchant: 'Halal Eatz', amount: 16.04, currency: 'USD',
        direction: 'debit', bucketId: 'food-dining', source: 'Robinhood Gold Card CSV',
        accountId: 'acc-rh', status: 'pending', note: 'Pending',
        importedHash: '2026-12-04|debit|16.04|USD|halaleatz', createdAt: '2026-12-04T00:00:00Z',
      },
    ];
    const doublePosted = classifyIncomingTransactions(
      [
        {
          date: '2026-12-07', merchant: 'Halal Eatz', amount: 16.04, currency: 'USD',
          direction: 'debit', source: 'Robinhood Gold Card CSV', accountId: 'acc-rh',
          status: 'posted', importedHash: '2026-12-07|debit|16.04|USD|halaleatz', _fileIdx: 0,
        },
        {
          date: '2026-12-07', merchant: 'Halal Eatz', amount: 16.04, currency: 'USD',
          direction: 'debit', source: 'Robinhood Gold Card CSV', accountId: 'acc-rh',
          status: 'posted', importedHash: '2026-12-07|debit|16.04|USD|halaleatz', _fileIdx: 1,
        },
      ],
      vaultPending,
    );
    expect(doublePosted.upgradeTargetIds).toEqual(['vp-1', undefined]);
  });

  it('enforces exact multiset 1-to-1 matching across CSV↔PDF overlaps (2-vs-2 adds 0, 1-vs-2 adds 1, 1+2 collapses to 2)', () => {
    const pdfOne: Transaction = {
      id: 'pdf-1',
      date: '2026-05-12',
      merchant: 'Rh Brokerage Deposit Robinhood.com',
      amount: 500,
      currency: 'USD',
      direction: 'debit',
      bucketId: 'investments',
      source: 'BofA Checking PDF',
      accountId: 'acc-bofa-chk',
      account: 'bofa:checking:5555',
      importedHash: '2026-05-12|debit|500.00|USD|rhbrokeragedepositrobinhood',
      createdAt: '2026-05-15T00:00:00Z',
    };
    const pdfTwo: Transaction = {
      ...pdfOne,
      id: 'pdf-2',
      importedHash: '2026-05-12|debit|500.00|USD|rhbrokeragedepositrobinhood#2',
    };

    const csvOne = {
      date: '2026-05-12',
      merchant: 'Rh Brokerage Deposit',
      amount: 500,
      currency: 'USD' as const,
      direction: 'debit' as const,
      bucketId: 'investments',
      source: 'BofA Checking CSV',
      accountId: 'acc-bofa-chk',
      account: 'bofa:checking:default',
      importedHash: '2026-05-12|debit|500.00|USD|rhbrokeragedeposit',
      _fileIdx: 0,
    };
    const csvTwo = {
      ...csvOne,
      date: '2026-05-13', // +1 day shift on 2nd deposit!
      importedHash: '2026-05-13|debit|500.00|USD|rhbrokeragedeposit',
    };

    // Vault has 1, CSV has 2 -> EXACTLY 1 added!
    const oneVsTwo = classifyIncomingTransactions([csvOne, csvTwo], [pdfOne]);
    expect(oneVsTwo.isDuplicate).toEqual([true, false]);

    // Vault has 2, CSV has 2 (even with 1 shifted by +1 day!) -> 0 added!
    const twoVsTwo = classifyIncomingTransactions([csvOne, csvTwo], [pdfOne, pdfTwo]);
    expect(twoVsTwo.isDuplicate).toEqual([true, true]);

    // deduplicateTransactions on 1x CSV + 2x PDF (even shifted ±1d!) MUST yield 2 (NEVER 1!)
    const mergedOneTwo = deduplicateTransactions([
      { ...csvOne, id: 'c1', createdAt: '2026-05-16T00:00:00Z' },
      pdfOne,
      { ...pdfTwo, date: '2026-05-13', importedHash: '2026-05-13|debit|500.00|USD|rhbrokeragedepositrobinhood' },
    ]);
    expect(mergedOneTwo.transactions).toHaveLength(2);
    expect(mergedOneTwo.removedCount).toBe(1);

    // deduplicateTransactions on 2x CSV + 2x PDF MUST yield 2
    const mergedTwoTwo = deduplicateTransactions([
      { ...csvOne, id: 'c1', createdAt: '2026-05-16T00:00:00Z' },
      { ...csvTwo, id: 'c2', createdAt: '2026-05-16T00:00:00Z' },
      pdfOne,
      pdfTwo,
    ]);
    expect(mergedTwoTwo.transactions).toHaveLength(2);
    expect(mergedTwoTwo.removedCount).toBe(2);
  });

  it('handles Pending → Posted ±3 day shifts cleanly, prefers posted/user-categorized record, and blocks re-importing drifted unsplit parents', () => {
    // 1. Friday pending -> Monday posted (+3 calendar days) with merchant cleanup drift!
    const pendingTx: Transaction = {
      id: 'pend-1',
      date: '2026-12-04',
      merchant: 'HALAL EATZ BURLINGTON MA',
      amount: 16.04,
      currency: 'USD',
      direction: 'debit',
      bucketId: 'food-dining', // user-categorized!
      source: 'Robinhood Gold Card CSV',
      accountId: 'acc-rh',
      note: 'HALAL EATZ BURLINGTON MA · 1:52 PM · Pending · 48 pts',
      importedHash: '2026-12-04|debit|16.04|USD|halaleatzburlingtonma',
      createdAt: '2026-12-04T20:00:00Z',
    };
    const postedDraft = {
      date: '2026-12-07',
      merchant: 'Halal Eatz',
      amount: 16.04,
      currency: 'USD' as const,
      direction: 'debit' as const,
      bucketId: 'other',
      source: 'Robinhood Gold Card CSV',
      accountId: 'acc-rh',
      note: 'Halal Eatz · 1:52 PM · 48 pts',
      status: 'posted' as const,
      importedHash: '2026-12-07|debit|16.04|USD|halaleatz',
    };

    // Incoming posted draft matches pending vault row and flags upgradeTargetId!
    const cls = classifyIncomingTransactions([postedDraft], [pendingTx]);
    expect(cls.isDuplicate).toEqual([true]);
    expect(cls.upgradeTargetIds).toEqual(['pend-1']);

    // Promoting updates date, strips "Pending", updates hash, AND preserves user-chosen bucketId!
    const promoted = promotePendingTransactionWithPosted(pendingTx, postedDraft);
    expect(promoted.date).toBe('2026-12-07');
    expect(promoted.note).not.toMatch(/pending/i);
    expect(promoted.importedHash).toBe(postedDraft.importedHash);
    expect(promoted.bucketId).toBe('food-dining');

    // Vault-load dedup also collapses ±3d pending + posted and preserves user's bucketId with NO "Pending" note!
    const collapsed = deduplicateTransactions([
      pendingTx,
      { ...postedDraft, id: 'post-1', createdAt: '2026-12-08T00:00:00Z' },
    ]);
    expect(collapsed.transactions).toHaveLength(1);
    expect(collapsed.transactions[0].date).toBe('2026-12-07');
    expect(collapsed.transactions[0].note).not.toMatch(/pending/i);
    expect(collapsed.transactions[0].bucketId).toBe('food-dining');

    // 2. Drifted cross-format unsplit parent ($100) MUST be blocked by existing split legs ($50 + $50)!
    const splitLegs: Transaction[] = [
      {
        id: 'sp-1',
        date: '2026-05-19',
        merchant: "BJ's Wholesale Club",
        amount: 50,
        currency: 'USD',
        direction: 'debit',
        bucketId: 'groceries',
        source: 'Robinhood Gold Card CSV',
        accountId: 'acc-rh',
        account: 'robinhood:credit_card:default',
        importedHash: '2026-05-19|debit|100.00|USD|bjswholesaleclub|split-1',
        createdAt: '2026-05-20T00:00:00Z',
      },
      {
        id: 'sp-2',
        date: '2026-05-19',
        merchant: "BJ's Wholesale Club",
        amount: 50,
        currency: 'USD',
        direction: 'debit',
        bucketId: 'shopping',
        source: 'Robinhood Gold Card CSV',
        accountId: 'acc-rh',
        account: 'robinhood:credit_card:default',
        importedHash: '2026-05-19|debit|100.00|USD|bjswholesaleclub|split-2',
        createdAt: '2026-05-20T00:00:00Z',
      },
    ];
    expect(
      isDraftDuplicateOfExisting(
        {
          date: '2026-05-20',
          merchant: "BJ'S WHOLESALE #0353 QUINCY MA",
          amount: 100,
          currency: 'USD',
          direction: 'debit',
          source: 'Robinhood Gold Card PDF',
          accountId: 'acc-rh',
          account: 'robinhood:credit_card:default',
          importedHash: '2026-05-20|debit|100.00|USD|bjswholesale0353quincyma',
        },
        splitLegs,
      ),
    ).toBe(true);
  });

  it('deduplicates a 5-file overlapping batch drop (PDFs + CSVs + pending→posted + same-day repeats) accurately', () => {
    const batch = [
      // File 0: BofA Checking PDF (2x $500 deposits on May 12 + 1x $80 grocery on May 14)
      {
        date: '2026-05-12', merchant: 'Rh Brokerage Deposit', amount: 500, currency: 'USD' as const,
        direction: 'debit' as const, source: 'BofA Checking PDF', account: 'bofa:checking:5555',
        importedHash: '2026-05-12|debit|500.00|USD|rhbrokeragedeposit', _fileIdx: 0,
      },
      {
        date: '2026-05-12', merchant: 'Rh Brokerage Deposit', amount: 500, currency: 'USD' as const,
        direction: 'debit' as const, source: 'BofA Checking PDF', account: 'bofa:checking:5555',
        importedHash: '2026-05-12|debit|500.00|USD|rhbrokeragedeposit#2', _fileIdx: 0,
      },
      {
        date: '2026-05-14', merchant: 'STOP & SHOP QUINCY MA', amount: 80, currency: 'USD' as const,
        direction: 'debit' as const, source: 'BofA Checking PDF', account: 'bofa:checking:5555',
        importedHash: '2026-05-14|debit|80.00|USD|stopshopquincyma', _fileIdx: 0,
      },
      // File 1: Overlapping BofA Checking PDF (repeats 1x $500 + $80 + adds $40 gas on May 16)
      {
        date: '2026-05-12', merchant: 'Rh Brokerage Deposit', amount: 500, currency: 'USD' as const,
        direction: 'debit' as const, source: 'BofA Checking PDF', account: 'bofa:checking:5555',
        importedHash: '2026-05-12|debit|500.00|USD|rhbrokeragedeposit', _fileIdx: 1,
      },
      {
        date: '2026-05-14', merchant: 'STOP & SHOP QUINCY MA', amount: 80, currency: 'USD' as const,
        direction: 'debit' as const, source: 'BofA Checking PDF', account: 'bofa:checking:5555',
        importedHash: '2026-05-14|debit|80.00|USD|stopshopquincyma', _fileIdx: 1,
      },
      {
        date: '2026-05-16', merchant: 'Shell Gas', amount: 40, currency: 'USD' as const,
        direction: 'debit' as const, source: 'BofA Checking PDF', account: 'bofa:checking:5555',
        importedHash: '2026-05-16|debit|40.00|USD|shellgas', _fileIdx: 1,
      },
      // File 2: BofA Checking CSV (all 2x $500, $80 drifted, $40 shifted +1d)
      {
        date: '2026-05-12', merchant: 'RH BROKERAGE DEPOSIT', amount: 500, currency: 'USD' as const,
        direction: 'debit' as const, source: 'BofA Checking CSV', account: 'bofa:checking:default',
        importedHash: '2026-05-12|debit|500.00|USD|rhbrokeragedeposit', _fileIdx: 2,
      },
      {
        date: '2026-05-12', merchant: 'RH BROKERAGE DEPOSIT', amount: 500, currency: 'USD' as const,
        direction: 'debit' as const, source: 'BofA Checking CSV', account: 'bofa:checking:default',
        importedHash: '2026-05-12|debit|500.00|USD|rhbrokeragedeposit#2', _fileIdx: 2,
      },
      {
        date: '2026-05-15', merchant: 'Stop & Shop #0017', amount: 80, currency: 'USD' as const,
        direction: 'debit' as const, source: 'BofA Checking CSV', account: 'bofa:checking:default',
        importedHash: '2026-05-15|debit|80.00|USD|stopshop0017', _fileIdx: 2,
      },
      {
        date: '2026-05-17', merchant: 'Shell Gas', amount: 40, currency: 'USD' as const,
        direction: 'debit' as const, source: 'BofA Checking CSV', account: 'bofa:checking:default',
        importedHash: '2026-05-17|debit|40.00|USD|shellgas', _fileIdx: 2,
      },
      // File 3: Robinhood Gold Card CSV (Pending charge on Fri May 22)
      {
        date: '2026-05-22', merchant: 'Blue Bottle', amount: 6.5, currency: 'USD' as const,
        direction: 'debit' as const, source: 'Robinhood Gold Card CSV', account: 'robinhood:credit_card:default',
        note: 'SQ *BLUE BOTTLE · Pending', status: 'pending' as const,
        importedHash: '2026-05-22|debit|6.50|USD|bluebottle', _fileIdx: 3,
      },
      // File 4: Robinhood Gold Card CSV (Posted version of Fri May 22 on Mon May 25!)
      {
        date: '2026-05-25', merchant: 'SQ *BLUE BOTTLE', amount: 6.5, currency: 'USD' as const,
        direction: 'debit' as const, source: 'Robinhood Gold Card CSV', account: 'robinhood:credit_card:default',
        note: 'SQ *BLUE BOTTLE BOSTON MA', status: 'posted' as const,
        importedHash: '2026-05-25|debit|6.50|USD|bluebottle', _fileIdx: 4,
      },
    ];

    const res = classifyIncomingTransactions(batch, []);
    const accepted = batch.filter((_, i) => !res.isDuplicate[i]);

    // Expected unique rows: 2x $500 + 1x $80 + 1x $40 + 1x $6.50 (POSTED, NOT pending!) = 5 rows!
    expect(accepted).toHaveLength(5);
    expect(accepted.filter((t) => t.amount === 500)).toHaveLength(2);
    const blueBottle = accepted.find((t) => t.amount === 6.5)!;
    expect(blueBottle.date).toBe('2026-05-25');
    expect(blueBottle.status).toBe('posted');
    expect(res.supersededDraftIndices).toEqual([10]);
  });

  it('reconciles truncated ICICI UPI rows with Meta Muse/GPay captures sharing the same 12-digit upiRef without losing category or merchant name', () => {
    const existingCapture: Transaction = {
      id: 'cap-1',
      date: '2026-12-28',
      merchant: 'Demo Medical and General Store',
      amount: 200,
      currency: 'INR',
      direction: 'debit',
      bucketId: 'health',
      source: 'Meta Muse',
      note: 'cold medicine',
      upiRef: '123456789012',
      importedHash: '2026-12-28|debit|200.00|INR|demomedicalandgeneralstore',
      createdAt: '2026-12-28T09:00:00Z',
    };

    const iciciDraft = {
      date: '2026-12-29',
      merchant: 'DEMO MEDIC',
      amount: 200,
      currency: 'INR' as const,
      direction: 'debit' as const,
      bucketId: 'other',
      source: 'ICICI PDF',
      accountId: 'acc-icici-1',
      account: 'icicibank:savings:1111',
      note: 'UPI/DEMO MEDIC/XX1122@ybl/UPI/123456789012/ICIabc',
      upiRef: '123456789012',
      vpa: 'xx1122@ybl',
      status: 'posted' as const,
      importedHash: '2026-12-29|debit|200.00|INR|demomedic',
    };

    const cls = classifyIncomingTransactions([iciciDraft], [existingCapture]);
    expect(cls.isDuplicate[0]).toBe(true);
    expect(cls.reconcileTargetIds[0]).toBe('cap-1');

    // Distinct 12-digit UTRs on the same day with identical amount must NOT collapse!
    const secondUpi = {
      ...iciciDraft,
      merchant: 'CHAI STALL',
      upiRef: '999888777666',
      importedHash: '2026-12-28|debit|200.00|INR|chaistall',
    };
    const distinctCls = classifyIncomingTransactions([secondUpi], [existingCapture]);
    expect(distinctCls.isDuplicate[0]).toBe(false);
    expect(distinctCls.reconcileTargetIds[0]).toBeUndefined();

    // Verify full deduplicateTransactions preserves richer merchant, category, note, and links ICICI account
    const deduped = deduplicateTransactions([
      existingCapture,
      { ...iciciDraft, id: 'icici-row-1', createdAt: '2026-12-30T09:00:00Z' },
    ]);
    expect(deduped.removedCount).toBe(1);
    expect(deduped.transactions).toHaveLength(1);
    expect(deduped.transactions[0]).toMatchObject({
      merchant: 'Demo Medical and General Store',
      bucketId: 'health',
      accountId: 'acc-icici-1',
      upiRef: '123456789012',
      vpa: 'xx1122@ybl',
      note: 'cold medicine',
      status: 'posted',
    });
  });

  it('preserves reimbursement metadata when reconciling a captured UPI debit with a bank row', () => {
    const captureWithIou: Transaction = {
      id: 'cap-iou-1',
      date: '2026-12-28',
      merchant: 'City Diner',
      amount: 1200,
      currency: 'INR',
      direction: 'debit',
      bucketId: 'food-dining',
      source: 'Meta Muse',
      upiRef: '555666777888',
      reimbursement: {
        owedAmount: 800,
        counterparty: 'Alex',
        status: 'pending',
      },
      importedHash: '2026-12-28|debit|1200.00|INR|citydiner',
      createdAt: '2026-12-28T19:00:00Z',
    };
    const bankRow: Transaction = {
      id: 'bank-iou-1',
      date: '2026-12-29',
      merchant: 'UPI/CITY DINER/555666777888',
      amount: 1200,
      currency: 'INR',
      direction: 'debit',
      bucketId: 'other',
      source: 'ICICI Checking PDF',
      accountId: 'acc-icici-1',
      upiRef: '555666777888',
      status: 'posted',
      importedHash: '2026-12-29|debit|1200.00|INR|upicitydiner',
      createdAt: '2026-12-30T09:00:00Z',
    };

    const deduped = deduplicateTransactions([bankRow, captureWithIou]);
    expect(deduped.removedCount).toBe(1);
    expect(deduped.transactions).toHaveLength(1);
    expect(deduped.transactions[0].reimbursement).toEqual({
      owedAmount: 800,
      counterparty: 'Alex',
      status: 'pending',
    });
    expect(deduped.transactions[0].accountId).toBe('acc-icici-1');
  });
});
