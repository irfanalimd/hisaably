import type { MerchantRule } from '../types';
import { DEFAULT_MERCHANT_RULES } from '../vault/defaults';

export function classifyMerchant(
  merchant: string,
  note = '',
  customRules: MerchantRule[] = [],
): { bucketId: string; isSubscription: boolean } {
  const haystack = `${merchant} ${note}`.toLowerCase().trim();
  const rules = [...customRules, ...DEFAULT_MERCHANT_RULES];

  // Explicit P2P / bank transfer / payroll prefixes take priority over loose substrings
  if (/\b(zelle payment|online banking transfer|wire transfer|des:payroll|tax ref|self transfer|cc payment|autopay payment thank you)\b/i.test(haystack)) {
    return { bucketId: 'transfers', isSubscription: false };
  }

  for (const rule of rules) {
    if (!rule.pattern) continue;
    if (haystack.includes(rule.pattern.toLowerCase())) {
      return {
        bucketId: rule.bucketId,
        isSubscription: Boolean(rule.isSubscription || rule.bucketId === 'subscriptions'),
      };
    }
  }

  // Fallback semantic heuristics
  if (/\b(autopay|mandate|recurring|subscription|membership|renewal|plan)\b/i.test(haystack)) {
    return { bucketId: 'subscriptions', isSubscription: true };
  }
  if (/\b(cafe|coffee|chai|tea|boba|latte|espresso|brewery|wine|bar|cocktail|beverage|drink)\b/i.test(haystack)) {
    return { bucketId: 'beverages', isSubscription: false };
  }
  if (/\b(food|dining|restaurant|kitchen|bistro|eatery|diner|pizza|burger|biryani|grill|taco|sushi|lunch|dinner|breakfast|snacks)\b/i.test(haystack)) {
    return { bucketId: 'food', isSubscription: false };
  }
  if (/\b(grocery|supermarket|mart|fresh|produce|veggies|organic)\b/i.test(haystack)) {
    return { bucketId: 'groceries', isSubscription: false };
  }
  if (/\b(fuel|petrol|diesel|gas station|parking|toll|metro|cab|taxi|flight|airline|rail)\b/i.test(haystack)) {
    return { bucketId: 'transport', isSubscription: false };
  }
  if (/\b(rent|mortgage|lease|maintenance|hoa)\b/i.test(haystack)) {
    return { bucketId: 'housing', isSubscription: false };
  }
  if (/\b(electric|water|broadband|fiber|wifi|internet|mobile recharge|postpaid|billdesk)\b/i.test(haystack)) {
    return { bucketId: 'utilities', isSubscription: false };
  }
  if (/\b(neft|imps|rtgs|self transfer|transfer to|internal transfer|cc payment|autopay payment thank you)\b/i.test(haystack)) {
    return { bucketId: 'transfers', isSubscription: false };
  }

  return { bucketId: 'other', isSubscription: false };
}

export function buildImportHash(
  date: string,
  amount: number,
  currency: string,
  merchant: string,
): string {
  const normMerchant = merchant
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .slice(0, 28);
  return `${date}|${amount.toFixed(2)}|${currency}|${normMerchant}`;
}

export function cleanMerchantName(raw: string): string {
  let s = raw
    .replace(/\s+/g, ' ')
    .replace(/^(UPI\/DR\/\d+\/|UPI\/CR\/\d+\/|UPI-|TO TRANSFER-UPI\/DR\/\d+\/|BY TRANSFER-)/i, '')
    .replace(/^(POS\s+\d+\s+|ATM\s+|NEFT\*[^*]+\*|IMPS\/\d+\/|ACH\s+(DEBIT|CREDIT)\s+)/i, '')
    .replace(/\b(SBIN\d+|ICIC\d+|HDFC\d+|UTIB\d+|YESB\d+|OKICICI|OKAXIS|OKHDFCBANK|OKSBI|YBL|IBL|AXL)\b/gi, '')
    .replace(/@[a-z0-9._-]+/gi, '')
    .replace(/\b\d{9,}\b/g, '')
    .replace(/^[\/\-:*#.\s]+|[\/\-:*#.\s]+$/g, '')
    .trim();

  if (!s) return raw.trim().slice(0, 60) || 'Unknown Merchant';

  // Extract cleanest segment if slash-delimited UPI string
  if (s.includes('/')) {
    const parts = s
      .split('/')
      .map((p) => p.trim())
      .filter((p) => p.length >= 2 && !/^\d+$/.test(p) && !/^(DR|CR|UPI|PAY|P2M|P2A|MB)$/i.test(p));
    if (parts.length > 0) {
      s = parts[0];
    }
  }

  // Title case all-caps merchants neatly
  if (s === s.toUpperCase() && s.length > 3) {
    s = s
      .toLowerCase()
      .replace(/\b\w/g, (ch) => ch.toUpperCase());
  }
  return s.slice(0, 64);
}
