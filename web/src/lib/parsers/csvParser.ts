import type { AccountType, Currency, MerchantRule } from '../types';
import type { ParseOptions } from './bankParsers';
import { normalizeDateString } from './bankParsers';
import {
  buildImportHash,
  CARD_BILL_PAYOFF_RE,
  CHASE_CARD_PAYMENT_RE,
  classifyMerchant,
  cleanMerchantName,
  INTERNAL_TRANSFER_RE,
} from './categorizer';
import {
  detectBrokerageActivityCsv,
  parseBrokerageActivityCsv,
} from './brokerageCsvParser';
import {
  detectPortfolioLotCsv,
  parsePortfolioLotCsv,
} from './portfolioSheetParser';
import { detectIciciCsv, parseIciciCsv } from './regions/in/iciciCsv';
import type {
  DetectedAccountHint,
  DetectedDocumentKind,
  ParsedInvestmentActivityDraft,
  ParsedTransactionDraft,
} from './types';

/**
 * RFC 4180 compliant CSV parser (handles quoted fields, escaped quotes `""`, commas inside quotes, CRLF/LF).
 */
export function parseCsvRows(text: string): string[][] {
  const clean = text.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field.trim());
      field = '';
    } else if (ch === '\r') {
      if (clean[i + 1] === '\n') i++;
      row.push(field.trim());
      if (row.some((cell) => cell.length > 0)) rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field.trim());
      if (row.some((cell) => cell.length > 0)) rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field.trim());
    if (row.some((cell) => cell.length > 0)) rows.push(row);
  }
  return rows;
}

function parseCsvAmount(raw: string): number {
  const cleaned = (raw || '')
    .replace(/[\u2212\u2013\u2014]/g, '-')
    .replace(/[₹$,\s]/g, '');
  if (!cleaned) return NaN;
  const val = Number(cleaned);
  return Number.isFinite(val) ? val : NaN;
}

function isDateHeaderCell(cell: string): boolean {
  if (!cell || cell.length > 28) return false;
  return (
    cell === 'date' ||
    cell === 'transaction date' ||
    cell === 'trans. date' ||
    cell === 'txn date' ||
    cell === 'posting date' ||
    cell === 'post date' ||
    cell === 'posted date' ||
    cell === 'value date' ||
    (/\bdate\b/.test(cell) && !/\bbalance\b/.test(cell))
  );
}

function isAmountHeaderCell(cell: string): boolean {
  if (!cell || cell.length > 28) return false;
  return (
    cell === 'amount' ||
    cell.startsWith('amount ') ||
    cell.startsWith('amount(') ||
    cell === 'debit' ||
    cell === 'credit' ||
    cell === 'withdrawal' ||
    cell === 'deposit' ||
    cell.includes('withdrawal amt') ||
    cell.includes('deposit amt') ||
    cell.includes('withdrawal amount') ||
    cell.includes('deposit amount')
  );
}

function isMerchantHeaderCell(cell: string): boolean {
  if (!cell || cell.length > 28) return false;
  return (
    cell === 'merchant' ||
    cell === 'description' ||
    cell === 'payee' ||
    cell === 'narration' ||
    cell === 'particulars' ||
    cell === 'transaction remarks' ||
    cell === 'transaction details'
  );
}

function findCsvHeaderRowIndex(rows: string[][]): number {
  const limit = Math.min(rows.length, 15);
  // 0. Exact brokerage activity header match
  for (let i = 0; i < limit; i++) {
    const lower = rows[i].map((c) => c.trim().toLowerCase());
    if (lower.length < 3) continue;
    if (detectBrokerageActivityCsv(lower) !== null) {
      return i;
    }
    if (detectPortfolioLotCsv(lower)) {
      return i;
    }
  }
  // 1. Strong match: date column + amount/debit/credit column (handles BofA 4-6 line summary preambles cleanly)
  for (let i = 0; i < limit; i++) {
    const lower = rows[i].map((c) => c.trim().toLowerCase());
    if (lower.length < 3) continue;
    if (lower.some(isDateHeaderCell) && lower.some(isAmountHeaderCell)) {
      return i;
    }
  }
  // 2. Fallback: date column + merchant/description column
  for (let i = 0; i < limit; i++) {
    const lower = rows[i].map((c) => c.trim().toLowerCase());
    if (lower.length < 3) continue;
    if (lower.some(isDateHeaderCell) && lower.some(isMerchantHeaderCell)) {
      return i;
    }
  }
  return 0;
}

