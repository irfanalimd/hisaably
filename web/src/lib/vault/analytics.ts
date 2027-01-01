import type {
  Account,
  Bucket,
  Currency,
  InvestmentActivity,
  InvestmentHolding,
  MarketPriceSeries,
  NetWorthAccount,
  PreciousMetalLot,
  SubscriptionItem,
  Transaction,
  UserPreferences,
  WindowMode,
} from '../types';
import { summarizePreciousMetalsValue } from './metalsAnalytics';
import { getEffectiveSpendAmount } from './reimbursements';

export function convertCurrency(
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

export function formatMoney(
  amount: number,
  currency: Currency,
  opts: { compact?: boolean; decimals?: number } = {},
): string {
  const locale = currency === 'INR' ? 'en-IN' : 'en-US';
  const decimals = opts.decimals ?? (Math.abs(amount) >= 1000 && currency === 'INR' ? 0 : 2);
  try {
    return new Intl.NumberFormat(locale, {
      style: 'currency',
      currency,
      notation: opts.compact ? 'compact' : 'standard',
      maximumFractionDigits: opts.compact ? 1 : decimals,
      minimumFractionDigits: opts.compact ? 0 : decimals,
    }).format(amount);
  } catch {
    const sym = currency === 'INR' ? '₹' : '$';
    return `${sym}${amount.toFixed(decimals)}`;
  }
}

export function toISODate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function parseISODate(iso: string): Date {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}

export interface DateRange {
  start: string; // YYYY-MM-DD inclusive
  end: string; // YYYY-MM-DD inclusive
  label: string;
  days: number;
}

/**
 * Computes the active spending window:
 * - Rolling windows: 7D, 14D, 30D, 90D, or custom N days
 * - Custom monthly billing cycle (e.g., 25th -> 24th)
 * - YTD (Calendar Year Jan 1 -> today)
 * - FY (Indian Financial Year Apr 1 -> today)
 */
export function resolveDateRange(
  mode: WindowMode,
  prefs: Pick<UserPreferences, 'billingCycleStartDay' | 'customRollingDays'>,
  now = new Date(),
): DateRange {
  const endDate = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const end = toISODate(endDate);

  const rolling = (n: number, label: string): DateRange => {
    const startDate = new Date(endDate);
    startDate.setDate(startDate.getDate() - (n - 1));
    return { start: toISODate(startDate), end, label, days: n };
  };

  switch (mode) {
    case '7d':
      return rolling(7, 'Last 7 days');
    case '14d':
      return rolling(14, 'Last 14 days');
    case '30d':
      return rolling(30, 'Rolling 30 days');
    case '90d':
      return rolling(90, 'Rolling 90 days');
    case 'custom_days': {
      const n = Math.max(2, Math.min(365, Math.round(prefs.customRollingDays || 30)));
      return rolling(n, `Rolling ${n} days`);
    }
    case 'cycle': {
      const startDay = Math.max(1, Math.min(28, Math.round(prefs.billingCycleStartDay || 1)));
      let cycleStart: Date;
      if (endDate.getDate() >= startDay) {
        cycleStart = new Date(endDate.getFullYear(), endDate.getMonth(), startDay);
      } else {
        cycleStart = new Date(endDate.getFullYear(), endDate.getMonth() - 1, startDay);
      }
      const days = Math.max(
        1,
        Math.round((endDate.getTime() - cycleStart.getTime()) / 86_400_000) + 1,
      );
      const startStr = cycleStart.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
      return {
        start: toISODate(cycleStart),
        end,
        label: `Cycle (${startStr} – Today)`,
        days,
      };
    }
    case 'ytd': {
      const jan1 = new Date(endDate.getFullYear(), 0, 1);
      const days = Math.max(
        1,
        Math.round((endDate.getTime() - jan1.getTime()) / 86_400_000) + 1,
      );
      return {
        start: toISODate(jan1),
        end,
        label: `YTD ${endDate.getFullYear()}`,
        days,
      };
    }
    case 'fy': {
      const fyYear = endDate.getMonth() >= 3 ? endDate.getFullYear() : endDate.getFullYear() - 1;
      const apr1 = new Date(fyYear, 3, 1);
      const days = Math.max(
        1,
        Math.round((endDate.getTime() - apr1.getTime()) / 86_400_000) + 1,
      );
      return {
        start: toISODate(apr1),
        end,
        label: `FY ${fyYear}–${String(fyYear + 1).slice(-2)}`,
        days,
      };
    }
  }
}

export function filterTransactionsInRange(
  transactions: Transaction[],
  range: DateRange,
): Transaction[] {
  return transactions.filter((t) => t.date >= range.start && t.date <= range.end);
}

export interface DailySeriesPoint {
  date: string;
  label: string;
  dailySpend: number;
  cumulativeSpend: number;
}

export function buildSpendSeries(
  transactions: Transaction[],
  range: DateRange,
  prefs: Pick<UserPreferences, 'displayCurrency' | 'usdToInrRate'>,
): DailySeriesPoint[] {
  const byDay = new Map<string, number>();
  for (const t of transactions) {
    if (t.direction !== 'debit' || t.bucketId === 'transfers') continue;
    if (t.date < range.start || t.date > range.end) continue;
    const eff = getEffectiveSpendAmount(t);
    if (eff <= 0) continue;
    const val = convertCurrency(eff, t.currency, prefs.displayCurrency, prefs.usdToInrRate);
    byDay.set(t.date, (byDay.get(t.date) ?? 0) + val);
  }

  const start = parseISODate(range.start);
  const end = parseISODate(range.end);
  const points: DailySeriesPoint[] = [];
  let running = 0;

  for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
    const iso = toISODate(d);
    const daily = byDay.get(iso) ?? 0;
    running += daily;
    points.push({
      date: iso,
      label: d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
      dailySpend: daily,
      cumulativeSpend: running,
    });
  }
  return points;
}

export interface BucketBreakdownItem {
  bucket: Bucket;
  total: number;
  count: number;
  share: number; // 0..100 — sums to 100% strictly across primary categories (zero overlap)
  plannedBudget?: number;
  subcategories: {
    bucket: Bucket;
    total: number;
    count: number;
    shareOfParent: number;
  }[];
  crossTaggedCount: number; // Informational only — NEVER added into total or share
}

export function resolveRootBucketId(bucketId: string, bucketMap: Map<string, Bucket>): string {
  const b = bucketMap.get(bucketId);
  if (b?.parentId && bucketMap.has(b.parentId)) {
    return b.parentId;
  }
  return bucketId;
}

export function isTransferBucket(bucketId: string, bucketMap: Map<string, Bucket>): boolean {
  const rootId = resolveRootBucketId(bucketId, bucketMap);
  const root = bucketMap.get(rootId);
  return rootId === 'transfers' || root?.kind === 'transfer';
}

export function isIncomeBucket(bucketId: string, bucketMap: Map<string, Bucket>): boolean {
  const rootId = resolveRootBucketId(bucketId, bucketMap);
  const root = bucketMap.get(rootId);
  return rootId === 'income' || root?.kind === 'income';
}

export function isInvestmentBucket(bucketId: string, bucketMap: Map<string, Bucket>): boolean {
  const rootId = resolveRootBucketId(bucketId, bucketMap);
  const root = bucketMap.get(rootId);
  return rootId === 'investments' || root?.kind === 'investment';
}

