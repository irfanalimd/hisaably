import type { Account, AccountType, VaultData } from '../types';
import {
  ATM_WITHDRAWAL_RE,
  CARD_BILL_PAYOFF_RE,
  EARNINGS_SIGNAL_RE,
  INTERNAL_TRANSFER_RE,
  INVESTMENT_CONTRIBUTION_RE,
} from '../parsers/categorizer';
import type { DetectedAccountHint } from '../parsers/types';
import { createEmptyVault, DEFAULT_MERCHANT_RULES } from './defaults';

const ACCOUNT_COLORS: Record<AccountType, string> = {
  credit_card: '#3B82F6',
  checking: '#10B981',
  savings: '#0EA5E9',
  loan: '#F59E0B',
  brokerage: '#8B5CF6',
  wallet: '#F97316',
};

export function findMatchingAccountInList(
  accounts: Account[],
  hint: DetectedAccountHint,
): Account | undefined {
  const hintInst = hint.institution.toLowerCase();
  if (hint.last4) {
    const exact = accounts.find(
      (a) =>
        a.last4 === hint.last4 &&
        a.type === hint.type &&
        a.institution.toLowerCase() === hintInst,
    );
    if (exact) return exact;
  }
  const byFp = accounts.find((a) => a.aliases?.includes(hint.fingerprint));
  if (byFp) return byFp;
  return accounts.find(
    (a) =>
      a.institution.toLowerCase() === hintInst &&
      a.type === hint.type &&
      a.currency === hint.currency &&
      (!a.last4 || !hint.last4),
  );
}

/**
 * Lossless vault migration & self-healing normalizer:
 * - Ensures core buckets (Income, Investments, Loans & EMIs) exist in older vaults
 * - Strips stale legacy rules that shadow transfer / income / investment / loan rules
 * - Auto-heals internal transfers (e.g. Online Realtime Transfer) and card payoffs (e.g. CHASE CREDIT CRD EPAY)
 * - Links transactions to first-class Account entities (BofA, Chase Checking/Savings/Sapphire, Robinhood Gold Card)
 *   without creating duplicate accounts.
 */
