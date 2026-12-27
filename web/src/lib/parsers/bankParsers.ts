import type { Currency, MerchantRule } from '../types';
import {
  detectIndianFallbackBankKind,
  detectIndianPrimaryBankKind,
} from './regions/in/detect';
import { parseICICI } from './regions/in/icici';
import { parseSBI } from './regions/in/sbi';
import { parseBofA } from './regions/us/bofa';
import { parseChase } from './regions/us/chase';
import { detectUSBankKind, detectUSPriorityBankKind } from './regions/us/detect';
import {
  extractAccountHint,
  inferStatementPeriod,
  isCreditCardStatement,
  makeDraft,
  normalizeDateString,
  normalizeLine,
  parseAmount,
  SAVINGS_SIGNALS_RE,
  SKIP_LINE_RE,
  type BankDetectionMeta,
  type ParseOptions,
} from './shared/statementUtils';
import type { DetectedAccountHint, DetectedDocumentKind, ParsedTransactionDraft } from './types';

// Re-export shared utilities & types so existing imports remain 100% compatible
export { isCreditCardStatement, normalizeDateString, type ParseOptions };

/**
 * Detects bank/card statement kind using isolated regional detectors.
 * Precedence order is carefully tuned so US statements (BofA, Chase, Robinhood)
 * and Indian statements (SBI, ICICI, HDFC, ...) never cross-match.
 * See repository AGENTS.md before editing detection order.
 */
export function detectBankKind(text: string): BankDetectionMeta {
  const lower = text.toLowerCase();
  const headLower = text.slice(0, 1000).toLowerCase();
  const headExtended = text.slice(0, 2000);
  const isCard = isCreditCardStatement(text);
  const hasCheckingHeader =
    /\b(adv safebalance|safebalance banking|advantage plus banking|advantage relationship banking|core checking|chase total checking|checking summary)\b/i.test(
      headLower,
    );
  const isSavings = !isCard && SAVINGS_SIGNALS_RE.test(headExtended) && !hasCheckingHeader;

  const usPriority = detectUSPriorityBankKind(headLower, lower, isCard);
  if (usPriority) return usPriority;

  const indiaPrimary = detectIndianPrimaryBankKind(headLower, text, isCard);
  if (indiaPrimary) return indiaPrimary;

  const usBank = detectUSBankKind(headLower, lower, isCard, isSavings);
  if (usBank) return usBank;

  const indiaFallback = detectIndianFallbackBankKind(lower, isCard);
  if (indiaFallback) return indiaFallback;

  return {
    kind: 'generic_bank_statement',
    label: isCard ? 'Credit Card Statement' : isSavings ? 'Savings Account' : 'Bank Statement',
    institution: 'Bank',
    accountType: isCard ? 'credit_card' : isSavings ? 'savings' : 'checking',
    isCard,
  };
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