export type CashflowRole = 'income' | 'spend' | 'refund' | 'investment' | 'transfer';

/**
 * Airtight 5-way cashflow classification (zero double-counting):
 * - Transfers & card payoffs -> 'transfer' (excluded from Earned, Spent & Invested)
 * - Brokerage / investment app contributions -> 'investment' (tracked cleanly under Invested)
 * - Credit in Income bucket (or non-card credit in Other) -> 'income'
 * - Credit in an Expense bucket (e.g. Amazon return) -> 'refund' (offsets Spent)
 * - Debit in non-transfer/non-investment bucket -> 'spend'
 */
export function classifyCashflowRole(
  tx: Transaction,
  bucketMap: Map<string, Bucket>,
  accountMap?: Map<string, Account>,
): CashflowRole {
  if (tx.settlesReimbursementTxId) return 'transfer';
  if (isTransferBucket(tx.bucketId, bucketMap)) return 'transfer';
  if (isInvestmentBucket(tx.bucketId, bucketMap)) return 'investment';
  if (tx.direction === 'credit') {
    if (isIncomeBucket(tx.bucketId, bucketMap)) return 'income';
    const linkedAcc = tx.accountId ? accountMap?.get(tx.accountId) : undefined;
    const isCardSource =
      linkedAcc?.type === 'credit_card' ||
      /\b(card|amex|sapphire|freedom|discover)\b/i.test(tx.source || '');
    if (!isCardSource && resolveRootBucketId(tx.bucketId, bucketMap) === 'other') {
      return 'income';
    }
    return 'refund';
  }
  return 'spend';
}

export interface CashflowSummary {
  earned: number;
  spent: number;
  invested: number;
  net: number;
  savingsRate: number | null; // (earned - spent) / earned, null when earned === 0
  excludedTransfers: number;
}

export function buildCashflowSummary(
  transactions: Transaction[],
  buckets: Bucket[],
  prefs: Pick<UserPreferences, 'displayCurrency' | 'usdToInrRate'>,
): CashflowSummary {
  const bucketMap = new Map(buckets.map((b) => [b.id, b]));
  let earned = 0;
  let spent = 0;
  let invested = 0;
  let excludedTransfers = 0;

  for (const t of transactions) {
    const val = convertCurrency(t.amount, t.currency, prefs.displayCurrency, prefs.usdToInrRate);
    const role = classifyCashflowRole(t, bucketMap);
    if (role === 'transfer') {
      excludedTransfers += val;
    } else if (role === 'investment') {
      invested += t.direction === 'debit' ? val : -val;
    } else if (role === 'income') {
      earned += val;
    } else if (role === 'refund') {
      spent -= val;
    } else {
      const eff = getEffectiveSpendAmount(t);
      if (eff > 0) {
        spent += convertCurrency(eff, t.currency, prefs.displayCurrency, prefs.usdToInrRate);
      }
    }
  }

  spent = Math.max(0, spent);
  invested = Math.max(0, invested);
  const net = earned - spent;
  const savingsRate = earned > 0 ? (net / earned) * 100 : null;
  return { earned, spent, invested, net, savingsRate, excludedTransfers };
}

export type CashflowGranularity = 'Daily' | 'Weekly' | 'Monthly';

export interface CashflowBucketPoint {
  key: string;
  label: string;
  rangeLabel: string;
  earned: number;
  spent: number;
  net: number;
}

function startOfWeekMonday(d: Date): Date {
  const copy = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const day = copy.getDay();
  const diff = day === 0 ? -6 : 1 - day;
  copy.setDate(copy.getDate() + diff);
  return copy;
}

/**
 * Builds an adaptive time-bucketed Earned vs. Spent vs. Net cashflow series:
 * - <= 35 days -> Daily bars
 * - 36..120 days (or early YTD/FY < 3 months) -> Weekly bars
 * - > 120 days -> Monthly bars
 */
export function buildCashflowSeries(
  transactions: Transaction[],
  buckets: Bucket[],
  range: DateRange,
  prefs: Pick<UserPreferences, 'displayCurrency' | 'usdToInrRate'>,
): { granularity: CashflowGranularity; points: CashflowBucketPoint[] } {
  const bucketMap = new Map(buckets.map((b) => [b.id, b]));
  const start = parseISODate(range.start);
  const end = parseISODate(range.end);

  const monthSpan =
    (end.getFullYear() - start.getFullYear()) * 12 + (end.getMonth() - start.getMonth()) + 1;

  let granularity: CashflowGranularity;
  if (range.days <= 35) {
    granularity = 'Daily';
  } else if (range.days <= 120 || monthSpan < 3) {
    granularity = 'Weekly';
  } else {
    granularity = 'Monthly';
  }

  const slotMap = new Map<string, CashflowBucketPoint>();
  const orderedKeys: string[] = [];

  if (granularity === 'Daily') {
    for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
      const key = toISODate(d);
      const lbl = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
      orderedKeys.push(key);
      slotMap.set(key, { key, label: lbl, rangeLabel: lbl, earned: 0, spent: 0, net: 0 });
    }
  } else if (granularity === 'Weekly') {
    for (let d = startOfWeekMonday(start); d <= end; d.setDate(d.getDate() + 7)) {
      const key = toISODate(d);
      const weekEnd = new Date(d);
      weekEnd.setDate(weekEnd.getDate() + 6);
      const clampedEnd = weekEnd > end ? end : weekEnd;
      const startLbl = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
      const endLbl = clampedEnd.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
      orderedKeys.push(key);
      slotMap.set(key, {
        key,
        label: startLbl,
        rangeLabel: `${startLbl} – ${endLbl}`,
        earned: 0,
        spent: 0,
        net: 0,
      });
    }
  } else {
    let curY = start.getFullYear();
    let curM = start.getMonth();
    while (curY < end.getFullYear() || (curY === end.getFullYear() && curM <= end.getMonth())) {
      const d = new Date(curY, curM, 1);
      const key = `${curY}-${String(curM + 1).padStart(2, '0')}`;
      const shortLbl = d.toLocaleDateString('en-US', { month: 'short' });
      const longLbl = d.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
      orderedKeys.push(key);
      slotMap.set(key, {
        key,
        label: shortLbl,
        rangeLabel: longLbl,
        earned: 0,
        spent: 0,
        net: 0,
      });
      curM++;
      if (curM > 11) {
        curM = 0;
        curY++;
      }
    }
  }

  for (const t of transactions) {
    if (t.date < range.start || t.date > range.end) continue;
    const role = classifyCashflowRole(t, bucketMap);
    if (role === 'transfer' || role === 'investment') continue;

    const val = convertCurrency(t.amount, t.currency, prefs.displayCurrency, prefs.usdToInrRate);
    let key: string;
    if (granularity === 'Daily') {
      key = t.date;
    } else if (granularity === 'Weekly') {
      key = toISODate(startOfWeekMonday(parseISODate(t.date)));
    } else {
      key = t.date.slice(0, 7);
    }

    const slot = slotMap.get(key);
    if (!slot) continue;
    if (role === 'income') slot.earned += val;
    else if (role === 'refund') slot.spent -= val;
    else {
      const eff = getEffectiveSpendAmount(t);
      if (eff > 0) {
        slot.spent += convertCurrency(eff, t.currency, prefs.displayCurrency, prefs.usdToInrRate);
      }
    }
  }

  const points = orderedKeys.map((k) => {
    const p = slotMap.get(k)!;
    p.spent = Math.max(0, p.spent);
    p.net = p.earned - p.spent;
    return p;
  });

  return { granularity, points };
}

