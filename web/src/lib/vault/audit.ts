import type { Bucket, Currency, Transaction, UserPreferences } from '../types';
import { classifyCashflowRole, convertCurrency } from './analytics';
import { getEffectiveSpendAmount } from './reimbursements';

export interface MonthlyCashflowRow {
  monthKey: string; // YYYY-MM
  label: string; // e.g. "Mar 2026"
  earned: number;
  spent: number;
  invested: number;
  net: number;
  savingsRate: number | null; // (earned - spent) / earned * 100 when earned > 0, else null
  txCount: number;
}

export interface MonthlyCashflowTable {
  rows: MonthlyCashflowRow[];
  totals: {
    earned: number;
    spent: number;
    invested: number;
    net: number;
    savingsRate: number | null;
  };
  averages: {
    earned: number;
    spent: number;
    invested: number;
    net: number;
  };
}

export interface DuplicateGroup {
  id: string;
  merchant: string;
  amount: number;
  currency: Currency;
  direction: 'debit' | 'credit';
  transactions: Transaction[];
}

const MONTH_KEY_RE = /^(\d{4})-(\d{2})$/;
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const OCCURRENCE_SUFFIX_RE = /#(\d+)$/;

export function formatMonthLabel(monthKey: string): string {
  const m = MONTH_KEY_RE.exec(monthKey);
  if (!m) return monthKey;
  const year = Number(m[1]);
  const monthIdx = Number(m[2]) - 1;
  if (monthIdx < 0 || monthIdx > 11) return monthKey;
  return new Date(year, monthIdx, 1).toLocaleDateString('en-US', {
    month: 'short',
    year: 'numeric',
  });
}

export function getAvailableMonths(
  transactions: Transaction[],
): { key: string; label: string }[] {
  const keys = new Set<string>();
  for (const tx of transactions) {
    const key = tx.date.slice(0, 7);
    if (MONTH_KEY_RE.test(key)) {
      keys.add(key);
    }
  }
  return Array.from(keys)
    .sort((a, b) => b.localeCompare(a))
    .map((key) => ({ key, label: formatMonthLabel(key) }));
}

/**
 * Builds a month-by-month cashflow breakdown (newest month first, only months with activity,
 * up to `monthsBack`). Uses `classifyCashflowRole()` for zero double-counting:
 * - transfers excluded
 * - card/expense refunds offset spend
 * - investment contributions tracked cleanly under `invested`
 */
export function buildMonthlyCashflowTable(
  transactions: Transaction[],
  buckets: Bucket[],
  prefs: Pick<UserPreferences, 'displayCurrency' | 'usdToInrRate'>,
  monthsBack = 12,
): MonthlyCashflowTable {
  const bucketMap = new Map(buckets.map((b) => [b.id, b]));
  const byMonth = new Map<
    string,
    { earned: number; spent: number; invested: number; txCount: number }
  >();

  for (const tx of transactions) {
    const monthKey = tx.date.slice(0, 7);
    if (!MONTH_KEY_RE.test(monthKey)) continue;

    const role = classifyCashflowRole(tx, bucketMap);
    if (role === 'transfer') continue;

    let agg = byMonth.get(monthKey);
    if (!agg) {
      agg = { earned: 0, spent: 0, invested: 0, txCount: 0 };
      byMonth.set(monthKey, agg);
    }

    const val = convertCurrency(
      tx.amount,
      tx.currency,
      prefs.displayCurrency,
      prefs.usdToInrRate,
    );

    if (role === 'investment') {
      agg.invested += tx.direction === 'debit' ? val : -val;
      agg.txCount += 1;
    } else if (role === 'income') {
      agg.earned += val;
      agg.txCount += 1;
    } else if (role === 'refund') {
      agg.spent -= val;
      agg.txCount += 1;
    } else {
      const eff = getEffectiveSpendAmount(tx);
      if (eff > 0) {
        agg.spent += convertCurrency(
          eff,
          tx.currency,
          prefs.displayCurrency,
          prefs.usdToInrRate,
        );
        agg.txCount += 1;
      }
    }
  }

  const limit = Math.max(0, Math.floor(monthsBack));
  const sortedKeys = Array.from(byMonth.keys())
    .sort((a, b) => b.localeCompare(a))
    .slice(0, limit);

  const rows: MonthlyCashflowRow[] = sortedKeys.map((monthKey) => {
    const agg = byMonth.get(monthKey)!;
    const earned = Math.max(0, agg.earned);
    const spent = Math.max(0, agg.spent);
    const invested = Math.max(0, agg.invested);
    const net = earned - spent;
    const savingsRate = earned > 0 ? (net / earned) * 100 : null;
    return {
      monthKey,
      label: formatMonthLabel(monthKey),
      earned,
      spent,
      invested,
      net,
      savingsRate,
      txCount: agg.txCount,
    };
  });

  let totalEarned = 0;
  let totalSpent = 0;
  let totalInvested = 0;
  for (const row of rows) {
    totalEarned += row.earned;
    totalSpent += row.spent;
    totalInvested += row.invested;
  }

  const totalNet = totalEarned - totalSpent;
  const totalSavingsRate = totalEarned > 0 ? (totalNet / totalEarned) * 100 : null;
  const count = rows.length;

  return {
    rows,
    totals: {
      earned: totalEarned,
      spent: totalSpent,
      invested: totalInvested,
      net: totalNet,
      savingsRate: totalSavingsRate,
    },
    averages: {
      earned: count > 0 ? totalEarned / count : 0,
      spent: count > 0 ? totalSpent / count : 0,
      invested: count > 0 ? totalInvested / count : 0,
      net: count > 0 ? totalNet / count : 0,
    },
  };
}

