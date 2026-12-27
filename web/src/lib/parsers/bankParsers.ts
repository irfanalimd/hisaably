import type { AccountType, Currency, MerchantRule } from '../types';
import {
  buildImportHash,
  CARD_BILL_PAYOFF_RE,
  CHASE_CARD_PAYMENT_RE,
  classifyMerchant,
  cleanMerchantName,
  INTERNAL_TRANSFER_RE,
} from './categorizer';
import type { DetectedAccountHint, DetectedDocumentKind, ParsedTransactionDraft } from './types';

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

const CREDIT_CARD_SIGNALS_RE =
  /\b(credit card|minimum payment due|new balance total|total credit line|credit access line|available credit|cash advance|purchases and adjustments|payment thank you|statement closing date|billing cycle|reward points|rewards summary|customized cash rewards|unlimited cash rewards|travel rewards|sapphire|freedom unlimited|freedom flex|apple card|american express|amex|capital one|discover card|citi custom cash|citi double cash|bilt mastercard|robinhood gold card|robinhood credit|coastal community bank|sbi card|total amount due|minimum amount due)\b/i;

const BANK_CHECKING_SIGNALS_RE =
  /\b(adv safebalance|safebalance banking|advantage banking|advantage plus|checking summary|savings summary|deposits and other additions|withdrawals and other subtractions|atm and debit card subtractions|beginning balance|ending balance|daily ledger balance|txn date\s+value date|opening balance|closing balance|savings account)\b/i;

const SAVINGS_SIGNALS_RE =
  /\b(advantage savings|savings summary|savings account|annual percentage yield earned|interest paid year to date|interest earned)\b/i;

function normalizeLine(raw: string): string {
  return raw
    .replace(/[\u2212\u2013\u2014]/g, '-') // Normalize Unicode minus / en-dash / em-dash (BofA credit card uses −21.27!)
    .replace(/\s+/g, ' ')
    .trim();
}

export function isCreditCardStatement(text: string): boolean {
  const head = text.slice(0, 1200);
  const hasCardSignals = CREDIT_CARD_SIGNALS_RE.test(text);
  const hasCheckingSignals = BANK_CHECKING_SIGNALS_RE.test(text);
  if (hasCardSignals && !hasCheckingSignals) return true;
  if (hasCheckingSignals) return false;
  if (
    /\b(minimum payment due|total credit line|credit access line|purchases and adjustments|new balance total|total amount due|minimum amount due|sapphire|freedom unlimited|customized cash rewards|apple card)\b/i.test(
      text,
    ) ||
    /\brobinhood gold card\b/i.test(head)
  ) {
    return true;
  }
  return false;
}