export type PaymentRailId = 'credit_card' | 'checking_debit' | 'upi_wallet' | 'manual';

export function filterTransactionsByAccount(
  transactions: Transaction[],
  selectedAccountId: string,
  accounts: Account[],
): Transaction[] {
  if (!selectedAccountId || selectedAccountId === 'all') return transactions;
  const accMap = new Map(accounts.map((a) => [a.id, a]));

  if (selectedAccountId === 'group:credit_card') {
    return transactions.filter((t) => {
      const acc = t.accountId ? accMap.get(t.accountId) : undefined;
      return acc ? acc.type === 'credit_card' : detectPaymentRail(t) === 'credit_card';
    });
  }
  if (selectedAccountId === 'group:bank') {
    return transactions.filter((t) => {
      const acc = t.accountId ? accMap.get(t.accountId) : undefined;
      return acc
        ? acc.type === 'checking' || acc.type === 'savings'
        : detectPaymentRail(t) === 'checking_debit';
    });
  }
  if (selectedAccountId.startsWith('inst:')) {
    const instNeedle = selectedAccountId.slice(5).toLowerCase();
    return transactions.filter((t) => {
      const acc = t.accountId ? accMap.get(t.accountId) : undefined;
      if (acc) return acc.institution.toLowerCase() === instNeedle;
      return (t.source || '').toLowerCase().includes(instNeedle);
    });
  }
  return transactions.filter((t) => t.accountId === selectedAccountId);
}

export interface SpendStructureSummary {
  totalSpent: number;
  fixed: number;
  variable: number;
  fixedPct: number;
  variablePct: number;
  fixedDrivers: string[];
  byAccount: {
    id: string;
    label: string;
    color: string;
    total: number;
    share: number;
    accountId?: string;
  }[];
  rails: {
    id: PaymentRailId;
    label: string;
    color: string;
    total: number;
    share: number;
  }[];
  excludedTransfers: number;
}

const FIXED_ROOT_IDS = new Set(['housing', 'loans', 'utilities', 'subscriptions']);

export function detectPaymentRail(tx: Transaction): PaymentRailId {
  const src = (tx.source || '').toLowerCase();
  const note = (tx.note || '').toLowerCase();

  if (/\b(apple pay|gpay|phonepe|paytm|upi)\b/.test(src) || /\bupi\/(dr|cr)\b/.test(note)) {
    return 'upi_wallet';
  }
  if (/\b(card|amex|sapphire|freedom|discover|bilt)\b/.test(src)) {
    return 'credit_card';
  }
  if (/\b(checking|bank|sbi|icici|bofa|chase|citi|capital one|hdfc|statement)\b/.test(src)) {
    return 'checking_debit';
  }
  return 'manual';
}

const RAIL_META: Record<PaymentRailId, { label: string; color: string }> = {
  credit_card: { label: 'Credit Cards', color: '#3B82F6' },
  checking_debit: { label: 'Checking & Debit', color: '#10B981' },
  upi_wallet: { label: 'UPI & Wallets', color: '#F59E0B' },
  manual: { label: 'Manual & Cash', color: '#71717A' },
};

/**
 * Strictly non-overlapping spend segregation:
 * 1) Fixed / Recurring vs Variable / Discretionary
 * 2) By Payment Rail (Credit Cards vs Checking & Debit vs UPI & Wallets vs Manual)
 */
export function buildSpendStructure(
  transactions: Transaction[],
  buckets: Bucket[],
  prefs: Pick<UserPreferences, 'displayCurrency' | 'usdToInrRate'>,
  accounts: Account[] = [],
): SpendStructureSummary {
  const bucketMap = new Map(buckets.map((b) => [b.id, b]));
  const accMap = new Map(accounts.map((a) => [a.id, a]));
  let fixed = 0;
  let variable = 0;
  let excludedTransfers = 0;
  const fixedDriverSet = new Set<string>();
  const railTotals = new Map<PaymentRailId, number>();
  const accTotals = new Map<
    string,
    { label: string; color: string; total: number; accountId?: string }
  >();

  for (const t of transactions) {
    const val = convertCurrency(t.amount, t.currency, prefs.displayCurrency, prefs.usdToInrRate);
    const role = classifyCashflowRole(t, bucketMap);
    if (role === 'transfer') {
      excludedTransfers += val;
      continue;
    }
    if (role === 'income' || role === 'investment') continue;

    let signed: number;
    if (role === 'refund') {
      signed = -val;
    } else {
      const eff = getEffectiveSpendAmount(t);
      if (eff <= 0) continue;
      signed = convertCurrency(eff, t.currency, prefs.displayCurrency, prefs.usdToInrRate);
    }
    const rootId = resolveRootBucketId(t.bucketId, bucketMap);
    const isFixed = Boolean(t.isSubscription || FIXED_ROOT_IDS.has(rootId));
    if (isFixed) {
      fixed += signed;
      const bName = bucketMap.get(rootId)?.name;
      if (bName && signed > 0) fixedDriverSet.add(bName);
    } else {
      variable += signed;
    }

    const rail = detectPaymentRail(t);
    railTotals.set(rail, (railTotals.get(rail) ?? 0) + signed);

    const acc = t.accountId ? accMap.get(t.accountId) : undefined;
    const accKey = acc ? acc.id : `src:${(t.source || 'Manual').toLowerCase()}`;
    const prevAcc = accTotals.get(accKey) ?? {
      label: acc ? acc.name : (t.source || 'Manual').replace(/\s*PDF$/i, ''),
      color: acc ? acc.color : RAIL_META[rail].color,
      total: 0,
      accountId: acc?.id,
    };
    prevAcc.total += signed;
    accTotals.set(accKey, prevAcc);
  }

  fixed = Math.max(0, fixed);
  variable = Math.max(0, variable);
  const totalSpent = fixed + variable;

  const positiveAccounts = Array.from(accTotals.entries())
    .map(([id, a]) => ({ ...a, id, total: Math.max(0, a.total) }))
    .filter((a) => a.total > 0);
  const accSum = positiveAccounts.reduce((s, a) => s + a.total, 0);
  const byAccount = positiveAccounts
    .map((a) => ({
      ...a,
      share: accSum > 0 ? (a.total / accSum) * 100 : 0,
    }))
    .sort((a, b) => b.total - a.total);

  const positiveRails = (['credit_card', 'checking_debit', 'upi_wallet', 'manual'] as PaymentRailId[])
    .map((id) => ({
      id,
      label: RAIL_META[id].label,
      color: RAIL_META[id].color,
      total: Math.max(0, railTotals.get(id) ?? 0),
    }))
    .filter((r) => r.total > 0);

  const railSum = positiveRails.reduce((s, r) => s + r.total, 0);
  const rails = positiveRails
    .map((r) => ({
      ...r,
      share: railSum > 0 ? (r.total / railSum) * 100 : 0,
    }))
    .sort((a, b) => b.total - a.total);

  return {
    totalSpent,
    fixed,
    variable,
    fixedPct: totalSpent > 0 ? (fixed / totalSpent) * 100 : 0,
    variablePct: totalSpent > 0 ? (variable / totalSpent) * 100 : 0,
    fixedDrivers: Array.from(fixedDriverSet),
    byAccount,
    rails,
    excludedTransfers,
  };
}

