import type { Currency, ReimbursementInfo, Transaction, UserPreferences } from '../types';

export interface ReimbursementEntry {
  tx: Transaction;
  reimbursement: ReimbursementInfo;
  owedAmount: number;
  settledAmount: number;
  remainingOwed: number;
  remainingDisplay: number;
  effectiveSpend: number;
}

export interface CounterpartyOwedGroup {
  key: string;
  counterparty: string;
  totalRemainingDisplay: number;
  currencies: Currency[];
  items: ReimbursementEntry[];
}

export interface ReimbursementSummary {
  totalPendingDisplay: number;
  pendingCount: number;
  settledCount: number;
  writtenOffCount: number;
  byCounterparty: CounterpartyOwedGroup[];
  historyItems: ReimbursementEntry[];
  knownCounterparties: string[];
}

export interface ReimbursementCreditMatch {
  tx: Transaction;
  counterparty: string;
  remainingOwed: number;
  score: number;
  daysDiff: number;
  reason: string;
}

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function roundMoney(value: number): number {
  return Math.round(value * 100) / 100;
}

function convertAmount(
  amount: number,
  from: Currency,
  to: Currency,
  usdToInrRate: number,
): number {
  if (from === to) return amount;
  const rate = usdToInrRate > 0 ? usdToInrRate : 85.5;
  if (from === 'USD' && to === 'INR') return amount * rate;
  if (from === 'INR' && to === 'USD') return amount / rate;
  return amount;
}