export function detectBankKind(text: string): {
  kind: DetectedDocumentKind;
  label: string;
  institution: string;
  accountType: AccountType;
  isCard: boolean;
} {
  const lower = text.toLowerCase();
  const headLower = text.slice(0, 1000).toLowerCase();
  const isCard = isCreditCardStatement(text);
  const isSavings = !isCard && SAVINGS_SIGNALS_RE.test(text) && !/safebalance|checking/i.test(lower);

  if (
    isCard &&
    (headLower.includes('robinhood gold card') ||
      headLower.includes('robinhood credit') ||
      (headLower.includes('robinhood') && lower.includes('coastal community')))
  ) {
    return {
      kind: 'robinhood_card_statement',
      label: 'Robinhood Gold Card',
      institution: 'Robinhood',
      accountType: 'credit_card',
      isCard: true,
    };
  }

  if (
    headLower.includes('state bank of india') ||
    headLower.includes('sbi card') ||
    headLower.includes('onlinesbi') ||
    headLower.includes('sbin0') ||
    (/\bsbi\b/.test(headLower) && /₹|\binr\b|\brs\.?\b|ifsc/i.test(text))
  ) {
    return {
      kind: 'sbi_statement',
      label: isCard ? 'SBI Credit Card' : 'SBI Bank Account',
      institution: 'SBI',
      accountType: isCard ? 'credit_card' : 'savings',
      isCard,
    };
  }
  if (
    headLower.includes('icici bank') ||
    headLower.includes('icic0') ||
    (/\bicici\b/.test(headLower) && /₹|\binr\b|\brs\.?\b|ifsc/i.test(text))
  ) {
    return {
      kind: 'icici_statement',
      label: isCard ? 'ICICI Credit Card' : 'ICICI Bank Account',
      institution: 'ICICI Bank',
      accountType: isCard ? 'credit_card' : 'savings',
      isCard,
    };
  }
  if (
    headLower.includes('jpmorgan chase') ||
    headLower.includes('chase.com') ||
    headLower.includes('chase total checking') ||
    headLower.includes('chase savings') ||
    headLower.includes('consolidated balance summary') ||
    headLower.includes('ultimate rewards') ||
    headLower.includes('sapphire preferred') ||
    headLower.includes('sapphire reserve') ||
    headLower.includes('freedom unlimited') ||
    headLower.includes('freedom flex')
  ) {
    let label = isCard ? 'Chase Credit Card' : isSavings ? 'Chase Savings' : 'Chase Checking';
    if (isCard) {
      if (lower.includes('sapphire preferred')) label = 'Chase Sapphire Preferred';
      else if (lower.includes('sapphire reserve')) label = 'Chase Sapphire Reserve';
      else if (lower.includes('freedom unlimited')) label = 'Chase Freedom Unlimited';
      else if (lower.includes('freedom flex')) label = 'Chase Freedom Flex';
    }
    return {
      kind: 'chase_statement',
      label,
      institution: 'Chase',
      accountType: isCard ? 'credit_card' : isSavings ? 'savings' : 'checking',
      isCard,
    };
  }
  if (
    headLower.includes('bank of america') ||
    headLower.includes('bankofamerica.com') ||
    headLower.includes('safebalance banking') ||
    headLower.includes('bofa rewards') ||
    lower.includes('bank of america') ||
    lower.includes('bankofamerica.com') ||
    lower.includes('safebalance banking') ||
    lower.includes('bkofamerica') ||
    (isCard && lower.includes('new balance total') && lower.includes('total credit line')) ||
    (lower.includes('deposits and other additions') && lower.includes('withdrawals and other subtractions'))
  ) {
    const accountType: AccountType = isCard ? 'credit_card' : isSavings ? 'savings' : 'checking';
    const label = isCard
      ? 'BofA Credit Card'
      : isSavings
        ? 'BofA Savings'
        : 'BofA Checking';
    return {
      kind: 'bofa_statement',
      label,
      institution: 'Bank of America',
      accountType,
      isCard,
    };
  }
  if (
    lower.includes('jpmorgan chase') ||
    lower.includes('chase.com') ||
    lower.includes('sapphire') ||
    lower.includes('freedom unlimited') ||
    lower.includes('freedom flex')
  ) {
    let label = isCard ? 'Chase Credit Card' : isSavings ? 'Chase Savings' : 'Chase Checking';
    if (isCard) {
      if (lower.includes('sapphire preferred')) label = 'Chase Sapphire Preferred';
      else if (lower.includes('sapphire reserve')) label = 'Chase Sapphire Reserve';
      else if (lower.includes('freedom unlimited')) label = 'Chase Freedom Unlimited';
      else if (lower.includes('freedom flex')) label = 'Chase Freedom Flex';
    }
    return {
      kind: 'chase_statement',
      label,
      institution: 'Chase',
      accountType: isCard ? 'credit_card' : isSavings ? 'savings' : 'checking',
      isCard,
    };
  }

  if (lower.includes('american express') || /\bamex\b/.test(lower)) {
    return {
      kind: 'generic_bank_statement',
      label: 'Amex Credit Card',
      institution: 'American Express',
      accountType: 'credit_card',
      isCard: true,
    };
  }
  if (lower.includes('apple card') || lower.includes('goldman sachs bank usa')) {
    return {
      kind: 'generic_bank_statement',
      label: 'Apple Card',
      institution: 'Apple',
      accountType: 'credit_card',
      isCard: true,
    };
  }
  if (lower.includes('capital one')) {
    return {
      kind: 'generic_bank_statement',
      label: isCard ? 'Capital One Card' : 'Capital One Bank',
      institution: 'Capital One',
      accountType: isCard ? 'credit_card' : 'checking',
      isCard,
    };
  }
  if (lower.includes('citibank') || lower.includes('citi.com')) {
    return {
      kind: 'generic_bank_statement',
      label: isCard ? 'Citi Credit Card' : 'Citi Bank',
      institution: 'Citi',
      accountType: isCard ? 'credit_card' : 'checking',
      isCard,
    };
  }
  if (lower.includes('discover.com') || lower.includes('discover card')) {
    return {
      kind: 'generic_bank_statement',
      label: 'Discover Card',
      institution: 'Discover',
      accountType: 'credit_card',
      isCard: true,
    };
  }
  if (lower.includes('hdfc bank')) {
    return {
      kind: 'generic_bank_statement',
      label: isCard ? 'HDFC Credit Card' : 'HDFC Bank',
      institution: 'HDFC Bank',
      accountType: isCard ? 'credit_card' : 'savings',
      isCard,
    };
  }

  return {
    kind: 'generic_bank_statement',
    label: isCard ? 'Credit Card Statement' : isSavings ? 'Savings Account' : 'Bank Statement',
    institution: 'Bank',
    accountType: isCard ? 'credit_card' : isSavings ? 'savings' : 'checking',
    isCard,
  };
}

