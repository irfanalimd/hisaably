import type { AssetClass, Currency, InvestmentActivityKind } from '../types';
import {
  buildInvestmentActivityHash,
  inferSecurityAssetClass,
} from './brokerageCsvParser';
import type {
  DetectedAccountHint,
  ParsedInvestmentActivityDraft,
} from './types';

export interface PortfolioSheetParseResult {
  kind: 'portfolio_lot_sheet';
  kindLabel: string;
  accountHint: DetectedAccountHint;
  activities: ParsedInvestmentActivityDraft[];
  warnings: string[];
}

const DEFAULT_PORTFOLIO_BROKER = 'Personal Portfolio';

const BANK_STATEMENT_GUARD_RE =
  /\b(withdrawals and other subtractions|deposits and other additions|atm and debit card subtractions|beginning balance|ending balance|checking summary|savings summary|txn date\s+value date|transaction remarks|upi\/dr|upi\/cr|opening balance|closing balance|minimum payment due|payment thank you)\b/i;

const PORTFOLIO_HEADER_TITLE_RE = /\bdetailed\s+portfolio\b/i;

const NON_TICKER_STOPWORDS = new Set([
  'DATE',
  'SNO',
  'SER',
  'SR',
  'NO',
  'SYMBOL',
  'TICKER',
  'NAME',
  'COMPANY',
  'STOCK',
  'SHARES',
  'SHARE',
  'QTY',
  'QUANTITY',
  'UNITS',
  'PRICE',
  'AVG',
  'PAID',
  'CURRENT',
  'CHANGE',
  'PORTFOLIO',
  'GAIN',
  'LOSS',
  'RATE',
  'USD',
  'INR',
  'TOTAL',
  'SUBTOTAL',
  'GRAND',
  'BUY',
  'SELL',
  'SOLD',
  'BOUGHT',
  'VALUE',
  'COST',
  'AMT',
  'AMOUNT',
  'RETURN',
  'HOLDING',
  'HOLDINGS',
  'PAGE',
  'NET',
]);

const EXTRA_ETF_TICKERS = new Set(['SPUS', 'HLAL', 'UMMA', 'SCHX', 'VIG', 'QQQM']);

const MONTHS: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

function round6(n: number): number {
  return Math.round(n * 1_000_000) / 1_000_000;
}

function formatIsoDate(year: number, month: number, day: number): string | null {
  if (year < 1990 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (
    dt.getUTCFullYear() !== year ||
    dt.getUTCMonth() + 1 !== month ||
    dt.getUTCDate() !== day
  ) {
    return null;
  }
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function inferPortfolioAssetClass(ticker: string, name: string): AssetClass {
  const sym = ticker.trim().toUpperCase();
  if (EXTRA_ETF_TICKERS.has(sym)) return 'etf';
  const hay = `${sym} ${name}`.toLowerCase();
  if (/\b(sp funds|sharia|vanguard\b.*\betf|etf)\b/i.test(hay)) return 'etf';
  return inferSecurityAssetClass(sym, name);
}

/**
 * Parses dates commonly used in personal investment spreadsheets and screenshots:
 * "7 Oct 2026", "07-Oct-2026", "7 October 2026", "Oct 7, 2026", "2026-10-07",
 * "10/07/2026", and "07/10/2026".
 */
export function parsePortfolioLotDate(
  raw: string | undefined,
  preferDMY = false,
): string | null {
  if (!raw) return null;
  const s = raw.trim().replace(/,/g, ' ').replace(/\s+/g, ' ');
  if (!s) return null;

  // YYYY-MM-DD or YYYY/MM/DD
  let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
  if (m) {
    return formatIsoDate(Number(m[1]), Number(m[2]), Number(m[3]));
  }

  // DD Mon YYYY / DD-Mon-YY / DD October YYYY
  m = s.match(/^(\d{1,2})[\s\-/]+([A-Za-z]{3,9})[\s\-/]+(\d{2,4})$/);
  if (m) {
    const mon = MONTHS[m[2].toLowerCase()];
    if (mon) {
      const year = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
      return formatIsoDate(year, mon, Number(m[1]));
    }
  }

  // Mon DD YYYY / October 7, 2026
  m = s.match(/^([A-Za-z]{3,9})[\s\-/]+(\d{1,2})[\s\-/]+(\d{2,4})$/);
  if (m) {
    const mon = MONTHS[m[1].toLowerCase()];
    if (mon) {
      const year = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
      return formatIsoDate(year, mon, Number(m[2]));
    }
  }

  // Numeric D/M/Y or M/D/Y
  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/);
  if (m) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    const year = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    if (a > 12 && b <= 12) return formatIsoDate(year, b, a);
    if (b > 12 && a <= 12) return formatIsoDate(year, a, b);
    return preferDMY ? formatIsoDate(year, b, a) : formatIsoDate(year, a, b);
  }

  return null;
}