function todayISODate(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function parseUtcDayNumber(iso: string): number | null {
  const m = ISO_DATE_RE.exec(iso);
  if (!m) return null;
  return Math.floor(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 86_400_000);
}

export function normalizeCounterpartyKey(raw: string): string {
  return raw.trim().toLowerCase().replace(/\s+/g, ' ');
}

function clampedOwed(tx: Pick<Transaction, 'amount' | 'reimbursement'>): number {
  if (!tx.reimbursement) return 0;
  const raw = Number.isFinite(tx.reimbursement.owedAmount) ? tx.reimbursement.owedAmount : 0;
  return roundMoney(Math.min(tx.amount, Math.max(0, raw)));
}

export function getSettledOwedAmount(tx: Pick<Transaction, 'direction' | 'amount' | 'reimbursement'>): number {
  if (tx.direction !== 'debit' || !tx.reimbursement) return 0;
  const owed = clampedOwed(tx);
  const rawSettled = tx.reimbursement.settledAmount;
  if (typeof rawSettled === 'number' && Number.isFinite(rawSettled)) {
    return roundMoney(Math.min(owed, Math.max(0, rawSettled)));
  }
  return tx.reimbursement.status === 'settled' ? owed : 0;
}

/**
 * Option A accounting:
 * - While 'pending' or 'settled', the full owed share is excluded from personal spend.
 * - If 'written_off', only whatever was already paid back stays excluded; the unpaid remainder
 *   returns to personal spend.
 */
export function getReimbursableExcludedAmount(
  tx: Pick<Transaction, 'direction' | 'amount' | 'reimbursement'>,
): number {
  if (tx.direction !== 'debit' || !tx.reimbursement) return 0;
  const owed = clampedOwed(tx);
  if (owed <= 0) return 0;
  if (tx.reimbursement.status === 'written_off') {
    return getSettledOwedAmount(tx);
  }
  return owed;
}

export function getEffectiveSpendAmount(
  tx: Pick<Transaction, 'direction' | 'amount' | 'reimbursement'>,
): number {
  if (tx.direction !== 'debit') return tx.amount;
  const excluded = getReimbursableExcludedAmount(tx);
  return Math.max(0, roundMoney(tx.amount - excluded));
}

export function getRemainingOwedAmount(
  tx: Pick<Transaction, 'direction' | 'amount' | 'reimbursement'>,
): number {
  if (tx.direction !== 'debit' || !tx.reimbursement || tx.reimbursement.status !== 'pending') {
    return 0;
  }
  const owed = clampedOwed(tx);
  const settled = getSettledOwedAmount(tx);
  return Math.max(0, roundMoney(owed - settled));
}

export function applyReimbursementSettlement(
  tx: Transaction,
  payAmount?: number,
  linkedCreditTxId?: string,
  settledDate?: string,
): Transaction {
  if (tx.direction !== 'debit' || !tx.reimbursement) return tx;
  const owed = clampedOwed(tx);
  const prevSettled = getSettledOwedAmount(tx);
  const remaining = Math.max(0, roundMoney(owed - prevSettled));
  const applied =
    payAmount === undefined
      ? remaining
      : Number.isFinite(payAmount)
        ? Math.min(remaining, Math.max(0, roundMoney(payAmount)))
        : 0;

  const nextSettled = Math.min(owed, roundMoney(prevSettled + applied));
  const ids = new Set(tx.reimbursement.settledByTxIds ?? []);
  if (linkedCreditTxId) ids.add(linkedCreditTxId);
  const settledByTxIds = ids.size > 0 ? Array.from(ids) : undefined;

  const isFullySettled = nextSettled >= owed - 0.005;
  const nextReimb: ReimbursementInfo = {
    ...tx.reimbursement,
    owedAmount: owed,
    settledAmount: isFullySettled ? owed : nextSettled,
    status: isFullySettled ? 'settled' : 'pending',
    settledAt: isFullySettled ? (settledDate || tx.reimbursement.settledAt || todayISODate()) : undefined,
    settledByTxIds,
  };

  return { ...tx, reimbursement: nextReimb };
}

export function applyReimbursementWriteOff(tx: Transaction): Transaction {
  if (tx.direction !== 'debit' || !tx.reimbursement) return tx;
  const owed = clampedOwed(tx);
  const settled = getSettledOwedAmount(tx);
  const nextReimb: ReimbursementInfo = {
    ...tx.reimbursement,
    owedAmount: owed,
    settledAmount: settled > 0 ? settled : undefined,
    status: 'written_off',
    settledAt: undefined,
  };
  return { ...tx, reimbursement: nextReimb };
}

export function applyReimbursementReopen(tx: Transaction): Transaction {
  if (tx.direction !== 'debit' || !tx.reimbursement) return tx;
  const owed = clampedOwed(tx);
  const nextReimb: ReimbursementInfo = {
    owedAmount: owed,
    counterparty: tx.reimbursement.counterparty.trim() || 'Someone',
    status: 'pending',
  };
  return { ...tx, reimbursement: nextReimb };
}

export function unlinkCreditFromDebit(
  debit: Transaction,
  creditId: string,
  removedCreditAmount: number,
  remainingTransactions: Transaction[],
): Transaction {
  if (!debit.reimbursement) return debit;
  const nextIds = (debit.reimbursement.settledByTxIds ?? []).filter((id) => id !== creditId);
  const nextIdSet = new Set(nextIds);
  let remainingLinkedSum = 0;
  if (nextIdSet.size > 0) {
    for (const tx of remainingTransactions) {
      if (nextIdSet.has(tx.id) && tx.direction === 'credit') {
        remainingLinkedSum += tx.amount;
      }
    }
  }
  const prevSettled = getSettledOwedAmount(debit);
  const owed = clampedOwed(debit);
  const nextSettled = Math.min(
    owed,
    Math.max(remainingLinkedSum, Math.max(0, roundMoney(prevSettled - Math.max(0, removedCreditAmount)))),
  );
  const shouldReopen =
    debit.reimbursement.status === 'settled' && nextSettled < owed - 0.005;
  return {
    ...debit,
    reimbursement: {
      ...debit.reimbursement,
      settledAmount: nextSettled > 0 ? nextSettled : undefined,
      settledByTxIds: nextIds.length > 0 ? nextIds : undefined,
      status: shouldReopen ? 'pending' : debit.reimbursement.status,
      settledAt: shouldReopen ? undefined : debit.reimbursement.settledAt,
    },
  };
}

export function cleanupReimbursementLinksOnRemoval(
  remaining: Transaction[],
  removed: Transaction[],
): Transaction[] {
  if (removed.length === 0) return remaining;
  const removedDebitIds = new Set<string>();
  const unlinkedCreditIds = new Set<string>();
  const removedCreditsByDebit = new Map<string, { ids: Set<string>; amount: number }>();

  for (const tx of removed) {
    if (tx.reimbursement) {
      removedDebitIds.add(tx.id);
      if (tx.reimbursement.settledByTxIds?.length) {
        for (const cid of tx.reimbursement.settledByTxIds) {
          unlinkedCreditIds.add(cid);
        }
      }
    }
    if (tx.settlesReimbursementTxId) {
      const entry = removedCreditsByDebit.get(tx.settlesReimbursementTxId) ?? {
        ids: new Set<string>(),
        amount: 0,
      };
      entry.ids.add(tx.id);
      entry.amount += tx.amount;
      removedCreditsByDebit.set(tx.settlesReimbursementTxId, entry);
    }
  }

  if (removedDebitIds.size === 0 && unlinkedCreditIds.size === 0 && removedCreditsByDebit.size === 0) {
    return remaining;
  }

  // First pass: unlink any remaining credits whose target debit was removed
  const out = remaining.map((tx) => {
    if (
      tx.settlesReimbursementTxId &&
      (unlinkedCreditIds.has(tx.id) || removedDebitIds.has(tx.settlesReimbursementTxId))
    ) {
      return { ...tx, settlesReimbursementTxId: undefined };
    }
    return tx;
  });

  // Second pass: recompute settled amounts on remaining debits that lost linked credit(s)
  if (removedCreditsByDebit.size > 0) {
    for (let i = 0; i < out.length; i++) {
      const tx = out[i];
      const credRemoval = removedCreditsByDebit.get(tx.id);
      if (!credRemoval || !tx.reimbursement) continue;
      const nextIds = (tx.reimbursement.settledByTxIds ?? []).filter(
        (id) => !credRemoval.ids.has(id),
      );
      const nextIdSet = new Set(nextIds);
      let remainingLinkedSum = 0;
      if (nextIdSet.size > 0) {
        for (const cand of out) {
          if (nextIdSet.has(cand.id) && cand.direction === 'credit') {
            remainingLinkedSum += cand.amount;
          }
        }
      }
      const prevSettled = getSettledOwedAmount(tx);
      const owed = clampedOwed(tx);
      const nextSettled = Math.min(
        owed,
        Math.max(remainingLinkedSum, Math.max(0, roundMoney(prevSettled - Math.max(0, credRemoval.amount)))),
      );
      const shouldReopen =
        tx.reimbursement.status === 'settled' && nextSettled < owed - 0.005;
      out[i] = {
        ...tx,
        reimbursement: {
          ...tx.reimbursement,
          settledAmount: nextSettled > 0 ? nextSettled : undefined,
          settledByTxIds: nextIds.length > 0 ? nextIds : undefined,
          status: shouldReopen ? 'pending' : tx.reimbursement.status,
          settledAt: shouldReopen ? undefined : tx.reimbursement.settledAt,
        },
      };
    }
  }

  return out;
}

export function summarizeReimbursements(
  transactions: Transaction[],
  prefs: Pick<UserPreferences, 'displayCurrency' | 'usdToInrRate'>,
): ReimbursementSummary {
  const groupMap = new Map<string, CounterpartyOwedGroup>();
  const historyItems: ReimbursementEntry[] = [];
  const recentCounterparties = new Map<string, { label: string; date: string; createdAt: string }>();
  let totalPendingDisplay = 0;
  let pendingCount = 0;
  let settledCount = 0;
  let writtenOffCount = 0;

  for (const tx of transactions) {
    if (tx.direction !== 'debit' || !tx.reimbursement) continue;
    const owedAmount = clampedOwed(tx);
    if (owedAmount <= 0) continue;

    const counterparty = tx.reimbursement.counterparty.trim() || 'Someone';
    const key = normalizeCounterpartyKey(counterparty);

    if (key && key !== 'someone') {
      const prev = recentCounterparties.get(key);
      if (
        !prev ||
        tx.date > prev.date ||
        (tx.date === prev.date && tx.createdAt > prev.createdAt)
      ) {
        recentCounterparties.set(key, { label: counterparty, date: tx.date, createdAt: tx.createdAt });
      }
    }

    const settledAmount = getSettledOwedAmount(tx);
    const remainingOwed = getRemainingOwedAmount(tx);
    const remainingDisplay = convertAmount(
      remainingOwed,
      tx.currency,
      prefs.displayCurrency,
      prefs.usdToInrRate,
    );
    const entry: ReimbursementEntry = {
      tx,
      reimbursement: { ...tx.reimbursement, counterparty, owedAmount },
      owedAmount,
      settledAmount,
      remainingOwed,
      remainingDisplay,
      effectiveSpend: getEffectiveSpendAmount(tx),
    };

    if (tx.reimbursement.status === 'pending' && remainingOwed > 0) {
      pendingCount += 1;
      totalPendingDisplay += remainingDisplay;
      let group = groupMap.get(key);
      if (!group) {
        group = {
          key,
          counterparty,
          totalRemainingDisplay: 0,
          currencies: [],
          items: [],
        };
        groupMap.set(key, group);
      }
      group.totalRemainingDisplay += remainingDisplay;
      if (!group.currencies.includes(tx.currency)) group.currencies.push(tx.currency);
      group.items.push(entry);
    } else if (tx.reimbursement.status === 'settled') {
      settledCount += 1;
      historyItems.push(entry);
    } else if (tx.reimbursement.status === 'written_off') {
      writtenOffCount += 1;
      historyItems.push(entry);
    }
  }

  const byCounterparty = Array.from(groupMap.values())
    .map((g) => ({
      ...g,
      totalRemainingDisplay: roundMoney(g.totalRemainingDisplay),
      items: g.items.sort(
        (a, b) => b.tx.date.localeCompare(a.tx.date) || b.tx.createdAt.localeCompare(a.tx.createdAt),
      ),
    }))
    .sort((a, b) => b.totalRemainingDisplay - a.totalRemainingDisplay);

  historyItems.sort((a, b) => {
    const aDate = a.reimbursement.settledAt ?? a.tx.date;
    const bDate = b.reimbursement.settledAt ?? b.tx.date;
    return bDate.localeCompare(aDate) || b.tx.createdAt.localeCompare(a.tx.createdAt);
  });

  const knownCounterparties = Array.from(recentCounterparties.values())
    .sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt))
    .map((item) => item.label);

  return {
    totalPendingDisplay: roundMoney(totalPendingDisplay),
    pendingCount,
    settledCount,
    writtenOffCount,
    byCounterparty,
    historyItems,
    knownCounterparties,
  };
}

