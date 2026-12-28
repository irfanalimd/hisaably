import type { Currency, MerchantRule } from '../types';
import { DEFAULT_MERCHANT_RULES } from '../vault/defaults';
import {
  ATM_WITHDRAWAL_RE,
  CARD_BILL_PAYOFF_RE,
  CHASE_CARD_PAYMENT_RE,
  EARNINGS_SIGNAL_RE,
  INTERNAL_TRANSFER_RE,
  INVESTMENT_CONTRIBUTION_RE,
  isGenericBankPrefix,
  matchesRulePattern,
} from './categorizer';

export interface CategoryConfidenceInput {
  merchant: string;
  rawDesc: string;
  bucketId: string;
  direction: 'debit' | 'credit';
  amount: number;
  currency: Currency;
  customRules: MerchantRule[];
  parseOpts?: { treatChasePaymentsAsTransfer?: boolean };
}

export interface CategoryConfidenceResult {
  categoryConfidence: 'high' | 'medium' | 'low';
  needsCategoryReview: boolean;
  suggestedBucketId: string;
  suggestedAlternatives: string[];
  suggestionReason?: string;
}

/**
 * Broad category words inside DEFAULT_MERCHANT_RULES that indicate a heuristic
 * keyword hit rather than an exact known brand/merchant.
 */
const SOFT_KEYWORD_PATTERNS = new Set([
  'coffee',
  'espresso',
  'roasters',
  'boba',
  'matcha',
  'brewery',
  'taproom',
  'tavern',
  'liquor',
  'wine & spirits',
  'cocktail',
  'biryani',
  'tandoor',
  'restaurant',
  'dining',
  'bakery',
  'eatery',
  'taqueria',
  'pizzeria',
  'ramen',
  'sushi',
  'grill',
  'bistro',
  'kitchen',
  'pizza',
  'catering',
  'bagels',
  'gelato',
  'parking',
  'car wash',
  'apartments',
  'residential',
  'pharmacy',
  'dental',
  'hospital',
  'clinic',
]);

const BUCKET_LABELS: Record<string, string> = {
  'beverages-coffee': 'Coffee',
  'beverages-drinks': 'Drinks & Bars',
  'food-dining': 'Dining Out',
  'food-delivery': 'Delivery',
  groceries: 'Groceries',
  entertainment: 'Entertainment',
  transport: 'Transport',
  travel: 'Travel',
  housing: 'Housing',
  utilities: 'Utilities',
  health: 'Health',
  subscriptions: 'Subscriptions',
  shopping: 'Shopping',
  transfers: 'Transfers',
  'income-salary': 'Salary & Payroll',
  'income-other': 'Other Earnings',
  other: 'Other',
};

const CONTEXTUAL_ALTERNATIVES: Record<string, string[]> = {
  'beverages-coffee': ['food-dining', 'groceries', 'other'],
  'beverages-drinks': ['food-dining', 'entertainment', 'other'],
  'food-dining': ['food-delivery', 'groceries', 'other'],
  'food-delivery': ['food-dining', 'groceries', 'other'],
  groceries: ['food-dining', 'shopping', 'other'],
  entertainment: ['travel', 'shopping', 'other'],
  transport: ['travel', 'utilities', 'other'],
  travel: ['transport', 'food-dining', 'other'],
  housing: ['transfers', 'utilities', 'other'],
  utilities: ['subscriptions', 'housing', 'other'],
  health: ['groceries', 'shopping', 'other'],
  subscriptions: ['utilities', 'entertainment', 'other'],
  shopping: ['groceries', 'other', 'entertainment'],
  transfers: ['housing', 'other', 'shopping'],
  'income-salary': ['income-other', 'transfers'],
  'income-other': ['income-salary', 'transfers'],
  other: ['food-dining', 'groceries', 'transport', 'transfers'],
};

interface SoftHeuristicRule {
  re: RegExp;
  bucketId: string;
  reasonPrefix?: string;
  alternatives: string[];
}