export function isLikelyCsvText(filename: string, text: string): boolean {
  if (/\.csv$/i.test(filename)) return true;
  const sample = text.replace(/^\uFEFF/, '').split(/\r?\n/).slice(0, 15).join('\n');
  const rows = parseCsvRows(sample);
  for (const row of rows) {
    if (row.length < 3) continue;
    const cols = row.map((c) => c.trim().toLowerCase());
    if (detectBrokerageActivityCsv(cols) !== null) return true;
    if (detectPortfolioLotCsv(cols)) return true;
    const hasDate = cols.some(isDateHeaderCell);
    const hasAmt = cols.some(isAmountHeaderCell);
    const hasMerchant = cols.some(isMerchantHeaderCell);
    if (hasDate && (hasAmt || hasMerchant)) return true;
  }
  return false;
}

export interface CsvParseResult {
  kind: DetectedDocumentKind;
  kindLabel: string;
  accountHint: DetectedAccountHint;
  transactions: ParsedTransactionDraft[];
  investmentActivities?: ParsedInvestmentActivityDraft[];
  warnings: string[];
}

/**
 * Dedicated parser for Robinhood Gold Credit Card CSV exports:
 * Columns: Date,Time,Cardholder,Amount,Points,Balance,Status,Type,Merchant,Description
 */