function matchesCounterpartyInText(counterparty: string, haystack: string): boolean {
  const norm = normalizeCounterpartyKey(counterparty);
  if (norm.length < 2 || norm === 'someone') return false;
  const hay = haystack.toLowerCase();
  if (hay.includes(norm)) return true;
  // Also match first token when it is a distinctive name (e.g. "Alex Kumar" -> "alex")
  const firstToken = norm.split(' ')[0];
  if (firstToken && firstToken.length >= 3) {
    const escaped = firstToken.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`, 'i').test(hay);
  }
  return false;
}

export function findReimbursementMatchesForCredit(
  credit: Pick<Transaction, 'date' | 'merchant' | 'amount' | 'currency' | 'direction' | 'note'>,
  transactions: Transaction[],
): ReimbursementCreditMatch[] {
  if (credit.direction !== 'credit' || !Number.isFinite(credit.amount) || credit.amount <= 0) {
    return [];
  }
  const creditDay = parseUtcDayNumber(credit.date);
  if (creditDay === null) return [];

  const haystack = `${credit.merchant} ${credit.note ?? ''}`;
  const matches: ReimbursementCreditMatch[] = [];

  for (const tx of transactions) {
    if (tx.direction !== 'debit' || !tx.reimbursement || tx.reimbursement.status !== 'pending') {
      continue;
    }
    if (tx.currency !== credit.currency) continue;
    const remainingOwed = getRemainingOwedAmount(tx);
    if (remainingOwed <= 0) continue;

    const debitDay = parseUtcDayNumber(tx.date);
    if (debitDay === null) continue;
    const daysDiff = creditDay - debitDay;
    if (daysDiff < -1 || daysDiff > 180) continue;

    const exactAmount = Math.abs(credit.amount - remainingOwed) <= 0.01;
    const counterpartyMatch =
      matchesCounterpartyInText(tx.reimbursement.counterparty, haystack) &&
      credit.amount <= remainingOwed + 0.01;

    let score = 0;
    let reason = '';
    if (exactAmount && counterpartyMatch) {
      score = 110;
      reason = 'Matches counterparty & amount';
    } else if (exactAmount) {
      score = 60;
      reason = 'Exact amount match';
    } else if (counterpartyMatch) {
      score = 50;
      reason = 'Matches counterparty';
    }

    if (score < 50) continue;
    if (daysDiff >= 0 && daysDiff <= 30) score += 10;

    matches.push({
      tx,
      counterparty: tx.reimbursement.counterparty.trim() || 'Someone',
      remainingOwed,
      score,
      daysDiff,
      reason,
    });
  }

  return matches.sort((a, b) => b.score - a.score || Math.abs(a.daysDiff) - Math.abs(b.daysDiff));
}