export function normalizeVaultData(raw: Partial<VaultData>): VaultData {
  const base = createEmptyVault();
  const buckets = raw.buckets && raw.buckets.length > 0 ? [...raw.buckets] : base.buckets;

  // Ensure Income + Investments + Loans & EMIs categories exist cleanly in older vaults
  for (const reqId of [
    'income',
    'income-salary',
    'income-other',
    'investments',
    'loans',
    'loans-auto',
    'loans-mortgage',
    'loans-other',
  ]) {
    if (!buckets.some((b) => b.id === reqId)) {
      const def = base.buckets.find((b) => b.id === reqId);
      if (def) buckets.unshift(def);
    }
  }

  // Strip stale frozen copies of legacy DEFAULT_MERCHANT_RULES from older vaults so
  // updated built-in rules (Income, Investments, Loans/EMIs, Card Payoffs) are never shadowed.
  const defaultPatterns = new Set(DEFAULT_MERCHANT_RULES.map((r) => r.pattern.toLowerCase()));
  const legacyPoisonPatterns = new Set([
    'payroll',
    'direct deposit',
    'irs treas',
    'robinhood',
    'rh brokerag',
    'fidelity',
    'vanguard',
    'charles schwab',
    'coinbase',
    'zerodha',
    'groww',
    'tea',
    'ola',
    'pub',
    'bar ',
    'shell',
    'united',
    'delta',
    'metro',
  ]);
  const rawRules = raw.merchantRules ?? [];
  const cleanedRules = rawRules.filter((r) => {
    const p = r.pattern.trim().toLowerCase();
    if (legacyPoisonPatterns.has(p) && r.bucketId === 'transfers') return false;
    if (
      r.bucketId === 'other' &&
      (INTERNAL_TRANSFER_RE.test(p) || CARD_BILL_PAYOFF_RE.test(p))
    ) {
      return false;
    }
    if (rawRules.length > 40 && defaultPatterns.has(p)) return false;
    return true;
  });

  // Auto-heal existing vault transactions misclassified by earlier parsers
  const transactions = (raw.transactions ?? []).map((tx) => {
    const hay = `${tx.merchant} ${tx.note ?? ''}`;

    // 0a. Heal inbound Payroll / Expensify / Direct Deposit / Tax Refunds wrongly parsed as debit
    if (
      /\b(des:payroll|direct deposit|des:expensify|expensify|des:expense|irs treas.*tax ref|interest earned)\b/i.test(
        hay,
      ) &&
      (tx.bucketId === 'other' || tx.bucketId === 'transfers' || tx.direction === 'debit')
    ) {
      const isSalary = /\b(payroll|salary|paycheck|direct deposit)\b/i.test(hay);
      return {
        ...tx,
        direction: 'credit' as const,
        bucketId: isSalary ? 'income-salary' : 'income-other',
      };
    }

    // 0b. Heal BofA ATM cash withdrawals wrongly matched as CVS Health
    if (ATM_WITHDRAWAL_RE.test(hay) && tx.bucketId === 'health') {
      return { ...tx, bucketId: 'other' };
    }

    // 1. Internal bank-to-bank transfers & own card bill payoffs -> transfers
    if (INTERNAL_TRANSFER_RE.test(hay) || CARD_BILL_PAYOFF_RE.test(hay)) {
      if (tx.bucketId !== 'transfers' || tx.isSubscription) {
        return { ...tx, bucketId: 'transfers', isSubscription: false };
      }
    }

    // 2. Brokerage funding (e.g. Rh Brokerage, Fidelity) -> investments
    if (
      tx.direction === 'debit' &&
      (tx.bucketId === 'transfers' || tx.bucketId === 'other') &&
      !CARD_BILL_PAYOFF_RE.test(hay) &&
      INVESTMENT_CONTRIBUTION_RE.test(hay)
    ) {
      return { ...tx, bucketId: 'investments' };
    }

    // 3. Auto loans / Honda PMT / Honda Finance / Mortgage EMIs -> Loans & EMIs
    if (tx.direction === 'debit' && tx.bucketId === 'other') {
      if (
        /\b(honda pmt|honda fin|american honda|toyota financial|chase auto|ally auto|auto loan|car loan)\b/i.test(
          hay,
        )
      ) {
        return { ...tx, bucketId: 'loans-auto' };
      }
      if (/\b(mortgage|home loan|rocket mortgage|mr cooper|pennymac)\b/i.test(hay)) {
        return { ...tx, bucketId: 'loans-mortgage' };
      }
    }

    // 4. Payroll / Direct Deposit / Tax Refund credits stuck in transfers/other -> income
    if (
      tx.direction === 'credit' &&
      (tx.bucketId === 'transfers' || tx.bucketId === 'other') &&
      EARNINGS_SIGNAL_RE.test(hay)
    ) {
      const isSalary = /\b(payroll|salary|paycheck|direct deposit)\b/i.test(hay);
      return { ...tx, bucketId: isSalary ? 'income-salary' : 'income-other' };
    }
    return tx;
  });

  // Lossless migration to first-class Account entities (schemaVersion 2)
  const now = new Date().toISOString();
  const accounts: Account[] = (raw.accounts ?? []).map((a) => ({
    ...a,
    aliases: a.aliases ? [...a.aliases] : undefined,
  }));

  const ensureAccountForSource = (src: string, currency: 'INR' | 'USD'): string | undefined => {
    const s = (src || '').trim();
    if (!s || s.toLowerCase() === 'manual') return undefined;
    const lower = s.toLowerCase();
    const existing = accounts.find(
      (a) => a.aliases?.some((al) => al.toLowerCase() === lower) || a.name.toLowerCase() === lower,
    );
    if (existing) return existing.id;

    let institution = 'Bank';
    let type: AccountType = 'checking';
    let name = s.replace(/\s*(PDF|CSV)$/i, '').trim();

    if (lower.includes('bofa') || lower.includes('bank of america')) {
      institution = 'Bank of America';
      type = lower.includes('card') ? 'credit_card' : lower.includes('sav') ? 'savings' : 'checking';
      name =
        type === 'credit_card'
          ? 'BofA Credit Card'
          : type === 'savings'
            ? 'BofA Savings'
            : 'BofA Checking';
    } else if (lower.includes('chase')) {
      institution = 'Chase';
      if (lower.includes('card') || lower.includes('sapphire') || lower.includes('freedom')) {
        type = 'credit_card';
        if (lower.includes('sapphire preferred')) name = 'Chase Sapphire Preferred';
        else if (lower.includes('sapphire reserve')) name = 'Chase Sapphire Reserve';
        else if (lower.includes('freedom unlimited')) name = 'Chase Freedom Unlimited';
        else if (lower.includes('freedom flex')) name = 'Chase Freedom Flex';
        else name = 'Chase Credit Card';
      } else if (lower.includes('sav')) {
        type = 'savings';
        name = 'Chase Savings';
      } else {
        type = 'checking';
        name = 'Chase Checking';
      }
    } else if (lower.includes('robinhood')) {
      institution = 'Robinhood';
      type = 'credit_card';
      name = 'Robinhood Gold Card';
    } else if (lower.includes('sbi')) {
      institution = 'SBI';
      type = lower.includes('card') ? 'credit_card' : 'savings';
      name = type === 'credit_card' ? 'SBI Credit Card' : 'SBI Savings';
    } else if (lower.includes('icici')) {
      institution = 'ICICI Bank';
      type = lower.includes('card') ? 'credit_card' : 'savings';
      name = type === 'credit_card' ? 'ICICI Credit Card' : 'ICICI Savings';
    } else if (/\b(gpay|phonepe|paytm|upi|apple pay)\b/i.test(lower)) {
      institution = name;
      type = 'wallet';
    } else if (/\b(card|amex|discover|citi|capital one)\b/i.test(lower)) {
      institution = name;
      type = 'credit_card';
    }

    const instSlug = institution.toLowerCase().replace(/\s+/g, '');
    const defaultFp = `${instSlug}:${type}:default`;

    const byInstType = accounts.find(
      (a) =>
        a.institution.toLowerCase() === institution.toLowerCase() &&
        a.type === type &&
        a.currency === currency,
    );
    if (byInstType) {
      byInstType.aliases = Array.from(new Set([...(byInstType.aliases ?? []), s, defaultFp]));
      return byInstType.id;
    }

    const id = `acc-${institution.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${type}-${currency.toLowerCase()}`;
    accounts.push({
      id,
      name,
      institution,
      type,
      currency,
      color:
        institution === 'Robinhood'
          ? '#D97706'
          : institution === 'Chase' && type === 'checking'
            ? '#0284C7'
            : ACCOUNT_COLORS[type],
      aliases: [s, defaultFp],
      includeInNetWorth: true,
      createdAt: now,
      updatedAt: now,
    });
    return id;
  };

  const linkedTransactions = transactions.map((tx) => {
    // Auto-heal Chase Savings PDF transactions previously mislinked to auto-generated Chase Checking
    if (
      tx.accountId === 'acc-chase-checking-usd' &&
      /\bchase\s+savings\b/i.test(tx.source || '')
    ) {
      const savingsId = ensureAccountForSource(tx.source, tx.currency);
      if (savingsId) return { ...tx, accountId: savingsId };
    }

    if (tx.accountId && accounts.some((a) => a.id === tx.accountId)) return tx;

    // Match explicit account fingerprint (e.g., chase:savings:3997) before source inference
    if (tx.account) {
      const byFp = accounts.find((a) => a.aliases?.includes(tx.account!));
      if (byFp) return { ...tx, accountId: byFp.id };
    }

    const inferredId = ensureAccountForSource(tx.source, tx.currency);
    return inferredId ? { ...tx, accountId: inferredId } : tx;
  });

  return {
    ...base,
    ...raw,
    schemaVersion: 2,
    preferences: { ...base.preferences, ...(raw.preferences ?? {}) },
    accounts,
    buckets,
    transactions: linkedTransactions,
    subscriptions: raw.subscriptions ?? [],
    holdings: raw.holdings ?? [],
    netWorthAccounts: raw.netWorthAccounts ?? [],
    netWorthHistory: raw.netWorthHistory ?? [],
    merchantRules: cleanedRules,
    extensions: raw.extensions ?? {},
  };
}
