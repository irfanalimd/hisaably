import type { Currency, MerchantRule } from '../types';
import {
  buildImportHash,
  CARD_BILL_PAYOFF_RE,
  classifyMerchant,
  cleanMerchantName,
} from './categorizer';
import type { DetectedDocumentKind, ParsedTransactionDraft } from './types';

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
  /\b(credit card|minimum payment due|new balance total|total credit line|credit access line|available credit|cash advance|purchases and adjustments|payment thank you|statement closing date|billing cycle|reward points|rewards summary|customized cash rewards|unlimited cash rewards|travel rewards|sapphire|freedom unlimited|freedom flex|apple card|american express|amex|capital one|discover card|citi custom cash|citi double cash|bilt mastercard|sbi card|total amount due|minimum amount due)\b/i;

const BANK_CHECKING_SIGNALS_RE =
  /\b(advantage banking|advantage plus|advantage safebalance|checking summary|savings summary|deposits and other additions|withdrawals and other subtractions|atm and debit card subtractions|beginning balance|ending balance|daily ledger balance|txn date\s+value date|opening balance|closing balance|savings account)\b/i;

export function isCreditCardStatement(text: string): boolean {
  const hasCardSignals = CREDIT_CARD_SIGNALS_RE.test(text);
  const hasCheckingSignals = BANK_CHECKING_SIGNALS_RE.test(text);
  if (hasCardSignals && !hasCheckingSignals) return true;
  // Strong card-only signals override generic "opening/closing balance" wording
  if (
    /\b(minimum payment due|total credit line|credit access line|purchases and adjustments|total amount due|minimum amount due|sapphire|freedom unlimited|customized cash rewards|apple card)\b/i.test(
      text,
    )
  ) {
    return true;
  }
  return false;
}

export function detectBankKind(text: string): {
  kind: DetectedDocumentKind;
  label: string;
  isCard: boolean;
} {
  const lower = text.toLowerCase();
  const isCard = isCreditCardStatement(text);

  if (
    lower.includes('state bank of india') ||
    lower.includes('sbi card') ||
    /\bsbi\b/.test(lower) ||
    lower.includes('onlinesbi') ||
    lower.includes('sbin0')
  ) {
    return {
      kind: 'sbi_statement',
      label: isCard ? 'SBI Credit Card' : 'SBI Bank Statement',
      isCard,
    };
  }
  if (lower.includes('icici bank') || /\bicici\b/.test(lower) || lower.includes('icic0')) {
    return {
      kind: 'icici_statement',
      label: isCard ? 'ICICI Credit Card' : 'ICICI Bank Statement',
      isCard,
    };
  }
  if (
    lower.includes('bank of america') ||
    lower.includes('bofa') ||
    lower.includes('bankofamerica.com')
  ) {
    return {
      kind: 'bofa_statement',
      label: isCard ? 'Bank of America Credit Card' : 'Bank of America Checking',
      isCard,
    };
  }
  if (
    lower.includes('jpmorgan chase') ||
    lower.includes('chase.com') ||
    /\bchase\b/.test(lower) ||
    lower.includes('sapphire') ||
    lower.includes('freedom unlimited') ||
    lower.includes('freedom flex')
  ) {
    return {
      kind: 'chase_statement',
      label: isCard ? 'Chase Credit Card' : 'Chase Bank Statement',
      isCard,
    };
  }

  // Named fallback issuers (Amex, Apple Card, Capital One, Citi, Discover, HDFC, Axis)
  if (lower.includes('american express') || /\bamex\b/.test(lower)) {
    return { kind: 'generic_bank_statement', label: 'Amex Credit Card', isCard: true };
  }
  if (lower.includes('apple card') || lower.includes('goldman sachs bank usa')) {
    return { kind: 'generic_bank_statement', label: 'Apple Card Statement', isCard: true };
  }
  if (lower.includes('capital one')) {
    return {
      kind: 'generic_bank_statement',
      label: isCard ? 'Capital One Credit Card' : 'Capital One Bank',
      isCard,
    };
  }
  if (lower.includes('citibank') || lower.includes('citi.com')) {
    return {
      kind: 'generic_bank_statement',
      label: isCard ? 'Citi Credit Card' : 'Citi Bank Statement',
      isCard,
    };
  }
  if (lower.includes('discover.com') || lower.includes('discover card')) {
    return { kind: 'generic_bank_statement', label: 'Discover Credit Card', isCard: true };
  }
  if (lower.includes('hdfc bank')) {
    return {
      kind: 'generic_bank_statement',
      label: isCard ? 'HDFC Credit Card' : 'HDFC Bank Statement',
      isCard,
    };
  }

  return {
    kind: 'generic_bank_statement',
    label: isCard ? 'Credit Card Statement' : 'Bank Statement',
    isCard,
  };
}