export function getBucketDisplayPath(bucketId: string, bucketMap: Map<string, Bucket>): string {
  const b = bucketMap.get(bucketId);
  if (!b) return bucketId;
  if (b.parentId) {
    const parent = bucketMap.get(b.parentId);
    if (parent) return `${parent.name} / ${b.name}`;
  }
  return b.name;
}

/**
 * Checks if a transaction matches a selected category or subcategory filter.
 * - Matches primary bucketId OR any child subcategory when filtering by a parent category.
 * - Also matches extraBucketIds (cross-category tags) and flags whether it was a secondary match.
 */
export function matchTransactionBucket(
  tx: Transaction,
  filterBucketId: string,
  bucketMap: Map<string, Bucket>,
): { matched: boolean; isSecondary: boolean } {
  if (filterBucketId === 'all') return { matched: true, isSecondary: false };

  const primaryRoot = resolveRootBucketId(tx.bucketId, bucketMap);
  if (tx.bucketId === filterBucketId || primaryRoot === filterBucketId) {
    return { matched: true, isSecondary: false };
  }

  for (const extraId of tx.extraBucketIds ?? []) {
    const extraRoot = resolveRootBucketId(extraId, bucketMap);
    if (extraId === filterBucketId || extraRoot === filterBucketId) {
      return { matched: true, isSecondary: true };
    }
  }

  return { matched: false, isSecondary: false };
}

/**
 * Builds a STRICTLY NON-OVERLAPPING hierarchical category breakdown.
 * Every debit transaction is counted EXACTLY ONCE under its authoritative Primary Category
 * (rolling subcategories cleanly into their parent). Secondary/cross-category tags (`extraBucketIds`)
 * are NEVER added into chart totals so plots and percentages always sum cleanly to 100%.
 */
export function buildBucketBreakdown(
  transactions: Transaction[],
  buckets: Bucket[],
  prefs: Pick<UserPreferences, 'displayCurrency' | 'usdToInrRate'>,
): BucketBreakdownItem[] {
  const bucketMap = new Map(buckets.map((b) => [b.id, b]));
  const rootTotals = new Map<
    string,
    {
      total: number;
      count: number;
      subs: Map<string, { total: number; count: number }>;
      crossTaggedCount: number;
    }
  >();

  let grandTotal = 0;

  for (const t of transactions) {
    const role = classifyCashflowRole(t, bucketMap);
    if (role !== 'spend' && role !== 'refund') continue;
    let val: number;
    if (role === 'refund') {
      val = -convertCurrency(t.amount, t.currency, prefs.displayCurrency, prefs.usdToInrRate);
    } else {
      const eff = getEffectiveSpendAmount(t);
      if (eff <= 0) continue;
      val = convertCurrency(eff, t.currency, prefs.displayCurrency, prefs.usdToInrRate);
    }

    const rootId = resolveRootBucketId(t.bucketId, bucketMap);
    let agg = rootTotals.get(rootId);
    if (!agg) {
      agg = { total: 0, count: 0, subs: new Map(), crossTaggedCount: 0 };
      rootTotals.set(rootId, agg);
    }
    agg.total += val;
    if (role === 'spend') agg.count += 1;

    if (t.bucketId !== rootId) {
      const subPrev = agg.subs.get(t.bucketId) ?? { total: 0, count: 0 };
      agg.subs.set(t.bucketId, {
        total: subPrev.total + val,
        count: subPrev.count + (role === 'spend' ? 1 : 0),
      });
    }

    // Track informational cross-tag counts without ever inflating totals
    if (role === 'spend') {
      const seenExtraRoots = new Set<string>();
      for (const extraId of t.extraBucketIds ?? []) {
        const extraRoot = resolveRootBucketId(extraId, bucketMap);
        if (extraRoot !== rootId && !seenExtraRoots.has(extraRoot)) {
          seenExtraRoots.add(extraRoot);
          let extraAgg = rootTotals.get(extraRoot);
          if (!extraAgg) {
            extraAgg = { total: 0, count: 0, subs: new Map(), crossTaggedCount: 0 };
            rootTotals.set(extraRoot, extraAgg);
          }
          extraAgg.crossTaggedCount += 1;
        }
      }
    }
  }

  for (const agg of rootTotals.values()) {
    if (agg.total > 0) grandTotal += agg.total;
  }

  const items: BucketBreakdownItem[] = [];
  for (const [rootId, agg] of rootTotals.entries()) {
    if (agg.total <= 0) continue; // Only include buckets with primary spend in non-overlapping chart
    const bucket = bucketMap.get(rootId) ?? {
      id: rootId,
      name: rootId,
      color: '#71717A',
      icon: 'circle-dot',
      kind: 'expense',
    };

    const subcategories = Array.from(agg.subs.entries())
      .map(([subId, subAgg]) => {
        const subBucket = bucketMap.get(subId) ?? {
          id: subId,
          name: subId,
          color: bucket.color,
          icon: bucket.icon,
          kind: bucket.kind,
          parentId: rootId,
        };
        return {
          bucket: subBucket,
          total: subAgg.total,
          count: subAgg.count,
          shareOfParent: agg.total > 0 ? (subAgg.total / agg.total) * 100 : 0,
        };
      })
      .sort((a, b) => b.total - a.total);

    const plannedBudget =
      bucket.monthlyBudget && bucket.monthlyBudget > 0
        ? convertCurrency(
            bucket.monthlyBudget,
            bucket.budgetCurrency ?? prefs.displayCurrency,
            prefs.displayCurrency,
            prefs.usdToInrRate,
          )
        : undefined;

    items.push({
      bucket,
      total: agg.total,
      count: agg.count,
      share: grandTotal > 0 ? (agg.total / grandTotal) * 100 : 0,
      plannedBudget,
      subcategories,
      crossTaggedCount: agg.crossTaggedCount,
    });
  }

  items.sort((a, b) => b.total - a.total);
  return items;
}

export function monthlyEquivalent(sub: SubscriptionItem): number {
  switch (sub.cadence) {
    case 'weekly':
      return (sub.amount * 52) / 12;
    case 'quarterly':
      return sub.amount / 3;
    case 'yearly':
      return sub.amount / 12;
    case 'monthly':
    default:
      return sub.amount;
  }
}