function parseRobinhoodGoldCardCsv(
  headers: string[],
  dataRows: string[][],
  customRules: MerchantRule[],
  parseOpts: ParseOptions,
): CsvParseResult {
  const idx = (name: string) => headers.findIndex((h) => h === name);
  const iDate = idx('date');
  const iTime = idx('time');
  const iAmount = idx('amount');
  const iPoints = idx('points');
  const iBalance = idx('balance');
  const iStatus = idx('status');
  const iType = idx('type');
  const iMerchant = idx('merchant');
  const iDesc = idx('description');

  const drafts: ParsedTransactionDraft[] = [];
  const occCounts = new Map<string, number>();

  // Determine row order (reverse-chronological vs chronological) so latest posted balance is exact even with multiple same-day rows
  const firstDatedRow = dataRows.find((r) => normalizeDateString(r[iDate] ?? '', new Date().getFullYear(), true));
  const lastDatedRow = [...dataRows].reverse().find((r) => normalizeDateString(r[iDate] ?? '', new Date().getFullYear(), true));
  const isChronological =
    Boolean(firstDatedRow && lastDatedRow) &&
    (normalizeDateString(firstDatedRow![iDate] ?? '', 2026, true) ?? '') <
      (normalizeDateString(lastDatedRow![iDate] ?? '', 2026, true) ?? '');

  let latestBalance: number | undefined;
  let latestBalanceDate: string | undefined;

  const fallbackYear = new Date().getFullYear();

  for (const row of dataRows) {
    const rawDate = row[iDate] ?? '';
    const date = normalizeDateString(rawDate, fallbackYear, true);
    if (!date) continue;

    const status = (row[iStatus] ?? 'Posted').trim().toLowerCase();
    if (status === 'declined' || status === 'void' || status === 'cancelled' || status === 'canceled') {
      continue;
    }

    const rawAmt = parseCsvAmount(row[iAmount] ?? '');
    if (!Number.isFinite(rawAmt) || rawAmt === 0) continue;

    const rawBal = iBalance >= 0 ? parseCsvAmount(row[iBalance] ?? '') : NaN;
    if (status === 'posted' && Number.isFinite(rawBal)) {
      if (
        !latestBalanceDate ||
        date > latestBalanceDate ||
        (isChronological && date === latestBalanceDate)
      ) {
        latestBalanceDate = date;
        latestBalance = rawBal;
      }
    }

    const txType = (row[iType] ?? 'Purchase').trim().toLowerCase();
    const rawMerchant = (row[iMerchant] ?? '').trim();
    const rawDesc = (row[iDesc] ?? '').trim();
    const rawTime = (row[iTime] ?? '').trim();
    const rawPoints = (row[iPoints] ?? '').trim();

    const isPayment = txType === 'payment' || /^payment$/i.test(rawMerchant);
    const isRefund = txType === 'refund' || /^refund:/i.test(rawMerchant);
    const isFee = txType === 'fee';
    const direction: 'debit' | 'credit' =
      rawAmt < 0 || isPayment || isRefund ? 'credit' : 'debit';

    // Keep Merchant canonical so Pending -> Posted re-uploads hash identically (0 duplicates!)
    let merchant = rawMerchant || cleanMerchantName(rawDesc);
    if (isPayment) {
      merchant = 'Robinhood Gold Card Payment';
    } else if (/^(pro|the old pro)$/i.test(merchant) && /perplexit/i.test(rawDesc)) {
      merchant = 'Perplexity AI';
    } else if (/^roshani enterprises/i.test(merchant) && /gulf oil/i.test(rawDesc)) {
      merchant = 'Gulf Oil';
    } else if (/^bj'?s wholesale club$/i.test(merchant) && /\bfuel\b/i.test(rawDesc)) {
      merchant = "BJ's Fuel";
    } else if (/^mbta-\d+/i.test(merchant)) {
      merchant = 'MBTA';
    }

    // Build rich classification note using both Merchant + Description
    const classifyText = `${rawMerchant} ${rawDesc}`.trim();
    let bucketId: string;
    let isSubscription = false;

    if (isPayment) {
      bucketId = 'transfers';
    } else if (isFee && /gold annual subscription/i.test(classifyText)) {
      bucketId = 'subscriptions';
      isSubscription = true;
    } else if (txType === 'other' && /credit for dispute|adjustment-purchases/i.test(classifyText)) {
      bucketId = 'other';
    } else {
      const hit = classifyMerchant(merchant, rawDesc, customRules, direction, parseOpts);
      bucketId = hit.bucketId;
      isSubscription = hit.isSubscription;
    }

    const absAmount = Math.round(Math.abs(rawAmt) * 100) / 100;
    const baseKey = buildImportHash(date, absAmount, 'USD', merchant, direction, 1);
    const occ = (occCounts.get(baseKey) ?? 0) + 1;
    occCounts.set(baseKey, occ);
    const importedHash = buildImportHash(date, absAmount, 'USD', merchant, direction, occ);

    const noteParts: string[] = [];
    if (rawDesc) noteParts.push(rawDesc);
    if (rawTime) noteParts.push(rawTime);
    if (status === 'pending') {
      noteParts.push('Pending');
    }
    if (rawPoints && rawPoints !== '0') noteParts.push(`${rawPoints} pts`);

    drafts.push({
      date,
      merchant,
      amount: absAmount,
      currency: 'USD',
      direction,
      bucketId,
      isSubscription,
      source: 'Robinhood Gold Card CSV',
      note: noteParts.join(' · ').slice(0, 160),
      status: status === 'pending' ? 'pending' : 'posted',
      confidence: 0.98,
      importedHash,
      selected: !isPayment,
    });
  }

  const accountHint: DetectedAccountHint = {
    institution: 'Robinhood',
    suggestedName: 'Robinhood Gold Card',
    type: 'credit_card',
    currency: 'USD',
    color: '#D97706',
    endingBalance: latestBalance,
    balanceAsOf: latestBalanceDate,
    fingerprint: 'robinhood:credit_card:default',
  };

  return {
    kind: 'robinhood_card_csv',
    kindLabel: 'Robinhood Gold Card',
    accountHint,
    transactions: drafts,
    warnings: [],
  };
}

function extractLast4FromFilename(filename: string): string | undefined {
  const m = filename.match(
    /(?:chase|bofa|checking|savings|chk|sav|card|sapphire|freedom|acct|ending|x{2,4})[\s_-]*(\d{4})(?![0-9])/i,
  );
  if (!m) return undefined;
  const digits = m[1];
  const n = Number(digits);
  // Avoid mistaking 4-digit statement years (e.g. bofa_checking_2026.csv) for account last4
  if (n >= 2015 && n <= 2035) return undefined;
  return digits;
}

