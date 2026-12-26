import type { Currency, MerchantRule } from '../types';
import { buildImportHash, classifyMerchant, cleanMerchantName } from './categorizer';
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

export function detectBankKind(text: string): { kind: DetectedDocumentKind; label: string } {
  const lower = text.toLowerCase();
  if (
    lower.includes('state bank of india') ||
    /\bsbi\b/.test(lower) ||
    lower.includes('onlinesbi') ||
    lower.includes('sbin0')
  ) {
    return { kind: 'sbi_statement', label: 'State Bank of India Statement' };
  }
  if (lower.includes('icici bank') || /\bicici\b/.test(lower) || lower.includes('icic0')) {
    return { kind: 'icici_statement', label: 'ICICI Bank Statement' };
  }
  if (lower.includes('bank of america') || lower.includes('bofa') || lower.includes('bankofamerica.com')) {
    return { kind: 'bofa_statement', label: 'Bank of America Statement' };
  }
  if (
    lower.includes('jpmorgan chase') ||
    lower.includes('chase.com') ||
    /\bchase\b/.test(lower) ||
    lower.includes('sapphire') ||
    lower.includes('freedom unlimited')
  ) {
    return { kind: 'chase_statement', label: 'Chase Bank Statement' };
  }
  return { kind: 'generic_bank_statement', label: 'Bank / Card Statement' };
}

function inferStatementYear(text: string): number {
  const m = text.match(/\b(202[0-9]|203[0-5])\b/);
  return m ? Number(m[1]) : new Date().getFullYear();
}

