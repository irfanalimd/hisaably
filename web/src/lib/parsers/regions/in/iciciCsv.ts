import type { MerchantRule } from '../../../types';
import {
  makeDraft,
  normalizeDateString,
  parseAmount,
  type ParseOptions,
} from '../../shared/statementUtils';
import type { DetectedAccountHint, DetectedDocumentKind, ParsedTransactionDraft } from '../../types';
import { buildIciciAccountDraft, extractIciciPayee } from './icici';

export interface IciciCsvResult {
  kind: DetectedDocumentKind;
  kindLabel: string;
  accountHint: DetectedAccountHint;
  transactions: ParsedTransactionDraft[];
  warnings: string[];
}

function normalizeHeader(h: string): string {
  return h
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/\(\s+/g, '(')
    .replace(/\s+\)/g, ')')
    .trim();
}

function parseCellAmount(raw: string): number {
  const cleaned = (raw || '').trim();
  if (!cleaned) return NaN;
  return parseAmount(cleaned);
}

/**
 * Detects ICICI Bank Account (NetBanking detailed CSV) or ICICI Credit Card CSV exports.
 * Always called strictly AFTER Robinhood Brokerage and Robinhood Gold Card checks in csvParser.ts.
 */
export function detectIciciCsv(lowerHeaders: string[]): 'account' | 'card' | null {
  const norm = lowerHeaders.map(normalizeHeader);
  const isAccount =
    norm.includes('transaction remarks') &&
    (norm.some((h) => h.startsWith('withdrawal amount')) ||
      norm.some((h) => h.startsWith('deposit amount')));
  if (isAccount) return 'account';

  const isCard =
    norm.includes('transaction details') &&
    (norm.some((h) => h.startsWith('reward point')) ||
      norm.includes('billingamountsign') ||
      norm.some((h) => h.startsWith('amount(in inr)')));
  if (isCard) return 'card';

  return null;
}

export function parseIciciAccountCsv(
  headers: string[],
  dataRows: string[][],
  customRules: MerchantRule[],
  parseOpts: ParseOptions,
): IciciCsvResult {
  const norm = headers.map(normalizeHeader);
  const iDate = norm.findIndex((h) => h === 'transaction date' || h === 'txn date' || h === 'value date');
  const iRemarks = norm.findIndex((h) => h === 'transaction remarks' || h === 'remarks');
  const iWithdrawal = norm.findIndex((h) => h.startsWith('withdrawal amount') || h === 'debit');
  const iDeposit = norm.findIndex((h) => h.startsWith('deposit amount') || h === 'credit');
  const iBalance = norm.findIndex((h) => h.startsWith('balance'));

  const fallbackYear = new Date().getFullYear();

  let firstDate: string | undefined;
  let lastDate: string | undefined;
  if (iDate >= 0) {
    for (const row of dataRows) {
      const d = normalizeDateString(row[iDate] ?? '', fallbackYear, false);
      if (!d) continue;
      if (!firstDate) firstDate = d;
      lastDate = d;
    }
  }
  const isChronological = Boolean(firstDate && lastDate && firstDate <= lastDate);

  let latestBalance: number | undefined;
  let latestBalanceDate: string | undefined;

  const drafts: ParsedTransactionDraft[] = [];
  const occCounts = new Map<string, number>();

  for (const row of dataRows) {
    if (iDate < 0 || iRemarks < 0) break;
    const date = normalizeDateString(row[iDate] ?? '', fallbackYear, false);
    if (!date) continue;

    const rawRemarks = (row[iRemarks] ?? '').trim();
    if (!rawRemarks) continue;
    if (/^(opening|closing)\s+balance\b/i.test(rawRemarks)) continue;

    const withdrawal = iWithdrawal >= 0 ? parseCellAmount(row[iWithdrawal] ?? '') : NaN;
    const deposit = iDeposit >= 0 ? parseCellAmount(row[iDeposit] ?? '') : NaN;

    let amount = NaN;
    let direction: 'debit' | 'credit' = 'debit';
    if (Number.isFinite(withdrawal) && Math.abs(withdrawal) > 0) {
      amount = Math.abs(withdrawal);
      direction = 'debit';
    } else if (Number.isFinite(deposit) && Math.abs(deposit) > 0) {
      amount = Math.abs(deposit);
      direction = 'credit';
    } else {
      continue;
    }

    if (iBalance >= 0) {
      const bal = parseCellAmount(row[iBalance] ?? '');
      if (
        Number.isFinite(bal) &&
        (!latestBalanceDate || (isChronological ? date >= latestBalanceDate : date > latestBalanceDate))
      ) {
        latestBalanceDate = date;
        latestBalance = bal;
      }
    }

    const payee = extractIciciPayee('', rawRemarks);
    drafts.push(
      buildIciciAccountDraft({
        date,
        payee,
        remarksText: rawRemarks,
        amount,
        direction,
        source: 'ICICI CSV',
        customRules,
        occCounts,
        parseOpts,
        confidence: 0.96,
      }),
    );
  }

  return {
    kind: 'icici_statement',
    kindLabel: 'ICICI Bank Account (CSV)',
    accountHint: {
      institution: 'ICICI Bank',
      suggestedName: 'ICICI Bank Account',
      type: 'savings',
      currency: 'INR',
      endingBalance: latestBalance,
      balanceAsOf: latestBalanceDate,
      fingerprint: 'icicibank:savings:default',
    },
    transactions: drafts,
    warnings: [],
  };
}

