import type {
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
    if (t.direction !== 'debit' || isTransferBucket(t.bucketId, bucketMap)) continue;
    const val = convertCurrency(t.amount, t.currency, prefs.displayCurrency, prefs.usdToInrRate);
    grandTotal += val;

    const rootId = resolveRootBucketId(t.bucketId, bucketMap);
    let agg = rootTotals.get(rootId);
    if (!agg) {
      agg = { total: 0, count: 0, subs: new Map(), crossTaggedCount: 0 };
      rootTotals.set(rootId, agg);
    }
    agg.total += val;
    agg.count += 1;

    if (t.bucketId !== rootId) {
      const subPrev = agg.subs.get(t.bucketId) ?? { total: 0, count: 0 };
      agg.subs.set(t.bucketId, { total: subPrev.total + val, count: subPrev.count + 1 });
    }

    // Track informational cross-tag counts without ever inflating totals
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
  accounts: NetWorthAccount[],
  holdings: InvestmentHolding[],
  prefs: Pick<UserPreferences, 'displayCurrency' | 'usdToInrRate'>,
) {
  let assets = 0;
  let liabilities = 0;

  for (const a of accounts) {
    const val = convertCurrency(a.balance, a.currency, prefs.displayCurrency, prefs.usdToInrRate);
    if (a.kind === 'asset') assets += val;
    else liabilities += val;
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
