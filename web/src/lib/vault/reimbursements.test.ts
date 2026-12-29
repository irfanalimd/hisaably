import { describe, expect, it } from 'vitest';
import type { Transaction } from '../types';
import {
  applyReimbursementReopen,
  applyReimbursementSettlement,
  applyReimbursementWriteOff,
  cleanupReimbursementLinksOnRemoval,
  findReimbursementMatchesForCredit,
  getEffectiveSpendAmount,
  getReimbursableExcludedAmount,
  getRemainingOwedAmount,
  getSettledOwedAmount,
  summarizeReimbursements,
  unlinkCreditFromDebit,
} from './reimbursements';

function makeTx(overrides: Partial<Transaction>): Transaction {
  return {
    id: overrides.id ?? 'tx-1',
    date: overrides.date ?? '2026-10-10',
    merchant: overrides.merchant ?? 'Corner Bistro',
    amount: overrides.amount ?? 1200,
    currency: overrides.currency ?? 'INR',
    direction: overrides.direction ?? 'debit',
    bucketId: overrides.bucketId ?? 'food-dining',
    source: overrides.source ?? 'ICICI Checking',
    createdAt: overrides.createdAt ?? '2026-10-10T10:00:00.000Z',
    ...overrides,
  };
}

describe('reimbursements Option A accounting', () => {
  it('excludes full reimbursable debit immediately while pending', () => {
    const tx = makeTx({
      amount: 600,
      reimbursement: { owedAmount: 600, counterparty: 'Alex', status: 'pending' },
    });
    expect(getReimbursableExcludedAmount(tx)).toBe(600);
    expect(getEffectiveSpendAmount(tx)).toBe(0);
    expect(getRemainingOwedAmount(tx)).toBe(600);
  });

  it('excludes only owed share on partial split bills', () => {
    const tx = makeTx({
      amount: 1200,
      reimbursement: { owedAmount: 800, counterparty: 'Alex', status: 'pending' },
    });
    expect(getReimbursableExcludedAmount(tx)).toBe(800);
    expect(getEffectiveSpendAmount(tx)).toBe(400);
    expect(getRemainingOwedAmount(tx)).toBe(800);
  });

  it('leaves normal transactions untouched', () => {
    const tx = makeTx({ amount: 550 });
    expect(getReimbursableExcludedAmount(tx)).toBe(0);
    expect(getEffectiveSpendAmount(tx)).toBe(550);
    expect(getRemainingOwedAmount(tx)).toBe(0);
  });

  it('supports partial settlement followed by full settlement with linked credit IDs', () => {
    const initial = makeTx({
      amount: 1000,
      reimbursement: { owedAmount: 800, counterparty: 'Sam', status: 'pending' },
    });

    const partial = applyReimbursementSettlement(initial, 300, 'cred-1', '2026-10-12');
    expect(partial.reimbursement?.status).toBe('pending');
    expect(getSettledOwedAmount(partial)).toBe(300);
    expect(getRemainingOwedAmount(partial)).toBe(500);
    expect(getEffectiveSpendAmount(partial)).toBe(200);
    expect(partial.reimbursement?.settledByTxIds).toEqual(['cred-1']);

    const full = applyReimbursementSettlement(partial, 500, 'cred-2', '2026-10-15');
    expect(full.reimbursement?.status).toBe('settled');
    expect(getSettledOwedAmount(full)).toBe(800);
    expect(getRemainingOwedAmount(full)).toBe(0);
    expect(getEffectiveSpendAmount(full)).toBe(200);
    expect(full.reimbursement?.settledAt).toBe('2026-10-15');
    expect(full.reimbursement?.settledByTxIds).toEqual(['cred-1', 'cred-2']);

    // Idempotent when called again on an already-settled item
    const again = applyReimbursementSettlement(full, 100, 'cred-2', '2026-10-16');
    expect(getSettledOwedAmount(again)).toBe(800);
    expect(again.reimbursement?.settledByTxIds).toEqual(['cred-1', 'cred-2']);
  });

  it('returns unpaid remainder to spend on write-off while preserving prior partial payback', () => {
    const fullUnpaid = makeTx({
      amount: 600,
      reimbursement: { owedAmount: 600, counterparty: 'Sam', status: 'pending' },
    });
    const writtenOffFull = applyReimbursementWriteOff(fullUnpaid);
    expect(writtenOffFull.reimbursement?.status).toBe('written_off');
    expect(getEffectiveSpendAmount(writtenOffFull)).toBe(600);
    expect(getRemainingOwedAmount(writtenOffFull)).toBe(0);

    const partiallyPaid = applyReimbursementSettlement(
      makeTx({
        amount: 1000,
        reimbursement: { owedAmount: 800, counterparty: 'Priya', status: 'pending' },
      }),
      300,
      'cred-p1',
      '2026-10-11',
    );
    const writtenOffPartial = applyReimbursementWriteOff(partiallyPaid);
    expect(getReimbursableExcludedAmount(writtenOffPartial)).toBe(300);
    expect(getEffectiveSpendAmount(writtenOffPartial)).toBe(700);
  });

  it('reopens settled or written-off reimbursements cleanly as pending', () => {
    const settled = applyReimbursementSettlement(
      makeTx({
        amount: 500,
        reimbursement: { owedAmount: 500, counterparty: 'Alex', status: 'pending' },
      }),
      undefined,
      'cred-a',
      '2026-10-12',
    );
    const reopened = applyReimbursementReopen(settled);
    expect(reopened.reimbursement).toEqual({
      owedAmount: 500,
      counterparty: 'Alex',
      status: 'pending',
    });
    expect(getRemainingOwedAmount(reopened)).toBe(500);
  });

  it('groups multi-currency pending reimbursements by normalized counterparty name', () => {
    const txs: Transaction[] = [
      makeTx({
        id: 't1',
        amount: 600,
        currency: 'INR',
        date: '2026-10-10',
        reimbursement: { owedAmount: 600, counterparty: 'Alex', status: 'pending' },
      }),
      makeTx({
        id: 't2',
        amount: 10,
        currency: 'USD',
        date: '2026-10-12',
        reimbursement: { owedAmount: 10, counterparty: ' alex ', status: 'pending' },
      }),
      makeTx({
        id: 't3',
        amount: 2000,
        currency: 'INR',
        date: '2026-10-09',
        reimbursement: { owedAmount: 2000, counterparty: 'Office', status: 'pending' },
      }),
      makeTx({
        id: 't4',
        amount: 400,
        currency: 'INR',
        date: '2026-10-05',
        reimbursement: { owedAmount: 400, counterparty: 'Priya', status: 'settled', settledAmount: 400, settledAt: '2026-10-06' },
      }),
    ];

    const summary = summarizeReimbursements(txs, { displayCurrency: 'INR', usdToInrRate: 85 });
    expect(summary.pendingCount).toBe(3);
    expect(summary.settledCount).toBe(1);
    expect(summary.writtenOffCount).toBe(0);
    expect(summary.totalPendingDisplay).toBe(3450); // 600 + 850 + 2000
    expect(summary.byCounterparty).toHaveLength(2);
    expect(summary.byCounterparty[0].counterparty).toBe('Office');
    expect(summary.byCounterparty[1].key).toBe('alex');
    expect(summary.byCounterparty[1].items).toHaveLength(2);
    expect(summary.byCounterparty[1].currencies.sort()).toEqual(['INR', 'USD']);
    expect(summary.historyItems).toHaveLength(1);
    expect(summary.knownCounterparties).toContain('Priya');
  });

  it('matches incoming payback credits accurately and rejects mismatches', () => {
    const txs: Transaction[] = [
      makeTx({
        id: 'd-exact',
        date: '2026-10-10',
        amount: 800,
        currency: 'INR',
        reimbursement: { owedAmount: 800, counterparty: 'Alex', status: 'pending' },
      }),
      makeTx({
        id: 'd-usd',
        date: '2026-10-10',
        amount: 800,
        currency: 'USD',
        reimbursement: { owedAmount: 800, counterparty: 'Alex', status: 'pending' },
      }),
      makeTx({
        id: 'd-settled',
        date: '2026-10-10',
        amount: 800,
        currency: 'INR',
        reimbursement: { owedAmount: 800, counterparty: 'Alex', status: 'settled', settledAmount: 800 },
      }),
      makeTx({
        id: 'd-future',
        date: '2026-10-25',
        amount: 800,
        currency: 'INR',
        reimbursement: { owedAmount: 800, counterparty: 'Alex', status: 'pending' },
      }),
    ];

    const exactMatches = findReimbursementMatchesForCredit(
      {
        date: '2026-10-12',
        merchant: 'UPI Credit Friend',
        amount: 800,
        currency: 'INR',
        direction: 'credit',
      },
      txs,
    );
    expect(exactMatches.map((m) => m.tx.id)).toEqual(['d-exact']);
    expect(exactMatches[0].reason).toBe('Exact amount match');

    const partialByName = findReimbursementMatchesForCredit(
      {
        date: '2026-10-12',
        merchant: 'UPI/CR/Alex Kumar',
        amount: 300,
        currency: 'INR',
        direction: 'credit',
      },
      txs,
    );
    expect(partialByName.map((m) => m.tx.id)).toEqual(['d-exact']);
    expect(partialByName[0].reason).toBe('Matches counterparty');

    const debitIgnored = findReimbursementMatchesForCredit(
      {
        date: '2026-10-12',
        merchant: 'Alex',
        amount: 800,
        currency: 'INR',
        direction: 'debit',
      },
      txs,
    );
    expect(debitIgnored).toEqual([]);
  });

  it('handles oversized credits, multi-credit partial paybacks, and manual partial paybacks cleanly on unlink', () => {
    const debitOversized = makeTx({
      id: 'd-over',
      amount: 1000,
      reimbursement: {
        owedAmount: 500,
        settledAmount: 500,
        counterparty: 'Alex',
        status: 'settled',
        settledAt: '2026-10-12',
        settledByTxIds: ['c-big'],
      },
    });
    const unlinkedOversized = unlinkCreditFromDebit(debitOversized, 'c-big', 600, [debitOversized]);
    expect(unlinkedOversized.reimbursement?.settledAmount).toBeUndefined();
    expect(unlinkedOversized.reimbursement?.settledByTxIds).toBeUndefined();
    expect(unlinkedOversized.reimbursement?.status).toBe('pending');
    expect(unlinkedOversized.reimbursement?.settledAt).toBeUndefined();

    // Multi-credit: ₹200 + ₹400 settling ₹500 owed -> unlinking ₹400 leaves ₹200 settled & pending
    const debitMulti = makeTx({
      id: 'd-multi',
      amount: 1000,
      reimbursement: {
        owedAmount: 500,
        settledAmount: 500,
        counterparty: 'Sam',
        status: 'settled',
        settledAt: '2026-10-15',
        settledByTxIds: ['c-1', 'c-2'],
      },
    });
    const c1 = makeTx({
      id: 'c-1',
      direction: 'credit',
      amount: 200,
      bucketId: 'transfers',
      settlesReimbursementTxId: 'd-multi',
    });
    const afterUnlinkMulti = unlinkCreditFromDebit(debitMulti, 'c-2', 400, [debitMulti, c1]);
    expect(afterUnlinkMulti.reimbursement?.settledAmount).toBe(200);
    expect(afterUnlinkMulti.reimbursement?.settledByTxIds).toEqual(['c-1']);
    expect(afterUnlinkMulti.reimbursement?.status).toBe('pending');
    expect(afterUnlinkMulti.reimbursement?.settledAt).toBeUndefined();

    // Manual partial (₹300) + linked credit (₹200) -> unlinking credit preserves manual ₹300
    const debitMixed = makeTx({
      id: 'd-mixed',
      amount: 1000,
      reimbursement: {
        owedAmount: 500,
        settledAmount: 500,
        counterparty: 'Priya',
        status: 'settled',
        settledAt: '2026-10-16',
        settledByTxIds: ['c-linked'],
      },
    });
    const afterUnlinkMixed = unlinkCreditFromDebit(debitMixed, 'c-linked', 200, [debitMixed]);
    expect(afterUnlinkMixed.reimbursement?.settledAmount).toBe(300);
    expect(afterUnlinkMixed.reimbursement?.settledByTxIds).toBeUndefined();
    expect(afterUnlinkMixed.reimbursement?.status).toBe('pending');
  });

  it('cleans up dangling reimbursement links when a debit or credit is removed or split', () => {
    // Removing a reimbursable debit clears settlesReimbursementTxId even if settledByTxIds was empty
    const debitNoIds = makeTx({
      id: 'd-orphan',
      amount: 500,
      reimbursement: {
        owedAmount: 500,
        counterparty: 'Alex',
        status: 'pending',
      },
    });
    const creditPointing = makeTx({
      id: 'c-orphan',
      direction: 'credit',
      amount: 500,
      bucketId: 'transfers',
      settlesReimbursementTxId: 'd-orphan',
    });
    const afterDebitRemoved = cleanupReimbursementLinksOnRemoval([creditPointing], [debitNoIds]);
    expect(afterDebitRemoved[0].settlesReimbursementTxId).toBeUndefined();

    // Removing a payback credit reopens the linked settled debit cleanly
    const settledDebit = makeTx({
      id: 'd-set',
      amount: 800,
      reimbursement: {
        owedAmount: 800,
        settledAmount: 800,
        counterparty: 'Sam',
        status: 'settled',
        settledAt: '2026-10-14',
        settledByTxIds: ['c-set'],
      },
    });
    const paybackCredit = makeTx({
      id: 'c-set',
      direction: 'credit',
      amount: 800,
      bucketId: 'transfers',
      settlesReimbursementTxId: 'd-set',
    });
    const afterCreditRemoved = cleanupReimbursementLinksOnRemoval([settledDebit], [paybackCredit]);
    expect(afterCreditRemoved[0].reimbursement?.status).toBe('pending');
    expect(afterCreditRemoved[0].reimbursement?.settledAmount).toBeUndefined();
    expect(afterCreditRemoved[0].reimbursement?.settledByTxIds).toBeUndefined();
    expect(afterCreditRemoved[0].reimbursement?.settledAt).toBeUndefined();
  });
});
