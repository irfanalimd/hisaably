import { matchesOwnUpiHandle } from '../../../capture/captureInbox';
import type { MerchantRule } from '../../../types';
import { buildImportHash, classifyMerchant, cleanMerchantName, EARNINGS_SIGNAL_RE } from '../../categorizer';
import { assessCategoryConfidence } from '../../categoryConfidence';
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
 * Indian credit card bill payoff patterns not covered by singular `\bsbi card\b`
 * inside protected categorizer.ts (e.g. "SBI Cards").
 */
const INDIAN_CARD_BILL_RE =
  /\b(sbi\s*cards?|hdfc\s*(?:bank\s*)?(?:credit\s*)?cards?|icici\s*(?:bank\s*)?(?:credit\s*)?cards?|axis\s*(?:bank\s*)?(?:credit\s*)?cards?|kotak\s*(?:credit\s*)?cards?|amex\s*cards?|cred\.?\s*club|onecard)\b/i;

const SELF_TRANSFER_RE = /\b(self transfer|own account|from self)\b/i;
const BANK_RAIL_RE = /\b(imps|neft|rtgs)\b/i;
const CREDIT_KEYWORD_RE =
  /\b(CR|CREDIT|IMPS|NEFT|RTGS|BY\s+TRANSFER|BY\s+CASH|SALARY|INTEREST|DEPOSIT|REFUND|CASHBACK|DIVIDEND|REVERSAL|REIMBURSE)\b/i;
const RAIL_PREFIX_RE = /^(?:UPI|MMT|NEFT|IMPS|RTGS|BIL|VPS|INF|ACH|CMS|CLG|ATM|POS|CASH|CHQ)[\/\-:\s]/i;
const INLINE_RAIL_START_RE = /\b(?:UPI|MMT\/IMPS|NEFT|IMPS|RTGS|BIL|VPS)\//i;
const INLINE_NEFT_DASH_RE = /\b(?:NEFT|RTGS)[-\s]+[A-Z0-9]/i;

const TABLE_HEADER_RE =
  /^(?:(?:s|sl|sr)\.?\s*no\.?\s+.*transaction\s+(?:date|remarks|details)|transaction\s+date\s+.*remarks|serno\.?\s+.*transaction\s+details|date\s+serno\.?\s+.*transaction|legends?\s*:|this\s+is\s+a\s+system[\s-]+generated|never\s+share\s+(?:your\s+)?(?:otp|pin|password)|statement\s+of\s+transactions|detailed\s+statement|account\s+statement|transaction\s+remarks\s+withdrawal|withdrawal\s+amount\s*\(\s*inr\s*\)|deposit\s+amount\s*\(\s*inr\s*\)|balance\s*\(\s*inr\s*\))/i;

const TITLE_NOISE_RE =
  /\b(s\.?\s*no|sl\.?\s*no|sr\.?\s*no|serno|transaction\s+date|value\s+date|cheque\s+(?:number|no)|transaction\s+remarks|transaction\s+details|withdrawal\s+amount|deposit\s+amount|balance\s*\(?\s*inr|reward\s+points?|detailed\s+statement|account\s+statement|account\s+number|customer\s+name|statement\s+period|opening\s+balance|closing\s+balance|page\s+\d+|legends?|icici\s+bank|ifsc|micr|branch\s+address|continued\s+on|end\s+of\s+statement|total\s+amount\s+due|minimum\s+amount\s+due)\b/i;

const GENERIC_PAYEE_RE =
  /^(upi|imps|neft|rtgs|bil|vps|mmt|inf|ach|cms|clg|pos|atm|payment|transfer|transaction|remarks|debit|credit|bank|india|ltd|limited|pvt|private|na|none|ok|inr)$/i;

interface TrailingAmount {
  value: number;
  flag?: 'CR' | 'DR';
  raw: string;
}

interface RawDetailedRow {
  date: string;
  title: string;
  remarks: string[];
  amounts: TrailingAmount[];
}

function cleanOcrLine(raw: string): string {
  return normalizeLine(raw.replace(/[|\t]/g, ' '))
    .replace(/\b(\d{2})\.(\d{2})(20\d{2})\b/g, '$1.$2.$3')
    .trim();
}

function extractTrailingAmounts(line: string): { text: string; amounts: TrailingAmount[] } {
  const amounts: TrailingAmount[] = [];
  let rest = line.trim();
  while (rest.length > 0 && amounts.length < 3) {
    const m = rest.match(
      /(?:^|\s)(?:(?:₹|INR|Rs\.?)\s*)?(\d{1,3}(?:,\d{2,3})*\.\d{2}|\d+\.\d{2})(?:\s*(CR|DR))?$/i,
    );
    if (!m) break;
    const value = parseAmount(m[1]);
    if (!Number.isFinite(value)) break;
    amounts.unshift({
      value,
      flag: m[2] ? (m[2].toUpperCase() as 'CR' | 'DR') : undefined,
      raw: m[0].trim(),
    });
    rest = rest.slice(0, m.index).trim();
  }
  return { text: rest, amounts };
}

function isLikelyTitleLine(line: string): boolean {
  const s = line.trim();
  if (s.length < 2 || s.length > 44) return false;
  if (/[\/@]/.test(s)) return false;
  if (/ici[0-9a-f]{6,}/i.test(s)) return false;
  if (/\d{6,}/.test(s)) return false;
  if (/^\d+[.)\s]*$/.test(s)) return false;
  if (RAIL_PREFIX_RE.test(s)) return false;
  if (GENERIC_PAYEE_RE.test(s)) return false;
  if (TITLE_NOISE_RE.test(s)) return false;
  if (SKIP_LINE_RE.test(s)) return false;
  if (TABLE_HEADER_RE.test(s)) return false;
  if (/\b(?:bank|branch|india|limited|pvt\.?\s*ltd\.?)\s*$/i.test(s) && s.split(/\s+/).length <= 2) {
    return false;
  }
  return /[A-Za-z]{2,}/.test(s);
}

