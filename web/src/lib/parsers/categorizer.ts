import type { MerchantRule } from '../types';
import { DEFAULT_MERCHANT_RULES } from '../vault/defaults';

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Matches a merchant rule safely using word boundaries for short or single-word patterns
 * so "tea" doesn't match "steak", "ola" doesn't match "chocolate", and "jio" doesn't match inside unrelated words.
 */
function matchesRulePattern(haystack: string, pattern: string): boolean {
  const p = pattern.trim().toLowerCase();
  if (!p) return false;
  if (p.includes('.') || p.includes('*') || p.includes('&') || p.includes('+') || p.length >= 9) {
    return haystack.includes(p);
  }
  const re = new RegExp(`(?:^|[^a-z0-9])${escapeRegex(p)}(?:$|[^a-z0-9])`, 'i');
  return re.test(haystack);
}

export const CARD_BILL_PAYOFF_RE =
  /\b(credit crd epay|chase card serv|amex epayment|citi autopay|citi card online|capital one mobile pmt|discover e-payment|applecard gsbank|robinhood.*(gold\s*)?card|rh\s*(gold\s*)?card|robinhood\s*credit|bilt.*pmt|barclaycard|cred\.?club|sbi card|hdfc.*card.*pay|icici.*card.*pay|credit card bill payment|card payment|payment thank you|autopay payment|online payment.*thank you|ba electronic payment)\b/i;

export const INVESTMENT_CONTRIBUTION_RE =
  /\b(rh\s*brokerag|robinhood\s*(securities|funds|markets|app)?|fidelity\s*(brokerage|investments|inv)?|vanguard|charles\s*schwab|schwab\s*brokerage|zerodha|groww|coinbase|interactive\s*brokers|wealthfront|betterment)\b/i;

export const EARNINGS_SIGNAL_RE =
  /\b(des:payroll|payroll|direct deposit|salary|paycheck|des:expense|reimburse|dividend|interest earned|bonus|stipend|freelance|irs treas|tax ref)\b/i;