interface StatementPeriodHint {
  year: number;
  closingMonth?: number; // 1..12
}

/**
 * Extracts closing year & month from statement headers (e.g. "09/15/26 - 10/14/26", "Closing Date 01/14/2026")
 * so Dec-Jan year-boundary MM/DD card lines resolve accurately.
 */
function inferStatementPeriod(text: string): StatementPeriodHint {
  const head = text.slice(0, 2000);
  // Look for period range end date: "12/15/25 - 01/14/26" or "12/15/2025 to 01/14/2026"
  const rangeEnd = head.match(
    /(?:-|to|through)\s*(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})/i,
  );
  if (rangeEnd) {
    const m = Number(rangeEnd[1]);
    const y = rangeEnd[3].length === 2 ? 2000 + Number(rangeEnd[3]) : Number(rangeEnd[3]);
    if (m >= 1 && m <= 12 && y >= 2000 && y <= 2100) {
      return { year: y, closingMonth: m };
    }
  }
  const closing = head.match(/closing date[:\s]+(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})/i);
  if (closing) {
    const m = Number(closing[1]);
    const y = closing[3].length === 2 ? 2000 + Number(closing[3]) : Number(closing[3]);
    if (m >= 1 && m <= 12 && y >= 2000 && y <= 2100) {
      return { year: y, closingMonth: m };
    }
  }
  const m = text.match(/\b(202[0-9]|203[0-5])\b/);
  return { year: m ? Number(m[1]) : new Date().getFullYear() };
}

export function normalizeDateString(
  raw: string,
  fallbackYear: number,
  preferMDY = false,
  closingMonth?: number,
): string | null {
  const s = raw.trim();

  // YYYY-MM-DD
  let m = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  if (m) {
    return formatYMD(Number(m[1]), Number(m[2]), Number(m[3]));
  }

  // DD MMM YYYY or DD-MMM-YY (common in SBI / ICICI)
  m = s.match(/^(\d{1,2})[\s\-/]([A-Za-z]{3,4})[\s\-/](\d{2,4})$/);
  if (m) {
    const day = Number(m[1]);
    const month = MONTHS[m[2].toLowerCase()];
    const year = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    if (month) return formatYMD(year, month, day);
  }

  // MMM DD, YYYY (US statements)
  m = s.match(/^([A-Za-z]{3,4})\s+(\d{1,2}),?\s+(\d{2,4})$/);
  if (m) {
    const month = MONTHS[m[1].toLowerCase()];
    const day = Number(m[2]);
    const year = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    if (month) return formatYMD(year, month, day);
  }

  // DD/MM/YYYY or MM/DD/YYYY or DD-MM-YY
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

  // MM/DD (Chase / BofA card lines) — handle Dec-Jan statement year rollovers cleanly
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
  const cleaned = token.replace(/[₹$,\s]/g, '').replace(/(CR|DR)$/i, '');
  const val = Number(cleaned);
  return Number.isFinite(val) ? val : NaN;
}

const SKIP_LINE_RE =
  /\b(opening balance|closing balance|beginning balance|ending balance|brought forward|carried forward|statement summary|total debits|total credits|total purchases|total payments|total deposits|total withdrawals|total fees|total interest|page \d+ of \d+|account summary|previous balance|new balance|minimum payment due|available credit|credit line|date\s+description|txn date\s+value date|transaction date\s+posting date|totals year-to-date)\b/i;

