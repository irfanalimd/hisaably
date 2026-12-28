import type { AccountType, Currency, MerchantRule } from '../../types';
import {
  buildImportHash,
  CARD_BILL_PAYOFF_RE,
  CHASE_CARD_PAYMENT_RE,
  classifyMerchant,
  cleanMerchantName,
  INTERNAL_TRANSFER_RE,
} from '../categorizer';
import { assessCategoryConfidence } from '../categoryConfidence';
import type { DetectedAccountHint, DetectedDocumentKind, ParsedTransactionDraft } from '../types';

export interface BankDetectionMeta {
  kind: DetectedDocumentKind;
  label: string;
  institution: string;
  accountType: AccountType;
  isCard: boolean;
}

export interface StatementPeriodHint {
  year: number;
  closingMonth?: number;
  closingDate?: string;
  closingDay?: number;
}

export interface ParseOptions {
  treatChasePaymentsAsTransfer?: boolean;
  ownUpiHandles?: string[];
}

const MONTHS: Record<string, number> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  sept: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

export const CREDIT_CARD_SIGNALS_RE =
  /\b(credit card|minimum payment due|new balance total|total credit line|credit access line|available credit|cash advance|purchases and adjustments|payment thank you|statement closing date|billing cycle|reward points|rewards summary|customized cash rewards|unlimited cash rewards|travel rewards|sapphire|freedom unlimited|freedom flex|apple card|american express|amex|capital one|discover card|citi custom cash|citi double cash|bilt mastercard|robinhood gold card|robinhood credit|coastal community bank|sbi card|total amount due|minimum amount due)\b/i;

export const BANK_CHECKING_SIGNALS_RE =
  /\b(adv safebalance|safebalance banking|advantage banking|advantage plus|checking summary|savings summary|deposits and other additions|withdrawals and other subtractions|atm and debit card subtractions|beginning balance|ending balance|daily ledger balance|txn date\s+value date|opening balance|closing balance|savings account)\b/i;

export const SAVINGS_SIGNALS_RE =
  /\b(advantage savings|savings summary|savings account|annual percentage yield earned|interest paid year to date|interest earned)\b/i;

export const SKIP_LINE_RE =
  /\b(opening balance|closing balance|beginning balance|ending balance|brought forward|carried forward|statement summary|total debits|total credits|total purchases|total payments|total deposits|total withdrawals|total atm|total other|total fees|total interest|page \d+ of \d+|account summary|previous balance|new balance|minimum payment due|available credit|credit line|date\s+description|txn date\s+value date|transaction date\s+posting date|totals year-to-date|interest charged on)\b/i;

export function normalizeLine(raw: string): string {
  return raw
    .replace(/[\u2212\u2013\u2014]/g, '-') // Normalize Unicode minus / en-dash / em-dash (BofA credit card uses −21.27!)
    .replace(/\s+/g, ' ')
    .trim();
}

const STRONG_CARD_SIGNALS_RE =
  /\b(new balance total|total credit line|credit access line|minimum payment due|purchases and adjustments|cash credit line|total amount due|minimum amount due|sapphire preferred|sapphire reserve|freedom unlimited|freedom flex|robinhood gold card|customized cash rewards|unlimited cash rewards|travel rewards|apple card)\b/i;

const STRONG_BANK_HEADER_RE =
  /\b(adv safebalance|safebalance banking|advantage banking|advantage plus|advantage savings|checking summary|savings summary|deposits and other additions|withdrawals and other subtractions|atm and debit card subtractions|daily ledger balance|txn date\s+value date|transaction remarks|withdrawal amount\s*\(inr\)|deposit amount\s*\(inr\)|balance\s*\(inr\))\b/i;

export function isCreditCardStatement(text: string): boolean {
  const head = text.slice(0, 1800);
  // 1. Unambiguous checking/savings header at top of statement wins over transaction text mentioning cards
  if (STRONG_BANK_HEADER_RE.test(head)) return false;
  // 2. Unambiguous credit-card summary fields win over page-3 autopay disclosures mentioning "checking or savings account"
  if (STRONG_CARD_SIGNALS_RE.test(text)) return true;

  const hasCardSignals = CREDIT_CARD_SIGNALS_RE.test(text);
  const hasCheckingSignals = BANK_CHECKING_SIGNALS_RE.test(head);
  if (hasCardSignals && !hasCheckingSignals) return true;
  if (hasCheckingSignals) return false;
  return false;
}