function parseSheetNumber(raw: string | undefined): number | null {
  if (!raw) return null;
  const s = raw
    .trim()
    .replace(/[\u2212\u2013\u2014]/g, '-')
    .replace(/^(?:rs\.?|inr|usd)\s*/i, '');
  if (!s) return null;
  const neg = (s.startsWith('(') && s.endsWith(')')) || s.startsWith('-') || /^(?:S?\$|[$₹§¥])\s*-/.test(s);
  const cleaned = s.replace(/[₹$§¥,%\s()\-+]/g, '');
  if (!cleaned || cleaned === '.') return null;
  // Support Indian grouping (e.g. 1,25,000.50) and US grouping (12,345.67) seamlessly
  const noCommas = cleaned.replace(/,/g, '');
  const val = Number(noCommas);
  if (!Number.isFinite(val)) return null;
  return neg ? -val : val;
}

function buildAccountHint(broker: string, currency: Currency): DetectedAccountHint {
  return {
    institution: broker,
    suggestedName: broker,
    type: 'brokerage',
    currency,
    color: '#0EA5E9',
    fingerprint: `${broker.toLowerCase().replace(/[^a-z0-9]/g, '') || 'personalportfolio'}:brokerage:default`,
  };
}

function finalizeActivities(
  raw: Omit<ParsedInvestmentActivityDraft, 'importedHash' | 'selected'>[],
): ParsedInvestmentActivityDraft[] {
  const sorted = [...raw].sort((a, b) => {
    if (a.date !== b.date) return a.date < b.date ? -1 : 1;
    if (a.ticker !== b.ticker) return a.ticker < b.ticker ? -1 : 1;
    if (a.kind !== b.kind) return a.kind < b.kind ? -1 : 1;
    if (a.transCode !== b.transCode) return a.transCode < b.transCode ? -1 : 1;
    if (a.quantity !== b.quantity) return a.quantity - b.quantity;
    if (a.amount !== b.amount) return a.amount - b.amount;
    if ((a.price ?? 0) !== (b.price ?? 0)) return (a.price ?? 0) - (b.price ?? 0);
    return a.name.localeCompare(b.name);
  });

  const occCounts = new Map<string, number>();
  return sorted.map((item) => {
    const baseKey = buildInvestmentActivityHash(
      item.date,
      item.kind,
      item.ticker,
      item.quantity,
      item.amount,
      item.transCode,
      item.broker,
      1,
    );
    const occ = (occCounts.get(baseKey) ?? 0) + 1;
    occCounts.set(baseKey, occ);
    const importedHash = buildInvestmentActivityHash(
      item.date,
      item.kind,
      item.ticker,
      item.quantity,
      item.amount,
      item.transCode,
      item.broker,
      occ,
    );
    return {
      ...item,
      importedHash,
      selected: true,
    };
  });
}

function isDateColHeader(h: string): boolean {
  return (
    h === 'date' ||
    h === 'purchase date' ||
    h === 'buy date' ||
    h === 'trade date' ||
    h === 'txn date' ||
    h === 'activity date'
  );
}

function isSymbolColHeader(h: string): boolean {
  return (
    h === 'symbol' ||
    h === 'ticker' ||
    h === 'stock' ||
    h === 'instrument' ||
    h === 'scrip' ||
    h.includes('symbol') ||
    h.includes('ticker')
  );
}

function isSharesColHeader(h: string): boolean {
  return h === 'shares' || h === 'qty' || h === 'quantity' || h === 'units' || h.includes('shares');
}

function isInrCostColHeader(h: string): boolean {
  return (
    (h.includes('inr') || h.includes('₹') || h.includes('rupee')) &&
    (h.includes('paid') || h.includes('cost') || h.includes('amount') || h.includes('invested'))
  );
}

function isFxColHeader(h: string): boolean {
  return (
    /\busd[\s\/\-_]*inr\b/.test(h) ||
    h.includes('fx rate') ||
    h.includes('exchange rate') ||
    h === 'inr rate'
  );
}

function isPaidColHeader(h: string): boolean {
  if (isInrCostColHeader(h) || isFxColHeader(h)) return false;
  if (h.includes('current') || h.includes('portfolio') || h.includes('gain') || h.includes('avg')) {
    return false;
  }
  return (
    h === 'price paid' ||
    h === 'amount paid' ||
    h === 'total paid' ||
    h === 'total cost' ||
    h === 'buy value' ||
    h === 'cost' ||
    h === 'invested' ||
    h === 'amount' ||
    h === 'total' ||
    h.includes('price paid') ||
    h.includes('amount paid') ||
    h.includes('total paid') ||
    h.includes('total cost')
  );
}

function isUnitPriceColHeader(h: string): boolean {
  if (isInrCostColHeader(h) || isFxColHeader(h) || isPaidColHeader(h)) return false;
  if (h.includes('current') || h.includes('portfolio') || h.includes('gain')) return false;
  return (
    h === 'price (avg)' ||
    h === 'avg price' ||
    h === 'buy price' ||
    h === 'price per share' ||
    h === 'price per stock' ||
    h === 'purchase price' ||
    h === 'price' ||
    h.includes('avg') ||
    h.includes('buy price') ||
    h.includes('purchase price')
  );
}

/**
 * Strict CSV detector for personal dated buy-lot spreadsheets (e.g., exported from
 * Numbers / Excel / Google Sheets without a broker `Trans Code` / `Action` column).
 */