function makeDraft(
  date: string,
  rawDesc: string,
  amount: number,
  currency: Currency,
  direction: 'debit' | 'credit',
  source: string,
  isCard: boolean,
  customRules: MerchantRule[],
  confidence = 0.85,
): ParsedTransactionDraft {
  const merchant = cleanMerchantName(rawDesc);
  const { bucketId, isSubscription } = classifyMerchant(merchant, rawDesc, customRules, direction);
  const isCardPayoff = CARD_BILL_PAYOFF_RE.test(rawDesc);
  const finalBucket = isCardPayoff ? 'transfers' : bucketId;
  const isTransfer = finalBucket === 'transfers';

  // Auto-select real expenses AND genuine earnings (Payroll, Direct Deposit, Refunds) while keeping
  // credit-card bill payoffs & internal transfers unchecked so checking + card imports never double-count.
  let selected = false;
  if (!isCardPayoff && !isTransfer) {
    selected = direction === 'debit' || !isCard || bucketId !== 'income-other';
    // On cards, genuine merchant refunds (e.g. Amazon return) stay selected to offset spend; card payments were caught above.
    if (isCard && direction === 'credit') {
      selected = !isCardPayoff && !/\b(payment|autopay)\b/i.test(rawDesc);
    }
  }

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
    importedHash: buildImportHash(date, Math.abs(amount), currency, merchant, direction),
    selected,
  };
}

/**
 * State Bank of India (SBI Savings & SBI Credit Card) PDF parser
 */
function parseSBI(text: string, isCard: boolean, customRules: MerchantRule[]): ParsedTransactionDraft[] {
  const period = inferStatementPeriod(text);
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const drafts: ParsedTransactionDraft[] = [];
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
      makeDraft(date, desc, amount, 'INR', direction, isCard ? 'SBI Card PDF' : 'SBI PDF', isCard, customRules, 0.9),
    );
  }

  return drafts;
}

/**
 * ICICI Bank (Savings & Credit Card) PDF parser
 */
function parseICICI(text: string, isCard: boolean, customRules: MerchantRule[]): ParsedTransactionDraft[] {
  const period = inferStatementPeriod(text);
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const drafts: ParsedTransactionDraft[] = [];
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
      makeDraft(
        date,
        desc,
        amount,
        'INR',
        direction,
        isCard ? 'ICICI Card PDF' : 'ICICI PDF',
        isCard,
        customRules,
        0.9,
      ),
    );
  }

  return drafts;
}

/**
 * Bank of America (Checking/Savings AND Credit Card) PDF statement parser (USD)
 * Handles BofA Card rows: MM/DD  MM/DD  MERCHANT  REF4  ACCT4  16.45
 * Handles BofA Checking rows: MM/DD/YY  DESCRIPTION  -42.18
 */
function parseBofA(text: string, isCard: boolean, customRules: MerchantRule[]): ParsedTransactionDraft[] {
  const period = inferStatementPeriod(text);
  // Collapse multi-space PDF.js gaps on every line so section headers ("Deposits  and  other  additions") always match!
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  const drafts: ParsedTransactionDraft[] = [];

  const lineRe =
    /^(\d{1,2}\/\d{1,2}(?:\/\d{2,4})?)\s+(?:\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\s+)?(.+?)\s+(-?\$?\d{1,3}(?:,\d{3})*\.\d{2})(?:\s+-?\$?\d{1,3}(?:,\d{3})*\.\d{2})?$/;

  let sectionDir: 'debit' | 'credit' = 'debit';
  for (const line of lines) {
    if (/deposits and other additions|payments and other credits|other additions/i.test(line)) {
      sectionDir = 'credit';
      continue;
    }
    if (/withdrawals and other subtractions|purchases and adjustments|atm and debit card|other subtractions|service fees|fees charged|interest charged/i.test(line)) {
      sectionDir = 'debit';
      continue;
    }
    if (SKIP_LINE_RE.test(line)) continue;

    const m = line.match(lineRe);
    if (!m) continue;
    const date = normalizeDateString(m[1], period.year, true, period.closingMonth);
    if (!date) continue;

    // Strip BofA Credit Card trailing 4-digit Reference Number & 4-digit Account Number columns
    let desc = m[2].trim();
    if (isCard) {
      desc = desc.replace(/\s+\d{4}\s+\d{4}\s*$/, '').replace(/\s+\d{4}\s*$/, '').trim();
    }

    const rawAmt = parseAmount(m[3]);
    if (!Number.isFinite(rawAmt) || rawAmt === 0) continue;

    let direction: 'debit' | 'credit';
    if (isCard) {
      direction = rawAmt < 0 || sectionDir === 'credit' ? 'credit' : 'debit';
    } else if (rawAmt < 0) {
      direction = 'debit';
    } else if (
      /\b(des:payroll|direct deposit|des:expense|irs treas|tax ref|zelle payment from)\b/i.test(desc)
    ) {
      // Positive checking amounts with unmistakable deposit/payroll descriptors are ALWAYS credits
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
        isCard ? 'BofA Card PDF' : 'BofA Checking PDF',
        isCard,
        customRules,
        0.92,
      ),
    );
  }

  return drafts;
}

