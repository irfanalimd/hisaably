import type { VaultData, WindowMode } from '../types';
import {
  buildBucketBreakdown,
  convertCurrency,
  filterTransactionsInRange,
  formatMoney,
  matchTransactionBucket,
  monthlyEquivalent,
  resolveDateRange,
  summarizeNetWorth,
  summarizePortfolio,
} from './analytics';

export interface QueryAnswer {
  headline: string;
  metric?: string;
  detail: string;
  rows: { label: string; meta?: string; value: string }[];
  engine: 'local' | 'openai';
}

function detectWindowFromQuery(q: string, fallback: WindowMode): WindowMode {
  if (/\b(ytd|year to date|this year)\b/i.test(q)) return 'ytd';
  if (/\b(fy|financial year)\b/i.test(q)) return 'fy';
  if (/\b(7\s*days?|this week|last week|past week)\b/i.test(q)) return '7d';
  if (/\b(14\s*days?|2\s*weeks?)\b/i.test(q)) return '14d';
  if (/\b(90\s*days?|3\s*months?|quarter)\b/i.test(q)) return '90d';
  if (/\b(cycle|billing cycle)\b/i.test(q)) return 'cycle';
  if (/\b(30\s*days?|this month|last month|month)\b/i.test(q)) return '30d';
  return fallback;
}

/**
 * 100% local, zero-API natural-language query engine over the decrypted vault.
 * Answers spending, category/subcategory, cross-tag, merchant, subscription, investment,
 * and net-worth questions in <2ms on-device.
 */