export function detectPortfolioLotCsv(headers: string[]): boolean {
  const norm = headers.map((h) => h.trim().toLowerCase());
  const set = new Set(norm);

  // Never hijack Robinhood Gold Credit Card CSV
  if (set.has('cardholder') && set.has('points') && set.has('merchant')) return false;

  const hasDate = norm.some(isDateColHeader);
  const hasSymbol = norm.some(isSymbolColHeader);
  if (!hasDate || !hasSymbol) return false;

  // Guard against bank-only CSVs mentioning a weird column
  const hasBankOnly = norm.some((h) => h === 'withdrawal' || h === 'deposit');
  const hasShares = norm.some(isSharesColHeader);
  if (hasBankOnly && !hasShares) return false;

  const hasPaid = norm.some(isPaidColHeader);
  const hasUnitPrice = norm.some(isUnitPriceColHeader);
  const metricCount = (hasShares ? 1 : 0) + (hasPaid ? 1 : 0) + (hasUnitPrice ? 1 : 0);
  return metricCount >= 2;
}

function findHeaderIdx(headers: string[], pred: (h: string) => boolean): number {
  return headers.findIndex((h) => pred(h));
}

export function parsePortfolioLotCsv(
  filename: string,
  headers: string[],
  dataRows: string[][],
  defaultBroker = DEFAULT_PORTFOLIO_BROKER,
): PortfolioSheetParseResult {
  const norm = headers.map((h) => h.trim().toLowerCase());
  const iDate = findHeaderIdx(norm, isDateColHeader);
  const iSymbol = findHeaderIdx(norm, isSymbolColHeader);
  const iName = findHeaderIdx(
    norm,
    (h) =>
      h === 'name' ||
      h === 'company' ||
      h === 'security' ||
      h === 'description' ||
      h.includes('company name'),
  );
  const iAction = findHeaderIdx(
    norm,
    (h) => h === 'action' || h === 'side' || h === 'type' || h === 'trans code' || h === 'transaction type',
  );
  const iShares = findHeaderIdx(norm, isSharesColHeader);
  const iPaid = findHeaderIdx(norm, isPaidColHeader);
  const iPrice = findHeaderIdx(norm, isUnitPriceColHeader);
  const iFx = findHeaderIdx(norm, isFxColHeader);
  const iCostInr = findHeaderIdx(norm, isInrCostColHeader);
  const iCurrency = findHeaderIdx(norm, (h) => h === 'currency' || h === 'ccy');

  const hasFxCol = iFx >= 0 || iCostInr >= 0;
  const priceHeaderHint =
    (iPaid >= 0 ? norm[iPaid] : '') + ' ' + (iPrice >= 0 ? norm[iPrice] : '') + ' ' + filename.toLowerCase();

  let defaultCurrency: Currency = 'USD';
  if (!hasFxCol && (priceHeaderHint.includes('₹') || /\binr\b/.test(priceHeaderHint))) {
    defaultCurrency = 'INR';
  }

  const preferDMY = /\b(dmy|india|inr)\b/i.test(filename) || hasFxCol;
  const rawItems: Omit<ParsedInvestmentActivityDraft, 'importedHash' | 'selected'>[] = [];
  const warnings: string[] = [];

  for (const row of dataRows) {
    const rawDate = row[iDate] ?? '';
    const date = parsePortfolioLotDate(rawDate, preferDMY);
    if (!date) continue;

    const ticker = (row[iSymbol] ?? '').trim().replace(/\s+/g, '').toUpperCase();
    if (!ticker || NON_TICKER_STOPWORDS.has(ticker)) continue;

    const firstCells = `${row[0] ?? ''} ${ticker}`.toLowerCase();
    if (/\b(total|grand total|subtotal|portfolio summary)\b/.test(firstCells)) continue;

    const name = (iName >= 0 ? row[iName] ?? '' : '').trim() || ticker;
    let shares = iShares >= 0 ? parseSheetNumber(row[iShares]) : null;
    let paid = iPaid >= 0 ? parseSheetNumber(row[iPaid]) : null;
    let price = iPrice >= 0 ? parseSheetNumber(row[iPrice]) : null;
    let fxRate = iFx >= 0 ? parseSheetNumber(row[iFx]) : null;
    let costInr = iCostInr >= 0 ? parseSheetNumber(row[iCostInr]) : null;

    const rawAction = (iAction >= 0 ? row[iAction] ?? '' : '').trim().toLowerCase();
    const isSell =
      /\b(sell|sold|stc)\b/.test(rawAction) || (shares !== null && shares < 0);
    const kind: InvestmentActivityKind = isSell ? 'sell' : 'buy';

    if (shares !== null) shares = Math.abs(shares);
    if (paid !== null) paid = Math.abs(paid);
    if (price !== null) price = Math.abs(price);
    if (fxRate !== null && fxRate <= 0) fxRate = null;
    if (costInr !== null && costInr <= 0) costInr = null;
    if (costInr !== null) costInr = Math.abs(costInr);

    // 2-of-3 completion
    if ((shares === null || shares <= 0) && paid && paid > 0 && price && price > 0) {
      shares = paid / price;
    } else if ((price === null || price <= 0) && paid && paid > 0 && shares && shares > 0) {
      price = paid / shares;
    } else if ((paid === null || paid <= 0) && price && price > 0 && shares && shares > 0) {
      paid = price * shares;
    }

    if (!shares || shares <= 0 || !paid || paid <= 0) continue;
    if (!price || price <= 0) price = paid / shares;

    let currency: Currency = defaultCurrency;
    if (iCurrency >= 0) {
      const c = (row[iCurrency] ?? '').trim().toUpperCase();
      if (c === 'INR' || c === '₹') currency = 'INR';
      else if (c === 'USD' || c === '$') currency = 'USD';
    } else if (!hasFxCol) {
      const paidRaw = iPaid >= 0 ? row[iPaid] ?? '' : '';
      const pxRaw = iPrice >= 0 ? row[iPrice] ?? '' : '';
      if (paidRaw.includes('₹') || pxRaw.includes('₹')) currency = 'INR';
      else if (paidRaw.includes('$') || pxRaw.includes('$')) currency = 'USD';
    }

    if (currency === 'USD') {
      if (fxRate && !costInr) costInr = round2(paid * fxRate);
      else if (costInr && !fxRate) fxRate = round4(costInr / paid);
    }

    let needsReviewNote: string | undefined;
    if (Math.abs(price * shares - paid) > Math.max(1, paid * 0.03)) {
      needsReviewNote = 'Verify numbers (price × shares differs from paid)';
    }

    rawItems.push({
      date,
      kind,
      ticker,
      name,
      transCode: kind.toUpperCase(),
      quantity: round6(shares),
      price: round4(price),
      amount: kind === 'buy' ? -round2(paid) : round2(paid),
      currency,
      broker: defaultBroker,
      assetClass: inferPortfolioAssetClass(ticker, name),
      fxRate: fxRate ? round4(fxRate) : undefined,
      costInr: costInr ? round2(costInr) : undefined,
      needsReviewNote,
    });
  }

  const activities = finalizeActivities(rawItems);
  if (activities.length === 0) {
    warnings.push(`[${filename}] No dated buy/sell stock rows matched in this sheet.`);
  }

  const primaryCurrency: Currency = activities[0]?.currency ?? defaultCurrency;
  return {
    kind: 'portfolio_lot_sheet',
    kindLabel: 'Portfolio Trade Sheet',
    accountHint: buildAccountHint(defaultBroker, primaryCurrency),
    activities,
    warnings,
  };
}