export function formatYMD(y: number, m: number, d: number): string | null {
  if (m < 1 || m > 12 || d < 1 || d > 31 || y < 2000 || y > 2100) return null;
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

export function parseAmount(token: string): number {
  const cleaned = token
    .replace(/[\u2212\u2013\u2014]/g, '-')
    .replace(/[₹$,\s]/g, '')
    .replace(/(CR|DR)$/i, '');
  const val = Number(cleaned);
  return Number.isFinite(val) ? val : NaN;
}

export function inferStatementPeriod(text: string): StatementPeriodHint {
  const norm = normalizeLine(text.slice(0, 2800));

  // 1. Explicit full month-name range (with OR without first year:
  //    "October 14, 2026 through November 12, 2026", "October 14 - November 12, 2026",
  //    "May 9, 2026 to June 9, 2026", "December 14, 2025 - January 13, 2026")
  const monthNameRange = norm.match(
    /\b[A-Za-z]{3,9}\s+\d{1,2}(?:,?\s+20\d{2})?\s*(?:to|through|-)\s*([A-Za-z]{3,9})\s+(\d{1,2}),?\s+(20\d{2})\b/i,
  );
  if (monthNameRange) {
    const m = MONTHS[monthNameRange[1].slice(0, 3).toLowerCase()];
    const d = Number(monthNameRange[2]);
    const y = Number(monthNameRange[3]);
    if (m && d >= 1 && d <= 31) {
      return { year: y, closingMonth: m, closingDay: d, closingDate: formatYMD(y, m, d) ?? undefined };
    }
  }

  // 2. Explicit "Statement Closing Date 06/17/2026"
  const closing = norm.match(/statement closing date[:\s]+(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})/i);
  if (closing) {
    const m = Number(closing[1]);
    const d = Number(closing[2]);
    const y = closing[3].length === 2 ? 2000 + Number(closing[3]) : Number(closing[3]);
    if (m >= 1 && m <= 12 && y >= 2000 && y <= 2100) {
      return { year: y, closingMonth: m, closingDay: d, closingDate: formatYMD(y, m, d) ?? undefined };
    }
  }

  // 3. Explicit numeric date range (e.g. "10/14/2026 - 11/12/2026" or "12/15/25 - 01/14/26")
  const numericRange = norm.match(
    /\b\d{1,2}[\/\-]\d{1,2}[\/\-]\d{2,4}\s*(?:-|to|through)\s*(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})\b/i,
  );
  if (numericRange) {
    const m = Number(numericRange[1]);
    const d = Number(numericRange[2]);
    const y = numericRange[3].length === 2 ? 2000 + Number(numericRange[3]) : Number(numericRange[3]);
    if (m >= 1 && m <= 12 && y >= 2000 && y <= 2100) {
      return { year: y, closingMonth: m, closingDay: d, closingDate: formatYMD(y, m, d) ?? undefined };
    }
  }

  // 4. Single end-date phrase (e.g. "Ending balance on June 16, 2026" or "through November 12, 2026")
  const monthNameEnd = norm.match(
    /\b(?:to|through|ending balance on)\s+([A-Za-z]{3,9})\s+(\d{1,2}),?\s+(20\d{2})\b/i,
  );
  if (monthNameEnd) {
    const m = MONTHS[monthNameEnd[1].slice(0, 3).toLowerCase()];
    const d = Number(monthNameEnd[2]);
    const y = Number(monthNameEnd[3]);
    if (m && d >= 1 && d <= 31) {
      return { year: y, closingMonth: m, closingDay: d, closingDate: formatYMD(y, m, d) ?? undefined };
    }
  }

  // 5. Fallback numeric range end
  const rangeEnd = norm.match(/(?:-|\b(?:to|through))\s*(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})\b/i);
  if (rangeEnd) {
    const m = Number(rangeEnd[1]);
    const d = Number(rangeEnd[2]);
    const y = rangeEnd[3].length === 2 ? 2000 + Number(rangeEnd[3]) : Number(rangeEnd[3]);
    if (m >= 1 && m <= 12 && y >= 2000 && y <= 2100) {
      return { year: y, closingMonth: m, closingDay: d, closingDate: formatYMD(y, m, d) ?? undefined };
    }
  }

  // 6. Lowest-priority dot-separated date fallback (e.g. ICICI "01.11.2026 - 30.11.2026" or "27.11.2026")
  const dotRange = norm.match(
    /\b\d{1,2}\.\d{1,2}\.\d{2,4}\s*(?:-|to|through)\s*(\d{1,2})\.(\d{1,2})\.(\d{2,4})\b/i,
  );
  if (dotRange) {
    const d = Number(dotRange[1]);
    const mo = Number(dotRange[2]);
    const y = dotRange[3].length === 2 ? 2000 + Number(dotRange[3]) : Number(dotRange[3]);
    if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31 && y >= 2000 && y <= 2100) {
      return { year: y, closingMonth: mo, closingDay: d, closingDate: formatYMD(y, mo, d) ?? undefined };
    }
  }
  const dotSingle = norm.match(/\b(\d{1,2})\.(\d{1,2})\.(20\d{2})\b/);
  if (dotSingle) {
    const d = Number(dotSingle[1]);
    const mo = Number(dotSingle[2]);
    const y = Number(dotSingle[3]);
    if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
      return { year: y, closingMonth: mo, closingDay: d, closingDate: formatYMD(y, mo, d) ?? undefined };
    }
  }

  const m = text.match(/\b(202[0-9]|203[0-5])\b/);
  return { year: m ? Number(m[1]) : new Date().getFullYear() };
}