interface StatementPeriodHint {
  year: number;
  closingMonth?: number;
  closingDate?: string;
  closingDay?: number;
}

function inferStatementPeriod(text: string): StatementPeriodHint {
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

  const m = text.match(/\b(202[0-9]|203[0-5])\b/);
  return { year: m ? Number(m[1]) : new Date().getFullYear() };
}

function extractAccountHint(
  text: string,
  meta: { label: string; institution: string; accountType: AccountType; isCard: boolean },
  period: StatementPeriodHint,
  detectedLast4?: string,
): DetectedAccountHint {
  const norm = normalizeLine(text);
  const currency: Currency = /₹|\binr\b|\brs\.?\b|ifsc|upi/i.test(text) ? 'INR' : 'USD';

  let last4 = detectedLast4;
  if (!last4) {
    const acctMatch =
      norm.match(/account\s*(?:number|no\.?|#)[:\s]*(?:[x*#\d\s-]*?)(\d{4})\b/i) ??
      norm.match(/card\s*(?:ending in|no\.?|number)[:\s]*(?:[x*#\d\s-]*?)(\d{4})\b/i);
    if (acctMatch) last4 = acctMatch[1];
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

function formatYMD(y: number, m: number, d: number): string | null {
  if (m < 1 || m > 12 || d < 1 || d > 31 || y < 2000 || y > 2100) return null;
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function parseAmount(token: string): number {
  const cleaned = token
    .replace(/[\u2212\u2013\u2014]/g, '-')
    .replace(/[₹$,\s]/g, '')
    .replace(/(CR|DR)$/i, '');
  const val = Number(cleaned);
  return Number.isFinite(val) ? val : NaN;
}

const SKIP_LINE_RE =
  /\b(opening balance|closing balance|beginning balance|ending balance|brought forward|carried forward|statement summary|total debits|total credits|total purchases|total payments|total deposits|total withdrawals|total atm|total other|total fees|total interest|page \d+ of \d+|account summary|previous balance|new balance|minimum payment due|available credit|credit line|date\s+description|txn date\s+value date|transaction date\s+posting date|totals year-to-date|interest charged on)\b/i;

export interface ParseOptions {
  treatChasePaymentsAsTransfer?: boolean;
}

function makeDraft(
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

  // Occurrence-aware deterministic hash: allows 2 legitimate $500 deposits on the same day
  // while still 100% deduplicating if the user re-uploads the exact same PDF!
  const baseKey = buildImportHash(date, Math.abs(amount), currency, merchant, direction, 1);
  const occ = (occCounts.get(baseKey) ?? 0) + 1;
  occCounts.set(baseKey, occ);
  const importedHash = buildImportHash(date, Math.abs(amount), currency, merchant, direction, occ);

  return {
    date,
    merchant,
    amount: Math.round(Math.abs(amount) * 100) / 100,
    currency,
    direction,
    bucketId: finalBucket,
    isSubscription,
    source,
    note: rawDesc.trim().slice(0, 140),
    confidence,
    importedHash,
    selected,
  };
}

function parseSBI(
  text: string,
  isCard: boolean,
  customRules: MerchantRule[],
  parseOpts: ParseOptions,
): ParsedTransactionDraft[] {
  const period = inferStatementPeriod(text);
  const lines = text.split(/\r?\n/).map(normalizeLine).filter(Boolean);
  const drafts: ParsedTransactionDraft[] = [];
  const occCounts = new Map<string, number>();
  let prevBalance: number | null = null;

  const dateStartRe =
    /^(\d{1,2}[\s\-/](?:[A-Za-z]{3}|\d{2})[\s\-/]\d{2,4})\s+(?:(\d{1,2}[\s\-/](?:[A-Za-z]{3}|\d{2})[\s\-/]\d{2,4})\s+)?(.+)$/;

  for (const line of lines) {
    if (SKIP_LINE_RE.test(line)) {
      const balMatch = line.match(/([\d,]+\.\d{2})\s*$/);
      if (balMatch && /opening balance|brought forward/i.test(line)) {
        prevBalance = parseAmount(balMatch[1]);
      }
      continue;
    }

    const m = line.match(dateStartRe);
    if (!m) continue;
    const date = normalizeDateString(m[1], period.year, false, period.closingMonth);
    if (!date) continue;

    const rest = m[3];
    const amounts = [...rest.matchAll(/(?:₹\s*|INR\s*)?(\d{1,3}(?:,\d{2,3})*\.\d{2}|\d+\.\d{2})(?:\s*(CR|DR|C|D))?/gi)];
    if (amounts.length === 0) continue;

    let amount = NaN;
    let direction: 'debit' | 'credit' = 'debit';

    if (isCard) {
      const last = amounts[amounts.length - 1];
      amount = parseAmount(last[1]);
      const flag = (last[2] || '').toUpperCase();
      if (flag === 'CR' || flag === 'C' || /\b(PAYMENT RECEIVED|REFUND|CASHBACK)\b/i.test(rest)) {
        direction = 'credit';
      }
    } else if (amounts.length >= 2) {
      const balance = parseAmount(amounts[amounts.length - 1][1]);
      amount = parseAmount(amounts[amounts.length - 2][1]);
      if (prevBalance !== null && !Number.isNaN(balance)) {
        direction = balance > prevBalance ? 'credit' : 'debit';
      } else if (/\b(BY TRANSFER|CREDIT|UPI\/CR|SALARY|REFUND|INTEREST)\b/i.test(rest)) {
        direction = 'credit';
      }
      prevBalance = balance;
    } else {
      amount = parseAmount(amounts[0][1]);
      if (/\b(BY TRANSFER|UPI\/CR|CR)\b/i.test(rest)) direction = 'credit';
    }

    if (!Number.isFinite(amount) || amount <= 0) continue;
    const firstAmtIdx = rest.indexOf(amounts[0][0]);
    const desc = (firstAmtIdx > 0 ? rest.slice(0, firstAmtIdx) : rest).trim();
    if (!desc) continue;

    drafts.push(
      makeDraft(date, desc, amount, 'INR', direction, isCard ? 'SBI Card PDF' : 'SBI PDF', isCard, customRules, occCounts, parseOpts, 0.9),
    );
  }

  return drafts;
}

function parseICICI(
  text: string,
  isCard: boolean,
  customRules: MerchantRule[],
  parseOpts: ParseOptions,
): ParsedTransactionDraft[] {
  const period = inferStatementPeriod(text);
  const lines = text.split(/\r?\n/).map(normalizeLine).filter(Boolean);
  const drafts: ParsedTransactionDraft[] = [];
  const occCounts = new Map<string, number>();
  let prevBalance: number | null = null;

  const lineRe = /^(?:\d+\s+)?(\d{1,2}[\/\-](?:\d{1,2}|[A-Za-z]{3})[\/\-]\d{2,4})\s+(.+)$/;

  for (const line of lines) {
    if (SKIP_LINE_RE.test(line)) continue;
    const m = line.match(lineRe);
    if (!m) continue;
    const date = normalizeDateString(m[1], period.year, false, period.closingMonth);
    if (!date) continue;

    const rest = m[2];
    const amounts = [...rest.matchAll(/(?:₹\s*|INR\s*)?(\d{1,3}(?:,\d{2,3})*\.\d{2}|\d+\.\d{2})(?:\s*(CR|DR))?/gi)];
    if (amounts.length === 0) continue;

    let amount = NaN;
    let direction: 'debit' | 'credit' = 'debit';

    if (isCard) {
      const last = amounts[amounts.length - 1];
      amount = parseAmount(last[1]);
      if ((last[2] && last[2].toUpperCase() === 'CR') || /\b(PAYMENT RECEIVED|REFUND|CASHBACK)\b/i.test(rest)) {
        direction = 'credit';
      }
    } else if (amounts.length >= 2) {
      const bal = parseAmount(amounts[amounts.length - 1][1]);
      amount = parseAmount(amounts[amounts.length - 2][1]);
      if (prevBalance !== null && !Number.isNaN(bal)) {
        direction = bal > prevBalance ? 'credit' : 'debit';
      } else if (/\b(CR|CREDIT|DEPOSIT|SALARY|NEFT CR|UPI\/CR)\b/i.test(rest)) {
        direction = 'credit';
      }
      prevBalance = bal;
    } else {
      amount = parseAmount(amounts[0][1]);
      if (amounts[0][2]?.toUpperCase() === 'CR') direction = 'credit';
    }

    if (!Number.isFinite(amount) || amount <= 0) continue;
    const descEnd = rest.indexOf(amounts[0][0]);
    const desc = (descEnd > 0 ? rest.slice(0, descEnd) : rest).trim();
    if (!desc) continue;

    drafts.push(
      makeDraft(date, desc, amount, 'INR', direction, isCard ? 'ICICI Card PDF' : 'ICICI PDF', isCard, customRules, occCounts, parseOpts, 0.9),
    );
  }

  return drafts;
}

/**
 * Bank of America Checking (Adv SafeBalance / Advantage Plus), Savings, and Credit Card PDF parser.
 * Tuned directly against real BofA Checking, BofA Savings, and BofA Credit Card statement layouts!
 */
function parseBofA(
  text: string,
  meta: { isCard: boolean; accountType: AccountType; label: string },
  customRules: MerchantRule[],
  parseOpts: ParseOptions,
): { drafts: ParsedTransactionDraft[]; detectedLast4?: string } {
  const period = inferStatementPeriod(text);
  const lines = text.split(/\r?\n/).map(normalizeLine).filter(Boolean);
  const drafts: ParsedTransactionDraft[] = [];
  const occCounts = new Map<string, number>();
  let detectedLast4: string | undefined;

  const lineRe =
    /^(\d{1,2}\/\d{1,2}(?:\/\d{2,4})?)\s+(?:\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\s+)?(.+?)\s+(-?\$?\d{1,3}(?:,\d{3})*\.\d{2})(?:\s+-?\$?\d{1,3}(?:,\d{3})*\.\d{2})?$/;

  let sectionDir: 'debit' | 'credit' = 'debit';
  const sourceLabel = meta.isCard
    ? 'BofA Card PDF'
    : meta.accountType === 'savings'
      ? 'BofA Savings PDF'
      : 'BofA Checking PDF';

  for (const line of lines) {
    if (/^(deposits and other additions|payments and other credits|other additions)/i.test(line)) {
      sectionDir = 'credit';
      continue;
    }
    if (/^(withdrawals and other subtractions|purchases and adjustments|atm and debit card subtractions|other subtractions|service fees|fees charged|interest charged)/i.test(line)) {
      sectionDir = 'debit';
      continue;
    }
    if (SKIP_LINE_RE.test(line)) continue;

    const m = line.match(lineRe);
    if (!m) continue;
    const date = normalizeDateString(m[1], period.year, true, period.closingMonth);
    if (!date) continue;

    let desc = m[2].trim();
    if (meta.isCard) {
      const refAcct = desc.match(/\s+\d{4}\s+(\d{4})\s*$/);
      if (refAcct && !detectedLast4) {
        detectedLast4 = refAcct[1];
      }
      desc = desc.replace(/\s+\d{4}\s+\d{4}\s*$/, '').replace(/\s+\d{4}\s*$/, '').trim();
    }

    const rawAmt = parseAmount(m[3]);
    if (!Number.isFinite(rawAmt) || rawAmt === 0) continue;

    let direction: 'debit' | 'credit';
    if (meta.isCard) {
      direction = rawAmt < 0 || sectionDir === 'credit' ? 'credit' : 'debit';
    } else if (rawAmt < 0) {
      direction = 'debit';
    } else if (
      /\b(des:payroll|direct deposit|des:expensify|des:expense|irs treas|tax ref|zelle payment from|interest earned|online banking transfer from)\b/i.test(
        desc,
      )
    ) {
      direction = 'credit';
    } else {
      direction = sectionDir;
    }

    drafts.push(
      makeDraft(
        date,
        desc,
        Math.abs(rawAmt),
        'USD',
        direction,
        sourceLabel,
        meta.isCard,
        customRules,
        occCounts,
        parseOpts,
        0.94,
      ),
    );
  }

  return { drafts, detectedLast4 };
}

function parseChase(
  text: string,
  meta: { isCard: boolean; label: string; institution: string; accountType: AccountType },
  customRules: MerchantRule[],
  parseOpts: ParseOptions,
): { drafts: ParsedTransactionDraft[]; accountHints?: DetectedAccountHint[] } {
  const period = inferStatementPeriod(text);
  const lines = text.split(/\r?\n/).map(normalizeLine).filter(Boolean);
  const drafts: ParsedTransactionDraft[] = [];
  const occCounts = new Map<string, number>();

  const lineRe =
    /^(\d{1,2}\/\d{1,2}(?:\/\d{2,4})?)\s+(?:\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\s+)?(.+?)\s+([-+]?\$?\d{1,3}(?:,\d{3})*\.\d{2})(?:\s+[-+]?\$?\d{1,3}(?:,\d{3})*\.\d{2})?$/;

  // Check if this is a Combined Chase Checking + Savings single PDF
  const hasCheckingSummary = /\bchecking summary\b/i.test(text);
  const hasSavingsSummary = /\bsavings summary\b/i.test(text);
  const isCombinedBankPdf = !meta.isCard && (hasCheckingSummary || hasSavingsSummary);

  if (isCombinedBankPdf) {
    const norm = normalizeLine(text);
    const chkConsol = norm.match(
      /chase\s+(?:total\s+|sapphire\s+|premier\s+|secure\s+)?checking\s+0*([0-9]{4,})\s+-?\$?([\d,]+\.\d{2})\s+(-?\$?[\d,]+\.\d{2})/i,
    );
    const savConsol = norm.match(
      /chase\s+(?:premier\s+)?savings\s+0*([0-9]{4,})\s+-?\$?([\d,]+\.\d{2})\s+(-?\$?[\d,]+\.\d{2})/i,
    );

    const chkLast4 = chkConsol ? chkConsol[1].slice(-4) : undefined;
    const savLast4 = savConsol ? savConsol[1].slice(-4) : undefined;

    let chkEnding = chkConsol ? parseAmount(chkConsol[3]) : undefined;
    let savEnding = savConsol ? parseAmount(savConsol[3]) : undefined;

    const checkingHint: DetectedAccountHint = {
      institution: 'Chase',
      suggestedName: chkLast4 ? `Chase Total Checking ···${chkLast4}` : 'Chase Total Checking',
      type: 'checking',
      last4: chkLast4,
      currency: 'USD',
      color: '#0284C7',
      endingBalance: chkEnding,
      balanceAsOf: period.closingDate,
      fingerprint: `chase:checking:${chkLast4 ?? 'default'}`,
    };
    const savingsHint: DetectedAccountHint = {
      institution: 'Chase',
      suggestedName: savLast4 ? `Chase Savings ···${savLast4}` : 'Chase Savings',
      type: 'savings',
      last4: savLast4,
      currency: 'USD',
      color: '#0EA5E9',
      endingBalance: savEnding,
      balanceAsOf: period.closingDate,
      fingerprint: `chase:savings:${savLast4 ?? 'default'}`,
    };

    let activeSub: 'checking' | 'savings' = hasCheckingSummary ? 'checking' : 'savings';
    let inSummary = false;
    let sawCheckingTxs = false;
    let sawSavingsTxs = false;

    for (const line of lines) {
      // Match section headers even if PDF.js prepends invisible "*start*" markers or page header tokens
      if (/\bchecking summary\b/i.test(line)) {
        activeSub = 'checking';
        inSummary = true;
        continue;
      }
      if (/\bsavings summary\b/i.test(line)) {
        activeSub = 'savings';
        inSummary = true;
        continue;
      }
      if (/\btransaction detail\b/i.test(line)) {
        inSummary = false;
        continue;
      }
      if (/\bending balance\b/i.test(line)) {
        const eb = line.match(/(-?\$?[\d,]+\.\d{2})\s*$/);
        if (eb) {
          const val = parseAmount(eb[1]);
          if (Number.isFinite(val)) {
            if (activeSub === 'checking' && checkingHint.endingBalance === undefined) {
              checkingHint.endingBalance = val;
            }
            if (activeSub === 'savings' && savingsHint.endingBalance === undefined) {
              savingsHint.endingBalance = val;
            }
          }
        }
        continue;
      }
      if (SKIP_LINE_RE.test(line)) continue;

      const m = line.match(lineRe);
      if (!m) continue;
      // Don't accidentally parse summary lines if we haven't left a summary table unless it's clearly a dated tx row
      if (inSummary && !/^\d{1,2}\/\d{1,2}\b/.test(line)) continue;
      const date = normalizeDateString(m[1], period.year, true, period.closingMonth);
      if (!date) continue;

      const desc = m[2].trim();
      const rawAmt = parseAmount(m[3]);
      if (!Number.isFinite(rawAmt) || rawAmt === 0) continue;

      // In Chase Checking/Savings TRANSACTION DETAIL, amount sign determines direction directly:
      // negative = withdrawal (debit), positive = deposit / payroll / interest (credit)
      const direction: 'debit' | 'credit' = rawAmt < 0 ? 'debit' : 'credit';
      const activeHint = activeSub === 'savings' ? savingsHint : checkingHint;
      const sourceLabel = activeSub === 'savings' ? 'Chase Savings PDF' : 'Chase Checking PDF';

      const draft = makeDraft(
        date,
        desc,
        Math.abs(rawAmt),
        'USD',
        direction,
        sourceLabel,
        false,
        customRules,
        occCounts,
        parseOpts,
        0.95,
      );
      draft.account = activeHint.fingerprint;
      drafts.push(draft);
      if (activeSub === 'savings') sawSavingsTxs = true;
      else sawCheckingTxs = true;
    }

    const hints: DetectedAccountHint[] = [];
    if (hasCheckingSummary || sawCheckingTxs || chkConsol) hints.push(checkingHint);
    if (hasSavingsSummary || sawSavingsTxs || savConsol) hints.push(savingsHint);
    return { drafts, accountHints: hints };
  }

  // Single-account Chase Credit Card (e.g., Sapphire Preferred) or standalone Chase bank statement
  let sectionDir: 'debit' | 'credit' = 'debit';
  for (const line of lines) {
    if (/payments and other credits|deposits and additions/i.test(line)) {
      sectionDir = 'credit';
      continue;
    }
    if (/^\s*(purchase|purchases|atm & debit card withdrawals|electronic withdrawals|other withdrawals|fees charged)\b/i.test(line)) {
      sectionDir = 'debit';
      continue;
    }
    if (SKIP_LINE_RE.test(line)) continue;

    const m = line.match(lineRe);
    if (!m) continue;
    const date = normalizeDateString(m[1], period.year, true, period.closingMonth);
    if (!date) continue;

    const desc = m[2].trim();
    const rawAmt = parseAmount(m[3]);
    if (!Number.isFinite(rawAmt) || rawAmt === 0) continue;

    let direction: 'debit' | 'credit';
    if (meta.isCard) {
      direction =
        rawAmt < 0 || sectionDir === 'credit' || /\bPAYMENT[\s-]+THANK YOU\b/i.test(desc)
          ? 'credit'
          : 'debit';
    } else {
      direction = rawAmt < 0 ? 'debit' : 'credit';
    }

    drafts.push(
      makeDraft(
        date,
        desc,
        Math.abs(rawAmt),
        'USD',
        direction,
        meta.isCard ? `${meta.label} PDF` : 'Chase Checking PDF',
        meta.isCard,
        customRules,
        occCounts,
        parseOpts,
        0.94,
      ),
    );
  }

  return { drafts };
}

function parseGenericStatement(
  text: string,
  isCard: boolean,
  sourceLabel: string,
  customRules: MerchantRule[],
  parseOpts: ParseOptions,
): ParsedTransactionDraft[] {
  const period = inferStatementPeriod(text);
  const isINR = /₹|\binr\b|\brs\.?\b|ifsc|upi/i.test(text);
  const currency: Currency = isINR ? 'INR' : 'USD';
  const lines = text.split(/\r?\n/).map(normalizeLine).filter(Boolean);
  const drafts: ParsedTransactionDraft[] = [];
  const occCounts = new Map<string, number>();

  const lineRe =
    /^(\d{1,2}[\/\-](?:\d{1,2}|[A-Za-z]{3})[\/\-]?\d{0,4}|\d{4}-\d{2}-\d{2}|[A-Za-z]{3}\s+\d{1,2}(?:,?\s+\d{2,4})?)\s+(?:\d{1,2}[\/\-]\d{1,2}(?:[\/\-]\d{2,4})?\s+)?(.+?)\s+([-+]?[₹$]?\d{1,3}(?:,\d{2,3})*\.\d{2})(?:\s*(CR|DR))?(?:\s+[-+]?[₹$]?\d{1,3}(?:,\d{2,3})*\.\d{2})?$/i;

  let sectionDir: 'debit' | 'credit' = 'debit';
  for (const line of lines) {
    if (/payments and (other )?credits|deposits and (other )?additions/i.test(line)) {
      sectionDir = 'credit';
      continue;
    }
    if (/purchases|withdrawals|charges|new charges|transactions/i.test(line)) {
      sectionDir = 'debit';
      continue;
    }
    if (SKIP_LINE_RE.test(line)) continue;

    const m = line.match(lineRe);
    if (!m) continue;
    const date = normalizeDateString(m[1], period.year, currency === 'USD', period.closingMonth);
    if (!date) continue;

    const rawAmt = parseAmount(m[3]);
    if (!Number.isFinite(rawAmt) || rawAmt === 0) continue;

    const suffix = (m[4] || '').toUpperCase();
    let direction: 'debit' | 'credit';
    if (suffix === 'CR') {
      direction = 'credit';
    } else if (suffix === 'DR') {
      direction = 'debit';
    } else if (isCard) {
      direction =
        rawAmt < 0 || sectionDir === 'credit' || /\b(payment thank you|autopay payment|credit adjustment|refund)\b/i.test(m[2])
          ? 'credit'
          : 'debit';
    } else {
      direction =
        rawAmt < 0
          ? 'debit'
          : sectionDir === 'credit' || /\b(deposit|refund|salary|payroll|credit)\b/i.test(m[2])
            ? 'credit'
            : 'debit';
    }

    drafts.push(
      makeDraft(date, m[2], Math.abs(rawAmt), currency, direction, sourceLabel, isCard, customRules, occCounts, parseOpts, 0.8),
    );
  }
  return drafts;
}

export function parseBankStatementText(
  text: string,
  customRules: MerchantRule[] = [],
  parseOpts: ParseOptions = {},
): {
  kind: DetectedDocumentKind;
  kindLabel: string;
  accountHint: DetectedAccountHint;
  accountHints?: DetectedAccountHint[];
  transactions: ParsedTransactionDraft[];
} {
  const meta = detectBankKind(text);
  const period = inferStatementPeriod(text);
  let transactions: ParsedTransactionDraft[] = [];
  let detectedLast4: string | undefined;
  let multiHints: DetectedAccountHint[] | undefined;

  switch (meta.kind) {
    case 'sbi_statement':
      transactions = parseSBI(text, meta.isCard, customRules, parseOpts);
      break;
    case 'icici_statement':
      transactions = parseICICI(text, meta.isCard, customRules, parseOpts);
      break;
    case 'bofa_statement': {
      const bofa = parseBofA(text, meta, customRules, parseOpts);
      transactions = bofa.drafts;
      detectedLast4 = bofa.detectedLast4;
      break;
    }
    case 'chase_statement': {
      const chase = parseChase(text, meta, customRules, parseOpts);
      transactions = chase.drafts;
      if (chase.accountHints && chase.accountHints.length > 0) {
        multiHints = chase.accountHints;
      }
      break;
    }
    default:
      transactions = parseGenericStatement(text, meta.isCard, meta.label, customRules, parseOpts);
      break;
  }

  if (transactions.length === 0 && meta.kind !== 'generic_bank_statement') {
    transactions = parseGenericStatement(text, meta.isCard, meta.label, customRules, parseOpts);
  }

  if (multiHints && multiHints.length > 1) {
    return {
      kind: meta.kind,
      kindLabel: 'Chase Checking & Savings',
      accountHint: multiHints[0],
      accountHints: multiHints,
      transactions,
    };
  }
  if (multiHints && multiHints.length === 1) {
    return {
      kind: meta.kind,
      kindLabel: multiHints[0].suggestedName,
      accountHint: multiHints[0],
      accountHints: multiHints,
      transactions,
    };
  }

  const accountHint = extractAccountHint(text, meta, period, detectedLast4);
  return {
    kind: meta.kind,
    kindLabel: accountHint.suggestedName,
    accountHint,
    accountHints: [accountHint],
    transactions,
  };
}