// --- Screenshot OCR / PDF Text / Tab-separated Paste Parser ---

interface NumericToken {
  val: number;
  abs: number;
  raw: string;
  isPercent: boolean;
  isNegative: boolean;
  hasUsd: boolean;
  hasInr: boolean;
  index: number;
}

const ROW_DATE_RE =
  /\b(\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[\s\-/]+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*[\s\-/,']+\d{2,4}|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*[\s\-/]+\d{1,2}[\s\-/,']+\d{2,4}|\d{1,2}[-/]\d{1,2}[-/]\d{2,4})\b/i;

const NUM_TOKEN_RE =
  /(?:[-−–]\s*)?(?:(?:S?\$|[$₹§¥]|rs\.?)(?:\s*[$₹§¥])?\s*)?(?:[-−–]\s*)?(?:\d{1,3}(?:,\d{2,3})+|\d+)(?:\.\d+)?%?/gi;

function extractNumericTokens(segment: string): { textBeforeNums: string; tokens: NumericToken[] } {
  const normalized = segment
    .replace(/[\u2212\u2013\u2014]/g, '-')
    .replace(/[\t|]+/g, '  ')
    // Separate OCR-glued currency symbol from leading minus or word (e.g. "-$100" / "$100" / "₹45,000")
    .replace(/\s+/g, ' ');

  // Find the first genuine numeric/currency column start (ignore numbers inside a company name like "S&P 500")
  const tokens: NumericToken[] = [];
  let match: RegExpExecArray | null;
  NUM_TOKEN_RE.lastIndex = 0;

  while ((match = NUM_TOKEN_RE.exec(normalized)) !== null) {
    const raw = match[0].trim();
    if (!raw || !/\d/.test(raw)) continue;
    // Skip trailing stray number attached directly to letters (e.g. "Q3" / "V2")
    const prevCh = match.index > 0 ? normalized[match.index - 1] : ' ';
    const nextCh = normalized[match.index + raw.length] ?? ' ';
    if (/[A-Za-z]/.test(prevCh) && !/[$₹§¥]/.test(raw)) continue;
    if (/[A-Za-z]/.test(nextCh) && !raw.endsWith('%')) continue;

    // Skip "500" inside "S&P 500" when followed by words like "Sharia" / "ETF" / "Index"
    if (
      !/[$₹§¥.%]/.test(raw) &&
      /\b[Ss]&[Pp]\s*$/.test(normalized.slice(Math.max(0, match.index - 6), match.index))
    ) {
      continue;
    }

    const isPercent = raw.endsWith('%');
    const hasUsd = raw.includes('$') || raw.includes('§');
    const hasInr = raw.includes('₹') || raw.includes('¥') || /\brs\.?/i.test(raw);
    const parsed = parseSheetNumber(raw);
    if (parsed === null) continue;

    tokens.push({
      val: parsed,
      abs: Math.abs(parsed),
      raw,
      isPercent,
      isNegative: parsed < 0 || raw.startsWith('-'),
      hasUsd,
      hasInr,
      index: match.index,
    });
  }

  let textBeforeNums = tokens.length > 0 ? normalized.slice(0, tokens[0].index) : normalized;
  // Clean stray OCR currency glyphs at the end of company names (e.g., "Acme Corp. $" or "Acme Corp. S")
  textBeforeNums = textBeforeNums
    .replace(/\s+[$₹§¥S]\s*$/, '')
    .replace(/\s+/g, ' ')
    .trim();

  return { textBeforeNums, tokens };
}