export function summarizePortfolio(
  holdings: InvestmentHolding[],
  prefs: Pick<UserPreferences, 'displayCurrency' | 'usdToInrRate'>,
) {
  let marketValue = 0;
  let costBasis = 0;
  const byClass = new Map<string, number>();

  for (const h of holdings) {
    const mv = convertCurrency(h.marketValue, h.currency, prefs.displayCurrency, prefs.usdToInrRate);
    const cb = convertCurrency(h.costBasis, h.currency, prefs.displayCurrency, prefs.usdToInrRate);
    marketValue += mv;
    costBasis += cb;
    byClass.set(h.assetClass, (byClass.get(h.assetClass) ?? 0) + mv);
  }

  const gain = marketValue - costBasis;
  const gainPct = costBasis > 0 ? (gain / costBasis) * 100 : 0;

  const allocation = Array.from(byClass.entries())
    .map(([assetClass, value]) => ({
      assetClass,
      value,
      share: marketValue > 0 ? (value / marketValue) * 100 : 0,
    }))
    .sort((a, b) => b.value - a.value);

  return { marketValue, costBasis, gain, gainPct, allocation };
}

/**
 * Computes ending uninvested cash balance per broker from imported brokerage activity logs,
 * matching analyzePortfolio() exactly (including implied deposits for trade-only CSVs).
 */
export function computeBrokerageCashByBroker(
  activities: InvestmentActivity[],
  prefs: Pick<UserPreferences, 'displayCurrency' | 'usdToInrRate'>,
): Map<string, number> {
  const byBroker = new Map<string, InvestmentActivity[]>();
  for (const act of activities) {
    const key = (act.broker || 'Robinhood').trim() || 'Robinhood';
    const list = byBroker.get(key);
    if (list) list.push(act);
    else byBroker.set(key, [act]);
  }

  const cashByBroker = new Map<string, number>();
  for (const [broker, acts] of byBroker.entries()) {
    const hasExplicitDeposits = acts.some((e) => e.kind === 'deposit');
    let cash = 0;
    for (const e of acts) {
      if (e.kind === 'shares_in' || e.kind === 'split') continue;
      if (!hasExplicitDeposits && (e.kind === 'buy' || e.kind === 'sell')) {
        // Trade-only CSVs synthesize an opposing deposit for each buy/sell, netting cash to 0 for trades
        continue;
      }
      cash += convertCurrency(e.amount, e.currency, prefs.displayCurrency, prefs.usdToInrRate);
    }
    cashByBroker.set(broker, Math.round(cash * 100) / 100);
  }
  return cashByBroker;
}

export function summarizeNetWorth(
  manualAccounts: NetWorthAccount[],
  holdings: InvestmentHolding[],
  prefs: Pick<UserPreferences, 'displayCurrency' | 'usdToInrRate'>,
  linkedAccounts: Account[] = [],
  investmentActivities: InvestmentActivity[] = [],
  metalLots: PreciousMetalLot[] = [],
  marketPrices?: Record<string, MarketPriceSeries>,
) {
  let assets = 0;
  let liabilities = 0;

  const trackedBrokers = new Set<string>();
  for (const h of holdings) {
    if (h.broker) trackedBrokers.add(h.broker.trim().toLowerCase());
  }
  for (const a of investmentActivities) {
    if (a.broker) trackedBrokers.add(a.broker.trim().toLowerCase());
  }

  for (const a of manualAccounts) {
    const val = convertCurrency(a.balance, a.currency, prefs.displayCurrency, prefs.usdToInrRate);
    if (a.kind === 'asset') assets += val;
    else liabilities += val;
  }

  let unrepresentedBrokerageAssets = 0;
  for (const acc of linkedAccounts) {
    if (acc.archived || acc.includeInNetWorth === false || typeof acc.currentBalance !== 'number') {
      continue;
    }
    const val = convertCurrency(acc.currentBalance, acc.currency, prefs.displayCurrency, prefs.usdToInrRate);
    if (acc.type === 'credit_card' || acc.type === 'loan') {
      liabilities += val;
    } else if (acc.type === 'brokerage') {
      // Include manual brokerage account balance only if that broker isn't already tracked via holdings/activities
      const instKey = (acc.institution || acc.name).trim().toLowerCase();
      if (!trackedBrokers.has(instKey)) {
        unrepresentedBrokerageAssets += val;
      }
    } else {
      assets += val;
    }
  }

  const portfolio = summarizePortfolio(holdings, prefs);
  const cashByBroker = computeBrokerageCashByBroker(investmentActivities, prefs);
  let brokerageCash = 0;
  for (const c of cashByBroker.values()) brokerageCash += c;

  const positiveBrokerageCash = Math.max(0, brokerageCash);
  const marginDebt = brokerageCash < 0 ? Math.abs(brokerageCash) : 0;
  const investmentsValue = portfolio.marketValue + positiveBrokerageCash + unrepresentedBrokerageAssets;
  const preciousMetalsValue = summarizePreciousMetalsValue(metalLots, marketPrices, prefs).totalValue;

  assets += investmentsValue + preciousMetalsValue;
  liabilities += marginDebt;

  return {
    assets,
    liabilities,
    investmentsValue,
    preciousMetalsValue,
    holdingsValue: portfolio.marketValue,
    brokerageCash,
    netWorth: assets - liabilities,
  };
}

export interface WealthCompositionSegment {
  id: 'cash_banking' | 'investments' | 'precious_metals' | 'other_assets' | 'credit_cards' | 'loans';
  label: string;
  side: 'asset' | 'liability';
  amount: number;
  share: number; // % of total gross volume (assets + liabilities)
  color: string;
}

export interface WealthCompositionSummary {
  segments: WealthCompositionSegment[];
  assetSegments: WealthCompositionSegment[];
  liabilitySegments: WealthCompositionSegment[];
  totalAssets: number;
  totalLiabilities: number;
  grossTotal: number;
}

/**
 * Strictly non-overlapping wealth composition across Assets
 * (Cash & Banking, Investments, Gold & Metals, Other Assets) and Liabilities (Credit Cards, Loans).
 */
