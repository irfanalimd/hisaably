import type { AssetClass, Currency, InvestmentActivityKind } from '../types';
import type {
  DetectedAccountHint,
  DetectedDocumentKind,
  ParsedInvestmentActivityDraft,
} from './types';

// --- Robinhood & generic brokerage transaction codes (ported from robinhood-portfolio-dashboard) ---
const EXTERNAL_CODES = new Set([
  'ACH',
  'DCF',
  'RTP',
  'XENT',
  'XENT_CC',
  'WIRE',
  'DEP',
  'WDRL',
  'ACATI',
  'ACATO',
  'ICT',
]);
const DIVIDEND_CODES = new Set(['CDIV', 'MDIV', 'DIV', 'QDIV']);
const DIV_TAX_CODES = new Set(['NRAT', 'DTAX', 'FTAX']);
const FEE_CODES = new Set(['GOLD', 'AFEE', 'DFEE', 'MINT', 'FEE', 'TFEE', 'MRGS']);
const FEE_CREDIT_CODES = new Set(['GMPC']);
const INTEREST_CODES = new Set(['INT', 'SLIP', 'MINT_INT']);
const BUY_CODES = new Set(['BUY', 'BTO']);
const SELL_CODES = new Set(['SELL', 'STC']);
const SHARES_IN_CODES = new Set(['REC', 'SXCH', 'SOFF', 'MRGR_IN']);
const SPLIT_CODES = new Set(['SPL', 'SPR']);

const KNOWN_ETFS = new Set([
  'VOO',
  'VTI',
  'SPY',
  'QQQ',
  'QQQM',
  'IVV',
  'VEA',
  'VWO',
  'VXUS',
  'SCHD',
  'SCHG',
  'SCHB',
  'BND',
  'AGG',
  'TLT',
  'SGOV',
  'BIL',
  'SHY',
  'IEF',
  'IWM',
  'DIA',
  'VNQ',
  'GLD',
  'SLV',
  'IAU',
  'ARKK',
  'ARKG',
  'XLK',
  'XLF',
  'XLV',
  'XLE',
  'XLI',
  'XLY',
  'XLP',
  'XLU',
  'SOXX',
  'SMH',
  'JEPI',
  'JEPQ',
  'VT',
  'VUG',
  'VTV',
  'VIG',
  'VB',
  'VO',
  'VGT',
  'IBIT',
  'FBTC',
  'NIFTYBEES',
  'GOLDBEES',
  'JUNIORBEES',
  'SPUS',
  'HLAL',
  'UMMA',
]);

const KNOWN_CRYPTO = new Set(['BTC', 'ETH', 'SOL', 'DOGE', 'ADA', 'XRP', 'AVAX', 'LINK', 'MATIC', 'USDC', 'USDT', 'SHIB', 'LTC', 'BCH']);

const MONTHS: Record<string, number> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

export interface BrokerageCsvParseResult {
  kind: DetectedDocumentKind;
  kindLabel: string;
  accountHint: DetectedAccountHint;
  activities: ParsedInvestmentActivityDraft[];
  warnings: string[];
}

function parseBrokerageNumber(raw: string | undefined): number | null {
  if (!raw) return null;
  const s = raw.trim();
  if (!s) return null;
  const neg =
    (s.startsWith('(') && s.endsWith(')')) ||
    s.startsWith('-') ||
    s.startsWith('\u2212');
  const digits = s.replace(/[^0-9.]/g, '');
  if (!digits || digits === '.') return null;
  const val = Number(digits);
  if (!Number.isFinite(val)) return null;
  return neg ? -val : val;
}

export function parseBrokerageDate(raw: string | undefined): string | null {
  if (!raw) return null;
  const s = raw.trim();
  if (!s) return null;

  // YYYY-MM-DD or YYYY/MM/DD
  let m = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  if (m) {
    return formatIsoDate(Number(m[1]), Number(m[2]), Number(m[3]));
  }

  // M/D/YYYY or M/D/YY (US brokerage standard, e.g. Robinhood "11/3/2026")
  m = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{2,4})$/);
  if (m) {
    const year = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    return formatIsoDate(year, Number(m[1]), Number(m[2]));
  }

  // DD-Mon-YYYY (e.g. 12-Nov-2026)
  m = s.match(/^(\d{1,2})[-\s]([A-Za-z]{3})[-\s](\d{2,4})$/);
  if (m) {
    const mon = MONTHS[m[2].toLowerCase()];
    if (mon) {
      const year = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
      return formatIsoDate(year, mon, Number(m[1]));
    }
  }

  // Mon DD, YYYY (e.g. Nov 3, 2026)
  m = s.match(/^([A-Za-z]{3})\s+(\d{1,2}),?\s+(\d{4})$/);
  if (m) {
    const mon = MONTHS[m[1].toLowerCase()];
    if (mon) {
      return formatIsoDate(Number(m[3]), mon, Number(m[2]));
    }
  }

  return null;
}

