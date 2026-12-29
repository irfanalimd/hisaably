import { buildImportHash, isGenericBankPrefix, matchesRulePattern } from '../parsers/categorizer';
import type {
  Account,
  Bucket,
  Currency,
  MerchantRule,
  ReimbursementInfo,
  SubscriptionItem,
  Transaction,
} from '../types';
import {
  convertCurrency,
  isTransferBucket,
  monthlyEquivalent,
  parseISODate,
  resolveRootBucketId,
  toISODate,
} from './analytics';

export interface SplitLegInput {
  amount: number;
  bucketId: string;
  note?: string;
}

export interface TransactionPatch {
  merchant?: string;
  date?: string;
  amount?: number;
  currency?: Currency;
  direction?: 'debit' | 'credit';
  bucketId?: string;
  accountId?: string | undefined;
  note?: string | undefined;
  isSubscription?: boolean;
  extraBucketIds?: string[] | undefined;
  reimbursement?: ReimbursementInfo | undefined;
  settlesReimbursementTxId?: string | undefined;
}

/**
 * Strips any `|split-N` suffix(es) from a transaction's importedHash to recover
 * the canonical parent statement hash, ensuring future re-imports NEVER duplicate
 * either the original unsplit row or any of its split legs.
 */
export function extractSplitBaseHash(importedHash: string): string {
  return importedHash.replace(/(?:\|split-\d+)+$/i, '');
}

/**
 * Atomically builds N split legs from a single parent transaction.
 * - Validates >= 2 legs, every amount > 0, and sum matches original within 0.01
 * - Preserves date, merchant, currency, direction, source, accountId, account, createdAt
 * - Suffixes `importedHash` with `|split-1`, `|split-2`, ...
 */
export function buildSplitTransactions(
  original: Transaction,
  legs: SplitLegInput[],
  idGenerator: () => string = () => crypto.randomUUID(),
): Transaction[] {
  if (legs.length < 2) {
    throw new Error('Split requires at least 2 legs');
  }

  let total = 0;
  for (let i = 0; i < legs.length; i++) {
    const leg = legs[i];
    if (!Number.isFinite(leg.amount) || leg.amount <= 0) {
      throw new Error(`Split leg ${i + 1} must have a positive amount`);
    }
    if (!leg.bucketId || !leg.bucketId.trim()) {
      throw new Error(`Split leg ${i + 1} must have a category`);
    }
    total += Math.round(leg.amount * 100) / 100;
  }

  const expected = Math.round(original.amount * 100) / 100;
  if (Math.abs(total - expected) > 0.01 + 1e-9) {
    throw new Error(
      `Split amounts (${total.toFixed(2)}) must equal original amount (${expected.toFixed(2)})`,
    );
  }

  const baseHash =
    original.importedHash ||
    buildImportHash(
      original.date,
      original.amount,
      original.currency,
      original.merchant,
      original.direction,
      1,
    );

  return legs.map((leg, idx) => {
    const roundedAmount = Math.round(leg.amount * 100) / 100;
    const trimmedNote =
      leg.note !== undefined ? leg.note.trim() || undefined : original.note;
    return {
      id: idGenerator(),
      date: original.date,
      merchant: original.merchant,
      amount: roundedAmount,
      currency: original.currency,
      direction: original.direction,
      bucketId: leg.bucketId,
      extraBucketIds: undefined,
      source: original.source,
      accountId: original.accountId,
      account: original.account,
      note: trimmedNote,
      isSubscription: leg.bucketId === 'subscriptions',
      importedHash: `${baseHash}|split-${idx + 1}`,
      createdAt: original.createdAt,
    };
  });
}

/**
 * Applies a partial edit cleanly to a Transaction while preserving its importedHash
 * and keeping primary/cross-category tags collision-free.
 */