export function summarizeWealthComposition(
  manualAccounts: NetWorthAccount[],
  holdings: InvestmentHolding[],
  prefs: Pick<UserPreferences, 'displayCurrency' | 'usdToInrRate'>,
  linkedAccounts: Account[] = [],
  investmentActivities: InvestmentActivity[] = [],
  metalLots: PreciousMetalLot[] = [],
  marketPrices?: Record<string, MarketPriceSeries>,
): WealthCompositionSummary {
  let cashBanking = 0;
  let investments = summarizePortfolio(holdings, prefs).marketValue;
  let preciousMetals = summarizePreciousMetalsValue(metalLots, marketPrices, prefs).totalValue;
  let otherAssets = 0;
  let creditCards = 0;
  let loans = 0;

  const trackedBrokers = new Set<string>();
  for (const h of holdings) {
    if (h.broker) trackedBrokers.add(h.broker.trim().toLowerCase());
  }
  for (const a of investmentActivities) {
    if (a.broker) trackedBrokers.add(a.broker.trim().toLowerCase());
  }

  const cashByBroker = computeBrokerageCashByBroker(investmentActivities, prefs);
  for (const c of cashByBroker.values()) {
    if (c >= 0) investments += c;
    else loans += Math.abs(c);
  }

  for (const a of manualAccounts) {
    const val = Math.max(
      0,
      convertCurrency(a.balance, a.currency, prefs.displayCurrency, prefs.usdToInrRate),
    );
    if (a.kind === 'asset') {
      if (a.category === 'cash' || a.category === 'bank') cashBanking += val;
      else if (a.category === 'investment') investments += val;
      else if (a.category === 'gold' || a.category === 'silver' || a.category === 'precious_metal') {
        preciousMetals += val;
      } else otherAssets += val;
    } else {
      if (a.category === 'credit_card') creditCards += val;
      else loans += val;
    }
  }

  for (const acc of linkedAccounts) {
    if (acc.archived || acc.includeInNetWorth === false || typeof acc.currentBalance !== 'number') {
      continue;
    }
    const val = Math.max(
      0,
      convertCurrency(acc.currentBalance, acc.currency, prefs.displayCurrency, prefs.usdToInrRate),
    );
    if (acc.type === 'credit_card') {
      creditCards += val;
    } else if (acc.type === 'loan') {
      loans += val;
    } else if (acc.type === 'brokerage') {
      const instKey = (acc.institution || acc.name).trim().toLowerCase();
      if (!trackedBrokers.has(instKey)) {
        investments += val;
      }
    } else {
      cashBanking += val;
    }
  }

  const totalAssets = cashBanking + investments + preciousMetals + otherAssets;
  const totalLiabilities = creditCards + loans;
  const grossTotal = totalAssets + totalLiabilities;

  const raw: Omit<WealthCompositionSegment, 'share'>[] = [
    { id: 'cash_banking', label: 'Cash & Banking', side: 'asset', amount: cashBanking, color: '#10B981' },
    { id: 'investments', label: 'Investments', side: 'asset', amount: investments, color: '#3B82F6' },
    { id: 'precious_metals', label: 'Gold & Metals', side: 'asset', amount: preciousMetals, color: '#D97706' },
    { id: 'other_assets', label: 'Other Assets', side: 'asset', amount: otherAssets, color: '#8B5CF6' },
    { id: 'credit_cards', label: 'Credit Cards', side: 'liability', amount: creditCards, color: '#FF5000' },
    { id: 'loans', label: 'Loans', side: 'liability', amount: loans, color: '#F59E0B' },
  ];

  const segments: WealthCompositionSegment[] = raw
    .filter((s) => s.amount > 0)
    .map((s) => ({
      ...s,
      share: grossTotal > 0 ? (s.amount / grossTotal) * 100 : 0,
    }));

  return {
    segments,
    assetSegments: segments.filter((s) => s.side === 'asset'),
    liabilitySegments: segments.filter((s) => s.side === 'liability'),
    totalAssets,
    totalLiabilities,
    grossTotal,
  };
}

export interface LoanAmortizationResult {
  monthsRemaining: number;
  payoffDate: string; // YYYY-MM-DD (empty string when negativeAmortization)
  totalInterestRemaining: number;
  totalRemaining: number;
  progressPct?: number;
  negativeAmortization: boolean;
}

const MAX_AMORTIZATION_MONTHS = 600; // 50-year safety cap so simulation never loops infinitely

/**
 * Pure month-by-month loan amortization calculator.
 * Handles 0% APR, standard amortizing loans, and high-APR negative amortization safely.
 */
export function calculateLoanAmortization(
  balance: number,
  aprPct: number,
  monthlyPayment: number,
  now: Date = new Date(),
  originalPrincipal?: number,
): LoanAmortizationResult {
  const safeBalance = Number.isFinite(balance) && balance > 0 ? balance : 0;
  const safeApr = Number.isFinite(aprPct) && aprPct > 0 ? aprPct : 0;
  const safePayment = Number.isFinite(monthlyPayment) && monthlyPayment > 0 ? monthlyPayment : 0;
  const hasOriginal =
    typeof originalPrincipal === 'number' &&
    Number.isFinite(originalPrincipal) &&
    originalPrincipal > 0;

  const progressPct = hasOriginal
    ? Math.max(0, Math.min(100, ((originalPrincipal - safeBalance) / originalPrincipal) * 100))
    : undefined;

  if (safeBalance <= 0.005) {
    return {
      monthsRemaining: 0,
      payoffDate: toISODate(now),
      totalInterestRemaining: 0,
      totalRemaining: 0,
      progressPct: hasOriginal ? 100 : undefined,
      negativeAmortization: false,
    };
  }

  const monthlyRate = safeApr / 100 / 12;
  const firstMonthInterest = safeBalance * monthlyRate;

  if (safePayment <= 0 || (monthlyRate > 0 && safePayment <= firstMonthInterest + 1e-9)) {
    return {
      monthsRemaining: 0,
      payoffDate: '',
      totalInterestRemaining: 0,
      totalRemaining: Math.round(safeBalance * 100) / 100,
      progressPct,
      negativeAmortization: true,
    };
  }

  let remaining = safeBalance;
  let months = 0;
  let totalInterest = 0;
  let totalPaid = 0;

  while (remaining > 0.005 && months < MAX_AMORTIZATION_MONTHS) {
    const interest = remaining * monthlyRate;
    const due = remaining + interest;
    const payment = Math.min(due, safePayment);
    totalInterest += interest;
    totalPaid += payment;
    remaining = Math.max(0, due - payment);
    months++;
  }

  const payoffTarget = new Date(now.getFullYear(), now.getMonth() + months, 1);
  const totalRemaining =
    remaining > 0.005
      ? Math.round((totalPaid + remaining) * 100) / 100
      : Math.round(totalPaid * 100) / 100;

  return {
    monthsRemaining: months,
    payoffDate: toISODate(payoffTarget),
    totalInterestRemaining: Math.round(totalInterest * 100) / 100,
    totalRemaining,
    progressPct,
    negativeAmortization: false,
  };
}

export interface InstitutionEcosystemSummary {
  id: string; // e.g., "inst:Bank of America"
  institution: string;
  shortLabel: string;
  color: string;
  roleSummary: string;
  accounts: Account[];
  cashAssets: number;
  investmentsValue: number;
  cardLiabilities: number;
  netPosition: number;
  windowEarned: number;
  windowSpent: number;
  windowInvested: number;
}

const INSTITUTION_STYLE: Record<string, { short: string; color: string }> = {
  'bank of america': { short: 'BofA', color: '#E31837' },
  chase: { short: 'Chase', color: '#117ACA' },
  robinhood: { short: 'Robinhood', color: '#D97706' },
  sbi: { short: 'SBI', color: '#2563EB' },
  'icici bank': { short: 'ICICI', color: '#EA580C' },
};