function formatIsoDate(year: number, month: number, day: number): string | null {
  if (year < 1970 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return null;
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

function pickColumn(headers: string[], ...candidates: string[]): number {
  for (const name of candidates) {
    const exact = headers.findIndex((h) => h === name);
    if (exact >= 0) return exact;
  }
  for (const name of candidates) {
    const partial = headers.findIndex((h) => h.includes(name));
    if (partial >= 0) return partial;
  }
  return -1;
}

export function inferSecurityAssetClass(ticker: string, description: string): AssetClass {
  const sym = ticker.trim().toUpperCase();
  const hay = `${sym} ${description}`.toLowerCase();
  if (KNOWN_CRYPTO.has(sym) || /\b(bitcoin|ethereum|crypto|solana|dogecoin)\b/.test(hay)) {
    return 'crypto';
  }
  if (
    KNOWN_ETFS.has(sym) ||
    /\b(etf|index fund|qqq trust|spdr|ishares|vanguard s&p|invesco qqq|proshares|direxion)\b/.test(
      hay,
    )
  ) {
    return 'etf';
  }
  if (/\b(mutual fund|direct plan|growth plan|idcw|flexi cap|elss)\b/.test(hay)) {
    return 'mutual_fund';
  }
  if (/\b(treasury|bond|t-bill|tbill|note\s+\d|g-sec|debenture)\b/.test(hay)) {
    return 'bond';
  }
  return 'equity';
}

/**
 * Normalizes numeric values so `-0`, `-1e-9`, and precision jitter never produce
 * divergent strings like `"-0.00"` or `"-0.000000"`.
 */
function normalizeDecimal(value: number, decimals: number): string {
  const safe = Number.isFinite(value) ? value : 0;
  const factor = Math.pow(10, decimals);
  const rounded = Math.round(safe * factor) / factor;
  const clean = Math.abs(rounded) < 1e-9 ? 0 : rounded;
  return clean.toFixed(decimals);
}

/**
 * Deterministic occurrence-aware hash for brokerage activity rows.
 * Re-uploading the exact same CSV or an expanded superset CSV produces identical
 * hashes for previously imported rows (zero duplicates).
 */
export function buildInvestmentActivityHash(
  date: string,
  kind: InvestmentActivityKind,
  ticker: string,
  quantity: number,
  amount: number,
  transCode: string,
  broker: string,
  occurrence = 1,
): string {
  const normDate = date.trim();
  const normTicker = ticker.trim().replace(/\s+/g, '').toUpperCase();
  const normCode = transCode.trim().replace(/\s+/g, ' ').toUpperCase();
  const normBroker = broker.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
  const normQty = normalizeDecimal(Math.abs(quantity), 6);
  const normAmt = normalizeDecimal(amount, 2);
  const base = `inv|${normDate}|${kind}|${normTicker}|${normQty}|${normAmt}|${normCode}|${normBroker}`;
  return occurrence > 1 ? `${base}#${occurrence}` : base;
}

/**
 * Strict header detector for Robinhood Brokerage Activity CSV vs generic brokerage CSV.
 * Explicitly NEVER matches Robinhood Gold Credit Card CSVs
 * (`Date,Time,Cardholder,Amount,Points,Balance,Status,Type,Merchant,Description`)
 * or standard checking/credit-card bank CSVs.
 */
export function detectBrokerageActivityCsv(headers: string[]): 'robinhood' | 'generic' | null {
  const set = new Set(headers);

  // Explicit guard: Robinhood Gold Credit Card CSV is a credit card statement, NOT brokerage activity
  if (set.has('cardholder') && set.has('points') && set.has('merchant')) {
    return null;
  }

  // Exact Robinhood Brokerage Activity CSV signature:
  // Activity Date, Process Date, Settle Date, Instrument, Description, Trans Code, Quantity, Price, Amount
  const hasRhDate = set.has('activity date') || (set.has('process date') && set.has('settle date'));
  const hasRhFields = set.has('trans code') || set.has('instrument');
  if (hasRhDate && hasRhFields) {
    return 'robinhood';
  }

  // Generic brokerage trade/activity CSV signature:
  // Must have a ticker/symbol column + date column + action/side/code column + (quantity/shares or price)
  const hasDate = pickColumn(headers, 'activity date', 'trade date', 'date', 'run date', 'transaction date') >= 0;
  const hasTicker = pickColumn(headers, 'instrument', 'symbol', 'ticker') >= 0;
  const hasAction = pickColumn(headers, 'trans code', 'action', 'side', 'transaction type', 'type') >= 0;
  const hasQtyOrPrice = pickColumn(headers, 'quantity', 'shares', 'qty', 'price') >= 0;

  if (hasDate && hasTicker && hasAction && hasQtyOrPrice) {
    return 'generic';
  }

  return null;
}

function detectBrokerFromMeta(filename: string, mode: 'robinhood' | 'generic'): string {
  if (mode === 'robinhood') return 'Robinhood';
  const lower = filename.toLowerCase();
  if (lower.includes('robinhood') || lower.includes('rh_')) return 'Robinhood';
  if (lower.includes('fidelity')) return 'Fidelity';
  if (lower.includes('schwab')) return 'Charles Schwab';
  if (lower.includes('vanguard')) return 'Vanguard';
  if (lower.includes('etrade') || lower.includes('e-trade')) return 'E*TRADE';
  if (lower.includes('ibkr') || lower.includes('interactive')) return 'Interactive Brokers';
  if (lower.includes('zerodha')) return 'Zerodha';
  if (lower.includes('groww')) return 'Groww';
  return 'Brokerage';
}

/**
 * Parses Robinhood Brokerage Activity CSVs (and compatible brokerage trade/activity CSVs)
 * into normalized InvestmentActivity drafts.
 */
export function parseBrokerageActivityCsv(
  filename: string,
  headers: string[],
  dataRows: string[][],
  mode: 'robinhood' | 'generic',
): BrokerageCsvParseResult {
  const cDate = pickColumn(headers, 'activity date', 'trade date', 'date', 'run date', 'transaction date');
  const cTick = pickColumn(headers, 'instrument', 'symbol', 'ticker');
  const cCode = pickColumn(headers, 'trans code', 'action', 'transaction type', 'side', 'type');
  const cQty = pickColumn(headers, 'quantity', 'shares', 'qty');
  const cPrice = pickColumn(headers, 'price');
  const cAmt = pickColumn(headers, 'amount', 'total', 'net amount', 'value');
  const cDesc = pickColumn(headers, 'description', 'security description', 'name');

  const broker = detectBrokerFromMeta(filename, mode);
  const isINR = /inr|₹|zerodha|groww|nse|bse/i.test(filename + ' ' + headers.join(' '));
  const currency: Currency = isINR ? 'INR' : 'USD';

  const accountHint: DetectedAccountHint = {
    institution: broker,
    suggestedName: broker === 'Robinhood' ? 'Robinhood Brokerage' : `${broker} Brokerage`,
    type: 'brokerage',
    currency,
    color: '#00C805',
    fingerprint: `${broker.toLowerCase().replace(/\s+/g, '')}:brokerage:default`,
  };

  const warnings: string[] = [];
  if (cDate < 0 || cCode < 0) {
    warnings.push(`[${filename}] Could not find a date and transaction-type column in this brokerage CSV.`);
    return {
      kind: mode === 'robinhood' ? 'robinhood_brokerage_csv' : 'brokerage_activity_csv',
      kindLabel: broker === 'Robinhood' ? 'Robinhood Brokerage Activity' : `${broker} Activity CSV`,
      accountHint,
      activities: [],
      warnings,
    };
  }

  const parsed: Omit<ParsedInvestmentActivityDraft, 'importedHash' | 'selected'>[] = [];

  for (const row of dataRows) {
    const date = parseBrokerageDate(row[cDate]);
    if (!date) continue;

    const codeRaw = (row[cCode] ?? '').trim();
    const code = codeRaw.toUpperCase();
    const ticker = cTick >= 0 ? (row[cTick] ?? '').trim().toUpperCase() : '';
    let qty = cQty >= 0 ? parseBrokerageNumber(row[cQty]) : null;
    let price = cPrice >= 0 ? parseBrokerageNumber(row[cPrice]) : null;
    let amt = cAmt >= 0 ? parseBrokerageNumber(row[cAmt]) : null;
    const desc =
      cDesc >= 0
        ? ((row[cDesc] ?? '').split(/\r?\n/)[0] ?? '').trim()
        : '';

    let kind: InvestmentActivityKind | 'feecredit' = 'other';
    if (
      BUY_CODES.has(code) ||
      code.startsWith('BUY') ||
      code.startsWith('BOUGHT') ||
      code.includes('REINVEST')
    ) {
      kind = 'buy';
    } else if (SELL_CODES.has(code) || code.startsWith('SELL') || code.startsWith('SOLD')) {
      kind = 'sell';
    } else if (
      EXTERNAL_CODES.has(code) ||
      code.includes('TRANSFER') ||
      code.includes('DEPOSIT') ||
      code.includes('WITHDRAW')
    ) {
      kind = 'deposit';
    } else if (DIVIDEND_CODES.has(code) || code.includes('DIVIDEND')) {
      kind = 'dividend';
    } else if (DIV_TAX_CODES.has(code) || code.includes('TAX')) {
      kind = 'divtax';
    } else if (FEE_CREDIT_CODES.has(code)) {
      kind = 'feecredit';
    } else if (FEE_CODES.has(code) || code.includes('FEE')) {
      kind = 'fee';
    } else if (INTEREST_CODES.has(code) || code.includes('INTEREST')) {
      kind = 'interest';
    } else if (SHARES_IN_CODES.has(code)) {
      kind = 'shares_in';
    } else if (SPLIT_CODES.has(code) || code.includes('SPLIT')) {
      if (ticker && qty && qty > 0) {
        kind = 'split';
      } else {
        continue;
      }
    }

    let finalKind: InvestmentActivityKind = kind === 'feecredit' ? 'fee' : kind;

    if (finalKind === 'buy' || finalKind === 'sell') {
      if (!ticker || !qty) continue;
      qty = Math.abs(qty);
      if (amt === null && price !== null) {
        amt = qty * price * (finalKind === 'buy' ? -1 : 1);
      }
      if (amt === null) continue;
      amt = finalKind === 'buy' ? -Math.abs(amt) : Math.abs(amt);
      if (price === null || price <= 0) {
        price = Math.abs(amt) / qty;
      }
    } else if (finalKind === 'shares_in' || finalKind === 'split') {
      if (!ticker || !qty) continue;
      qty = Math.abs(qty);
      amt = 0;
    } else {
      if (amt === null) continue;
      if (kind === 'feecredit') {
        amt = Math.abs(amt);
      } else if (finalKind === 'fee' || finalKind === 'divtax') {
        amt = -Math.abs(amt);
      }
    }

    const cashback =
      finalKind === 'deposit' &&
      (code === 'XENT_CC' || desc.toLowerCase().includes('cash back'));

    const cleanName = desc || ticker || codeRaw || finalKind;
    const assetClass = ticker ? inferSecurityAssetClass(ticker, cleanName) : undefined;

    parsed.push({
      date,
      kind: finalKind,
      ticker,
      name: cleanName,
      transCode: codeRaw || finalKind.toUpperCase(),
      quantity: qty ?? 0,
      price: price !== null && Number.isFinite(price) ? Math.round(price * 10000) / 10000 : undefined,
      amount: Math.round((amt ?? 0) * 100) / 100,
      currency,
      broker,
      assetClass,
      cashback: cashback || undefined,
    });
  }

  // Sort chronologically with deterministic tie-breakers so occurrence indices are
  // identical across differently sorted exports or overlapping date ranges.
  parsed.sort((a, b) => {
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
  const activities: ParsedInvestmentActivityDraft[] = parsed.map((item) => {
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

  if (activities.length === 0) {
    warnings.push(`[${filename}] No usable brokerage transactions found in this CSV.`);
  }

  return {
    kind: mode === 'robinhood' ? 'robinhood_brokerage_csv' : 'brokerage_activity_csv',
    kindLabel:
      mode === 'robinhood' ? 'Robinhood Brokerage Activity' : `${broker} Brokerage Activity`,
    accountHint,
    activities,
    warnings,
  };
}