function formatDisplayPayee(raw: string): string {
  const cleaned = raw.replace(/\s+/g, ' ').replace(/^[\s\-:/.,]+|[\s\-:/.,]+$/g, '').trim();
  if (!cleaned) return '';
  if (cleaned === cleaned.toUpperCase() && cleaned.length > 4) {
    return cleaned.toLowerCase().replace(/\b\w/g, (ch) => ch.toUpperCase());
  }
  return cleaned.slice(0, 64);
}

function isBankOrCodeSegment(seg: string): boolean {
  const s = seg.trim();
  if (!s || s.length < 2) return true;
  if (/^\d+$/.test(s)) return true;
  if (/^ici[0-9a-f]{6,}$/i.test(s)) return true;
  if (/^[A-Z]{4}0[A-Z0-9]{6}$/i.test(s)) return true;
  if (/^(UPI|IMPS|NEFT|RTGS|MMT|BIL|VPS|CR|DR|NA|P2M|P2A|INVOICE|PAYMENT|PAY)$/i.test(s)) return true;
  if (/@/.test(s)) return true;
  return false;
}

/**
 * Cleanly extracts a readable merchant/payee name from ICICI detailed bank remarks
 * (shared by PDF, OCR screenshot, and CSV parsers inside regions/in/).
 */