export function parseIciciCardCsv(
  headers: string[],
  dataRows: string[][],
  customRules: MerchantRule[],
  parseOpts: ParseOptions,
): IciciCsvResult {
  const norm = headers.map(normalizeHeader);
  const iDate = norm.findIndex((h) => h === 'date' || h === 'transaction date');
  const iDetails = norm.findIndex((h) => h === 'transaction details' || h === 'description');
  const iAmount = norm.findIndex((h) => h.startsWith('amount(in inr)') || h.startsWith('amount'));
  const iSign = norm.findIndex((h) => h === 'billingamountsign' || h === 'sign' || h === 'cr/dr');

  const fallbackYear = new Date().getFullYear();
  const drafts: ParsedTransactionDraft[] = [];
  const occCounts = new Map<string, number>();

  for (const row of dataRows) {
    if (iDate < 0 || iDetails < 0 || iAmount < 0) break;
    const date = normalizeDateString(row[iDate] ?? '', fallbackYear, false);
    if (!date) continue;

    const details = (row[iDetails] ?? '').trim();
    if (!details) continue;

    const rawAmtStr = (row[iAmount] ?? '').trim();
    const rawAmt = parseCellAmount(rawAmtStr);
    if (!Number.isFinite(rawAmt) || rawAmt === 0) continue;

    const signCell = (iSign >= 0 ? row[iSign] : '') ?? '';
    const isCredit =
      /^cr$/i.test(signCell.trim()) ||
      /\bcr$/i.test(rawAmtStr) ||
      rawAmt < 0 ||
      /\b(PAYMENT RECEIVED|REFUND|CASHBACK|CREDIT ADJUSTMENT|REVERSAL)\b/i.test(details);

    const isPaymentCredit =
      isCredit &&
      /\b(payment\s+received|autopay|bill\s+payment|bbps\s+payment|neft\s+payment|imps\s+payment)\b/i.test(
        details,
      );

    const draft = makeDraft(
      date,
      details,
      Math.abs(rawAmt),
      'INR',
      isCredit ? 'credit' : 'debit',
      'ICICI Card CSV',
      true,
      customRules,
      occCounts,
      parseOpts,
      0.96,
    );

    if (isPaymentCredit) {
      draft.bucketId = 'transfers';
      draft.isSubscription = false;
      draft.selected = false;
      draft.categoryConfidence = 'high';
      draft.needsCategoryReview = false;
      draft.suggestedBucketId = 'transfers';
      draft.suggestedAlternatives = [];
      draft.suggestionReason = undefined;
    }

    drafts.push(draft);
  }

  return {
    kind: 'icici_statement',
    kindLabel: 'ICICI Credit Card (CSV)',
    accountHint: {
      institution: 'ICICI Bank',
      suggestedName: 'ICICI Credit Card',
      type: 'credit_card',
      currency: 'INR',
      fingerprint: 'icicibank:credit_card:default',
    },
    transactions: drafts,
    warnings: [],
  };
}

export function parseIciciCsv(
  mode: 'account' | 'card',
  headers: string[],
  dataRows: string[][],
  customRules: MerchantRule[],
  parseOpts: ParseOptions,
): IciciCsvResult {
  return mode === 'account'
    ? parseIciciAccountCsv(headers, dataRows, customRules, parseOpts)
    : parseIciciCardCsv(headers, dataRows, customRules, parseOpts);
}
