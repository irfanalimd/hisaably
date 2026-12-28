import type { Currency, MerchantRule } from '../types';
import { toISODate } from '../vault/analytics';
import { buildImportHash, classifyMerchant, cleanMerchantName } from './categorizer';
import { normalizeDateString } from './bankParsers';
import { assessCategoryConfidence } from './categoryConfidence';
import type { DetectedDocumentKind, ParsedTransactionDraft } from './types';

function extractUpiRefFromOcr(text: string): string | undefined {
  const labeled = text.match(
    /(?:upi\s*(?:reference|ref|transaction)\s*(?:number|no\.?|id)?|utr|rrn)\s*[:\-#]?\s*\n?\s*(\d{12})\b/i,
  );
  if (labeled?.[1]) return labeled[1];
  return undefined;
}

function extractPayeeVpaFromOcr(text: string): string | undefined {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  let section: 'none' | 'to' | 'from' = 'none';
  for (const line of lines) {
    if (/^to\s*:/i.test(line)) section = 'to';
    else if (/^from\s*:/i.test(line)) section = 'from';

    if (section === 'from') continue;
    if (section === 'to') {
      const m = line.match(/([a-z0-9._•·*-]+@[a-z]{2,20})/i);
      if (m?.[1]) return m[1].toLowerCase();
    }
  }
  return undefined;
}

function extractAccountLast4FromOcr(text: string): string | undefined {
  const m =
    text.match(
      /(?:state bank of india|sbi|icici\s*bank|hdfc\s*bank|axis\s*bank|kotak(?:\s*mahindra)?\s*bank|punjab national bank|bank of baroda|canara bank|yes bank|indusind bank|union bank|idfc\s*first(?:\s*bank)?|federal bank)\s+(?:[a-z]+\s+)?(?:account\s*|a\/c\s*)?(?:ending\s*(?:in)?\s*)?(?:[x*•·.]{2,}\s*)?(\d{4})\b/i,
    ) ??
    text.match(/\ba\/c\s*(?:no\.?\s*)?(?:[x*•·.]{2,}\s*)?(\d{4})\b/i) ??
    text.match(/\b(?:debited from|paid from)\s+.*?(?:[x*•·.]{2,}\s*)?(\d{4})\b/i);
  return m?.[1] || undefined;
}

function detectPaymentApp(text: string): { kind: DetectedDocumentKind; source: string; defaultCurrency: Currency } {
  const lower = text.toLowerCase();

  if (
    lower.includes('apple pay') ||
    lower.includes('apple card') ||
    lower.includes('apple cash') ||
    (lower.includes('approved') && /\$[\d,]+\.\d{2}/.test(text) && /wallet|mastercard|visa|amex|done/i.test(lower))
  ) {
    return { kind: 'apple_pay_screenshot', source: 'Apple Pay', defaultCurrency: 'USD' };
  }
  if (lower.includes('google pay') || lower.includes('gpay') || lower.includes('upi transaction id')) {
    return { kind: 'gpay_screenshot', source: 'GPay', defaultCurrency: 'INR' };
  }
  if (lower.includes('phonepe') || lower.includes('powered by yes bank') || lower.includes('debited from')) {
    return { kind: 'phonepe_screenshot', source: 'PhonePe', defaultCurrency: 'INR' };
  }
  if (lower.includes('paytm') || lower.includes('paid successfully') || lower.includes('upi ref no')) {
    return { kind: 'paytm_screenshot', source: 'Paytm', defaultCurrency: 'INR' };
  }
  if (lower.includes('upi') || lower.includes('utr') || lower.includes('bhim') || lower.includes('₹')) {
    return { kind: 'upi_screenshot', source: 'UPI', defaultCurrency: 'INR' };
  }

  const isUSD = /\$\s*\d/.test(text) && !/₹|\binr\b|\brs\.?/i.test(text);
  return {
    kind: isUSD ? 'apple_pay_screenshot' : 'upi_screenshot',
    source: isUSD ? 'Apple Pay' : 'UPI',
    defaultCurrency: isUSD ? 'USD' : 'INR',
  };
}

function extractAmountAndCurrency(
  text: string,
  defaultCurrency: Currency,
): { amount: number; currency: Currency } | null {
  // Explicit ₹ or Rs or INR
  const inrMatches = [
    ...text.matchAll(/(?:₹|Rs\.?|INR)\s*([0-9]{1,3}(?:,[0-9]{2,3})*(?:\.[0-9]{1,2})?|[0-9]+(?:\.[0-9]{1,2})?)/gi),
  ];
  // Explicit $ or USD
  const usdMatches = [
    ...text.matchAll(/(?:\$|USD)\s*([0-9]{1,3}(?:,[0-9]{3})*(?:\.[0-9]{1,2})?|[0-9]+(?:\.[0-9]{1,2})?)/gi),
  ];

  if (inrMatches.length > 0 && defaultCurrency === 'INR') {
    const val = Number(inrMatches[0][1].replace(/,/g, ''));
    if (val > 0) return { amount: val, currency: 'INR' };
  }
  if (usdMatches.length > 0) {
    const val = Number(usdMatches[0][1].replace(/,/g, ''));
    if (val > 0) return { amount: val, currency: 'USD' };
  }
  if (inrMatches.length > 0) {
    const val = Number(inrMatches[0][1].replace(/,/g, ''));
    if (val > 0) return { amount: val, currency: 'INR' };
  }

  // Fallback: OCR sometimes reads ₹ as "2" or drops symbol on a standalone line like "450.00" or "1,250"
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  for (const line of lines) {
    const m = line.match(/^([0-9]{1,3}(?:,[0-9]{2,3})*(?:\.[0-9]{1,2})?|[0-9]+\.[0-9]{2})$/);
    if (m) {
      const val = Number(m[1].replace(/,/g, ''));
      if (val >= 1 && val <= 10_000_000) {
        return { amount: val, currency: defaultCurrency };
      }
    }
  }
  return null;
}

function extractDateFromOcr(text: string): string {
  const now = new Date();
  const year = now.getFullYear();

  if (/\byesterday\b/i.test(text)) {
    const d = new Date(now);
    d.setDate(d.getDate() - 1);
    return toISODate(d);
  }
  if (/\btoday\b/i.test(text)) {
    return toISODate(now);
  }

  // e.g., "14 Oct 2026", "Oct 14, 2026", "14/10/2026", "14-10-2026"
  const patterns = [
    /\b(\d{1,2}\s+[A-Za-z]{3,4}\s+\d{4})\b/,
    /\b([A-Za-z]{3,4}\s+\d{1,2},?\s+\d{4})\b/,
    /\b(\d{4}-\d{2}-\d{2})\b/,
    /\b(\d{1,2}[\/\-]\d{1,2}[\/\-]\d{2,4})\b/,
  ];

  for (const re of patterns) {
    const m = text.match(re);
    if (m) {
      const parsed = normalizeDateString(m[1], year, /apple pay|\$/i.test(text));
      if (parsed) return parsed;
    }
  }

  return toISODate(now);
}

function extractMerchantFromOcr(text: string, kind: DetectedDocumentKind): string {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length >= 2);

  // Explicit "Paid to X" / "To: X" / "Sent to X" (GPay, PhonePe, Paytm, UPI)
  const explicitPatterns = [
    /(?:paid to|sent to|payment to|transfer to|to:)\s+([A-Za-z0-9 &'.\-_]{2,48})/i,
    /^to\s+([A-Za-z][A-Za-z0-9 &'.\-]{2,48})$/im,
  ];
  for (const re of explicitPatterns) {
    const m = text.match(re);
    if (m && m[1]) {
      const candidate = m[1].replace(/\b(upi|completed|successful|verified)\b/gi, '').trim();
      if (candidate.length >= 2) return cleanMerchantName(candidate);
    }
  }

  // PhonePe / GPay often put "Paid to" on one line and the merchant name on the very next line
  for (let i = 0; i < lines.length - 1; i++) {
    if (/^(paid to|to|sent to|paid successfully to|merchant)$/i.test(lines[i])) {
      const next = lines[i + 1];
      if (!/^[₹$\d,.\s]+$/.test(next)) {
        return cleanMerchantName(next);
      }
    }
  }

  // Apple Pay puts merchant name directly above or near the amount, skipping "Done", "Approved", time, status
  const boilerplate =
    /^(done|approved|completed|transaction successful|paid successfully|payment successful|apple pay|google pay|phonepe|paytm|upi|receipt|status|details|share|repeat|split|need help|yesterday|today|\d{1,2}:\d{2}\s*(am|pm)?|[₹$\d,.\s]+)$/i;

  if (kind === 'apple_pay_screenshot') {
    for (const line of lines) {
      if (!boilerplate.test(line) && !/card|visa|mastercard|amex|ending in|\*{4}/i.test(line)) {
        return cleanMerchantName(line);
      }
    }
  }

  // General fallback: first meaningful non-numeric, non-boilerplate line
  for (const line of lines) {
    if (!boilerplate.test(line) && !/^(upi|utr|ref|txn|debited|credited|from|bank|powered)/i.test(line)) {
      return cleanMerchantName(line);
    }
  }

  return 'Payment';
}

export function parsePaymentScreenshotText(
  text: string,
  customRules: MerchantRule[] = [],
): { kind: DetectedDocumentKind; kindLabel: string; transactions: ParsedTransactionDraft[]; warnings: string[] } {
  const { kind, source, defaultCurrency } = detectPaymentApp(text);
  const warnings: string[] = [];

  const extracted = extractAmountAndCurrency(text, defaultCurrency);
  if (!extracted) {
    warnings.push('Could not automatically detect the payment amount from OCR text. You can enter it manually or use OpenAI Vision.');
    return { kind, kindLabel: `${source} Screenshot`, transactions: [], warnings };
  }

  const date = extractDateFromOcr(text);
  const merchant = extractMerchantFromOcr(text, kind);
  const direction: 'debit' | 'credit' = /\b(received from|credited|refunded|cashback received)\b/i.test(text)
    ? 'credit'
    : 'debit';

  const roundedAmount = Math.round(extracted.amount * 100) / 100;
  const { bucketId, isSubscription } = classifyMerchant(merchant, text.slice(0, 240), customRules, direction);
  const upiRef = extracted.currency === 'INR' ? extractUpiRefFromOcr(text) : undefined;
  const vpa = extracted.currency === 'INR' ? extractPayeeVpaFromOcr(text) : undefined;
  const accountLast4 = extracted.currency === 'INR' ? extractAccountLast4FromOcr(text) : undefined;

  const confMeta = assessCategoryConfidence({
    merchant,
    rawDesc: text.slice(0, 240),
    bucketId,
    direction,
    amount: roundedAmount,
    currency: extracted.currency,
    customRules,
  });

  const draft: ParsedTransactionDraft = {
    date,
    merchant,
    amount: roundedAmount,
    currency: extracted.currency,
    direction,
    bucketId,
    isSubscription,
    source,
    note: upiRef ? `OCR extracted (${source}) · Ref ${upiRef}` : `OCR extracted (${source})`,
    confidence: 0.84,
    ...confMeta,
    ...(upiRef ? { upiRef } : {}),
    ...(vpa ? { vpa } : {}),
    ...(accountLast4 ? { accountLast4 } : {}),
    importedHash: buildImportHash(date, extracted.amount, extracted.currency, merchant, direction),
    selected: true,
  };

  return {
    kind,
    kindLabel: `${source} Screenshot`,
    transactions: [draft],
    warnings,
  };
}