export function extractAccountHint(
  text: string,
  meta: { label: string; institution: string; accountType: AccountType; isCard: boolean },
  period: StatementPeriodHint,
  detectedLast4?: string,
): DetectedAccountHint {
  const norm = normalizeLine(text);
  const currency: Currency = /₹|\binr\b|\brs\.?\b|ifsc|upi/i.test(text) ? 'INR' : 'USD';

  let last4 = detectedLast4;
  if (!last4) {
    const extractFromSlice = (slice: string): string | undefined => {
      const m =
        slice.match(
          /(?<!\b(?:to|from)\s+)account\s*(?:number|no\.?|#)[:\s]+((?:[x*#]{1,4}|[0-9]{1,4})(?:[\s-](?:[x*#]{1,4}|[0-9]{1,4}(?!\/))){1,4}|[x*#0-9]{4,20})\b/i,
        ) ??
        slice.match(
          /(?<!\b(?:to|from)\s+)card\s*(?:ending in|no\.?|number)[:\s]+((?:[x*#]{1,4}|[0-9]{1,4})(?:[\s-](?:[x*#]{1,4}|[0-9]{1,4}(?!\/))){1,4}|[x*#0-9]{4,20})\b/i,
        );
      if (!m) return undefined;
      const digits = m[1].replace(/\D/g, '');
      return digits.length >= 4 ? digits.slice(-4) : undefined;
    };
    // Search statement header first so transfer lines ("Payment to ACCT# 1753") never hijack last4
    last4 = extractFromSlice(norm.slice(0, 1800)) ?? extractFromSlice(norm);
  }

  let endingBalance: number | undefined;
  const endBalMatch =
    norm.match(/ending balance(?:\s+on\s+[A-Za-z]+\s+\d{1,2},?\s+\d{4})?\s+(-?\$?[\d,]+\.\d{2})/i) ??
    norm.match(/new balance total\s+(-?\$?[\d,]+\.\d{2})/i) ??
    norm.match(/new balance\s+(-?\$?[\d,]+\.\d{2})/i) ??
    norm.match(/closing balance\s+(?:₹|inr|rs\.?)?\s*(-?[\d,]+\.\d{2})/i);
  if (endBalMatch) {
    const val = parseAmount(endBalMatch[1]);
    if (Number.isFinite(val)) endingBalance = val;
  }

  let creditLimit: number | undefined;
  if (meta.isCard) {
    const limMatch = norm.match(
      /(?:total credit line|credit access line|credit limit)\s+\$?([\d,]+(?:\.\d{2})?)/i,
    );
    if (limMatch) {
      const val = parseAmount(limMatch[1]);
      if (Number.isFinite(val) && val > 0) creditLimit = val;
    }
  }

  const suggestedName = last4 ? `${meta.label} ···${last4}` : meta.label;
  const fingerprint = `${meta.institution.toLowerCase().replace(/\s+/g, '')}:${meta.accountType}:${last4 ?? 'default'}`;

  return {
    institution: meta.institution,
    suggestedName,
    type: meta.accountType,
    last4,
    currency,
    endingBalance,
    balanceAsOf: period.closingDate,
    creditLimit,
    statementCloseDay: period.closingDay && period.closingDay <= 28 ? period.closingDay : undefined,
    fingerprint,
  };
}

export function normalizeDateString(
  raw: string,
  fallbackYear: number,
  preferMDY = false,
  closingMonth?: number,
): string | null {
  const s = raw.trim();

  let m = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  if (m) return formatYMD(Number(m[1]), Number(m[2]), Number(m[3]));

  m = s.match(/^(\d{1,2})[\s\-/]([A-Za-z]{3,4})[\s\-/](\d{2,4})$/);
  if (m) {
    const day = Number(m[1]);
    const month = MONTHS[m[2].toLowerCase()];
    const year = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    if (month) return formatYMD(year, month, day);
  }

  m = s.match(/^([A-Za-z]{3,4})\s+(\d{1,2}),?\s+(\d{2,4})$/);
  if (m) {
    const month = MONTHS[m[1].toLowerCase()];
    const day = Number(m[2]);
    const year = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    if (month) return formatYMD(year, month, day);
  }

  m = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})$/);
  if (m) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    const year = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    let month: number;
    let day: number;
    if (preferMDY) {
      month = a;
      day = b;
      if (month > 12 && day <= 12) [month, day] = [day, month];
    } else {
      day = a;
      month = b;
      if (month > 12 && day <= 12) [month, day] = [day, month];
    }
    return formatYMD(year, month, day);
  }

  m = s.match(/^(\d{1,2})\.(\d{1,2})\.(\d{2,4})$/);
  if (m) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    const year = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    let month: number;
    let day: number;
    if (preferMDY) {
      month = a;
      day = b;
      if (month > 12 && day <= 12) [month, day] = [day, month];
    } else {
      day = a;
      month = b;
      if (month > 12 && day <= 12) [month, day] = [day, month];
    }
    return formatYMD(year, month, day);
  }

  m = s.match(/^(\d{1,2})\/(\d{1,2})$/);
  if (m) {
    const month = Number(m[1]);
    const day = Number(m[2]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      let resolvedYear = fallbackYear;
      if (closingMonth && closingMonth <= 2 && month >= 11) {
        resolvedYear = fallbackYear - 1;
      }
      return formatYMD(resolvedYear, month, day);
    }
  }

  return null;
}

