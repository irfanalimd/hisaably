import { matchesOwnUpiHandle } from '../../../capture/captureInbox';
import type { MerchantRule } from '../../../types';
import {
  inferStatementPeriod,
  makeDraft,
  normalizeDateString,
  normalizeLine,
  parseAmount,
  SKIP_LINE_RE,
  type ParseOptions,
} from '../../shared/statementUtils';
import type { ParsedTransactionDraft } from '../../types';

function extractSbiUpiRef(desc: string): string | undefined {
  const m =
    desc.match(/\bUPI\/(?:DR|CR)\/(\d{12})\b/i) ??
    desc.match(/\bIMPS\/(\d{12})\b/i) ??
    desc.match(/\b(?:UPI|RRN|UTR)[\/:\s-]+(\d{12})\b/i);
  return m?.[1] || undefined;
}

function extractSbiVpa(desc: string): string | undefined {
  const m = desc.match(/([a-z0-9._-]+@[a-z0-9]+)/i);
  return m?.[1] ? m[1].toLowerCase() : undefined;
}

/**
 * INDIA PARSER — State Bank of India (SBI) Bank Account & SBI Credit Card PDF parser.
 */
export function parseSBI(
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

    const draft = makeDraft(
      date,
      desc,
      amount,
      'INR',
      direction,
      isCard ? 'SBI Card PDF' : 'SBI PDF',
      isCard,
      customRules,
      occCounts,
      parseOpts,
      0.9,
    );
    const upiRef = extractSbiUpiRef(desc);
    const vpa = extractSbiVpa(desc);
    if (upiRef) draft.upiRef = upiRef;
    if (vpa) draft.vpa = vpa;
    if (!isCard && matchesOwnUpiHandle(desc, vpa, parseOpts.ownUpiHandles)) {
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

  return drafts;
}
