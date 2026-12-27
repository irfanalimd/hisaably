import type { MerchantRule } from '../types';
import { DEFAULT_MERCHANT_RULES } from '../vault/defaults';

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function matchesRulePattern(haystack: string, pattern: string): boolean {
  const p = pattern.trim().toLowerCase();
  if (!p) return false;
  if (p.includes('.') || p.includes('*') || p.includes('&') || p.includes('+') || p.length >= 9) {
    return haystack.includes(p);
  }
  const re = new RegExp(`(?:^|[^a-z0-9])${escapeRegex(p)}(?:$|[^a-z0-9])`, 'i');
  return re.test(haystack);
}

/**
 * Internal BofA/bank-to-bank transfers & own-card payoffs that are ALWAYS neutral transfers.
 * Note: Outgoing Chase payments from BofA Checking are intentionally NOT forced into transfers
 * unless Chase Card statements are imported (controlled via `options.hasExternalCardInstitutions`).
 */
export const INTERNAL_TRANSFER_RE =
  /\b(online banking transfer (to|from) (sav|chk)|online realtime transfer (to|from)|online transfer (to|from) (sav|chk)|jpmorgan chase ext trnsfr|chase ext trnsfr|online scheduled payment to acct#|online\/mobile recurring from sav|payment from chk\s*\d+|payment to chase card|wire transfer|self transfer|ba electronic payment)\b/i;

export const CARD_BILL_PAYOFF_RE =
  /\b(robinhood\s*(gold\s*)?card|rh\s*[* ]?\s*(gold\s*)?card|robinhood\s*credit|robinhood\s+des:payment|robinhood\s+money|robinhood\s+markets.*payment|payment to chase card|chase credit crd epay|chase card serv|online scheduled payment to acct#|online\/mobile recurring from sav|payment from chk\s*\d+|payment[\s-]+thank you|autopay payment|online payment.*thank you|credit card bill payment|card payment|amex epayment|citi autopay|citi card online|capital one mobile pmt|discover e-payment|applecard gsbank|bilt.*pmt|barclaycard|cred\.?club|sbi card|hdfc.*card.*pay|icici.*card.*pay)\b/i;

export const CHASE_CARD_PAYMENT_RE = /\b(chase credit crd epay|chase card serv|payment to chase card)\b/i;

export const INVESTMENT_CONTRIBUTION_RE =
  /\b(rh\s*brokerag[a-z]*|robinhood\s*(brokerage|securities|funds|deposit)|fidelity\s+(brokerage|investments|inv|netbenefits)|vanguard\s*(brokerage|investments|group|buy)?|charles\s*schwab|schwab\s*brokerage|zerodha|groww|coinbase|interactive\s*brokers|wealthfront|betterment)\b/i;

export const EARNINGS_SIGNAL_RE =
  /\b(des:payroll|payroll|direct deposit|salary|paycheck|des:expensify|expensify|des:expense|reimburse|dividend|interest earned|interest payment|bonus|stipend|freelance|irs treas|tax ref)\b/i;

export const ATM_WITHDRAWAL_RE = /\b(bkofamerica atm|atm\s+\d{2}\/\d{2}|withdrwl|atm withdrawal)\b/i;

/**
 * Generic bank-rail prefixes that must NEVER be auto-learned as a custom merchant rule
 * (otherwise moving 1 "PMNT SENT 0511 RH BROKERAGE" hijacks ALL future "PMNT SENT" transfers!).
 */
export const GENERIC_BANK_PREFIX_RE =
  /^(pmnt sent|payment sent|zelle payment|zelle|online banking|online transfer|online realtime|checkcard|purchase|recurring payment|bkofamerica atm|pos debit|ach debit|ach credit|withdrwl|debit card|card purchase|transfer|payment|withdrawal|deposit)$/i;

export function isGenericBankPrefix(pattern: string): boolean {
  const norm = pattern.trim().toLowerCase().replace(/\s+/g, ' ');
  if (norm.length < 3) return true;
  if (GENERIC_BANK_PREFIX_RE.test(norm)) return true;
  return /^(pmnt sent|zelle payment (to|from)|online (banking|realtime )?transfer|bkofamerica atm)\b/i.test(
    norm,
  );
}

export function classifyMerchant(
  merchant: string,
  note = '',
  customRules: MerchantRule[] = [],
  direction: 'debit' | 'credit' = 'debit',
  opts: { treatChasePaymentsAsTransfer?: boolean } = {},
): { bucketId: string; isSubscription: boolean } {
  const haystack = `${merchant} ${note}`.toLowerCase().trim();

  // 1. User-learned custom rules win first (skip any poisoned generic bank-rail prefixes)
  for (const rule of customRules) {
    if (!rule.pattern || isGenericBankPrefix(rule.pattern)) continue;
    if (matchesRulePattern(haystack, rule.pattern)) {
      return {
        bucketId: rule.bucketId,
        isSubscription: Boolean(rule.isSubscription || rule.bucketId === 'subscriptions'),
      };
    }
  }

  // 2. Internal bank-to-bank transfers (BofA <-> Chase, Checking <-> Savings) and card bill payoffs
  if (opts.treatChasePaymentsAsTransfer === false && CHASE_CARD_PAYMENT_RE.test(haystack)) {
    return { bucketId: 'other', isSubscription: false };
  }
  if (INTERNAL_TRANSFER_RE.test(haystack) || CARD_BILL_PAYOFF_RE.test(haystack)) {
    return { bucketId: 'transfers', isSubscription: false };
  }

  // 3. ATM cash withdrawals (checked BEFORE merchant dictionary so "ATM QUINCY CVS STORE" doesn't match CVS Health!)
  if (ATM_WITHDRAWAL_RE.test(haystack)) {
    return { bucketId: 'other', isSubscription: false };
  }

  // 4. Zelle P2P: outgoing Zelle is real cash going out; incoming Zelle is repayment/inflow
  if (/\bzelle payment to\b/i.test(haystack)) {
    return { bucketId: 'other', isSubscription: false };
  }
  if (/\bzelle payment from\b/i.test(haystack)) {
    return { bucketId: 'income-other', isSubscription: false };
  }

  // 5. Brokerage / investment contributions (Robinhood Brokerage, Fidelity Brokerage, Vanguard, Zerodha, etc.)
  //    BOTH deposits (debit) and withdrawals back to checking (credit, non-dividend) map to `investments`
  //    so `cashflow.invested` reflects true NET capital invested instead of inflated gross deposits!
  if (INVESTMENT_CONTRIBUTION_RE.test(haystack)) {
    if (direction === 'credit' && /\b(dividend|interest)\b/i.test(haystack)) {
      return { bucketId: 'income-other', isSubscription: false };
    }
    return { bucketId: 'investments', isSubscription: false };
  }

  // 6. Genuine earnings (Payroll, Expensify reimbursement, Tax Refund, Interest Earned/Payment, Dividends)
  if (direction === 'credit' && EARNINGS_SIGNAL_RE.test(haystack)) {
    const isSalary = /\b(payroll|salary|paycheck|direct deposit)\b/i.test(haystack);
    return { bucketId: isSalary ? 'income-salary' : 'income-other', isSubscription: false };
  }

  // 7. Built-in merchant dictionary (word-boundary safe, direction-guarded for income rules)
  for (const rule of DEFAULT_MERCHANT_RULES) {
    if (!rule.pattern) continue;
    // Never classify a debit transaction into an income bucket!
    if (direction === 'debit' && (rule.bucketId === 'income' || rule.bucketId.startsWith('income-'))) {
      continue;
    }
    if (matchesRulePattern(haystack, rule.pattern)) {
      return {
        bucketId: rule.bucketId,
        isSubscription: Boolean(rule.isSubscription || rule.bucketId === 'subscriptions'),
      };
    }
  }

  // 8. Fallback semantic heuristics
  if (/\b(autopay|mandate|recurring|subscription|membership|renewal)\b/i.test(haystack)) {
    return { bucketId: 'subscriptions', isSubscription: true };
  }
  if (/\b(cafe|coffee|chai|tea house|boba|latte|espresso|matcha|roaster)\b/i.test(haystack)) {
    return { bucketId: 'beverages-coffee', isSubscription: false };
  }
  if (/\b(brewery|taproom|wine|cocktail|liquor|tavern|spirits|beverage)\b/i.test(haystack)) {
    return { bucketId: 'beverages-drinks', isSubscription: false };
  }
  if (
    /\b(food|dining|restaurant|kitchen|bistro|eatery|diner|pizza|burger|biryani|grill|taco|sushi|ramen|thai|curry|tandoor|bakery|noodle|wings|deli|bagel|donut)\b/i.test(
      haystack,
    )
  ) {
    return { bucketId: 'food-dining', isSubscription: false };
  }
  if (/\b(grocery|supermarket|grocer|produce|organic market|fresh market|mart)\b/i.test(haystack)) {
    return { bucketId: 'groceries', isSubscription: false };
  }
  if (/\b(cinema|theater|theatre|movie|concert|museum|tickets|bowling|arcade|stateparks)\b/i.test(haystack)) {
    return { bucketId: 'entertainment', isSubscription: false };
  }
  if (/\b(fuel|petrol|diesel|gas station|parking|toll|metro|transit|cab|taxi|rideshare)\b/i.test(haystack)) {
    return { bucketId: 'transport', isSubscription: false };
  }
  if (/\b(airline|airways|flight|hotel|resort|motel|lodging)\b/i.test(haystack)) {
    return { bucketId: 'travel', isSubscription: false };
  }
  if (/\b(rent|apartment|hoa|lease)\b/i.test(haystack)) {
    return { bucketId: 'housing', isSubscription: false };
  }
  if (/\b(electric|water bill|broadband|fiber|wifi|internet|mobile recharge|postpaid|utility|wireless|municipal)\b/i.test(haystack)) {
    return { bucketId: 'utilities', isSubscription: false };
  }
  if (/\b(pharmacy|hospital|clinic|dental|dentist|doctor|medical|optometry|health)\b/i.test(haystack)) {
    return { bucketId: 'health', isSubscription: false };
  }
  if (/\b(neft|imps|rtgs|transfer to|internal transfer)\b/i.test(haystack)) {
    return { bucketId: 'transfers', isSubscription: false };
  }

  if (direction === 'credit') {
    return { bucketId: 'income-other', isSubscription: false };
  }

  return { bucketId: 'other', isSubscription: false };
}

export function buildImportHash(
  date: string,
  amount: number,
  currency: string,
  merchant: string,
  direction: 'debit' | 'credit' = 'debit',
  occurrence = 1,
): string {
  const normMerchant = merchant
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .slice(0, 28);
  const base = `${date}|${direction}|${amount.toFixed(2)}|${currency}|${normMerchant}`;
  return occurrence > 1 ? `${base}#${occurrence}` : base;
}

export function cleanMerchantName(raw: string): string {
  let s = raw
    .replace(/\s+/g, ' ')
    // Strip Indian UPI / NEFT / IMPS prefixes
    .replace(/^(UPI\/DR\/\d+\/|UPI\/CR\/\d+\/|UPI-|TO TRANSFER-UPI\/DR\/\d+\/|BY TRANSFER-)/i, '')
    .replace(/^(POS\s+\d+\s+|NEFT\*[^*]+\*|IMPS\/\d+\/|ACH\s+(DEBIT|CREDIT)\s+)/i, '')
    // Strip US BofA / Chase debit & card processor prefixes
    .replace(
      /^(CHECKCARD\s+\d{4}\s+|PURCHASE\s+\d{4}\s+|PMNT\s+SENT\s+\d{4}\s+|PAYMENT\s+SENT\s+\d{4}\s+|RECURRING\s+PAYMENT\s+AUTHORIZED\s+ON\s+\d{2}\/\d{2}\s+)/i,
      '',
    )
    .replace(/^(SQ\s*\*|TST\s*\*|DD\s*\*|SP\s+|APLPAY\s+|APPLE PAY\s+|PAYPAL\s*\*|CKE\*|IC\*)\s*/i, '')
    // Strip bank IFSC / UPI handles / long confirmation & ACH IDs
    .replace(/\b(SBIN\d+|ICIC\d+|HDFC\d+|UTIB\d+|YESB\d+|OKICICI|OKAXIS|OKHDFCBANK|OKSBI|YBL|IBL|AXL)\b/gi, '')
    .replace(/@[a-z0-9._-]+/gi, '')
    .replace(/\b(CONF#|CONFIRMATION#|ID:|INDN:|CO ID:|PMT INFO:)[\s\S]*$/i, '')
    .replace(/\b\d{7,}\b/g, '')
    .replace(/\s+[A-Z]{2}\s+\d{5}(?:-\d{4})?$/i, '')
    .replace(/^[\/\-:*#.\s]+|[\/\-:*#.\s]+$/g, '')
    .trim();

  if (!s) return raw.trim().slice(0, 60) || 'Unknown Merchant';

  if (s.includes('/')) {
    const parts = s
      .split('/')
      .map((p) => p.trim())
      .filter((p) => p.length >= 2 && !/^\d+$/.test(p) && !/^(DR|CR|UPI|PAY|P2M|P2A|MB)$/i.test(p));
    if (parts.length > 0) {
      s = parts[0];
    }
  }

  if (s === s.toUpperCase() && s.length > 3) {
    s = s.toLowerCase().replace(/\b\w/g, (ch) => ch.toUpperCase());
  }
  return s.slice(0, 64);
}