export function buildInstitutionEcosystem(
  accounts: Account[],
  rangeTransactions: Transaction[],
  buckets: Bucket[],
  prefs: Pick<UserPreferences, 'displayCurrency' | 'usdToInrRate'>,
  holdings: InvestmentHolding[] = [],
  investmentActivities: InvestmentActivity[] = [],
): InstitutionEcosystemSummary[] {
  const activeAccounts = accounts.filter((a) => !a.archived);
  const byInstLower = new Map<string, { displayName: string; accounts: Account[] }>();

  for (const acc of activeAccounts) {
    const name = acc.institution.trim() || 'Other';
    const key = name.toLowerCase();
    const entry = byInstLower.get(key);
    if (entry) entry.accounts.push(acc);
    else byInstLower.set(key, { displayName: name, accounts: [acc] });
  }

  // Group holdings & brokerage cash by broker/institution (merges seamlessly into Robinhood, etc.)
  const invByInstLower = new Map<string, { displayName: string; value: number }>();
  const addInv = (brokerRaw: string, delta: number) => {
    const name = brokerRaw.trim() || 'Brokerage';
    const key = name.toLowerCase();
    const prev = invByInstLower.get(key);
    if (prev) prev.value += delta;
    else invByInstLower.set(key, { displayName: name, value: delta });
    if (!byInstLower.has(key)) {
      byInstLower.set(key, { displayName: name, accounts: [] });
    }
  };

  for (const h of holdings) {
    const mv = convertCurrency(h.marketValue, h.currency, prefs.displayCurrency, prefs.usdToInrRate);
    if (mv > 0) addInv(h.broker || 'Brokerage', mv);
  }
  const cashByBroker = computeBrokerageCashByBroker(investmentActivities, prefs);
  for (const [broker, c] of cashByBroker.entries()) {
    if (c > 0) addInv(broker, c);
  }

  const summaries: InstitutionEcosystemSummary[] = [];
  for (const [lower, { displayName: institution, accounts: instAccounts }] of byInstLower.entries()) {
    const style = INSTITUTION_STYLE[lower] ?? {
      short: institution,
      color: instAccounts[0]?.color ?? '#3B82F6',
    };

    let cashAssets = 0;
    let cardLiabilities = 0;
    let investmentsValue = invByInstLower.get(lower)?.value ?? 0;
    const typeSet = new Set(instAccounts.map((a) => a.type));

    for (const acc of instAccounts) {
      if (typeof acc.currentBalance !== 'number') continue;
      const val = convertCurrency(acc.currentBalance, acc.currency, prefs.displayCurrency, prefs.usdToInrRate);
      if (acc.type === 'credit_card' || acc.type === 'loan') {
        cardLiabilities += val;
      } else if (acc.type === 'brokerage') {
        if (!invByInstLower.has(lower)) {
          investmentsValue += val;
        }
      } else {
        cashAssets += val;
      }
    }

    const instId = `inst:${institution}`;
    const instTxs = filterTransactionsByAccount(rangeTransactions, instId, activeAccounts);
    const cf = buildCashflowSummary(instTxs, buckets, prefs);

    const roleParts: string[] = [];
    if (typeSet.has('checking') && typeSet.has('savings')) {
      roleParts.push('Checking & Savings cash assets');
    } else if (typeSet.has('checking')) {
      roleParts.push('Checking cash asset');
    } else if (typeSet.has('savings')) {
      roleParts.push('Savings reserve');
    }
    if (investmentsValue > 0) {
      roleParts.push('Investments portfolio');
    }
    if (typeSet.has('credit_card')) {
      roleParts.push(
        typeSet.size === 1 && investmentsValue <= 0
          ? 'Credit card spend (balance counts as liability)'
          : 'Credit card liability',
      );
    }
    if (typeSet.has('loan')) roleParts.push('Loan liability');
    if (typeSet.has('wallet')) roleParts.push('Payment wallet');

    summaries.push({
      id: instId,
      institution,
      shortLabel: style.short,
      color: style.color,
      roleSummary: roleParts.join(' · ') || 'Connected financial account',
      accounts: instAccounts.sort((a, b) => {
        const order = { checking: 0, savings: 1, credit_card: 2, loan: 3, brokerage: 4, wallet: 5 };
        return (order[a.type] ?? 9) - (order[b.type] ?? 9);
      }),
      cashAssets,
      investmentsValue,
      cardLiabilities,
      netPosition: cashAssets + investmentsValue - cardLiabilities,
      windowEarned: cf.earned,
      windowSpent: cf.spent,
      windowInvested: cf.invested,
    });
  }

  return summaries.sort((a, b) => {
    const scoreA = a.windowSpent + Math.abs(a.netPosition);
    const scoreB = b.windowSpent + Math.abs(b.netPosition);
    return scoreB - scoreA;
  });
}

/**
 * Returns the immediately preceding window of identical day-length for clean period-over-period deltas.
 */
export function resolvePreviousDateRange(range: DateRange): DateRange {
  const start = parseISODate(range.start);
  const prevEnd = new Date(start);
  prevEnd.setDate(prevEnd.getDate() - 1);
  const prevStart = new Date(prevEnd);
  prevStart.setDate(prevStart.getDate() - Math.max(0, range.days - 1));
  return {
    start: toISODate(prevStart),
    end: toISODate(prevEnd),
    label: `Prior ${range.days}d`,
    days: range.days,
  };
}

export interface PeriodDeltaSummary {
  current: CashflowSummary;
  previous: CashflowSummary;
  earnedDeltaPct: number | null;
  spentDeltaPct: number | null;
  savingsRateDeltaPts: number | null;
  hasPreviousData: boolean;
}

export function buildPeriodDelta(
  allTransactions: Transaction[],
  buckets: Bucket[],
  range: DateRange,
  prefs: Pick<UserPreferences, 'displayCurrency' | 'usdToInrRate'>,
): PeriodDeltaSummary {
  const prevRange = resolvePreviousDateRange(range);
  const currTxs = filterTransactionsInRange(allTransactions, range);
  const prevTxs = filterTransactionsInRange(allTransactions, prevRange);
  const current = buildCashflowSummary(currTxs, buckets, prefs);
  const previous = buildCashflowSummary(prevTxs, buckets, prefs);

  const pct = (c: number, p: number): number | null => {
    if (p <= 0) return null;
    return ((c - p) / p) * 100;
  };

  return {
    current,
    previous,
    earnedDeltaPct: pct(current.earned, previous.earned),
    spentDeltaPct: pct(current.spent, previous.spent),
    savingsRateDeltaPts:
      current.savingsRate !== null && previous.savingsRate !== null
        ? current.savingsRate - previous.savingsRate
        : null,
    hasPreviousData: previous.earned > 0 || previous.spent > 0,
  };
}

export interface TopMerchantItem {
  merchant: string;
  total: number;
  count: number;
  share: number;
  bucketId: string;
  bucketColor: string;
}

export function buildTopMerchants(
  transactions: Transaction[],
  buckets: Bucket[],
  prefs: Pick<UserPreferences, 'displayCurrency' | 'usdToInrRate'>,
  limit = 8,
): TopMerchantItem[] {
  const bucketMap = new Map(buckets.map((b) => [b.id, b]));
  const map = new Map<
    string,
    { merchant: string; total: number; count: number; bucketId: string; bucketColor: string }
  >();

  for (const t of transactions) {
    const role = classifyCashflowRole(t, bucketMap);
    if (role !== 'spend' && role !== 'refund') continue;
    let val: number;
    if (role === 'refund') {
      val = -convertCurrency(t.amount, t.currency, prefs.displayCurrency, prefs.usdToInrRate);
    } else {
      const eff = getEffectiveSpendAmount(t);
      if (eff <= 0) continue;
      val = convertCurrency(eff, t.currency, prefs.displayCurrency, prefs.usdToInrRate);
    }

    // Strip "Refund: " prefix so refunds net against the merchant cleanly
    const canonicalName = t.merchant.replace(/^refund:\s*/i, '').trim() || t.merchant;
    const key = canonicalName.toLowerCase();
    const rootId = resolveRootBucketId(t.bucketId, bucketMap);
    const color = bucketMap.get(rootId)?.color ?? '#71717A';

    const prev = map.get(key) ?? {
      merchant: canonicalName,
      total: 0,
      count: 0,
      bucketId: rootId,
      bucketColor: color,
    };
    prev.total += val;
    if (role === 'spend') prev.count += 1;
    map.set(key, prev);
  }

  const positive = Array.from(map.values()).filter((m) => m.total > 0);
  const grand = positive.reduce((s, m) => s + m.total, 0);
  return positive
    .sort((a, b) => b.total - a.total)
    .slice(0, limit)
    .map((m) => ({
      ...m,
      share: grand > 0 ? (m.total / grand) * 100 : 0,
    }));
}

