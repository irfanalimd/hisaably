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
import type { DetectedAccountHint, ParsedTransactionDraft } from '../../types';

/**
 * PROTECTED US PARSER — Chase Combined Checking + Savings PDF & Chase Credit Card
 * (Sapphire Preferred, Sapphire Reserve, Freedom Unlimited/Flex) PDF parser.
 * See repository AGENTS.md: do NOT modify when adding non-US bank/card support.
 */
export function parseChase(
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

    const chkEnding = chkConsol ? parseAmount(chkConsol[3]) : undefined;
    const savEnding = savConsol ? parseAmount(savConsol[3]) : undefined;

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