export function normalizeDateString(raw: string, fallbackYear: number, preferMDY = false): string | null {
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

  // MM/DD (Chase / BofA card lines)
  m = s.match(/^(\d{1,2})\/(\d{1,2})$/);
  if (m) {
    const month = Number(m[1]);
    const day = Number(m[2]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return formatYMD(fallbackYear, month, day);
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
  /\b(opening balance|closing balance|brought forward|carried forward|statement summary|total debits|total credits|page \d+ of \d+|account summary|previous balance|new balance|minimum payment due|available credit|date\s+description|txn date\s+value date)\b/i;

function makeDraft(
  date: string,
  rawDesc: string,
  amount: number,
  currency: Currency,
  direction: 'debit' | 'credit',
  source: string,
  customRules: MerchantRule[],
  confidence = 0.85,
): ParsedTransactionDraft {
  const merchant = cleanMerchantName(rawDesc);
  const { bucketId, isSubscription } = classifyMerchant(merchant, rawDesc, customRules);
  return {
    date,
    merchant,
    amount: Math.round(Math.abs(amount) * 100) / 100,
    currency,
    direction,
    bucketId,
    isSubscription,
    source,
    note: rawDesc.trim().slice(0, 140),
    confidence,
    importedHash: buildImportHash(date, Math.abs(amount), currency, merchant),
    selected: direction === 'debit',
  };
}

/**
 * State Bank of India (SBI) PDF statement parser
 * Handles typical columns: Txn Date | Value Date | Description | Ref No | Debit | Credit | Balance
 */
function parseSBI(text: string, customRules: MerchantRule[]): ParsedTransactionDraft[] {
  const year = inferStatementYear(text);
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const drafts: ParsedTransactionDraft[] = [];
  let prevBalance: number | null = null;

  const dateStartRe = /^(\d{1,2}[\s\-/](?:[A-Za-z]{3}|\d{2})[\s\-/]\d{2,4})\s+(?:(\d{1,2}[\s\-/](?:[A-Za-z]{3}|\d{2})[\s\-/]\d{2,4})\s+)?(.+)$/;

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
    const date = normalizeDateString(m[1], year, false);
    if (!date) continue;

    const rest = m[3];
    const amounts = [...rest.matchAll(/(?:₹\s*)?(\d{1,3}(?:,\d{2,3})*\.\d{2}|\d+\.\d{2})/g)];
    if (amounts.length === 0) continue;

    let amount = NaN;
    let balance: number | null = null;
    let direction: 'debit' | 'credit' = 'debit';

    if (amounts.length >= 2) {
      balance = parseAmount(amounts[amounts.length - 1][1]);
      amount = parseAmount(amounts[amounts.length - 2][1]);
      if (prevBalance !== null && balance !== null && !Number.isNaN(balance)) {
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

    drafts.push(makeDraft(date, desc, amount, 'INR', direction, 'SBI PDF', customRules, 0.9));
  }

  return drafts;
}

/**
 * ICICI Bank (Savings & Credit Card) PDF statement parser
 */
function parseICICI(text: string, customRules: MerchantRule[]): ParsedTransactionDraft[] {
  const year = inferStatementYear(text);
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const drafts: ParsedTransactionDraft[] = [];
  let prevBalance: number | null = null;

  const isCreditCard = /credit card|reward points|statement period|total amount due/i.test(text);
  const lineRe = /^(?:\d+\s+)?(\d{1,2}[\/\-](?:\d{1,2}|[A-Za-z]{3})[\/\-]\d{2,4})\s+(.+)$/;

  for (const line of lines) {
    if (SKIP_LINE_RE.test(line)) continue;
    const m = line.match(lineRe);
    if (!m) continue;
    const date = normalizeDateString(m[1], year, false);
    if (!date) continue;

    const rest = m[2];
    const amounts = [...rest.matchAll(/(?:₹\s*|INR\s*)?(\d{1,3}(?:,\d{2,3})*\.\d{2}|\d+\.\d{2})(?:\s*(CR|DR))?/gi)];
    if (amounts.length === 0) continue;

    let amount = NaN;
    let direction: 'debit' | 'credit' = 'debit';

    if (isCreditCard) {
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
        isCreditCard ? 'ICICI Card PDF' : 'ICICI PDF',
        customRules,
        0.9,
      ),
    );
  }

  return drafts;
}

/**
 * Bank of America (Checking & Credit Card) PDF statement parser (USD)
 */
function parseBofA(text: string, customRules: MerchantRule[]): ParsedTransactionDraft[] {
  const year = inferStatementYear(text);
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const drafts: ParsedTransactionDraft[] = [];

  const lineRe = /^(\d{1,2}\/\d{1,2}(?:\/\d{2,4})?)\s+(?:\d{1,2}\/\d{1,2}\s+)?(.+?)\s+(-?\$?\d{1,3}(?:,\d{3})*\.\d{2})(?:\s+-?\$?\d{1,3}(?:,\d{3})*\.\d{2})?$/;

  let sectionDir: 'debit' | 'credit' = 'debit';
  for (const line of lines) {
    if (/deposits and other additions|payments and other credits/i.test(line)) {
      sectionDir = 'credit';
      continue;
    }
    if (/withdrawals and other subtractions|purchases and adjustments|atm and debit card/i.test(line)) {
      sectionDir = 'debit';
      continue;
    }
    if (SKIP_LINE_RE.test(line)) continue;

    const m = line.match(lineRe);
    if (!m) continue;
    const date = normalizeDateString(m[1], year, true);
    if (!date) continue;

    const desc = m[2].trim();
    const rawAmt = parseAmount(m[3]);
    if (!Number.isFinite(rawAmt) || rawAmt === 0) continue;

    // On BofA checking, withdrawals are negative (-42.18); on BofA credit cards, purchases are positive & payments are negative.
    const isCard = /bank of america.*card|cash rewards|travel rewards|credit line/i.test(text);
    let direction: 'debit' | 'credit';
    if (isCard) {
      direction = rawAmt < 0 ? 'credit' : 'debit';
    } else if (rawAmt < 0) {
      direction = 'debit';
    } else {
      direction = sectionDir;
    }

    drafts.push(makeDraft(date, desc, Math.abs(rawAmt), 'USD', direction, 'BofA PDF', customRules, 0.9));
  }

  return drafts;
}

/**
 * Chase Bank (Checking & Sapphire/Freedom Credit Cards) PDF statement parser (USD)
 */
function parseChase(text: string, customRules: MerchantRule[]): ParsedTransactionDraft[] {
  const year = inferStatementYear(text);
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const drafts: ParsedTransactionDraft[] = [];

  const isCard = /sapphire|freedom|account activity|purchase|new balance|credit access line/i.test(text);
  const lineRe = /^(\d{1,2}\/\d{1,2}(?:\/\d{2,4})?)\s+(.+?)\s+(-?\$?\d{1,3}(?:,\d{3})*\.\d{2})(?:\s+-?\$?\d{1,3}(?:,\d{3})*\.\d{2})?$/;

  for (const line of lines) {
    if (SKIP_LINE_RE.test(line)) continue;
    const m = line.match(lineRe);
    if (!m) continue;

    const date = normalizeDateString(m[1], year, true);
    if (!date) continue;

    const desc = m[2].trim();
    const rawAmt = parseAmount(m[3]);
    if (!Number.isFinite(rawAmt) || rawAmt === 0) continue;

    let direction: 'debit' | 'credit';
    if (isCard) {
      direction = rawAmt < 0 || /\bPAYMENT THANK YOU\b/i.test(desc) ? 'credit' : 'debit';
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
        isCard ? 'Chase Card PDF' : 'Chase PDF',
        customRules,
        0.9,
      ),
    );
  }

  return drafts;
}

/**
 * Generic fallback parser for any tabular bank/credit card statement
 */
function parseGenericStatement(text: string, customRules: MerchantRule[]): ParsedTransactionDraft[] {
  const year = inferStatementYear(text);
  const isINR = /₹|\binr\b|\brs\.?\b|ifsc|upi/i.test(text);
  const currency: Currency = isINR ? 'INR' : 'USD';
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const drafts: ParsedTransactionDraft[] = [];

  const lineRe = /^(\d{1,2}[\/\-](?:\d{1,2}|[A-Za-z]{3})[\/\-]?\d{0,4}|\d{4}-\d{2}-\d{2})\s+(.+?)\s+([-+]?[₹$]?\d{1,3}(?:,\d{2,3})*\.\d{2})(?:\s*(CR|DR))?/i;

  for (const line of lines) {
    if (SKIP_LINE_RE.test(line)) continue;
    const m = line.match(lineRe);
    if (!m) continue;
    const date = normalizeDateString(m[1], year, currency === 'USD');
    if (!date) continue;
    const amount = parseAmount(m[3]);
    if (!Number.isFinite(amount) || amount === 0) continue;

    const suffix = (m[4] || '').toUpperCase();
    const direction: 'debit' | 'credit' =
      suffix === 'CR' || (amount > 0 && /\b(deposit|refund|salary|credit)\b/i.test(m[2]))
        ? 'credit'
        : 'debit';

    drafts.push(makeDraft(date, m[2], Math.abs(amount), currency, direction, 'Statement PDF', customRules, 0.72));
  }
  return drafts;
}

export function parseBankStatementText(
  text: string,
  customRules: MerchantRule[] = [],
): { kind: DetectedDocumentKind; kindLabel: string; transactions: ParsedTransactionDraft[] } {
  const { kind, label } = detectBankKind(text);
  let transactions: ParsedTransactionDraft[] = [];

  switch (kind) {
    case 'sbi_statement':
      transactions = parseSBI(text, customRules);
      break;
    case 'icici_statement':
      transactions = parseICICI(text, customRules);
      break;
    case 'bofa_statement':
      transactions = parseBofA(text, customRules);
      break;
    case 'chase_statement':
      transactions = parseChase(text, customRules);
      break;
    default:
      transactions = parseGenericStatement(text, customRules);
      break;
  }

  // Fallback to generic line extractor if bank-specific parser found 0 rows
  if (transactions.length === 0 && kind !== 'generic_bank_statement') {
    transactions = parseGenericStatement(text, customRules).map((t) => ({
      ...t,
      source: label.replace(' Statement', ' PDF'),
    }));
  }

  return { kind, kindLabel: label, transactions };
}