export function applyTransactionPatch(
  tx: Transaction,
  patch: TransactionPatch,
): Transaction {
  const next: Transaction = { ...tx };

  if (patch.merchant !== undefined) {
    const trimmed = patch.merchant.trim();
    if (trimmed) next.merchant = trimmed;
  }
  if (patch.date !== undefined && /^\d{4}-\d{2}-\d{2}$/.test(patch.date)) {
    next.date = patch.date;
  }
  if (patch.amount !== undefined && Number.isFinite(patch.amount) && patch.amount > 0) {
    next.amount = Math.round(patch.amount * 100) / 100;
  }
  if (patch.currency !== undefined) {
    next.currency = patch.currency;
  }
  if (patch.direction !== undefined) {
    next.direction = patch.direction;
  }
  if (patch.bucketId !== undefined && patch.bucketId.trim()) {
    next.bucketId = patch.bucketId;
  }
  if ('accountId' in patch) {
    next.accountId = patch.accountId || undefined;
  }
  if ('note' in patch) {
    next.note = patch.note?.trim() || undefined;
  }
  if (patch.isSubscription !== undefined) {
    next.isSubscription = patch.isSubscription;
  } else if (patch.bucketId !== undefined && patch.bucketId === 'subscriptions') {
    next.isSubscription = true;
  }
  if ('extraBucketIds' in patch) {
    const cleaned = (patch.extraBucketIds ?? []).filter((id) => id && id !== next.bucketId);
    next.extraBucketIds = cleaned.length > 0 ? Array.from(new Set(cleaned)) : undefined;
  } else if (next.extraBucketIds?.length) {
    const filtered = next.extraBucketIds.filter((id) => id !== next.bucketId);
    next.extraBucketIds = filtered.length > 0 ? filtered : undefined;
  }
  if ('reimbursement' in patch) {
    next.reimbursement = patch.reimbursement ? { ...patch.reimbursement } : undefined;
  }
  if ('settlesReimbursementTxId' in patch) {
    next.settlesReimbursementTxId = patch.settlesReimbursementTxId || undefined;
  }

  // Enforce reimbursement direction and clamping invariants
  if (next.direction !== 'debit') {
    next.reimbursement = undefined;
  }
  if (next.direction !== 'credit') {
    next.settlesReimbursementTxId = undefined;
  }
  if (next.reimbursement) {
    const rawOwed = Number.isFinite(next.reimbursement.owedAmount)
      ? next.reimbursement.owedAmount
      : 0;
    const clampedOwed = Math.min(next.amount, Math.max(0, Math.round(rawOwed * 100) / 100));
    if (clampedOwed <= 0) {
      next.reimbursement = undefined;
    } else {
      const counterparty = next.reimbursement.counterparty.trim() || 'Someone';
      const rawSettled = Number.isFinite(next.reimbursement.settledAmount)
        ? (next.reimbursement.settledAmount as number)
        : 0;
      let clampedSettled = Math.min(clampedOwed, Math.max(0, Math.round(rawSettled * 100) / 100));
      let status = next.reimbursement.status;
      if (status === 'pending' && clampedSettled >= clampedOwed - 0.005) {
        status = 'settled';
        clampedSettled = clampedOwed;
      } else if (status === 'settled' && next.reimbursement.settledAmount === undefined) {
        clampedSettled = clampedOwed;
      } else if (status === 'settled' && clampedSettled < clampedOwed - 0.005) {
        status = 'pending';
      }
      const nextReimb: ReimbursementInfo = {
        ...next.reimbursement,
        owedAmount: clampedOwed,
        counterparty,
        status,
        settledAmount: clampedSettled > 0 ? clampedSettled : next.reimbursement.settledAmount !== undefined ? 0 : undefined,
        settledAt: status === 'settled' ? next.reimbursement.settledAt : undefined,
      };
      if (next.reimbursement.settledByTxIds) {
        nextReimb.settledByTxIds = Array.from(new Set(next.reimbursement.settledByTxIds.filter(Boolean)));
        if (nextReimb.settledByTxIds.length === 0) delete nextReimb.settledByTxIds;
      }
      next.reimbursement = nextReimb;
    }
  }

  return next;
}

export function normalizeMerchantPattern(raw: string): string {
  return raw.trim().toLowerCase().replace(/\s+/g, ' ');
}