export function classifyMerchant(
  merchant: string,
  note = '',
  customRules: MerchantRule[] = [],
  direction: 'debit' | 'credit' = 'debit',
): { bucketId: string; isSubscription: boolean } {
  const haystack = `${merchant} ${note}`.toLowerCase().trim();

  // 1. User-learned custom rules win first
  for (const rule of customRules) {
    if (!rule.pattern) continue;
    if (matchesRulePattern(haystack, rule.pattern)) {
      return {
        bucketId: rule.bucketId,
        isSubscription: Boolean(rule.isSubscription || rule.bucketId === 'subscriptions'),
      };
    }
  }

  // 2. Credit card payoffs (including Robinhood Gold Card payments) & internal transfers stay neutral transfers
  if (
    CARD_BILL_PAYOFF_RE.test(haystack) ||
    /\b(zelle payment|online banking transfer|wire transfer|self transfer)\b/i.test(haystack)
  ) {
    return { bucketId: 'transfers', isSubscription: false };
  }

  // 3. Brokerage / investment contributions (Robinhood Brokerage, Fidelity, Vanguard, Zerodha, etc.)
  // Checked AFTER card payoffs so "Robinhood Card Payment" -> transfers, while "Rh Brokerag" -> investments!
  if (direction === 'debit' && INVESTMENT_CONTRIBUTION_RE.test(haystack)) {
    return { bucketId: 'investments', isSubscription: false };
  }

  // 4. Genuine earnings (Payroll, Salary, Direct Deposit, Tax Refund, Reimbursements)
  if (direction === 'credit' && EARNINGS_SIGNAL_RE.test(haystack)) {
    const isSalary = /\b(payroll|salary|paycheck|direct deposit)\b/i.test(haystack);
    return { bucketId: isSalary ? 'income-salary' : 'income-other', isSubscription: false };
  }

  // 4. Built-in merchant dictionary (word-boundary safe)
  for (const rule of DEFAULT_MERCHANT_RULES) {
    if (!rule.pattern) continue;
    if (matchesRulePattern(haystack, rule.pattern)) {
      return {
        bucketId: rule.bucketId,
        isSubscription: Boolean(rule.isSubscription || rule.bucketId === 'subscriptions'),
      };
    }
  }

  // 4. Fallback semantic heuristics (word-boundary safe, mapped to clean subcategories)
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
  if (/\b(cinema|theater|theatre|movie|concert|museum|tickets|bowling|arcade)\b/i.test(haystack)) {
    return { bucketId: 'entertainment', isSubscription: false };
  }
  if (/\b(fuel|petrol|diesel|gas station|parking|toll|metro|transit|cab|taxi|rideshare)\b/i.test(haystack)) {
    return { bucketId: 'transport', isSubscription: false };
  }
  if (/\b(airline|airways|flight|hotel|resort|motel|lodging)\b/i.test(haystack)) {
    return { bucketId: 'travel', isSubscription: false };
  }
  if (/\b(rent|mortgage|lease|apartment|hoa)\b/i.test(haystack)) {
    return { bucketId: 'housing', isSubscription: false };
  }
  if (/\b(electric|water bill|broadband|fiber|wifi|internet|mobile recharge|postpaid|utility|wireless)\b/i.test(haystack)) {
    return { bucketId: 'utilities', isSubscription: false };
  }
  if (/\b(pharmacy|hospital|clinic|dental|dentist|doctor|medical|optometry|health)\b/i.test(haystack)) {
    return { bucketId: 'health', isSubscription: false };
  }
  if (/\b(neft|imps|rtgs|transfer to|internal transfer|atm withdrawal)\b/i.test(haystack)) {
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
): string {
  const normMerchant = merchant
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .slice(0, 28);
  return `${date}|${direction}|${amount.toFixed(2)}|${currency}|${normMerchant}`;
}

export function cleanMerchantName(raw: string): string {
  let s = raw
    .replace(/\s+/g, ' ')
    // Strip Indian UPI / NEFT / IMPS prefixes
    .replace(/^(UPI\/DR\/\d+\/|UPI\/CR\/\d+\/|UPI-|TO TRANSFER-UPI\/DR\/\d+\/|BY TRANSFER-)/i, '')
    .replace(/^(POS\s+\d+\s+|ATM\s+|NEFT\*[^*]+\*|IMPS\/\d+\/|ACH\s+(DEBIT|CREDIT)\s+)/i, '')
    // Strip US BofA / Chase debit & card processor prefixes (CHECKCARD, SQ *, TST*, DD *, APLPAY, PAYPAL *)
    .replace(/^(CHECKCARD\s+\d{4}\s+|PURCHASE\s+\d{4}\s+|RECURRING\s+PAYMENT\s+AUTHORIZED\s+ON\s+\d{2}\/\d{2}\s+)/i, '')
    .replace(/^(SQ\s*\*|TST\s*\*|DD\s*\*|SP\s+|APLPAY\s+|APPLE PAY\s+|PAYPAL\s*\*|CKE\*|IC\*)\s*/i, '')
    // Strip bank IFSC / UPI handles / long confirmation IDs
    .replace(/\b(SBIN\d+|ICIC\d+|HDFC\d+|UTIB\d+|YESB\d+|OKICICI|OKAXIS|OKHDFCBANK|OKSBI|YBL|IBL|AXL)\b/gi, '')
    .replace(/@[a-z0-9._-]+/gi, '')
    .replace(/\b(CONF#|CONFIRMATION#|ID:|INDN:|CO ID:|PPD|WEB|CCD)\s*[A-Z0-9\-]+/gi, '')
    .replace(/\b\d{7,}\b/g, '')
    // Strip trailing US state + card suffix noise like "MA  1234" or "CA 94105"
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