export function makeDraft(
  date: string,
  rawDesc: string,
  amount: number,
  currency: Currency,
  direction: 'debit' | 'credit',
  source: string,
  isCard: boolean,
  customRules: MerchantRule[],
  occCounts: Map<string, number>,
  parseOpts: ParseOptions = {},
  confidence = 0.85,
): ParsedTransactionDraft {
  const merchant = cleanMerchantName(rawDesc);
  const { bucketId, isSubscription } = classifyMerchant(
    merchant,
    rawDesc,
    customRules,
    direction,
    parseOpts,
  );
  const isInternalTransfer = INTERNAL_TRANSFER_RE.test(rawDesc);
  const isChasePayoff = CHASE_CARD_PAYMENT_RE.test(rawDesc);
  const isCardPayoff =
    (isChasePayoff && parseOpts.treatChasePaymentsAsTransfer !== false) ||
    (!isChasePayoff && CARD_BILL_PAYOFF_RE.test(rawDesc));

  const finalBucket = isInternalTransfer || isCardPayoff ? 'transfers' : bucketId;
  const isTransfer = finalBucket === 'transfers';

  let selected = false;
  if (!isInternalTransfer && !isCardPayoff && !isTransfer) {
    selected = true;
    if (isCard && direction === 'credit' && /\b(payment|autopay)\b/i.test(rawDesc)) {
      selected = false;
    }
  }

  const roundedAmount = Math.round(Math.abs(amount) * 100) / 100;
  const confMeta = assessCategoryConfidence({
    merchant,
    rawDesc,
    bucketId: finalBucket,
    direction,
    amount: roundedAmount,
    currency,
    customRules,
    parseOpts,
  });

  // Occurrence-aware deterministic hash: allows 2 legitimate $500 deposits on the same day
  // while still 100% deduplicating if the user re-uploads the exact same PDF!
  const baseKey = buildImportHash(date, Math.abs(amount), currency, merchant, direction, 1);
  const occ = (occCounts.get(baseKey) ?? 0) + 1;
  occCounts.set(baseKey, occ);
  const importedHash = buildImportHash(date, Math.abs(amount), currency, merchant, direction, occ);

  return {
    date,
    merchant,
    amount: roundedAmount,
    currency,
    direction,
    bucketId: finalBucket,
    isSubscription,
    source,
    note: rawDesc.trim().slice(0, 140),
    confidence,
    ...confMeta,
    importedHash,
    selected,
  };
}