/**
 * Chase Bank (Checking AND Sapphire/Freedom Credit Cards) PDF statement parser (USD)
 */
function parseChase(text: string, isCard: boolean, customRules: MerchantRule[]): ParsedTransactionDraft[] {
  const period = inferStatementPeriod(text);
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  const drafts: ParsedTransactionDraft[] = [];

  const lineRe =
    /^(\d{1,2}\/\d{1,2}(?:\/\d{2,4})?)\s+(?:\d{1,2}\/\d{1,2}\s+)?(.+?)\s+(-?\$?\d{1,3}(?:,\d{3})*\.\d{2})(?:\s+-?\$?\d{1,3}(?:,\d{3})*\.\d{2})?$/;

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
    if (isCard) {
      direction =
        rawAmt < 0 || sectionDir === 'credit' || /\bPAYMENT THANK YOU\b/i.test(desc)
          ? 'credit'
          : 'debit';
    } else {
      direction = rawAmt < 0 ? 'debit' : sectionDir;
    }

    drafts.push(
      makeDraft(
        date,
        desc,
        Math.abs(rawAmt),
        'USD',
        direction,
        isCard ? 'Chase Card PDF' : 'Chase Checking PDF',
        isCard,
        customRules,
        0.92,
      ),
    );
  }

  return drafts;
}

/**
 * Generic fallback parser for any Credit Card (Amex, Apple Card, Citi, Capital One, Discover, HDFC) or Bank statement
 */
function parseGenericStatement(
  text: string,
  isCard: boolean,
  sourceLabel: string,
  customRules: MerchantRule[],
): ParsedTransactionDraft[] {
  const period = inferStatementPeriod(text);
  const isINR = /₹|\binr\b|\brs\.?\b|ifsc|upi/i.test(text);
  const currency: Currency = isINR ? 'INR' : 'USD';
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  const drafts: ParsedTransactionDraft[] = [];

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
      makeDraft(date, m[2], Math.abs(rawAmt), currency, direction, sourceLabel, isCard, customRules, 0.8),
    );
  }
  return drafts;
}

export function parseBankStatementText(
  text: string,
  customRules: MerchantRule[] = [],
): { kind: DetectedDocumentKind; kindLabel: string; transactions: ParsedTransactionDraft[] } {
  const { kind, label, isCard } = detectBankKind(text);
  let transactions: ParsedTransactionDraft[] = [];

  switch (kind) {
    case 'sbi_statement':
      transactions = parseSBI(text, isCard, customRules);
      break;
    case 'icici_statement':
      transactions = parseICICI(text, isCard, customRules);
      break;
    case 'bofa_statement':
      transactions = parseBofA(text, isCard, customRules);
      break;
    case 'chase_statement':
      transactions = parseChase(text, isCard, customRules);
      break;
    default:
      transactions = parseGenericStatement(text, isCard, label, customRules);
      break;
  }

  // Fallback to generic line extractor if bank-specific parser found 0 rows
  if (transactions.length === 0 && kind !== 'generic_bank_statement') {
    transactions = parseGenericStatement(text, isCard, label, customRules);
  }

  return { kind, kindLabel: label, transactions };
}
