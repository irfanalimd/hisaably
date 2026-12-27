import type { Account, VaultData, WindowMode } from '../types';
import {
  buildBucketBreakdown,
  buildCashflowSummary,
  classifyCashflowRole,
  convertCurrency,
  filterTransactionsByAccount,
  filterTransactionsInRange,
  formatMoney,
  isTransferBucket,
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

interface AccountScopeMatch {
  selector: string; // Account.id | 'inst:<Institution>' | 'group:credit_card' | 'group:bank'
  label: string;
}

const INSTITUTION_ALIASES: { pattern: RegExp; institution: string; label: string }[] = [
  { pattern: /\b(bofa|bank of america)\b/i, institution: 'Bank of America', label: 'Bank of America' },
  { pattern: /\b(chase|jpmorgan)\b/i, institution: 'Chase', label: 'Chase' },
  { pattern: /\b(robinhood|rh gold)\b/i, institution: 'Robinhood', label: 'Robinhood' },
  { pattern: /\b(sbi|state bank)\b/i, institution: 'SBI', label: 'SBI' },
  { pattern: /\bicici\b/i, institution: 'ICICI Bank', label: 'ICICI Bank' },
  { pattern: /\b(amex|american express)\b/i, institution: 'American Express', label: 'American Express' },
];

function detectAccountScope(lower: string, accounts: Account[]): AccountScopeMatch | null {
  const active = accounts.filter((a) => !a.archived);

  // 1. Prefer exact/specific account name or last4 match (longest name first)
  const sortedAccounts = [...active].sort((a, b) => b.name.length - a.name.length);
  for (const acc of sortedAccounts) {
    const cleanName = acc.name.replace(/\s*···\d{4}$/, '').trim().toLowerCase();
    if (cleanName.length >= 4 && lower.includes(cleanName)) {
      return { selector: acc.id, label: acc.name };
    }
    if (acc.last4 && new RegExp(`\\b${acc.last4}\\b`).test(lower)) {
      return { selector: acc.id, label: acc.name };
    }
  }

  // 2. Match distinctive card/account sub-phrases (e.g. "sapphire", "freedom", "gold card")
  if (/\bsapphire\b/i.test(lower)) {
    const hit = active.find((a) => a.name.toLowerCase().includes('sapphire'));
    if (hit) return { selector: hit.id, label: hit.name };
  }
  if (/\bgold card\b/i.test(lower)) {
    const hit = active.find((a) => a.name.toLowerCase().includes('gold card'));
    if (hit) return { selector: hit.id, label: hit.name };
  }

  // 3. Match institution directly from vault accounts (longest first)
  const institutions = Array.from(new Set(active.map((a) => a.institution.trim()).filter(Boolean))).sort(
    (a, b) => b.length - a.length,
  );
  for (const inst of institutions) {
    if (lower.includes(inst.toLowerCase())) {
      return { selector: `inst:${inst}`, label: inst };
    }
  }

  // 4. Match common institution shorthand aliases (e.g. "BofA", "RH Gold")
  for (const alias of INSTITUTION_ALIASES) {
    if (alias.pattern.test(lower)) {
      const matched = active.find(
        (a) => a.institution.toLowerCase() === alias.institution.toLowerCase(),
      );
      if (matched) {
        return { selector: `inst:${matched.institution}`, label: matched.institution };
      }
      // Fallback even when transactions exist via source label before account linking
      return { selector: `inst:${alias.institution}`, label: alias.label };
    }
  }

  // 5. Group-level scopes ("credit cards" / "bank accounts")
  if (/\b(credit cards?|all cards?)\b/i.test(lower)) {
    return { selector: 'group:credit_card', label: 'Credit Cards' };
  }
  if (/\b(bank accounts?|checking accounts?)\b/i.test(lower)) {
    return { selector: 'group:bank', label: 'Bank Accounts' };
  }

  return null;
}

/**
 * 100% local, zero-API natural-language query engine over the decrypted vault.
 * Answers spending, account/institution, category/subcategory, cross-tag, merchant,
 * subscription, investment, and net-worth questions in <2ms on-device.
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
  const fullRangeTxs = filterTransactionsInRange(vault.transactions, range);

  // 1. Net worth query (includes linked BofA / Chase / Robinhood accounts + investments & brokerage cash)
  if (/\b(net\s*worth|wealth|assets|liabilities|debt)\b/i.test(lower)) {
    const nw = summarizeNetWorth(
      vault.netWorthAccounts,
      vault.holdings,
      prefs,
      vault.accounts,
      vault.investmentActivities,
    );
    const linkedRows = vault.accounts
      .filter((a) => !a.archived && a.includeInNetWorth !== false && typeof a.currentBalance === 'number')
      .slice(0, 6)
      .map((a) => {
        const isLiab = a.type === 'credit_card' || a.type === 'loan';
        return {
          label: a.name,
          meta: isLiab ? `${a.institution} · Liability` : `${a.institution} · ${a.type}`,
          value: `${isLiab ? '-' : ''}${formatMoney(a.currentBalance!, a.currency)}`,
        };
      });
    const manualRows = vault.netWorthAccounts.slice(0, 6).map((a) => ({
      label: a.name,
      meta: a.kind === 'liability' ? 'Liability' : a.category,
      value: `${a.kind === 'liability' ? '-' : ''}${formatMoney(a.balance, a.currency)}`,
    }));
    return {
      headline: 'Net Worth Snapshot',
      metric: formatMoney(nw.netWorth, cur),
      detail: `Assets ${formatMoney(nw.assets, cur)} minus Liabilities ${formatMoney(nw.liabilities, cur)}.`,
      rows: [
        ...(nw.investmentsValue > 0
          ? [
              {
                label: 'Investments Portfolio',
                meta:
                  nw.brokerageCash > 0.01
                    ? `${vault.holdings.length} holdings · ${formatMoney(nw.brokerageCash, cur)} cash`
                    : `${vault.holdings.length} holdings`,
                value: formatMoney(nw.investmentsValue, cur),
              },
            ]
          : []),
        ...linkedRows,
        ...manualRows,
      ].slice(0, 8),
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

  // Detect optional account/institution scope (e.g. "Robinhood", "Chase", "BofA", "Sapphire Preferred")
  const accountScope = detectAccountScope(lower, vault.accounts);
  const scopedTxs = accountScope
    ? filterTransactionsByAccount(fullRangeTxs, accountScope.selector, vault.accounts)
    : fullRangeTxs;
  const scopePrefix = accountScope ? `${accountScope.label} · ` : '';

  // 4a. Combined Food & Coffee query (ensures both Food and Coffee hits count once)
  if (/\bfood\b/.test(lower) && /\bcoffee\b/.test(lower)) {
    let foodTotal = 0;
    let coffeeTotal = 0;
    const hits: { tx: (typeof scopedTxs)[number]; val: number }[] = [];

    for (const tx of scopedTxs) {
      if (tx.direction !== 'debit' || isTransferBucket(tx.bucketId, bucketMap)) continue;
      const mFood = matchTransactionBucket(tx, 'food', bucketMap);
      const mCoffee = matchTransactionBucket(tx, 'beverages-coffee', bucketMap);
      if (!mFood.matched && !mCoffee.matched) continue;
      const val = convertCurrency(tx.amount, tx.currency, cur, prefs.usdToInrRate);
      if (mCoffee.matched && !mFood.matched) coffeeTotal += val;
      else foodTotal += val;
      hits.push({ tx, val });
    }

    const total = foodTotal + coffeeTotal;
    return {
      headline: `${scopePrefix}Food & Coffee · ${range.label}`,
      metric: formatMoney(total, cur),
      detail: `${hits.length} expense${hits.length === 1 ? '' : 's'} (${formatMoney(foodTotal, cur)} food · ${formatMoney(coffeeTotal, cur)} coffee).`,
      rows: hits
        .sort((a, b) => b.val - a.val)
        .slice(0, 8)
        .map((h) => ({
          label: h.tx.merchant,
          meta: `${h.tx.date} · ${bucketMap.get(h.tx.bucketId)?.name ?? h.tx.source}`,
          value: formatMoney(h.tx.amount, h.tx.currency),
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
    const hits: { tx: (typeof scopedTxs)[number]; isSecondary: boolean; val: number }[] = [];

    for (const tx of scopedTxs) {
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
      headline: `${scopePrefix}${matchedBucket.name} · ${range.label}`,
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

  // 5. Biggest / Top expenses query (respects optional institution/account scope)
  if (/\b(top|biggest|largest|highest|most expensive)\b/i.test(lower)) {
    const debits = scopedTxs
      .filter((t) => classifyCashflowRole(t, bucketMap) === 'spend')
      .map((t) => ({
        tx: t,
        val: convertCurrency(t.amount, t.currency, cur, prefs.usdToInrRate),
      }))
      .sort((a, b) => b.val - a.val);

    const topSum = debits.slice(0, 5).reduce((s, d) => s + d.val, 0);
    return {
      headline: `${scopePrefix}Top Expenses · ${range.label}`,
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

  // 6. Account / Institution spending summary (e.g., "how much did I spend on Robinhood this year", "Chase spending", "BofA")
  if (accountScope) {
    const cf = buildCashflowSummary(scopedTxs, vault.buckets, prefs);
    const breakdown = buildBucketBreakdown(scopedTxs, vault.buckets, prefs);
    const spendCount = scopedTxs.filter((t) => classifyCashflowRole(t, bucketMap) === 'spend').length;

    const detailParts = [`${spendCount} expense${spendCount === 1 ? '' : 's'} across ${breakdown.length} categor${breakdown.length === 1 ? 'y' : 'ies'}`];
    if (cf.earned > 0) detailParts.push(`earned ${formatMoney(cf.earned, cur)}`);
    if (cf.excludedTransfers > 0) detailParts.push(`excluded ${formatMoney(cf.excludedTransfers, cur)} transfers`);

    return {
      headline: `${accountScope.label} · ${range.label}`,
      metric: formatMoney(cf.spent, cur),
      detail: `${detailParts.join(' · ')}.`,
      rows: breakdown.slice(0, 8).map((b) => ({
        label: b.bucket.name,
        meta: `${b.count} expense${b.count === 1 ? '' : 's'} · ${b.share.toFixed(0)}%`,
        value: formatMoney(b.total, cur),
      })),
      engine: 'local',
    };
  }

  // 7. Merchant substring lookup (e.g., "Swiggy", "Blue Tokai", "Uber")
  const cleanTokens = lower
    .replace(/[?!.,]+/g, ' ')
    .replace(
      /\b(how much|did i spend|spent|spending|spend|on|at|in|for|this|last|past|month|week|year|ytd|fy|total|show|me|my|expenses?)\b/g,
      ' ',
    )
    .replace(/\s+/g, ' ')
    .trim();

  if (cleanTokens.length >= 2) {
    const merchantHits = fullRangeTxs.filter(
      (t) =>
        t.direction === 'debit' &&
        !isTransferBucket(t.bucketId, bucketMap) &&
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

  // 8. Default: "Where did my money go?" non-overlapping primary summary
  const breakdown = buildBucketBreakdown(fullRangeTxs, vault.buckets, prefs);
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