export interface BudgetPacingItem {
  bucket: Bucket;
  spent: number;
  budget: number;
  usedPct: number;
  pacePct: number; // % of current billing period elapsed
  remaining: number;
  status: 'on_track' | 'watch' | 'over';
}

export function buildBudgetPacing(
  transactions: Transaction[],
  buckets: Bucket[],
  range: DateRange,
  prefs: Pick<UserPreferences, 'displayCurrency' | 'usdToInrRate'>,
  now = new Date(),
): { items: BudgetPacingItem[]; totalBudget: number; totalSpentInBudgeted: number; pacePct: number } {
  const breakdown = buildBucketBreakdown(transactions, buckets, prefs);
  const spentByRoot = new Map(breakdown.map((b) => [b.bucket.id, b.total]));

  // Prorate monthly budgets cleanly for the active window (exact 1.0x for ~30d / cycle)
  const scale = range.days >= 27 && range.days <= 32 ? 1 : range.days / 30;
  const daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  const pacePct = Math.min(100, Math.max(4, (now.getDate() / daysInMonth) * 100));

  const items: BudgetPacingItem[] = [];
  let totalBudget = 0;
  let totalSpentInBudgeted = 0;

  for (const b of buckets) {
    if (b.parentId || !b.monthlyBudget || b.monthlyBudget <= 0) continue;
    const baseBudget = convertCurrency(
      b.monthlyBudget,
      b.budgetCurrency ?? prefs.displayCurrency,
      prefs.displayCurrency,
      prefs.usdToInrRate,
    );
    const budget = baseBudget * scale;
    const spent = spentByRoot.get(b.id) ?? 0;
    const usedPct = budget > 0 ? (spent / budget) * 100 : 0;
    const status: BudgetPacingItem['status'] =
      usedPct > 100 ? 'over' : usedPct > pacePct + 12 ? 'watch' : 'on_track';

    totalBudget += budget;
    totalSpentInBudgeted += spent;
    items.push({
      bucket: b,
      spent,
      budget,
      usedPct,
      pacePct,
      remaining: budget - spent,
      status,
    });
  }

  items.sort((a, b) => b.usedPct - a.usedPct);
  return { items, totalBudget, totalSpentInBudgeted, pacePct };
}

export interface SmartInsight {
  id: string;
  tone: 'positive' | 'warning' | 'neutral';
  label: string;
  detail: string;
  action?: {
    module: string;
    filterBucket?: string;
    searchQuery?: string;
    openBudgets?: boolean;
  };
}

export function buildSmartInsights(
  allAccountTransactions: Transaction[],
  buckets: Bucket[],
  subscriptions: SubscriptionItem[],
  range: DateRange,
  prefs: Pick<UserPreferences, 'displayCurrency' | 'usdToInrRate'>,
  now = new Date(),
): SmartInsight[] {
  const insights: SmartInsight[] = [];
  const currTxs = filterTransactionsInRange(allAccountTransactions, range);
  const prevRange = resolvePreviousDateRange(range);
  const prevTxs = filterTransactionsInRange(allAccountTransactions, prevRange);
  const bucketMap = new Map(buckets.map((b) => [b.id, b]));
  const cur = prefs.displayCurrency;

  // 1. Uncategorized items waiting in "Other"
  const otherCount = currTxs.filter(
    (t) => t.direction === 'debit' && resolveRootBucketId(t.bucketId, bucketMap) === 'other',
  ).length;
  if (otherCount > 0) {
    insights.push({
      id: 'triage-other',
      tone: 'warning',
      label: `${otherCount} uncategorized`,
      detail: `Review "Other" items to sharpen charts`,
      action: { module: 'expenses', filterBucket: 'other' },
    });
  }

  // 2. Budget pacing alert (if any budgeted category is over or ahead of pace)
  const pacing = buildBudgetPacing(currTxs, buckets, range, prefs, now);
  const topAlert = pacing.items.find((p) => p.status === 'over' || p.status === 'watch');
  if (topAlert) {
    insights.push({
      id: `budget-${topAlert.bucket.id}`,
      tone: topAlert.status === 'over' ? 'warning' : 'neutral',
      label:
        topAlert.status === 'over'
          ? `${topAlert.bucket.name} over by ${formatMoney(Math.abs(topAlert.remaining), cur)}`
          : `${topAlert.bucket.name} at ${topAlert.usedPct.toFixed(0)}% of target`,
      detail: `${formatMoney(topAlert.spent, cur)} / ${formatMoney(topAlert.budget, cur)}`,
      action: { module: 'expenses', filterBucket: topAlert.bucket.id },
    });
  }

  // 3. Biggest spending category mover vs previous period
  if (prevTxs.length > 0 && currTxs.length > 0) {
    const currBreak = buildBucketBreakdown(currTxs, buckets, prefs);
    const prevBreak = buildBucketBreakdown(prevTxs, buckets, prefs);
    const prevMap = new Map(prevBreak.map((b) => [b.bucket.id, b.total]));

    let bestMover: { name: string; id: string; delta: number } | null = null;
    for (const item of currBreak) {
      const prevAmt = prevMap.get(item.bucket.id) ?? 0;
      const delta = item.total - prevAmt;
      if (Math.abs(delta) >= 50 && (!bestMover || Math.abs(delta) > Math.abs(bestMover.delta))) {
        bestMover = { name: item.bucket.name, id: item.bucket.id, delta };
      }
    }
    if (bestMover) {
      const up = bestMover.delta > 0;
      insights.push({
        id: `mover-${bestMover.id}`,
        tone: up ? 'neutral' : 'positive',
        label: `${bestMover.name} ${up ? '↑' : '↓'} ${formatMoney(Math.abs(bestMover.delta), cur)}`,
        detail: `vs ${prevRange.label.toLowerCase()}`,
        action: { module: 'expenses', filterBucket: bestMover.id },
      });
    }
  }

  // 4. Upcoming bill due within 7 days
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const dueSoon = subscriptions
    .filter((s) => s.active)
    .map((s) => {
      const dt = parseISODate(s.nextBillDate);
      const diff = Math.round((dt.getTime() - today.getTime()) / 86_400_000);
      return { sub: s, diff };
    })
    .filter((x) => x.diff >= 0 && x.diff <= 7)
    .sort((a, b) => a.diff - b.diff);

  if (dueSoon.length > 0) {
    const next = dueSoon[0];
    insights.push({
      id: `due-${next.sub.id}`,
      tone: 'neutral',
      label: `${next.sub.name} ${next.diff === 0 ? 'due today' : `in ${next.diff}d`}`,
      detail: formatMoney(next.sub.amount, next.sub.currency),
      action: { module: 'subscriptions' },
    });
  }

  return insights.slice(0, 3);
}