export function answerVaultQueryLocal(
  rawQuery: string,
  vault: VaultData,
  activeWindow: WindowMode,
  now = new Date(),
): QueryAnswer {
  const q = rawQuery.trim();
  const lower = q.toLowerCase();
  const prefs = vault.preferences;
  const cur = prefs.displayCurrency;
  const bucketMap = new Map(vault.buckets.map((b) => [b.id, b]));
  const mode = detectWindowFromQuery(lower, activeWindow);
  const range = resolveDateRange(mode, prefs, now);
  const rangeTxs = filterTransactionsInRange(vault.transactions, range);

  // 1. Net worth query
  if (/\b(net\s*worth|wealth|assets|liabilities|debt)\b/i.test(lower)) {
    const nw = summarizeNetWorth(vault.netWorthAccounts, vault.holdings, prefs);
    return {
      headline: 'Net Worth Snapshot',
      metric: formatMoney(nw.netWorth, cur),
      detail: `Assets ${formatMoney(nw.assets, cur)} minus Liabilities ${formatMoney(nw.liabilities, cur)}.`,
      rows: [
        { label: 'Investments Portfolio', meta: `${vault.holdings.length} holdings`, value: formatMoney(nw.investmentsValue, cur) },
        ...vault.netWorthAccounts.slice(0, 6).map((a) => ({
          label: a.name,
          meta: a.kind === 'liability' ? 'Liability' : a.category,
          value: `${a.kind === 'liability' ? '-' : ''}${formatMoney(a.balance, a.currency)}`,
        })),
      ],
      engine: 'local',
    };
  }

  // 2. Investments / portfolio query
  if (/\b(invest|portfolio|holdings|stocks|mutual fund|etf|p&l|returns)\b/i.test(lower)) {
    const pf = summarizePortfolio(vault.holdings, prefs);
    return {
      headline: 'Investments Portfolio',
      metric: formatMoney(pf.marketValue, cur),
      detail: `Unrealized P&L ${pf.gain >= 0 ? '+' : ''}${formatMoney(pf.gain, cur)} (${pf.gainPct >= 0 ? '+' : ''}${pf.gainPct.toFixed(1)}%) across ${vault.holdings.length} holdings.`,
      rows: vault.holdings.slice(0, 8).map((h) => ({
        label: h.symbol,
        meta: `${h.name} · ${h.broker}`,
        value: formatMoney(h.marketValue, h.currency),
      })),
      engine: 'local',
    };
  }

  // 3. Subscriptions / recurring bills query
  if (/\b(subs?|subscriptions?|recurring|bills?|renewals?|upcoming)\b/i.test(lower)) {
    const active = vault.subscriptions.filter((s) => s.active);
    const monthly = active.reduce(
      (sum, s) => sum + convertCurrency(monthlyEquivalent(s), s.currency, cur, prefs.usdToInrRate),
      0,
    );
    return {
      headline: 'Active Subscriptions',
      metric: `${formatMoney(monthly, cur)} / mo`,
      detail: `${formatMoney(monthly * 12, cur)} annualized across ${active.length} active subscription${active.length === 1 ? '' : 's'}.`,
      rows: active
        .slice()
        .sort((a, b) => (a.nextBillDate < b.nextBillDate ? -1 : 1))
        .map((s) => ({
          label: s.name,
          meta: `${s.cadence} · next ${s.nextBillDate}`,
          value: formatMoney(s.amount, s.currency),
        })),
      engine: 'local',
    };
  }

  // 4. Match a specific Category or Subcategory (prefer more specific subcategory match first!)
  const sortedBuckets = [...vault.buckets].sort((a, b) => {
    if (Boolean(a.parentId) !== Boolean(b.parentId)) return a.parentId ? -1 : 1;
    return b.name.length - a.name.length;
  });

  const matchedBucket = sortedBuckets.find((b) => {
    const name = b.name.toLowerCase();
    return lower.includes(name) || (name === 'beverages' && /\bbev\b/.test(lower));
  });

  if (matchedBucket) {
    let primaryTotal = 0;
    let crossTotal = 0;
    const hits: { tx: (typeof rangeTxs)[number]; isSecondary: boolean; val: number }[] = [];

    for (const tx of rangeTxs) {
      if (tx.direction !== 'debit') continue;
      const m = matchTransactionBucket(tx, matchedBucket.id, bucketMap);
      if (!m.matched) continue;
      const val = convertCurrency(tx.amount, tx.currency, cur, prefs.usdToInrRate);
      if (m.isSecondary) crossTotal += val;
      else primaryTotal += val;
      hits.push({ tx, isSecondary: m.isSecondary, val });
    }

    const combined = primaryTotal + crossTotal;
    const crossNote =
      crossTotal > 0
        ? ` (${formatMoney(primaryTotal, cur)} primary + ${formatMoney(crossTotal, cur)} cross-tagged)`
        : '';

    return {
      headline: `${matchedBucket.name} · ${range.label}`,
      metric: formatMoney(combined, cur),
      detail: `${hits.length} expense${hits.length === 1 ? '' : 's'}${crossNote}.`,
      rows: hits
        .sort((a, b) => b.val - a.val)
        .slice(0, 8)
        .map((h) => ({
          label: h.tx.merchant,
          meta: `${h.tx.date} · ${h.tx.source}${h.isSecondary ? ' · Also in' : ''}`,
          value: formatMoney(h.tx.amount, h.tx.currency),
        })),
      engine: 'local',
    };
  }

  // 5. Biggest / Top expenses query
  if (/\b(top|biggest|largest|highest|most expensive)\b/i.test(lower)) {
    const debits = rangeTxs
      .filter((t) => t.direction === 'debit' && t.bucketId !== 'transfers')
      .map((t) => ({
        tx: t,
        val: convertCurrency(t.amount, t.currency, cur, prefs.usdToInrRate),
      }))
      .sort((a, b) => b.val - a.val);

    const topSum = debits.slice(0, 5).reduce((s, d) => s + d.val, 0);
    return {
      headline: `Top Expenses · ${range.label}`,
      metric: formatMoney(topSum, cur),
      detail: `Top ${Math.min(5, debits.length)} largest expenses in ${range.label.toLowerCase()}.`,
      rows: debits.slice(0, 8).map((d) => ({
        label: d.tx.merchant,
        meta: `${d.tx.date} · ${bucketMap.get(d.tx.bucketId)?.name ?? d.tx.bucketId}`,
        value: formatMoney(d.tx.amount, d.tx.currency),
      })),
      engine: 'local',
    };
  }

  // 6. Merchant substring lookup (e.g., "Swiggy", "Blue Tokai", "Uber")
  const cleanTokens = lower
    .replace(/\b(how much|did i spend|spent|spend|on|at|in|for|this|last|past|month|week|year|ytd|total|show|me|my|expenses?)\b/g, ' ')
    .trim();

  if (cleanTokens.length >= 2) {
    const merchantHits = rangeTxs.filter(
      (t) =>
        t.direction === 'debit' &&
        (t.merchant.toLowerCase().includes(cleanTokens) ||
          (t.note ?? '').toLowerCase().includes(cleanTokens) ||
          t.source.toLowerCase().includes(cleanTokens)),
    );
    if (merchantHits.length > 0) {
      const total = merchantHits.reduce(
        (sum, t) => sum + convertCurrency(t.amount, t.currency, cur, prefs.usdToInrRate),
        0,
      );
      return {
        headline: `"${cleanTokens}" · ${range.label}`,
        metric: formatMoney(total, cur),
        detail: `${merchantHits.length} matching expense${merchantHits.length === 1 ? '' : 's'}.`,
        rows: merchantHits.slice(0, 8).map((t) => ({
          label: t.merchant,
          meta: `${t.date} · ${t.source}`,
          value: formatMoney(t.amount, t.currency),
        })),
        engine: 'local',
      };
    }
  }

  // 7. Default: "Where did my money go?" non-overlapping primary summary
  const breakdown = buildBucketBreakdown(rangeTxs, vault.buckets, prefs);
  const grandTotal = breakdown.reduce((s, b) => s + b.total, 0);
  return {
    headline: `Spend Breakdown · ${range.label}`,
    metric: formatMoney(grandTotal, cur),
    detail: `Non-overlapping primary bucket breakdown across ${breakdown.length} categories.`,
    rows: breakdown.slice(0, 8).map((b) => ({
      label: b.bucket.name,
      meta: `${b.count} expenses · ${b.share.toFixed(0)}%`,
      value: formatMoney(b.total, cur),
    })),
    engine: 'local',
  };
}