interface HeaderLayoutHints {
  hasAvgFirst: boolean;
  hasSharesFirst: boolean;
  hasInrColumns: boolean;
  hasUsdSymbol: boolean;
  hasInrSymbol: boolean;
}

function detectHeaderLayoutHints(text: string): HeaderLayoutHints {
  const head = text.split(/\r?\n/).slice(0, 12).join(' ').toLowerCase();
  const idxAvg = head.search(/price\s*\(avg\)|avg\s*price|buy\s*price|purchase\s*price/);
  const idxPaid = head.search(/price\s*paid|amount\s*paid|total\s*paid|total\s*cost/);
  const idxShares = head.search(/\b(shares|qty|quantity|units)\b/);
  return {
    hasAvgFirst: idxAvg >= 0 && (idxPaid < 0 || idxAvg < idxPaid) && (idxShares < 0 || idxAvg < idxShares),
    hasSharesFirst: idxShares >= 0 && (idxPaid < 0 || idxShares < idxPaid) && (idxAvg < 0 || idxShares < idxAvg),
    hasInrColumns: /\b(usd[\s\/\-_]*inr|price\s*paid\s*\(inr\)|paid\s*\(inr\))\b/.test(head),
    hasUsdSymbol: head.includes('$') || head.includes('§') || /\busd\b/.test(head),
    hasInrSymbol: head.includes('₹') || head.includes('¥') || /\binr\b|\brs\.?\b/.test(head),
  };
}

interface SolvedLotMetrics {
  price: number;
  paid: number;
  shares: number;
  usedIndices: Set<number>;
  mathVerified: boolean;
}

function tryHeaderDroppedDecimalRecovery(
  priceTok: NumericToken,
  paidTok: NumericToken,
  qtyTok: NumericToken,
  isClose: (p: number, q: number, paid: number) => number,
): SolvedLotMetrics | null {
  const priceCands: { v: number; scaled: boolean }[] = [{ v: priceTok.abs, scaled: false }];
  if (!priceTok.raw.includes('.') && priceTok.abs >= 100) {
    priceCands.push({ v: priceTok.abs / 100, scaled: true });
  }
  const paidCands: { v: number; scaled: boolean }[] = [{ v: paidTok.abs, scaled: false }];
  if (!paidTok.raw.includes('.') && paidTok.abs >= 100) {
    paidCands.push({ v: paidTok.abs / 100, scaled: true });
  }
  const qtyCands: { v: number; scaled: boolean }[] = [{ v: qtyTok.abs, scaled: false }];
  if (!qtyTok.raw.includes('.') && qtyTok.abs >= 1000) {
    qtyCands.push({ v: qtyTok.abs / 10000, scaled: true });
  }

  let best: { price: number; paid: number; shares: number; err: number } | null = null;
  for (const p of priceCands) {
    for (const paid of paidCands) {
      for (const q of qtyCands) {
        const scaledCount = (p.scaled ? 1 : 0) + (paid.scaled ? 1 : 0) + (q.scaled ? 1 : 0);
        if (scaledCount !== 1) continue;
        const err = isClose(p.v, q.v, paid.v);
        if (err <= 0.03 && (!best || err < best.err)) {
          best = { price: p.v, paid: paid.v, shares: q.v, err };
        }
      }
    }
  }
  if (!best) return null;
  return {
    price: best.price,
    paid: best.paid,
    shares: best.shares,
    usedIndices: new Set([0, 1, 2]),
    mathVerified: true,
  };
}