function extractPreambleEndingBalance(
  preambleRows: string[][],
  fallbackYear: number,
): { endingBalance?: number; balanceAsOf?: string } {
  for (const row of preambleRows) {
    const joined = row.join(' ');
    const m = joined.match(/ending balance(?:\s+as of\s+([0-9/\-]+))?/i);
    if (!m) continue;
    const balanceAsOf = m[1] ? normalizeDateString(m[1], fallbackYear, true) ?? undefined : undefined;
    for (let i = row.length - 1; i >= 0; i--) {
      const val = parseCsvAmount(row[i] ?? '');
      if (Number.isFinite(val)) {
        return { endingBalance: val, balanceAsOf };
      }
    }
  }
  return {};
}

function mapChaseCardCategory(rawCat: string): string | null {
  const c = rawCat.trim().toLowerCase();
  if (!c) return null;
  if (c.includes('food') || c.includes('dining')) return 'food-dining';
  if (c.includes('grocer')) return 'groceries';
  if (c === 'gas' || c.includes('automotive')) return 'transport';
  if (c.includes('travel')) return 'travel';
  if (c.includes('entertainment')) return 'entertainment';
  if (c.includes('shopping')) return 'shopping';
  if (c.includes('bills') || c.includes('utilities')) return 'utilities';
  if (c.includes('health') || c.includes('wellness')) return 'health';
  return null;
}

/**
 * Generic Bank / Credit Card CSV parser (handles Chase Card, Chase Checking/Savings,
 * BofA Checking/Savings/Card, Amex, Apple Card, SBI/ICICI/HDFC CSVs).
 */
