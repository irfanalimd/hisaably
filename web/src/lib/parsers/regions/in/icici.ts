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

/**
 * INDIA PARSER — ICICI Bank Account & ICICI Credit Card PDF parser.
 */
export function parseICICI(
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