export function extractIciciPayee(title: string, remarksText: string): string {
  const cleanTitle = title.trim();
  if (cleanTitle && !GENERIC_PAYEE_RE.test(cleanTitle) && !TITLE_NOISE_RE.test(cleanTitle)) {
    const formatted = formatDisplayPayee(cleanTitle);
    if (formatted.length >= 2) return formatted;
  }

  const joined = remarksText.replace(/\s+/g, ' ').trim();
  if (!joined) return 'Unknown Payee';

  // Prefix before inline rail string (e.g. "BLINKIT UPI/BLINKIT/...")
  const inlineMatch = joined.match(INLINE_RAIL_START_RE) ?? joined.match(INLINE_NEFT_DASH_RE);
  if (inlineMatch && inlineMatch.index && inlineMatch.index >= 2) {
    const prefix = joined.slice(0, inlineMatch.index).trim();
    if (prefix.length >= 2 && prefix.length <= 48 && !GENERIC_PAYEE_RE.test(prefix) && !/[\/@]/.test(prefix)) {
      return formatDisplayPayee(prefix);
    }
  }

  // UPI/<PAYEE>/<VPA>/<NOTE>/<BANK>/<RRN>/ICI<hash>
  const upiMatch = joined.match(/\bUPI\/([^/]+)\//i);
  if (upiMatch && upiMatch[1] && !isBankOrCodeSegment(upiMatch[1])) {
    return formatDisplayPayee(upiMatch[1]);
  }

  // MMT/IMPS/<RRN>/<REF>/<PAYEE>/<BANK>
  const impsMatch = joined.match(/\bMMT\/IMPS\/([^/]+)\/([^/]+)\/([^/]+)/i);
  if (impsMatch) {
    const candidate = !isBankOrCodeSegment(impsMatch[3])
      ? impsMatch[3]
      : !isBankOrCodeSegment(impsMatch[2])
        ? impsMatch[2]
        : '';
    if (candidate) return formatDisplayPayee(candidate);
  }

  // IMPS/<RRN>/<PAYEE>/...
  const plainImps = joined.match(/\bIMPS\/([^/]+)\/([^/]+)/i);
  if (plainImps && !isBankOrCodeSegment(plainImps[2])) {
    return formatDisplayPayee(plainImps[2]);
  }

  // NEFT-<REF>-<PAYEE>-... or NEFT/<REF>/<PAYEE>/...
  if (/^(?:NEFT|RTGS)[-\/]/i.test(joined)) {
    const parts = joined.split(/[-\/]/).map((p) => p.trim()).filter(Boolean);
    for (let i = 1; i < parts.length; i++) {
      if (!isBankOrCodeSegment(parts[i]) && /[A-Za-z]{2,}/.test(parts[i])) {
        return formatDisplayPayee(parts[i]);
      }
    }
  }

  // BIL/<CODE>/<REF>/<PAYEE> or VPS/<PAYEE>/...
  if (/^(?:BIL|VPS|POS)\//i.test(joined)) {
    const parts = joined.split('/').map((p) => p.trim()).filter(Boolean);
    for (let i = 1; i < parts.length; i++) {
      if (!isBankOrCodeSegment(parts[i]) && /[A-Za-z]{2,}/.test(parts[i])) {
        return formatDisplayPayee(parts[i]);
      }
    }
  }

  return cleanMerchantName(joined);
}

export function extractUpiRefFromRemarks(remarks: string): string | undefined {
  const m =
    remarks.match(/\bUPI\/.*\/(\d{12})(?:\/|$)/i) ??
    remarks.match(/\bMMT\/IMPS\/(\d{12})(?:\/|$)/i) ??
    remarks.match(/\bIMPS\/(\d{12})(?:\/|$)/i) ??
    remarks.match(/\b(?:UPI|RRN|UTR)[\/:\s-]+(\d{12})\b/i);
  return m?.[1] || undefined;
}

export function extractVpaFromRemarks(remarks: string): string | undefined {
  const m = remarks.match(/([a-z0-9._-]+@[a-z0-9]+)/i);
  return m?.[1] ? m[1].toLowerCase() : undefined;
}

/**
 * Applies ICICI bank-account draft refinements (clean payee, hash recomputation,
 * Indian card bill payoff neutrality, incoming IMPS/NEFT review prompt, and
 * keeping large P2P UPI payments checked for user confirmation).
 * Leaves protected categorizer.ts completely untouched.
 */
export function buildIciciAccountDraft(params: {
  date: string;
  payee: string;
  remarksText: string;
  amount: number;
  direction: 'debit' | 'credit';
  source: string;
  customRules: MerchantRule[];
  occCounts: Map<string, number>;
  parseOpts: ParseOptions;
  confidence?: number;
}): ParsedTransactionDraft {
  const {
    date,
    payee,
    remarksText,
    amount,
    direction,
    source,
    customRules,
    occCounts,
    parseOpts,
    confidence = 0.92,
  } = params;

  const cleanRemarks = remarksText.replace(/\s+/g, ' ').trim();
  const upiRef = extractUpiRefFromRemarks(cleanRemarks);
  const vpa = extractVpaFromRemarks(cleanRemarks);
  const classifyInput = `${payee} ${cleanRemarks}`.trim();
  const haystack = classifyInput.toLowerCase();

  // Classify by clean payee first so UPI intermediary bank names (e.g. "AIRTEL PAY",
  // "JIO PAYMENTS", "PAYTM PAYMENTS BANK") in the rail remark never hijack known merchants
  // like "Fastspring" into Utilities.
  const payeeOnlyClass = classifyMerchant(payee, '', customRules, direction, parseOpts);
  const payeeOnlyDraft = makeDraft(
    date,
    payee,
    amount,
    'INR',
    direction,
    source,
    false,
    customRules,
    new Map(),
    parseOpts,
    confidence,
  );
  const usePayeeOnly =
    payeeOnlyClass.bucketId !== 'other' &&
    !(direction === 'credit' && payeeOnlyClass.bucketId === 'income-other') &&
    !(direction === 'debit' && INDIAN_CARD_BILL_RE.test(haystack));

  const baseDraft = usePayeeOnly
    ? payeeOnlyDraft
    : makeDraft(
        date,
        classifyInput,
        amount,
        'INR',
        direction,
        source,
        false,
        customRules,
        new Map(),
        parseOpts,
        confidence,
      );

  const roundedAmount = Math.round(Math.abs(amount) * 100) / 100;
  let bucketId = baseDraft.bucketId;
  let isSubscription = baseDraft.isSubscription;
  let selected = baseDraft.selected;

  let confMeta = assessCategoryConfidence({
    merchant: payee,
    rawDesc: usePayeeOnly ? payee : cleanRemarks || payee,
    bucketId,
    direction,
    amount: roundedAmount,
    currency: 'INR',
    customRules,
    parseOpts,
  });

  // 0. User-configured own UPI handles -> neutral internal transfer
  if (matchesOwnUpiHandle(classifyInput, vpa, parseOpts.ownUpiHandles)) {
    bucketId = 'transfers';
    isSubscription = false;
    selected = false;
    confMeta = {
      categoryConfidence: 'high',
      needsCategoryReview: false,
      suggestedBucketId: 'transfers',
      suggestedAlternatives: [],
    };
  }
  // 1. Indian credit card bill payoffs from savings account (e.g. "SBI Cards")
  else if (direction === 'debit' && INDIAN_CARD_BILL_RE.test(haystack)) {
    bucketId = 'transfers';
    isSubscription = false;
    selected = false;
    confMeta = {
      categoryConfidence: 'high',
      needsCategoryReview: false,
      suggestedBucketId: 'transfers',
      suggestedAlternatives: [],
    };
  }
  // 2. Incoming IMPS / NEFT / RTGS credit without explicit salary/refund/dividend/interest signal
  else if (
    direction === 'credit' &&
    BANK_RAIL_RE.test(haystack) &&
    !SELF_TRANSFER_RE.test(haystack) &&
    !EARNINGS_SIGNAL_RE.test(haystack)
  ) {
    bucketId = 'income-other';
    isSubscription = false;
    selected = true;
    confMeta = {
      categoryConfidence: 'low',
      needsCategoryReview: true,
      suggestedBucketId: 'income-other',
      suggestedAlternatives: ['income-salary', 'transfers'],
      suggestionReason: 'Incoming IMPS/NEFT — earnings or transfer?',
    };
  }
  // 3. Large P2P UPI transfer suggestion: keep checked so user never silently misses a large payment
  else if (
    direction === 'debit' &&
    confMeta.needsCategoryReview &&
    confMeta.suggestedBucketId === 'transfers'
  ) {
    bucketId = 'transfers';
    isSubscription = false;
    selected = true;
  }

  const baseKey = buildImportHash(date, roundedAmount, 'INR', payee, direction, 1);
  const occ = (occCounts.get(baseKey) ?? 0) + 1;
  occCounts.set(baseKey, occ);
  const importedHash = buildImportHash(date, roundedAmount, 'INR', payee, direction, occ);

  return {
    ...baseDraft,
    merchant: payee,
    amount: roundedAmount,
    bucketId,
    isSubscription,
    selected,
    note: cleanRemarks.slice(0, 180),
    confidence,
    ...confMeta,
    ...(upiRef ? { upiRef } : {}),
    ...(vpa ? { vpa } : {}),
    importedHash,
  };
}

function resolveRowAmounts(amounts: TrailingAmount[]): {
  amount: number;
  balance?: number;
  explicitFlag?: 'CR' | 'DR';
} | null {
  if (amounts.length === 0) return null;
  if (amounts.length === 1) {
    return { amount: amounts[0].value, explicitFlag: amounts[0].flag };
  }
  if (amounts.length === 2) {
    return {
      amount: amounts[0].value,
      balance: amounts[1].value,
      explicitFlag: amounts[0].flag,
    };
  }
  // 3 columns: Withdrawal | Deposit | Balance (pick the non-zero transaction column)
  const withdrawal = amounts[0];
  const deposit = amounts[1];
  const balance = amounts[2].value;
  if (deposit.value > 0 && withdrawal.value === 0) {
    return { amount: deposit.value, balance, explicitFlag: 'CR' };
  }
  if (withdrawal.value > 0 && deposit.value === 0) {
    return { amount: withdrawal.value, balance, explicitFlag: 'DR' };
  }
  return {
    amount: amounts[amounts.length - 2].value,
    balance,
    explicitFlag: amounts[amounts.length - 2].flag,
  };
}

function inferBaseRowDirection(
  explicitFlag: 'CR' | 'DR' | undefined,
  remarksText: string,
): 'debit' | 'credit' {
  if (explicitFlag === 'CR') return 'credit';
  if (explicitFlag === 'DR') return 'debit';
  if (/\bUPI\/CR\b/i.test(remarksText)) return 'credit';
  if (/\bUPI\//i.test(remarksText)) {
    return /\b(REFUND|CASHBACK|REVERSAL|CREDIT)\b/i.test(remarksText) ? 'credit' : 'debit';
  }
  if (CREDIT_KEYWORD_RE.test(remarksText)) return 'credit';
  return 'debit';
}

function parseICICIDetailedAccount(
  text: string,
  customRules: MerchantRule[],
  parseOpts: ParseOptions,
): ParsedTransactionDraft[] {
  const period = inferStatementPeriod(text);
  const rawLines = text.split(/\r?\n/);

  let openingBalance: number | undefined;
  const openMatch = text.match(
    /(?:opening\s+balance|balance\s+brought\s+forward|b\/f)[:\s]*(?:₹|inr|rs\.?)?\s*(\d{1,3}(?:,\d{2,3})*\.\d{2}|\d+\.\d{2})/i,
  );
  if (openMatch) {
    const parsed = parseAmount(openMatch[1]);
    if (Number.isFinite(parsed)) openingBalance = parsed;
  }

  const rowStartRe =
    /^(?:(?:\d{1,4}\.?|[|Il!])\s+)?(\d{1,2}[.\/\-](?:\d{1,2}|[A-Za-z]{3})[.\/\-]\d{2,4})(?:\s+(.*))?$/;
  const chequePrefixRe =
    /^(?:-|\d{6,8})\s+(?=(?:UPI|MMT|NEFT|IMPS|RTGS|BIL|VPS|INF|ACH|CMS|CLG|ATM|POS|CASH|CHQ))/i;

  const rows: RawDetailedRow[] = [];
  let current: RawDetailedRow | null = null;
  let pendingTitle = '';

  const flushCurrent = () => {
    if (current) {
      rows.push(current);
      current = null;
    }
  };

  for (const rawLine of rawLines) {
    const line = cleanOcrLine(rawLine);
    if (!line) continue;
    if (SKIP_LINE_RE.test(line) || TABLE_HEADER_RE.test(line)) continue;
    if (/^(?:s|sl|sr)\.?\s*no\.?\s*$/i.test(line)) continue;

    const m = line.match(rowStartRe);
    if (m) {
      const date = normalizeDateString(m[1], period.year, false, period.closingMonth);
      if (date) {
        flushCurrent();
        const afterDate = (m[2] ?? '').replace(chequePrefixRe, '').trim();
        const { text: remarkPart, amounts } = extractTrailingAmounts(afterDate);
        const remarks: string[] = [];
        if (remarkPart && !/^(?:-|\d{6,8})$/.test(remarkPart)) {
          remarks.push(remarkPart);
        }
        current = {
          date,
          title: pendingTitle,
          remarks,
          amounts,
        };
        pendingTitle = '';
        continue;
      }
    }

    const { text: partText, amounts: partAmounts } = extractTrailingAmounts(line);

    if (current) {
      const lastRemark = current.remarks[current.remarks.length - 1] ?? '';
      const prevEndedWithSep = /[\/\-:,]$/.test(lastRemark);

      if (partAmounts.length > 0 && current.amounts.length < 2) {
        if (partText) current.remarks.push(partText);
        current.amounts.push(...partAmounts);
        continue;
      }

      if (
        partAmounts.length === 0 &&
        !prevEndedWithSep &&
        (current.amounts.length >= 2 || current.remarks.length === 0) &&
        isLikelyTitleLine(line)
      ) {
        pendingTitle = pendingTitle ? `${pendingTitle} ${line}`.slice(0, 48).trim() : line;
        continue;
      }

      if (partText) {
        if (pendingTitle) {
          // Rare wrapped remark after a short token; fold back into current row
          current.remarks.push(pendingTitle);
          pendingTitle = '';
        }
        current.remarks.push(partText);
      }
      if (partAmounts.length > 0 && current.amounts.length < 3) {
        current.amounts.push(...partAmounts);
      }
      continue;
    }

    // No current row yet — accumulate standalone merchant title line above first row
    if (partAmounts.length === 0 && isLikelyTitleLine(line)) {
      pendingTitle = pendingTitle ? `${pendingTitle} ${line}`.slice(0, 48).trim() : line;
    }
  }
  flushCurrent();

  const resolved = rows
    .map((r) => {
      const amts = resolveRowAmounts(r.amounts);
      if (!amts || !Number.isFinite(amts.amount) || amts.amount <= 0) return null;
      return { row: r, ...amts };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);

  if (resolved.length === 0) return [];

  // Auto-detect chronological (asc) vs reverse-chronological (desc) order via exact balance deltas
  let ascMatches = 0;
  let descMatches = 0;
  for (let i = 1; i < resolved.length; i++) {
    const prev = resolved[i - 1];
    const curr = resolved[i];
    if (prev.balance !== undefined && curr.balance !== undefined) {
      if (
        Math.abs(prev.balance - curr.amount - curr.balance) <= 0.02 ||
        Math.abs(prev.balance + curr.amount - curr.balance) <= 0.02
      ) {
        ascMatches++;
      }
      if (
        Math.abs(curr.balance - prev.amount - prev.balance) <= 0.02 ||
        Math.abs(curr.balance + prev.amount - prev.balance) <= 0.02
      ) {
        descMatches++;
      }
    }
  }

  let isDescending = false;
  if (descMatches > ascMatches) {
    isDescending = true;
  } else if (ascMatches === descMatches && resolved.length >= 2) {
    isDescending = resolved[0].row.date > resolved[resolved.length - 1].row.date;
  }

  const drafts: ParsedTransactionDraft[] = [];
  const occCounts = new Map<string, number>();

  for (let i = 0; i < resolved.length; i++) {
    const item = resolved[i];
    const remarksText = item.row.remarks.join(' ').replace(/\s+/g, ' ').trim();
    const payee = extractIciciPayee(item.row.title, remarksText);
    if (!payee) continue;

    let prevBal: number | undefined;
    if (isDescending) {
      prevBal = i + 1 < resolved.length ? resolved[i + 1].balance : openingBalance;
    } else {
      prevBal = i > 0 ? resolved[i - 1].balance : openingBalance;
    }

    let direction: 'debit' | 'credit';
    if (prevBal !== undefined && item.balance !== undefined) {
      if (Math.abs(prevBal - item.amount - item.balance) <= 0.02) {
        direction = 'debit';
      } else if (Math.abs(prevBal + item.amount - item.balance) <= 0.02) {
        direction = 'credit';
      } else {
        direction = item.balance > prevBal ? 'credit' : 'debit';
      }
    } else {
      direction = inferBaseRowDirection(item.explicitFlag, `${payee} ${remarksText}`);
    }

    drafts.push(
      buildIciciAccountDraft({
        date: item.row.date,
        payee,
        remarksText: remarksText || payee,
        amount: item.amount,
        direction,
        source: 'ICICI PDF',
        customRules,
        occCounts,
        parseOpts,
        confidence: 0.93,
      }),
    );
  }

  return drafts;
}

function parseICICICard(
  text: string,
  customRules: MerchantRule[],
  parseOpts: ParseOptions,
): ParsedTransactionDraft[] {
  const period = inferStatementPeriod(text);
  const rawLines = text.split(/\r?\n/).map(cleanOcrLine).filter(Boolean);

  const rowStartRe =
    /^(\d{1,2}[.\/\-](?:\d{1,2}|[A-Za-z]{3})[.\/\-]\d{2,4})\s+(?:(\d{4,14})\s+)?(.+)$/;
  const trailingAmtRe =
    /(?:₹\s*|INR\s*|Rs\.?\s*)?(\d{1,3}(?:,\d{2,3})*\.\d{2}|\d+\.\d{2})(?:\s*(CR|DR))?$/i;

  interface CardRow {
    date: string;
    descParts: string[];
    amount?: number;
    crFlag?: 'CR' | 'DR';
  }

  const rows: CardRow[] = [];
  let current: CardRow | null = null;

  const stripRewardPointsAndIntl = (desc: string): string => {
    return desc
      .replace(/\s+[A-Z]{3}\s+\d{1,3}(?:,\d{3})*\.\d{2}\s*$/i, '')
      .replace(/\s+-?\d{1,5}\s*$/, '')
      .trim();
  };

  for (const line of rawLines) {
    if (SKIP_LINE_RE.test(line) || TABLE_HEADER_RE.test(line)) continue;
    const m = line.match(rowStartRe);
    if (m) {
      const date = normalizeDateString(m[1], period.year, false, period.closingMonth);
      if (date) {
        if (current) rows.push(current);
        const body = m[3].trim();
        const amtMatch = body.match(trailingAmtRe);
        if (amtMatch) {
          const val = parseAmount(amtMatch[1]);
          const beforeAmt = stripRewardPointsAndIntl(body.slice(0, amtMatch.index).trim());
          current = {
            date,
            descParts: beforeAmt ? [beforeAmt] : [],
            amount: Number.isFinite(val) ? val : undefined,
            crFlag: amtMatch[2] ? (amtMatch[2].toUpperCase() as 'CR' | 'DR') : undefined,
          };
        } else {
          current = { date, descParts: [body] };
        }
        continue;
      }
    }

    if (current && current.amount === undefined) {
      const amtMatch = line.match(trailingAmtRe);
      if (amtMatch) {
        const val = parseAmount(amtMatch[1]);
        const beforeAmt = stripRewardPointsAndIntl(line.slice(0, amtMatch.index).trim());
        if (beforeAmt) current.descParts.push(beforeAmt);
        if (Number.isFinite(val)) current.amount = val;
        current.crFlag = amtMatch[2] ? (amtMatch[2].toUpperCase() as 'CR' | 'DR') : undefined;
      } else if (!TITLE_NOISE_RE.test(line)) {
        current.descParts.push(line);
      }
    }
  }
  if (current) rows.push(current);

  const drafts: ParsedTransactionDraft[] = [];
  const occCounts = new Map<string, number>();

  for (const r of rows) {
    if (r.amount === undefined || !Number.isFinite(r.amount) || r.amount <= 0) continue;
    const desc = r.descParts.join(' ').replace(/\s+/g, ' ').trim();
    if (!desc) continue;

    const direction: 'debit' | 'credit' =
      r.crFlag === 'CR' || /\b(PAYMENT RECEIVED|REFUND|CASHBACK|CREDIT ADJUSTMENT|REVERSAL)\b/i.test(desc)
        ? 'credit'
        : 'debit';

    const isPaymentCredit =
      direction === 'credit' &&
      /\b(payment\s+received|autopay|bill\s+payment|bbps\s+payment|neft\s+payment|imps\s+payment)\b/i.test(
        desc,
      );

    const draft = makeDraft(
      r.date,
      desc,
      r.amount,
      'INR',
      direction,
      'ICICI Card PDF',
      true,
      customRules,
      occCounts,
      parseOpts,
      0.92,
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

  return drafts;
}

function parseICICILegacy(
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

  const lineRe = /^(?:\d+\s+)?(\d{1,2}[.\/\-](?:\d{1,2}|[A-Za-z]{3})[.\/\-]\d{2,4})\s+(.+)$/;

  for (const line of lines) {
    if (SKIP_LINE_RE.test(line)) continue;
    const m = line.match(lineRe);
    if (!m) continue;
    const date = normalizeDateString(m[1], period.year, false, period.closingMonth);
    if (!date) continue;

    const rest = m[2];
    const amounts = [
      ...rest.matchAll(/(?:₹\s*|INR\s*)?(\d{1,3}(?:,\d{2,3})*\.\d{2}|\d+\.\d{2})(?:\s*(CR|DR))?/gi),
    ];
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
        occCounts,
        parseOpts,
        0.9,
      ),
    );
  }

  return drafts;
}

/**
 * INDIA PARSER — ICICI Bank Account & ICICI Credit Card PDF / OCR parser.
 */
export function parseICICI(
  text: string,
  isCard: boolean,
  customRules: MerchantRule[],
  parseOpts: ParseOptions,
): ParsedTransactionDraft[] {
  if (isCard) {
    const cardDrafts = parseICICICard(text, customRules, parseOpts);
    if (cardDrafts.length > 0) return cardDrafts;
  } else {
    const detailed = parseICICIDetailedAccount(text, customRules, parseOpts);
    if (detailed.length > 0) return detailed;
  }
  return parseICICILegacy(text, isCard, customRules, parseOpts);
}