function parseGenericCsv(
  filename: string,
  headers: string[],
  dataRows: string[][],
  preambleRows: string[][],
  customRules: MerchantRule[],
  parseOpts: ParseOptions,
): CsvParseResult {
  // Priority-ordered column lookup (checks exact matches across needles first, then partial matches)
  // so `Description` is ALWAYS preferred over `Details` (which holds DEBIT/CREDIT in Chase Bank CSVs).
  const findCol = (...needles: string[]) => {
    for (const needle of needles) {
      const exact = headers.findIndex((h) => h === needle);
      if (exact >= 0) return exact;
    }
    for (const needle of needles) {
      const partial = headers.findIndex((h) => h.includes(needle));
      if (partial >= 0) return partial;
    }
    return -1;
  };

  const iDate = findCol('transaction date', 'trans. date', 'txn date', 'posting date', 'date', 'posted date', 'post date');
  const iDetails = findCol('details');
  const iMerchant = findCol('merchant', 'payee', 'description', 'narration', 'particulars', 'name');
  const iDesc = findCol('extended details', 'memo', 'description', 'narration');
  const iCategory = findCol('category');
  const iAmount = findCol('amount', 'amount (usd)', 'amount (inr)');
  const iDebit = findCol('debit', 'withdrawal');
  const iCredit = findCol('credit', 'deposit');
  const iType = findCol('type', 'transaction type');
  const iStatus = findCol('status');
  const iBalance = findCol('running bal.', 'running bal', 'balance');

  const lowerFile = filename.toLowerCase();
  const preambleText = preambleRows.map((r) => r.join(' ')).join('\n');
  const last4 = extractLast4FromFilename(filename);

  const isChaseBankCsv =
    headers.includes('details') &&
    (headers.includes('posting date') || headers.includes('check or slip #'));
  const isChaseCardCsv =
    !isChaseBankCsv &&
    ((headers.includes('transaction date') && headers.includes('post date') && headers.includes('type')) ||
      (lowerFile.includes('chase') &&
        (headers.includes('post date') || /\b(card|sapphire|freedom)\b/i.test(lowerFile))));
  const isBofaCsv =
    lowerFile.includes('bofa') ||
    lowerFile.includes('bank of america') ||
    /\bboa\b/.test(lowerFile) ||
    headers.some((h) => h.startsWith('running bal')) ||
    /summary amt\.|bank of america|beginning balance as of/i.test(preambleText);

  let institution = 'Bank';
  let type: AccountType = 'credit_card';
  let suggestedName = 'Imported Card';

  if (isChaseBankCsv) {
    institution = 'Chase';
    type = /sav/i.test(lowerFile) || (/\bsavings\b/i.test(preambleText) && !/\bchecking\b/i.test(preambleText))
      ? 'savings'
      : 'checking';
    suggestedName = type === 'savings' ? 'Chase Savings' : 'Chase Checking';
  } else if (isChaseCardCsv || lowerFile.includes('chase')) {
    institution = 'Chase';
    type = lowerFile.includes('sav')
      ? 'savings'
      : lowerFile.includes('chk') || lowerFile.includes('check')
        ? 'checking'
        : 'credit_card';
    if (type === 'credit_card') {
      if (lowerFile.includes('sapphire_preferred') || lowerFile.includes('sapphire preferred')) {
        suggestedName = 'Chase Sapphire Preferred';
      } else if (lowerFile.includes('sapphire_reserve') || lowerFile.includes('sapphire reserve')) {
        suggestedName = 'Chase Sapphire Reserve';
      } else if (lowerFile.includes('freedom')) {
        suggestedName = 'Chase Freedom';
      } else {
        suggestedName = 'Chase Credit Card';
      }
    } else {
      suggestedName = type === 'savings' ? 'Chase Savings' : 'Chase Checking';
    }
  } else if (isBofaCsv) {
    institution = 'Bank of America';
    if (/\b(card|credit)\b/i.test(lowerFile) || (headers.includes('posted date') && headers.includes('reference number'))) {
      type = 'credit_card';
    } else if (/sav/i.test(lowerFile) || (/\bsavings\b/i.test(preambleText) && !/\bchecking\b/i.test(preambleText))) {
      type = 'savings';
    } else if (/chk|check|safebalance/i.test(lowerFile) || /\bchecking\b/i.test(preambleText)) {
      type = 'checking';
    } else {
      const sampleDescs = dataRows
        .slice(0, 40)
        .map((r) => (iMerchant >= 0 ? r[iMerchant] : '') ?? '')
        .join(' ');
      const hasSavingsClues = /\b(transfer from chk|interest earned|advantage savings)\b/i.test(sampleDescs);
      const hasCheckingClues = /\b(payroll|checkcard|debit card|zelle|bkofamerica atm|transfer to sav|safebalance)\b/i.test(
        sampleDescs,
      );
      type = hasSavingsClues && !hasCheckingClues ? 'savings' : 'checking';
    }
    suggestedName = `BofA ${type === 'credit_card' ? 'Credit Card' : type === 'savings' ? 'Savings' : 'Checking'}`;
  } else if (lowerFile.includes('amex')) {
    institution = 'American Express';
    type = 'credit_card';
    suggestedName = 'Amex Credit Card';
  } else if (lowerFile.includes('apple')) {
    institution = 'Apple';
    type = 'credit_card';
    suggestedName = 'Apple Card';
  } else if (lowerFile.includes('sbi') || lowerFile.includes('icici') || lowerFile.includes('hdfc')) {
    institution = lowerFile.includes('sbi') ? 'SBI' : lowerFile.includes('icici') ? 'ICICI Bank' : 'HDFC Bank';
    type = lowerFile.includes('card') ? 'credit_card' : 'savings';
    suggestedName = `${institution} ${type === 'credit_card' ? 'Credit Card' : 'Account'}`;
  }

  const displayName = last4 ? `${suggestedName} ···${last4}` : suggestedName;
  const isINR = /inr|₹|sbi|icici|hdfc/i.test(filename + ' ' + headers.join(' '));
  const currency: Currency = isINR ? 'INR' : 'USD';
  const isCard = type === 'credit_card';
  const fallbackYear = new Date().getFullYear();

  // Detect chronological vs reverse-chronological order so same-day running balances pick the newest entry
  let firstParsedDate: string | undefined;
  let lastParsedDate: string | undefined;
  if (iDate >= 0) {
    for (const row of dataRows) {
      const d = normalizeDateString(row[iDate] ?? '', fallbackYear, currency === 'USD');
      if (!d) continue;
      if (!firstParsedDate) firstParsedDate = d;
      lastParsedDate = d;
    }
  }
  const isChronological = Boolean(firstParsedDate && lastParsedDate && firstParsedDate <= lastParsedDate);

  const preambleBal = extractPreambleEndingBalance(preambleRows, fallbackYear);
  let latestBalance: number | undefined = preambleBal.endingBalance;
  let latestBalanceDate: string | undefined = preambleBal.balanceAsOf;

  const drafts: ParsedTransactionDraft[] = [];
  const occCounts = new Map<string, number>();

  // Chase card CSV uses negative amounts for purchases and positive for payments/returns!
  const chaseSignConvention = institution === 'Chase' && isCard;

  for (const row of dataRows) {
    if (iDate < 0) break;
    const date = normalizeDateString(row[iDate] ?? '', fallbackYear, currency === 'USD');
    if (!date) continue;

    const rawMerchant = (iMerchant >= 0 ? row[iMerchant] : '') ?? '';
    const rawDescCol = (iDesc >= 0 ? row[iDesc] : '') ?? '';
    const rawDetails = (iDetails >= 0 ? row[iDetails] : '') ?? '';
    const rawType = (iType >= 0 ? row[iType] : '') ?? '';
    const rawCat = (iCategory >= 0 ? row[iCategory] : '') ?? '';

    // Skip BofA / bank statement summary rows like "Beginning balance as of 05/09/2026"
    if (/^(beginning|ending|opening|closing)\s+balance\b/i.test(rawMerchant.trim())) {
      continue;
    }
    if (/^total\s+(credits|debits)\b/i.test(rawMerchant.trim())) {
      continue;
    }

    if (iStatus >= 0) {
      const st = (row[iStatus] ?? '').toLowerCase();
      if (st === 'declined' || st === 'void' || st === 'cancelled' || st === 'canceled') continue;
    }

    let amount = NaN;
    let direction: 'debit' | 'credit' = 'debit';

    if (iAmount >= 0) {
      const rawAmt = parseCsvAmount(row[iAmount] ?? '');
      if (!Number.isFinite(rawAmt) || rawAmt === 0) continue;
      amount = Math.abs(rawAmt);
      if (isChaseBankCsv) {
        if (rawAmt < 0) {
          direction = 'debit';
        } else if (/^(debit|check)$/i.test(rawDetails.trim())) {
          direction = 'debit';
        } else {
          direction = 'credit';
        }
      } else if (chaseSignConvention || !isCard) {
        direction = rawAmt < 0 ? 'debit' : 'credit';
      } else {
        direction = rawAmt < 0 ? 'credit' : 'debit';
      }
    } else if (iDebit >= 0 || iCredit >= 0) {
      const deb = iDebit >= 0 ? parseCsvAmount(row[iDebit] ?? '') : NaN;
      const cred = iCredit >= 0 ? parseCsvAmount(row[iCredit] ?? '') : NaN;
      if (Number.isFinite(deb) && Math.abs(deb) > 0) {
        amount = Math.abs(deb);
        direction = 'debit';
      } else if (Number.isFinite(cred) && Math.abs(cred) > 0) {
        amount = Math.abs(cred);
        direction = 'credit';
      } else {
        continue;
      }
    } else {
      continue;
    }

    if (iBalance >= 0 && preambleBal.endingBalance === undefined) {
      const bal = parseCsvAmount(row[iBalance] ?? '');
      if (
        Number.isFinite(bal) &&
        (!latestBalanceDate || (isChronological ? date >= latestBalanceDate : date > latestBalanceDate))
      ) {
        latestBalanceDate = date;
        latestBalance = bal;
      }
    }

    const combinedNote =
      rawDescCol && rawDescCol.trim() !== rawMerchant.trim()
        ? `${rawMerchant.trim()} · ${rawDescCol.trim()}`
        : (rawMerchant || rawDescCol).trim();
    const merchant = cleanMerchantName(rawMerchant || rawDescCol);

    const hay = `${rawMerchant} ${rawDescCol} ${rawType}`;
    const suppressChaseTransfer =
      parseOpts.treatChasePaymentsAsTransfer === false && CHASE_CARD_PAYMENT_RE.test(hay);
    const isInternal =
      INTERNAL_TRANSFER_RE.test(hay) || /^acct_xfer$/i.test(rawType.trim());
    const isCardPayoff =
      !suppressChaseTransfer &&
      ((isCard && /\bpayment\b/i.test(rawType)) ||
        CARD_BILL_PAYOFF_RE.test(hay) ||
        CHASE_CARD_PAYMENT_RE.test(hay));

    const hit = classifyMerchant(merchant, combinedNote, customRules, direction, parseOpts);
    let finalBucket = isInternal || isCardPayoff ? 'transfers' : hit.bucketId;
    if (finalBucket === 'other' && isChaseCardCsv && rawCat) {
      const mapped = mapChaseCardCategory(rawCat);
      if (mapped) finalBucket = mapped;
    }

    const absAmt = Math.round(amount * 100) / 100;
    const baseKey = buildImportHash(date, absAmt, currency, merchant, direction, 1);
    const occ = (occCounts.get(baseKey) ?? 0) + 1;
    occCounts.set(baseKey, occ);
    const importedHash = buildImportHash(date, absAmt, currency, merchant, direction, occ);

    drafts.push({
      date,
      merchant,
      amount: absAmt,
      currency,
      direction,
      bucketId: finalBucket,
      isSubscription: hit.isSubscription || finalBucket === 'subscriptions',
      source: `${suggestedName} CSV`,
      note: combinedNote.slice(0, 160),
      confidence: 0.94,
      importedHash,
      selected: finalBucket !== 'transfers',
    });
  }

  return {
    kind: 'generic_csv_statement',
    kindLabel: `${displayName} (CSV)`,
    accountHint: {
      institution,
      suggestedName: displayName,
      type,
      last4,
      currency,
      endingBalance: latestBalance,
      balanceAsOf: latestBalanceDate,
      fingerprint: `${institution.toLowerCase().replace(/\s+/g, '')}:${type}:${last4 ?? 'default'}`,
    },
    transactions: drafts,
    warnings: [],
  };
}