function solveLotMetrics(
  posTokens: NumericToken[],
  hints: HeaderLayoutHints,
): SolvedLotMetrics | null {
  if (posTokens.length < 2) return null;

  const isClose = (p: number, q: number, paid: number): number => {
    if (p <= 0 || q <= 0 || paid <= 0) return Infinity;
    return Math.abs(p * q - paid) / paid;
  };

  // 1. Check header-expected order first when >= 3 positive tokens exist
  if (posTokens.length >= 3) {
    if (hints.hasAvgFirst) {
      const err = isClose(posTokens[0].abs, posTokens[2].abs, posTokens[1].abs);
      if (err <= 0.03) {
        return {
          price: posTokens[0].abs,
          paid: posTokens[1].abs,
          shares: posTokens[2].abs,
          usedIndices: new Set([0, 1, 2]),
          mathVerified: true,
        };
      }
      // 1b. Recover single OCR-dropped decimal point in header order BEFORE any permutation
      const recovered = tryHeaderDroppedDecimalRecovery(
        posTokens[0],
        posTokens[1],
        posTokens[2],
        isClose,
      );
      if (recovered) return recovered;
    } else if (hints.hasSharesFirst) {
      const err = isClose(posTokens[1].abs, posTokens[0].abs, posTokens[2].abs);
      if (err <= 0.03) {
        return {
          shares: posTokens[0].abs,
          price: posTokens[1].abs,
          paid: posTokens[2].abs,
          usedIndices: new Set([0, 1, 2]),
          mathVerified: true,
        };
      }
      const recovered = tryHeaderDroppedDecimalRecovery(
        posTokens[1],
        posTokens[2],
        posTokens[0],
        isClose,
      );
      if (recovered) return recovered;
    }

    // 2. Permutation search across leading positive non-percent tokens.
    //    When header layout is known, restrict strictly to {0, 1, 2} so Current Price (index 3) is never stolen.
    const limit =
      hints.hasAvgFirst || hints.hasSharesFirst
        ? Math.min(posTokens.length, 3)
        : Math.min(posTokens.length, 4);
    let best: { pIdx: number; paidIdx: number; qIdx: number; err: number; score: number } | null = null;
    for (let pIdx = 0; pIdx < limit; pIdx++) {
      for (let paidIdx = 0; paidIdx < limit; paidIdx++) {
        if (paidIdx === pIdx) continue;
        for (let qIdx = 0; qIdx < limit; qIdx++) {
          if (qIdx === pIdx || qIdx === paidIdx) continue;
          const p = posTokens[pIdx].abs;
          const paid = posTokens[paidIdx].abs;
          const q = posTokens[qIdx].abs;
          const err = isClose(p, q, paid);
          if (err > 0.03) continue;
          let currencyPenalty = 0;
          if (posTokens[qIdx].hasUsd || posTokens[qIdx].hasInr) currencyPenalty += 0.02;
          if (
            !posTokens[pIdx].hasUsd &&
            !posTokens[pIdx].hasInr &&
            (posTokens[qIdx].hasUsd || posTokens[qIdx].hasInr)
          ) {
            currencyPenalty += 0.02;
          }
          const score = err + currencyPenalty;
          if (!best || score < best.score) {
            best = { pIdx, paidIdx, qIdx, err, score };
          }
        }
      }
    }

    if (best) {
      const paid = posTokens[best.paidIdx].abs;
      const shares = posTokens[best.qIdx].abs;
      // If Avg Price was dropped by OCR and permutation borrowed Current Price (within 0.5%..3%),
      // derive the true average buy price directly from paid / shares.
      const price =
        hints.hasAvgFirst && best.pIdx !== 0 && best.err > 0.005
          ? paid / shares
          : posTokens[best.pIdx].abs;
      return {
        price,
        paid,
        shares,
        usedIndices: new Set([best.pIdx, best.paidIdx, best.qIdx]),
        mathVerified: true,
      };
    }

    // 3. Fallback when OCR likely misread a digit in a header-detected sheet
    if (hints.hasAvgFirst) {
      return {
        price: posTokens[0].abs,
        paid: posTokens[1].abs,
        shares: posTokens[2].abs,
        usedIndices: new Set([0, 1, 2]),
        mathVerified: false,
      };
    }
    if (hints.hasSharesFirst) {
      return {
        shares: posTokens[0].abs,
        price: posTokens[1].abs,
        paid: posTokens[2].abs,
        usedIndices: new Set([0, 1, 2]),
        mathVerified: false,
      };
    }
    return null;
  }

  // Only 2 tokens (e.g. Date | Symbol | Name | Shares | Paid or Price | Paid)
  const a = posTokens[0].abs;
  const b = posTokens[1].abs;
  if (hints.hasSharesFirst) {
    return {
      shares: a,
      paid: b,
      price: b / a,
      usedIndices: new Set([0, 1]),
      mathVerified: false,
    };
  }
  return {
    price: a,
    paid: b,
    shares: b / a,
    usedIndices: new Set([0, 1]),
    mathVerified: false,
  };
}

function getFxCandidates(tok: NumericToken): { fx: number; scaled: boolean }[] {
  const out: { fx: number; scaled: boolean }[] = [];
  if (tok.abs >= 50 && tok.abs <= 150) {
    out.push({ fx: tok.abs, scaled: false });
  }
  if (!tok.raw.includes('.') && tok.abs >= 5000 && tok.abs <= 15000) {
    out.push({ fx: tok.abs / 100, scaled: true });
  }
  return out;
}