function parseUtcDayNumber(iso: string): number | null {
  const m = ISO_DATE_RE.exec(iso);
  if (!m) return null;
  const utcMs = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Math.floor(utcMs / 86_400_000);
}

function normalizeMerchantKey(merchant: string): string {
  return merchant.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function isSplitHash(hash?: string): boolean {
  return Boolean(hash && /\|split-\d+/i.test(hash));
}

function parseHashOccurrence(hash?: string): { base: string; occ: number } | null {
  if (!hash) return null;
  const trimmed = hash.trim();
  if (!trimmed) return null;
  const match = OCCURRENCE_SUFFIX_RE.exec(trimmed);
  if (match) {
    return {
      base: trimmed.slice(0, match.index),
      occ: Number(match[1]),
    };
  }
  return { base: trimmed, occ: 1 };
}

function isIntentionalOccurrencePair(a: Transaction, b: Transaction): boolean {
  const pa = parseHashOccurrence(a.importedHash);
  const pb = parseHashOccurrence(b.importedHash);
  if (!pa || !pb) return false;
  return pa.base === pb.base && pa.occ !== pb.occ;
}

/**
 * Flags potential accidental duplicate transactions:
 * - Same direction, same currency, identical amount (within 0.01)
 * - Normalized merchant match
 * - Dates within 1 calendar day of each other
 *
 * Strictly EXCLUDES:
 * - Intentional multi-occurrence pairs with different `importedHash` occurrence suffixes (`#2`, `#3`)
 * - Atomic split legs containing `|split-` in `importedHash`
 */
export function findPotentialDuplicates(transactions: Transaction[]): DuplicateGroup[] {
  type Entry = {
    tx: Transaction;
    dayNum: number;
    normMerchant: string;
  };

  const buckets = new Map<string, Entry[]>();
  for (const tx of transactions) {
    if (isSplitHash(tx.importedHash)) continue;
    const dayNum = parseUtcDayNumber(tx.date);
    if (dayNum === null) continue;
    const normMerchant = normalizeMerchantKey(tx.merchant);
    if (!normMerchant) continue;

    const key = `${tx.direction}|${tx.currency}|${normMerchant}`;
    let arr = buckets.get(key);
    if (!arr) {
      arr = [];
      buckets.set(key, arr);
    }
    arr.push({ tx, dayNum, normMerchant });
  }

  const groups: DuplicateGroup[] = [];

  for (const entries of buckets.values()) {
    if (entries.length < 2) continue;

    // Sort by date ascending for predictable pairing
    entries.sort((a, b) => a.dayNum - b.dayNum || a.tx.id.localeCompare(b.tx.id));

    const n = entries.length;
    const parent = Array.from({ length: n }, (_, i) => i);
    const members: number[][] = Array.from({ length: n }, (_, i) => [i]);

    const find = (x: number): number => {
      while (parent[x] !== x) {
        parent[x] = parent[parent[x]];
        x = parent[x];
      }
      return x;
    };

    const canMerge = (ra: number, rb: number): boolean => {
      for (const ia of members[ra]) {
        for (const ib of members[rb]) {
          if (isIntentionalOccurrencePair(entries[ia].tx, entries[ib].tx)) {
            return false;
          }
        }
      }
      return true;
    };

    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        if (entries[j].dayNum - entries[i].dayNum > 1) break;
        if (Math.abs(entries[i].tx.amount - entries[j].tx.amount) > 0.01 + 1e-9) continue;
        if (isIntentionalOccurrencePair(entries[i].tx, entries[j].tx)) continue;

        const ri = find(i);
        const rj = find(j);
        if (ri !== rj && canMerge(ri, rj)) {
          parent[rj] = ri;
          members[ri].push(...members[rj]);
          members[rj] = [];
        }
      }
    }

    for (let i = 0; i < n; i++) {
      if (parent[i] !== i || members[i].length < 2) continue;
      const txs = members[i]
        .map((idx) => entries[idx].tx)
        .sort(
          (a, b) =>
            b.date.localeCompare(a.date) ||
            b.createdAt.localeCompare(a.createdAt) ||
            a.id.localeCompare(b.id),
        );
      const stableId = txs
        .map((t) => t.id)
        .slice()
        .sort()
        .join('|');
      const rep = txs[0];
      groups.push({
        id: stableId,
        merchant: rep.merchant,
        amount: rep.amount,
        currency: rep.currency,
        direction: rep.direction,
        transactions: txs,
      });
    }
  }

  groups.sort(
    (a, b) =>
      b.transactions[0].date.localeCompare(a.transactions[0].date) ||
      b.amount - a.amount ||
      a.id.localeCompare(b.id),
  );

  return groups;
}