export function suggestMerchantPattern(merchant: string): string {
  const cleaned = merchant
    .trim()
    .toLowerCase()
    .replace(/^(pmnt sent \d{4}|payment sent \d{4}|checkcard \d{4}|purchase \d{4})\s+/i, '')
    .replace(/[^a-z0-9\s.'&+-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const tokens = cleaned.split(' ').filter(Boolean);
  const candidate = tokens.length <= 2 ? cleaned : tokens.slice(0, 2).join(' ');
  if (isGenericBankPrefix(candidate)) {
    return tokens.slice(0, 4).join(' ');
  }
  return candidate;
}

export function countRuleMatches(
  rule: MerchantRule,
  transactions: Transaction[],
  bucketMap: Map<string, Bucket>,
): number {
  const pattern = normalizeMerchantPattern(rule.pattern);
  if (!pattern) return 0;
  let count = 0;
  for (const tx of transactions) {
    if (isTransferBucket(tx.bucketId, bucketMap)) continue;
    const haystack = `${tx.merchant} ${tx.note ?? ''}`.toLowerCase().trim();
    if (matchesRulePattern(haystack, pattern)) {
      count++;
    }
  }
  return count;
}

/**
 * Applies user's custom merchant rules in priority order across all non-transfer
 * transactions. Mutates matching transactions in place and returns count updated.
 */
export function applyMerchantRulesToTransactions(
  transactions: Transaction[],
  rules: MerchantRule[],
  bucketMap: Map<string, Bucket>,
): number {
  const activeRules = rules
    .map((r) => ({ ...r, pattern: normalizeMerchantPattern(r.pattern) }))
    .filter((r) => r.pattern.length > 0 && r.bucketId);

  if (activeRules.length === 0) return 0;

  let updated = 0;
  for (const tx of transactions) {
    if (isTransferBucket(tx.bucketId, bucketMap)) continue;
    const haystack = `${tx.merchant} ${tx.note ?? ''}`.toLowerCase().trim();

    for (const rule of activeRules) {
      if (!matchesRulePattern(haystack, rule.pattern)) continue;
      const nextIsSub = Boolean(rule.isSubscription || rule.bucketId === 'subscriptions');
      const changed =
        tx.bucketId !== rule.bucketId || Boolean(tx.isSubscription) !== nextIsSub;

      if (changed) {
        tx.bucketId = rule.bucketId;
        tx.isSubscription = nextIsSub;
        if (tx.extraBucketIds?.length) {
          const filtered = tx.extraBucketIds.filter((id) => id !== rule.bucketId);
          tx.extraBucketIds = filtered.length > 0 ? filtered : undefined;
        }
        updated++;
      }
      break;
    }
  }
  return updated;
}

/**
 * RFC 4180 compliant CSV field escaper.
 */
export function escapeCsvField(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  const str = String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

const CSV_HEADER = [
  'Date',
  'Merchant',
  'Category',
  'Subcategory',
  'Account',
  'Source',
  'Direction',
  'Currency',
  'Amount',
  'Note',
];

/**
 * Exports ledger rows to RFC 4180 CSV with clean Category/Subcategory separation.
 */
export function exportTransactionsToCsv(
  transactions: Transaction[],
  buckets: Bucket[],
  accounts: Account[],
): string {
  const bucketMap = new Map(buckets.map((b) => [b.id, b]));
  const accountMap = new Map(accounts.map((a) => [a.id, a]));

  const lines: string[] = [CSV_HEADER.join(',')];

  for (const tx of transactions) {
    const bucket = bucketMap.get(tx.bucketId);
    let category = bucket?.name ?? tx.bucketId;
    let subcategory = '';
    if (bucket?.parentId) {
      const parent = bucketMap.get(bucket.parentId);
      if (parent) {
        category = parent.name;
        subcategory = bucket.name;
      }
    }

    const accountName =
      (tx.accountId ? accountMap.get(tx.accountId)?.name : undefined) ?? tx.account ?? '';

    const row = [
      tx.date,
      tx.merchant,
      category,
      subcategory,
      accountName,
      tx.source,
      tx.direction,
      tx.currency,
      tx.amount.toFixed(2),
      tx.note ?? '',
    ];

    lines.push(row.map(escapeCsvField).join(','));
  }

  return lines.join('\r\n');
}

export interface CalendarDayCell {
  iso: string;
  dayOfMonth: number;
  inMonth: boolean;
  isToday: boolean;
  bills: SubscriptionItem[];
}

/**
 * Computes every occurrence of active recurring commitments within a given (year, monthIndex 0..11).
 */
export function getBillsForMonth(
  subscriptions: SubscriptionItem[],
  year: number,
  month: number,
): Map<string, SubscriptionItem[]> {
  const byDate = new Map<string, SubscriptionItem[]>();
  const daysInMonth = new Date(year, month + 1, 0).getDate();

  const pushBill = (day: number, sub: SubscriptionItem) => {
    const clamped = Math.max(1, Math.min(daysInMonth, day));
    const iso = toISODate(new Date(year, month, clamped));
    const list = byDate.get(iso) ?? [];
    list.push(sub);
    byDate.set(iso, list);
  };

  for (const sub of subscriptions) {
    if (!sub.active || !sub.nextBillDate) continue;
    const anchor = parseISODate(sub.nextBillDate);
    if (Number.isNaN(anchor.getTime())) continue;

    const anchorYear = anchor.getFullYear();
    const anchorMonth = anchor.getMonth();
    const anchorDay = anchor.getDate();

    if (sub.cadence === 'monthly') {
      pushBill(anchorDay, sub);
    } else if (sub.cadence === 'yearly') {
      if (anchorMonth === month) {
        pushBill(anchorDay, sub);
      }
    } else if (sub.cadence === 'quarterly') {
      const monthDiff = (year - anchorYear) * 12 + (month - anchorMonth);
      if (((monthDiff % 3) + 3) % 3 === 0) {
        pushBill(anchorDay, sub);
      }
    } else if (sub.cadence === 'weekly') {
      const anchorWeekday = anchor.getDay();
      for (let d = 1; d <= daysInMonth; d++) {
        if (new Date(year, month, d).getDay() === anchorWeekday) {
          pushBill(d, sub);
        }
      }
    }
  }

  return byDate;
}

/**
 * Builds a Monday–Sunday calendar grid for the given (year, monthIndex 0..11).
 */
export function buildMonthCalendarGrid(
  year: number,
  month: number,
  billsByDate: Map<string, SubscriptionItem[]>,
  todayIso: string,
): CalendarDayCell[] {
  const firstOfMonth = new Date(year, month, 1);
  // Convert JS Sun=0..Sat=6 to Mon=0..Sun=6
  const leadingEmpty = (firstOfMonth.getDay() + 6) % 7;
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const totalCells = Math.ceil((leadingEmpty + daysInMonth) / 7) * 7;

  const cells: CalendarDayCell[] = [];
  for (let i = 0; i < totalCells; i++) {
    const dt = new Date(year, month, 1 - leadingEmpty + i);
    const iso = toISODate(dt);
    const inMonth = dt.getMonth() === month && dt.getFullYear() === year;
    cells.push({
      iso,
      dayOfMonth: dt.getDate(),
      inMonth,
      isToday: iso === todayIso,
      bills: inMonth ? (billsByDate.get(iso) ?? []) : [],
    });
  }
  return cells;
}

export interface RecurringBurnSummary {
  subscriptionsMonthly: number;
  fixedBillsMonthly: number;
  totalMonthlyFixed: number;
  totalYearlyFixed: number;
  subscriptionsCount: number;
  fixedBillsCount: number;
  activeCount: number;
}

/**
 * Segregates active recurring burn into:
 * Subscriptions + Fixed Bills & EMIs = Total Monthly Fixed (zero double-counting).
 */
export function summarizeRecurringBurn(
  subscriptions: SubscriptionItem[],
  bucketMap: Map<string, Bucket>,
  displayCurrency: Currency,
  usdToInrRate: number,
): RecurringBurnSummary {
  let subscriptionsMonthly = 0;
  let fixedBillsMonthly = 0;
  let subscriptionsCount = 0;
  let fixedBillsCount = 0;

  for (const sub of subscriptions) {
    if (!sub.active) continue;
    const monthlyDisplay = convertCurrency(
      monthlyEquivalent(sub),
      sub.currency,
      displayCurrency,
      usdToInrRate,
    );
    const rootId = resolveRootBucketId(sub.bucketId || 'subscriptions', bucketMap);
    const rootBucket = bucketMap.get(rootId);
    const isSub = rootId === 'subscriptions' || rootBucket?.kind === 'subscription';

    if (isSub) {
      subscriptionsMonthly += monthlyDisplay;
      subscriptionsCount++;
    } else {
      fixedBillsMonthly += monthlyDisplay;
      fixedBillsCount++;
    }
  }

  const totalMonthlyFixed = subscriptionsMonthly + fixedBillsMonthly;
  return {
    subscriptionsMonthly,
    fixedBillsMonthly,
    totalMonthlyFixed,
    totalYearlyFixed: totalMonthlyFixed * 12,
    subscriptionsCount,
    fixedBillsCount,
    activeCount: subscriptionsCount + fixedBillsCount,
  };
}
