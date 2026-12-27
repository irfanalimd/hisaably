import type { AccountType, MerchantRule } from '../../../types';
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
 * PROTECTED US PARSER — Bank of America Checking (Adv SafeBalance / Advantage Plus),
 * Savings, and Credit Card PDF parser.
 * Tuned directly against real BofA Checking, BofA Savings, and BofA Credit Card statement layouts.
 * See repository AGENTS.md: do NOT modify when adding non-US bank/card support.
 */
export function parseBofA(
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