function solveFxAndInr(
  allPosTokens: NumericToken[],
  usedIndices: Set<number>,
  paidUsd: number,
  hasInrColumns = false,
): { fxRate?: number; costInr?: number } {
  const unused = allPosTokens
    .map((tok, idx) => ({ tok, idx }))
    .filter((entry) => !usedIndices.has(entry.idx));
  if (unused.length < 1 || paidUsd <= 0) return {};

  let best: { fx: number; inr: number; score: number } | null = null;
  for (let i = 0; i < unused.length; i++) {
    const fxCands = getFxCandidates(unused[i].tok);
    if (fxCands.length === 0) continue;
    for (let j = 0; j < unused.length; j++) {
      if (i === j) continue;
      const inr = unused[j].tok.abs;
      if (inr <= paidUsd * 30) continue;
      for (const cand of fxCands) {
        const err = Math.abs(paidUsd * cand.fx - inr) / inr;
        const bonus =
          (unused[j].tok.hasInr ? -0.005 : 0) +
          (j > i ? -0.002 : 0) +
          (cand.scaled ? 0.001 : 0);
        const score = err + bonus;
        if (err <= 0.03 && (!best || score < best.score)) {
          best = { fx: cand.fx, inr, score };
        }
      }
    }
  }
  if (best) {
    return {
      fxRate: round4(best.fx),
      costInr: round2(best.inr),
    };
  }

  // Fallback for trailing (FX rate, Price Paid INR) columns when OCR misread a single digit in the INR total
  if (hasInrColumns && unused.length >= 2) {
    const fxTok = unused[unused.length - 2].tok;
    const inrTok = unused[unused.length - 1].tok;
    if (inrTok.abs > paidUsd * 30) {
      const fxCands = getFxCandidates(fxTok);
      if (fxCands.length > 0) {
        const fx = fxCands[0].fx;
        return {
          fxRate: round4(fx),
          costInr: round2(paidUsd * fx),
        };
      }
    }
  }

  // Fallback when trailing Price Paid (INR) cell was dropped/obscured (e.g. selection box)
  // leaving the USD-INR Rate column as the final non-INR token after Current/Portfolio prices.
  if (hasInrColumns && unused.length >= 3) {
    const lastTok = unused[unused.length - 1].tok;
    if (!lastTok.hasInr && lastTok.abs <= paidUsd * 30) {
      const fxCands = getFxCandidates(lastTok).filter((c) => c.fx >= 65 && c.fx <= 130);
      if (fxCands.length > 0) {
        const fx = fxCands[0].fx;
        return {
          fxRate: round4(fx),
          costInr: round2(paidUsd * fx),
        };
      }
    }
  }

  // Fallback for explicitly ₹/¥-tagged trailing total when FX rate is absent or blurred
  const inrTagged = unused.filter((u) => u.tok.hasInr && u.tok.abs > paidUsd * 30);
  if (inrTagged.length === 1) {
    const inr = inrTagged[0].tok.abs;
    return {
      fxRate: round4(inr / paidUsd),
      costInr: round2(inr),
    };
  }
  return {};
}

