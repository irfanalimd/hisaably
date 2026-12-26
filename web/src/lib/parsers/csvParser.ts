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
import type { DetectedAccountHint, DetectedDocumentKind, ParsedTransactionDraft } from './types';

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

export function isLikelyCsvText(filename: string, text: string): boolean {
  if (/\.csv$/i.test(filename)) return true;
  const firstLine = text.replace(/^\uFEFF/, '').split(/\r?\n/)[0] ?? '';
  const cols = firstLine.split(',').map((c) => c.replace(/^"|"$/g, '').trim().toLowerCase());
  if (cols.length < 3) return false;
  const hasDate = cols.some((c) => c.includes('date'));
  const hasAmt = cols.some((c) => c.includes('amount') || c.includes('debit') || c.includes('credit'));
  const hasMerchant = cols.some(
    (c) => c.includes('merchant') || c.includes('description') || c.includes('payee') || c.includes('narration'),
  );
  return hasDate && hasAmt && hasMerchant;
}

export interface CsvParseResult {
  kind: DetectedDocumentKind;
  kindLabel: string;
  accountHint: DetectedAccountHint;
  transactions: ParsedTransactionDraft[];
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
  let skippedDeclined = 0;
  let pendingCount = 0;
  let paymentCount = 0;

  // Latest posted balance (CSV is typically reverse-chronological; track max date with numeric balance)
  let latestBalance: number | undefined;
  let latestBalanceDate: string | undefined;

  const fallbackYear = new Date().getFullYear();