const SOFT_HEURISTIC_RULES: SoftHeuristicRule[] = [
  {
    re: /\b(cafe|coffee|chai|tea house|boba|latte|espresso|matcha|roaster)\b/i,
    bucketId: 'beverages-coffee',
    alternatives: ['food-dining', 'groceries', 'other'],
  },
  {
    re: /\b(brewery|taproom|wine|cocktail|liquor|tavern|spirits|beverage)\b/i,
    bucketId: 'beverages-drinks',
    alternatives: ['food-dining', 'entertainment', 'other'],
  },
  {
    re: /\b(sizzling|food|dining|restaurant|kitchen|bistro|eatery|diner|pizza|burger|biryani|grill|taco|sushi|ramen|thai|curry|tandoor|bakery|noodle|wings|deli|bagel|donut|dhaba|tiffin|chaat)\b/i,
    bucketId: 'food-dining',
    reasonPrefix: 'Looks like dining',
    alternatives: ['food-delivery', 'groceries', 'other'],
  },
  {
    re: /\b(grocery|supermarket|grocer|produce|organic market|fresh market|kirana|provisions?|super\s*mart|mart)\b/i,
    bucketId: 'groceries',
    alternatives: ['food-dining', 'shopping', 'other'],
  },
  {
    re: /\b(cinema|theater|theatre|movie|concert|museum|tickets|bowling|arcade|stateparks)\b/i,
    bucketId: 'entertainment',
    alternatives: ['travel', 'shopping', 'other'],
  },
  {
    re: /\b(fuel|petrol|diesel|gas station|parking|toll|metro|transit|cab|taxi|rideshare|travels|rickshaw)\b/i,
    bucketId: 'transport',
    alternatives: ['travel', 'utilities', 'other'],
  },
  {
    re: /\b(airline|airways|flight|hotel|resort|motel|lodging)\b/i,
    bucketId: 'travel',
    alternatives: ['transport', 'food-dining', 'other'],
  },
  {
    re: /\b(rent|apartment|hoa|lease)\b/i,
    bucketId: 'housing',
    alternatives: ['transfers', 'utilities', 'other'],
  },
  {
    re: /\b(electric|electricity|water bill|broadband|fiber|wifi|internet|mobile recharge|recharge|postpaid|utility|wireless|municipal)\b/i,
    bucketId: 'utilities',
    alternatives: ['subscriptions', 'housing', 'other'],
  },
  {
    re: /\b(pharmacy|hospital|clinic|dental|dentist|doctor|medical|optometry|health|chemist|diagnostics)\b/i,
    bucketId: 'health',
    alternatives: ['groceries', 'shopping', 'other'],
  },
  {
    re: /\b(autopay|mandate|recurring|subscription|membership|renewal)\b/i,
    bucketId: 'subscriptions',
    alternatives: ['utilities', 'entertainment', 'other'],
  },
];

const UPI_VPA_RE =
  /@[a-z0-9]*(?:ibl|ybl|okaxis|oksbi|okhdfcbank|okicici|ptys|ptyes|ptaxis|ptsbi|okbizax|okbizaxis|okbizhdfc|axl|kotak|upi|paytm|icici|apl|yapl|rapl|freecharge|airtel|jio|slice|naviaxis|superyes|jupiteraxis|idfcbank|barodampay|federal|indus|rbl|yesbank|hsbc|citi|sbi|hdfcbank|axisbank|waicici|wasbi|wahdfcbank|waaxis)\b/i;

const MERCHANT_QR_VPA_RE =
  /@(?:okbizax|okbizaxis|okbizhdfc|okbizicici|okbizsbi|paytmqr|m\.pqr|bharatpe|rxairte|rzp)\b|(?:^|\/)(?:paytmqr|bharatpe|q\d{6,})[a-z0-9._-]*@/i;

const SELF_TRANSFER_RE = /\b(self transfer|own account|from self)\b/i;
const BANK_RAIL_TRANSFER_RE = /\b(neft|imps|rtgs)\b/i;
const FALLBACK_TRANSFER_RE = /\b(neft|imps|rtgs|transfer to|internal transfer)\b/i;

function labelFor(bucketId: string): string {
  return BUCKET_LABELS[bucketId] ?? bucketId;
}