function parseLotRowLine(
  rawLine: string,
  hints: HeaderLayoutHints,
  defaultBroker: string,
): { item: Omit<ParsedInvestmentActivityDraft, 'importedHash' | 'selected'>; mathVerified: boolean } | null {
  const line = rawLine.trim().replace(/^[\s|]+|[\s|]+$/g, '');
  if (!line || line.length < 10) return null;
  if (/^(?:s\.?\s*no|ser\.?\s*no|date\b|portfolio\b|total\b|grand\s+total\b|subtotal\b|detailed\s+portfolio\b)/i.test(line)) {
    return null;
  }

  const dateMatch = line.match(ROW_DATE_RE);
  if (!dateMatch || dateMatch.index === undefined) return null;

  const prefix = line.slice(0, dateMatch.index).trim();
  // Prefix must be empty or just a short serial number like "1" / "12." / "#3"
  if (prefix && !/^#?\d{1,4}[.)\s|]*$/.test(prefix)) return null;

  const date = parsePortfolioLotDate(dateMatch[1], hints.hasInrColumns);
  if (!date) return null;

  const afterDate = line.slice(dateMatch.index + dateMatch[0].length).replace(/^[\s|\t,]+/, '');
  // Extract ticker token (must be uppercase letters/digits/dot/dash, 1-16 chars)
  const tickerMatch = afterDate.match(/^([A-Z][A-Z0-9.\-]{0,15})(?=[\s|\t,]|$)/);
  if (!tickerMatch) return null;

  const ticker = tickerMatch[1].toUpperCase();
  if (NON_TICKER_STOPWORDS.has(ticker)) return null;

  const rest = afterDate.slice(tickerMatch[0].length).trim();
  const { textBeforeNums, tokens } = extractNumericTokens(rest);
  const nonPercent = tokens.filter((t) => !t.isPercent);
  const posTokens = nonPercent.filter((t) => !t.isNegative && t.abs > 0);

  if (posTokens.length < 2) return null;

  const solved = solveLotMetrics(posTokens, hints);
  if (!solved) return null;

  const isSell = /\b(sell|sold)\b/i.test(rest);
  const kind: InvestmentActivityKind = isSell ? 'sell' : 'buy';

  let currency: Currency = 'USD';
  if (!hints.hasInrColumns) {
    const firstHasInr = posTokens[0].hasInr || posTokens[1].hasInr;
    const firstHasUsd = posTokens[0].hasUsd || posTokens[1].hasUsd;
    if (firstHasInr && !firstHasUsd) currency = 'INR';
    else if (hints.hasInrSymbol && !hints.hasUsdSymbol) currency = 'INR';
  }

  const fxInfo =
    currency === 'USD'
      ? solveFxAndInr(posTokens, solved.usedIndices, solved.paid, hints.hasInrColumns)
      : {};

  const cleanName =
    textBeforeNums.replace(/^(?:buy|sell|sold)\s+/i, '').trim() || ticker;

  // Reject junk OCR lines where shares or paid look completely impossible
  if (solved.shares <= 0 || solved.paid <= 0 || solved.price <= 0) return null;

  const needsReviewNote = solved.mathVerified
    ? undefined
    : 'Verify OCR numbers (price × shares differs from paid)';

  return {
    mathVerified: solved.mathVerified,
    item: {
      date,
      kind,
      ticker,
      name: cleanName,
      transCode: kind.toUpperCase(),
      quantity: round6(solved.shares),
      price: round4(solved.price),
      amount: kind === 'buy' ? -round2(solved.paid) : round2(solved.paid),
      currency,
      broker: defaultBroker,
      assetClass: inferPortfolioAssetClass(ticker, cleanName),
      fxRate: fxInfo.fxRate,
      costInr: fxInfo.costInr,
      needsReviewNote,
    },
  };
}

/**
 * Checks whether OCR/PDF text clearly contains a personal portfolio table header
 * (e.g. "Detailed Portfolio" or "Symbol" + "Shares/Price Paid"). Strictly rejects bank/UPI statements.
 */
export function hasPortfolioTableHeader(text: string): boolean {
  if (!text || text.trim().length < 15) return false;
  if (BANK_STATEMENT_GUARD_RE.test(text)) return false;

  const head = text.slice(0, 1200).toLowerCase();
  if (
    /\b(brokerage statement|portfolio holdings summary|robinhood securities|fidelity investments|charles schwab|vanguard brokerage|cost basis)\b/.test(
      head,
    )
  ) {
    return false;
  }
  if (PORTFOLIO_HEADER_TITLE_RE.test(head)) return true;
  return (
    /\b(symbol|ticker)\b/.test(head) &&
    /\b(shares|qty|quantity|price\s*paid|price\s*\(avg\)|avg\s*price|buy\s*price)\b/.test(head)
  );
}

/**
 * Detects whether extracted OCR text (from a screenshot) or PDF text represents a
 * dated personal portfolio buy-lot sheet. Strictly rejects bank/UPI statements.
 */
export function isLikelyPortfolioLotTable(text: string): boolean {
  if (!text || text.trim().length < 20) return false;
  if (BANK_STATEMENT_GUARD_RE.test(text)) return false;

  if (hasPortfolioTableHeader(text) && ROW_DATE_RE.test(text)) {
    return true;
  }

  // Fallback for cropped screenshots with no header row: require >= 2 math-verified lot rows
  const hints = detectHeaderLayoutHints(text);
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  let verifiedCount = 0;
  for (const line of lines) {
    const parsed = parseLotRowLine(line, hints, DEFAULT_PORTFOLIO_BROKER);
    if (parsed?.mathVerified) {
      verifiedCount++;
      if (verifiedCount >= 2) return true;
    }
  }
  return false;
}

export function parsePortfolioLotText(
  filename: string,
  rawText: string,
  defaultBroker = DEFAULT_PORTFOLIO_BROKER,
): PortfolioSheetParseResult {
  const hints = detectHeaderLayoutHints(rawText);
  const lines = rawText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const rawItems: Omit<ParsedInvestmentActivityDraft, 'importedHash' | 'selected'>[] = [];
  const warnings: string[] = [];

  for (const line of lines) {
    const parsed = parseLotRowLine(line, hints, defaultBroker);
    if (parsed) {
      rawItems.push(parsed.item);
    }
  }

  const activities = finalizeActivities(rawItems);
  const unverifiedCount = activities.filter((a) => Boolean(a.needsReviewNote)).length;
  if (activities.length === 0) {
    warnings.push(
      `[${filename}] Detected a portfolio table, but could not read individual purchase rows. Try "Enhance with OpenAI" or add buys manually.`,
    );
  } else if (unverifiedCount > 0) {
    warnings.push(
      `[${filename}] ${unverifiedCount} row${unverifiedCount === 1 ? '' : 's'} had uncertain OCR digits — double-check highlighted rows before saving.`,
    );
  }

  const primaryCurrency: Currency =
    activities[0]?.currency ?? (hints.hasInrSymbol && !hints.hasUsdSymbol && !hints.hasInrColumns ? 'INR' : 'USD');

  return {
    kind: 'portfolio_lot_sheet',
    kindLabel: 'Portfolio Trade Sheet',
    accountHint: buildAccountHint(defaultBroker, primaryCurrency),
    activities,
    warnings,
  };
}
