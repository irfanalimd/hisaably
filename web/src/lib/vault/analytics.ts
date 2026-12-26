import type {
  Account,
  Bucket,
  Currency,
  InvestmentHolding,
  NetWorthAccount,
  SubscriptionItem,
  Transaction,
  UserPreferences,
  WindowMode,
} from '../types';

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
    const val = convertCurrency(t.amount, t.currency, prefs.displayCurrency, prefs.usdToInrRate);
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
): CashflowRole {
  if (isTransferBucket(tx.bucketId, bucketMap)) return 'transfer';
  if (isInvestmentBucket(tx.bucketId, bucketMap)) return 'investment';
  if (tx.direction === 'credit') {
    if (isIncomeBucket(tx.bucketId, bucketMap)) return 'income';
    const isCardSource = /\b(card|amex|sapphire|freedom|discover)\b/i.test(tx.source || '');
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
      spent += val;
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
    else slot.spent += val;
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

    const signed = role === 'refund' ? -val : val;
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
    const rawVal = convertCurrency(t.amount, t.currency, prefs.displayCurrency, prefs.usdToInrRate);
    const val = role === 'refund' ? -rawVal : rawVal;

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

export function summarizeNetWorth(
  manualAccounts: NetWorthAccount[],
  holdings: InvestmentHolding[],
  prefs: Pick<UserPreferences, 'displayCurrency' | 'usdToInrRate'>,
  linkedAccounts: Account[] = [],
) {
  let assets = 0;
  let liabilities = 0;

  for (const a of manualAccounts) {
    const val = convertCurrency(a.balance, a.currency, prefs.displayCurrency, prefs.usdToInrRate);
    if (a.kind === 'asset') assets += val;
    else liabilities += val;
  }

  for (const acc of linkedAccounts) {
    if (acc.archived || acc.includeInNetWorth === false || typeof acc.currentBalance !== 'number') {
      continue;
    }
    const val = convertCurrency(acc.currentBalance, acc.currency, prefs.displayCurrency, prefs.usdToInrRate);
    if (acc.type === 'credit_card' || acc.type === 'loan') {
      liabilities += val;
    } else if (acc.type !== 'brokerage') {
      assets += val;
    }
  }

  const portfolio = summarizePortfolio(holdings, prefs);
  assets += portfolio.marketValue;

  return {
    assets,
    liabilities,
    investmentsValue: portfolio.marketValue,
    netWorth: assets - liabilities,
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
): InstitutionEcosystemSummary[] {
  const activeAccounts = accounts.filter((a) => !a.archived);
  const byInst = new Map<string, Account[]>();

  for (const acc of activeAccounts) {
    const key = acc.institution.trim() || 'Other';
    const list = byInst.get(key) ?? [];
    list.push(acc);
    byInst.set(key, list);
  }

  const summaries: InstitutionEcosystemSummary[] = [];
  for (const [institution, instAccounts] of byInst.entries()) {
    const lower = institution.toLowerCase();
    const style = INSTITUTION_STYLE[lower] ?? {
      short: institution,
      color: instAccounts[0]?.color ?? '#71717A',
    };

    let cashAssets = 0;
    let cardLiabilities = 0;
    const typeSet = new Set(instAccounts.map((a) => a.type));

    for (const acc of instAccounts) {
      if (typeof acc.currentBalance !== 'number') continue;
      const val = convertCurrency(acc.currentBalance, acc.currency, prefs.displayCurrency, prefs.usdToInrRate);
      if (acc.type === 'credit_card' || acc.type === 'loan') {
        cardLiabilities += val;
      } else if (acc.type !== 'brokerage') {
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
    if (typeSet.has('credit_card')) {
      roleParts.push(
        typeSet.size === 1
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
      cardLiabilities,
      netPosition: cashAssets - cardLiabilities,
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