function uniqueAlternatives(suggested: string, candidates: string[], max = 4): string[] {
  const out: string[] = [];
  for (const id of candidates) {
    if (id === suggested || out.includes(id)) continue;
    out.push(id);
    if (out.length >= max) break;
  }
  return out;
}

/**
 * Computes confidence level and contextual confirmation suggestions for a parsed
 * transaction draft without mutating categorizer.ts or existing categorization output.
 */
export function assessCategoryConfidence(
  input: CategoryConfidenceInput,
): CategoryConfidenceResult {
  const { merchant, rawDesc, bucketId, direction, amount, currency, customRules, parseOpts } = input;
  const haystack = `${merchant} ${rawDesc}`.toLowerCase().trim();

  // 1. User-learned custom rule (skipping poisoned generic bank prefixes)
  for (const rule of customRules) {
    if (!rule.pattern || isGenericBankPrefix(rule.pattern)) continue;
    if (matchesRulePattern(haystack, rule.pattern)) {
      return {
        categoryConfidence: 'high',
        needsCategoryReview: false,
        suggestedBucketId: bucketId,
        suggestedAlternatives: [],
      };
    }
  }

  // 2. Deterministic accounting signals: internal transfers, card bill payoffs, investments, earnings
  const isChaseOptOut =
    parseOpts?.treatChasePaymentsAsTransfer === false && CHASE_CARD_PAYMENT_RE.test(haystack);

  if (
    INTERNAL_TRANSFER_RE.test(haystack) ||
    (!isChaseOptOut && CARD_BILL_PAYOFF_RE.test(haystack)) ||
    INVESTMENT_CONTRIBUTION_RE.test(haystack)
  ) {
    return {
      categoryConfidence: 'high',
      needsCategoryReview: false,
      suggestedBucketId: bucketId,
      suggestedAlternatives: [],
    };
  }

  if (ATM_WITHDRAWAL_RE.test(haystack)) {
    return {
      categoryConfidence: 'high',
      needsCategoryReview: false,
      suggestedBucketId: bucketId,
      suggestedAlternatives: [],
    };
  }

  if (direction === 'credit' && EARNINGS_SIGNAL_RE.test(haystack)) {
    return {
      categoryConfidence: 'high',
      needsCategoryReview: false,
      suggestedBucketId: bucketId,
      suggestedAlternatives: [],
    };
  }

  // 3. Built-in merchant dictionary (distinguish exact known brands vs broad keyword entries)
  for (const rule of DEFAULT_MERCHANT_RULES) {
    if (!rule.pattern) continue;
    if (direction === 'debit' && (rule.bucketId === 'income' || rule.bucketId.startsWith('income-'))) {
      continue;
    }
    if (matchesRulePattern(haystack, rule.pattern)) {
      const normalizedPattern = rule.pattern.trim().toLowerCase();
      if (SOFT_KEYWORD_PATTERNS.has(normalizedPattern)) {
        const target = bucketId;
        const alts = uniqueAlternatives(
          target,
          CONTEXTUAL_ALTERNATIVES[target] ?? ['other', 'shopping', 'transfers'],
          3,
        );
        return {
          categoryConfidence: 'medium',
          needsCategoryReview: true,
          suggestedBucketId: target,
          suggestedAlternatives: alts,
          suggestionReason: `Matched "${normalizedPattern}" · confirm ${labelFor(target)}`,
        };
      }
      return {
        categoryConfidence: 'high',
        needsCategoryReview: false,
        suggestedBucketId: bucketId,
        suggestedAlternatives: [],
      };
    }
  }

  // 4. Ambiguous incoming IMPS / NEFT / RTGS credit (no explicit salary/refund/dividend/interest signal)
  if (
    direction === 'credit' &&
    BANK_RAIL_TRANSFER_RE.test(haystack) &&
    !SELF_TRANSFER_RE.test(haystack)
  ) {
    return {
      categoryConfidence: 'low',
      needsCategoryReview: true,
      suggestedBucketId: 'income-other',
      suggestedAlternatives: ['income-salary', 'transfers'],
      suggestionReason: 'Incoming IMPS/NEFT — earnings or transfer?',
    };
  }

  // 5. Soft keyword heuristics (including dining terms like "sizzling" and grocery terms like "mart")
  for (const rule of SOFT_HEURISTIC_RULES) {
    const m = haystack.match(rule.re);
    if (!m) continue;
    const matchedTerm = m[1].toLowerCase();
    const target = bucketId !== 'other' && bucketId !== 'transfers' ? bucketId : rule.bucketId;
    const alts = uniqueAlternatives(target, rule.alternatives, 3);
    const reason = rule.reasonPrefix
      ? `${rule.reasonPrefix} · confirm ${labelFor(target)}`
      : `Matched "${matchedTerm}" · confirm ${labelFor(target)}`;
    return {
      categoryConfidence: 'medium',
      needsCategoryReview: true,
      suggestedBucketId: target,
      suggestedAlternatives: alts,
      suggestionReason: reason,
    };
  }

  // 6. UPI merchant QR or P2P individual payment (did not match a known brand or soft keyword)
  const isUpiMerchantQr = /\bupi\//i.test(rawDesc) && MERCHANT_QR_VPA_RE.test(rawDesc);
  if (isUpiMerchantQr && direction === 'debit') {
    return {
      categoryConfidence: 'low',
      needsCategoryReview: true,
      suggestedBucketId: 'other',
      suggestedAlternatives: ['food-dining', 'groceries', 'shopping', 'health'],
      suggestionReason: 'UPI merchant QR — pick category',
    };
  }

  const isUpiP2p = /\bupi\//i.test(rawDesc) && UPI_VPA_RE.test(rawDesc);
  if (isUpiP2p && direction === 'debit') {
    const isLarge =
      (currency === 'INR' && amount >= 5000) || (currency === 'USD' && amount >= 500);
    if (isLarge) {
      return {
        categoryConfidence: 'low',
        needsCategoryReview: true,
        suggestedBucketId: 'transfers',
        suggestedAlternatives: ['housing', 'other', 'shopping'],
        suggestionReason: 'UPI to an individual — transfer or expense?',
      };
    }

    const isSmall =
      (currency === 'INR' && amount <= 100) || (currency === 'USD' && amount <= 5);
    if (isSmall) {
      return {
        categoryConfidence: 'low',
        needsCategoryReview: true,
        suggestedBucketId: 'other',
        suggestedAlternatives: ['beverages-coffee', 'food-dining', 'transport', 'transfers'],
        suggestionReason: 'Small UPI payment — confirm category',
      };
    }

    return {
      categoryConfidence: 'low',
      needsCategoryReview: true,
      suggestedBucketId: 'other',
      suggestedAlternatives: ['food-dining', 'groceries', 'transport', 'transfers'],
      suggestionReason: 'UPI to an individual — pick category',
    };
  }

  // 7. Generic debit transfer or unrecognized merchant / credit
  if (direction === 'debit' && bucketId === 'transfers' && FALLBACK_TRANSFER_RE.test(haystack)) {
    return {
      categoryConfidence: 'low',
      needsCategoryReview: true,
      suggestedBucketId: 'transfers',
      suggestedAlternatives: ['housing', 'other', 'shopping'],
      suggestionReason: 'Transfer — confirm category',
    };
  }

  if (direction === 'debit' && bucketId === 'other') {
    return {
      categoryConfidence: 'low',
      needsCategoryReview: true,
      suggestedBucketId: 'other',
      suggestedAlternatives: ['food-dining', 'groceries', 'transport', 'transfers'],
      suggestionReason: 'Unrecognized merchant — confirm category',
    };
  }

  if (direction === 'credit') {
    return {
      categoryConfidence: 'low',
      needsCategoryReview: true,
      suggestedBucketId: 'income-other',
      suggestedAlternatives: ['income-salary', 'transfers'],
      suggestionReason: 'Incoming credit — confirm category',
    };
  }

  return {
    categoryConfidence: 'high',
    needsCategoryReview: false,
    suggestedBucketId: bucketId,
    suggestedAlternatives: [],
  };
}