export function parseCsvStatementText(
  filename: string,
  text: string,
  customRules: MerchantRule[] = [],
  parseOpts: ParseOptions = {},
): CsvParseResult {
  const rows = parseCsvRows(text);
  if (rows.length < 2) {
    return {
      kind: 'generic_csv_statement',
      kindLabel: 'CSV Statement',
      accountHint: {
        institution: 'Bank',
        suggestedName: 'Imported CSV',
        type: 'credit_card',
        currency: 'USD',
        fingerprint: 'bank:credit_card:default',
      },
      transactions: [],
      warnings: [`[${filename}] CSV appears empty or missing transaction rows.`],
    };
  }

  // Locate header row (handles bank CSVs like BofA that include 4-6 summary rows above the headers)
  const headerIdx = findCsvHeaderRowIndex(rows);
  const preambleRows = rows.slice(0, headerIdx);
  const headers = rows[headerIdx].map((h) => h.trim().toLowerCase());
  const dataRows = rows.slice(headerIdx + 1);

  // Detect Robinhood Gold Card CSV signature:
  // Date,Time,Cardholder,Amount,Points,Balance,Status,Type,Merchant,Description
  const isRobinhoodGold =
    headers.includes('cardholder') &&
    headers.includes('points') &&
    headers.includes('status') &&
    headers.includes('merchant') &&
    headers.includes('amount');

  if (isRobinhoodGold) {
    return parseRobinhoodGoldCardCsv(headers, dataRows, customRules, parseOpts);
  }

  // Strict disambiguation: detect Robinhood Brokerage Activity CSV or generic brokerage activity CSV
  const brokerageMode = detectBrokerageActivityCsv(headers);
  if (brokerageMode) {
    const brokRes = parseBrokerageActivityCsv(filename, headers, dataRows, brokerageMode);
    return {
      kind: brokRes.kind,
      kindLabel: brokRes.kindLabel,
      accountHint: brokRes.accountHint,
      transactions: [],
      investmentActivities: brokRes.activities,
      warnings: brokRes.warnings,
    };
  }

  // Regional CSV dispatch (strictly after Robinhood Gold Card & Brokerage checks)
  const iciciMode = detectIciciCsv(headers);
  if (iciciMode) {
    return parseIciciCsv(iciciMode, headers, dataRows, customRules, parseOpts);
  }

  // Personal dated buy-lot portfolio CSV (strictly after Robinhood & bank CSV checks)
  if (detectPortfolioLotCsv(headers)) {
    const sheetRes = parsePortfolioLotCsv(filename, headers, dataRows);
    return {
      kind: sheetRes.kind,
      kindLabel: sheetRes.kindLabel,
      accountHint: sheetRes.accountHint,
      transactions: [],
      investmentActivities: sheetRes.activities,
      warnings: sheetRes.warnings,
    };
  }

  return parseGenericCsv(filename, headers, dataRows, preambleRows, customRules, parseOpts);
}