  for (const row of dataRows) {
    const rawDate = row[iDate] ?? '';
    const date = normalizeDateString(rawDate, fallbackYear, true);
    if (!date) continue;

    const status = (row[iStatus] ?? 'Posted').trim().toLowerCase();
    if (status === 'declined' || status === 'void' || status === 'cancelled' || status === 'canceled') {
      skippedDeclined++;
      continue;
    }

    const rawAmt = parseCsvAmount(row[iAmount] ?? '');
    if (!Number.isFinite(rawAmt) || rawAmt === 0) continue;

    const rawBal = iBalance >= 0 ? parseCsvAmount(row[iBalance] ?? '') : NaN;
    if (status === 'posted' && Number.isFinite(rawBal)) {
      if (!latestBalanceDate || date > latestBalanceDate) {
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
      paymentCount++;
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
      pendingCount++;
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

  const warnings: string[] = [];
  const summaryParts: string[] = [];
  if (skippedDeclined > 0) {
    summaryParts.push(`${skippedDeclined} declined charge${skippedDeclined === 1 ? '' : 's'} automatically excluded`);
  }
  if (paymentCount > 0) {
    summaryParts.push(`${paymentCount} card bill payment${paymentCount === 1 ? '' : 's'} left unchecked as neutral transfers`);
  }
  if (pendingCount > 0) {
    summaryParts.push(`${pendingCount} pending charge${pendingCount === 1 ? '' : 's'} included (will auto-deduplicate once posted)`);
  }
  if (summaryParts.length > 0) {
    warnings.push(summaryParts.join(' · '));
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
    warnings,
  };
}

/**
 * Generic Bank / Credit Card CSV parser (handles Chase, BofA, Amex, Apple Card, SBI/ICICI CSVs).
 */
function parseGenericCsv(
  filename: string,
  headers: string[],
  dataRows: string[][],
  customRules: MerchantRule[],
  parseOpts: ParseOptions,
): CsvParseResult {
  const findCol = (...needles: string[]) =>
    headers.findIndex((h) => needles.some((n) => h === n || h.includes(n)));

  const iDate = findCol('transaction date', 'trans. date', 'txn date', 'date', 'posting date');
  const iMerchant = findCol('merchant', 'payee', 'description', 'narration', 'details', 'name');
  const iDesc = findCol('description', 'memo', 'narration', 'details', 'extended details');
  const iAmount = findCol('amount', 'amount (usd)', 'amount (inr)');
  const iDebit = findCol('debit', 'withdrawal');
  const iCredit = findCol('credit', 'deposit');
  const iType = findCol('type', 'transaction type');
  const iStatus = findCol('status');
  const iBalance = findCol('running bal', 'balance');

  const lowerFile = filename.toLowerCase();
  let institution = 'Bank';
  let type: AccountType = 'credit_card';
  let suggestedName = 'Imported Card';

  if (lowerFile.includes('chase') || headers.includes('post date')) {
    institution = 'Chase';
    type = headers.includes('details') ? 'checking' : 'credit_card';
    suggestedName = type === 'credit_card' ? 'Chase Credit Card' : 'Chase Checking';
  } else if (lowerFile.includes('bofa') || lowerFile.includes('bank of america')) {
    institution = 'Bank of America';
    type = lowerFile.includes('sav') ? 'savings' : lowerFile.includes('card') ? 'credit_card' : 'checking';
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

  const isINR = /inr|₹|sbi|icici|hdfc/i.test(filename + ' ' + headers.join(' '));
  const currency: Currency = isINR ? 'INR' : 'USD';
  const isCard = type === 'credit_card';
  const fallbackYear = new Date().getFullYear();

  const drafts: ParsedTransactionDraft[] = [];
  const occCounts = new Map<string, number>();
  let latestBalance: number | undefined;
  let latestBalanceDate: string | undefined;

  // Chase card CSV uses negative amounts for purchases and positive for payments!
  const chaseSignConvention = institution === 'Chase' && isCard;

  for (const row of dataRows) {
    if (iDate < 0) break;
    const date = normalizeDateString(row[iDate] ?? '', fallbackYear, currency === 'USD');
    if (!date) continue;

    if (iStatus >= 0) {
      const st = (row[iStatus] ?? '').toLowerCase();
      if (st === 'declined' || st === 'void' || st === 'cancelled') continue;
    }

    let amount = NaN;
    let direction: 'debit' | 'credit' = 'debit';

    if (iAmount >= 0) {
      const rawAmt = parseCsvAmount(row[iAmount] ?? '');
      if (!Number.isFinite(rawAmt) || rawAmt === 0) continue;
      amount = Math.abs(rawAmt);
      if (chaseSignConvention || !isCard) {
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

    if (iBalance >= 0) {
      const bal = parseCsvAmount(row[iBalance] ?? '');
      if (Number.isFinite(bal) && (!latestBalanceDate || date > latestBalanceDate)) {
        latestBalanceDate = date;
        latestBalance = bal;
      }
    }

    const rawMerchant = (iMerchant >= 0 ? row[iMerchant] : '') ?? '';
    const rawDesc = (iDesc >= 0 ? row[iDesc] : rawMerchant) ?? '';
    const rawType = (iType >= 0 ? row[iType] : '') ?? '';
    const merchant = cleanMerchantName(rawMerchant || rawDesc);

    const hay = `${rawMerchant} ${rawDesc} ${rawType}`;
    const isInternal = INTERNAL_TRANSFER_RE.test(hay);
    const isCardPayoff =
      /\bpayment\b/i.test(rawType) ||
      CARD_BILL_PAYOFF_RE.test(hay) ||
      (Boolean(parseOpts.treatChasePaymentsAsTransfer) && CHASE_CARD_PAYMENT_RE.test(hay));

    const hit = classifyMerchant(merchant, rawDesc, customRules, direction, parseOpts);
    const finalBucket = isInternal || isCardPayoff ? 'transfers' : hit.bucketId;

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
      isSubscription: hit.isSubscription,
      source: `${suggestedName} CSV`,
      note: rawDesc.trim().slice(0, 160),
      confidence: 0.92,
      importedHash,
      selected: finalBucket !== 'transfers',
    });
  }

  return {
    kind: 'generic_csv_statement',
    kindLabel: `${suggestedName} (CSV)`,
    accountHint: {
      institution,
      suggestedName,
      type,
      currency,
      endingBalance: latestBalance,
      balanceAsOf: latestBalanceDate,
      fingerprint: `${institution.toLowerCase().replace(/\s+/g, '')}:${type}:default`,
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

  // Locate header row (some bank CSVs put 2-4 summary rows above the column headers)
  let headerIdx = 0;
  for (let i = 0; i < Math.min(rows.length, 10); i++) {
    const lower = rows[i].map((c) => c.toLowerCase());
    if (
      lower.some((c) => c.includes('date')) &&
      lower.some((c) => c.includes('amount') || c.includes('debit') || c.includes('merchant') || c.includes('description'))
    ) {
      headerIdx = i;
      break;
    }
  }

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

  return parseGenericCsv(filename, headers, dataRows, customRules, parseOpts);
}
