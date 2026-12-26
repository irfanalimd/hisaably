import type { AssetClass, Currency } from '../types';
import type { ParsedHoldingDraft } from './types';

const INVESTMENT_SIGNAL_PATTERNS = [
  /consolidated account statement|cams|kfintech|folio no/i,
  /zerodha|kite|coin by zerodha|cdsl|nsdl|demat holding/i,
  /groww|kuvera|upstox|angel one|icici direct|hdfc securities/i,
  /robinhood|fidelity|charles schwab|vanguard|interactive brokers|etrade|e\*trade/i,
  /\b(isin|nav|units|closing unit balance|cost basis|market value|unrealized|equity holdings|mutual fund|portfolio valuation|brokerage statement)\b/i,
];

export function isLikelyInvestmentStatement(text: string): boolean {
  let score = 0;
  for (const re of INVESTMENT_SIGNAL_PATTERNS) {
    if (re.test(text)) score++;
  }
  // Needs at least 2 distinct investment signals (or explicit CAS/brokerage + holdings terms)
  if (score >= 2) return true;
  if (/\b(isin\s*[:\-]?\s*in[ef][a-z0-9]{9})\b/i.test(text)) return true;
  if (/\b(market value|cost basis)\b/i.test(text) && /\b(shares|quantity|ticker|symbol)\b/i.test(text)) {
    return true;
  }
  return false;
}

function detectBroker(text: string): string {
  const lower = text.toLowerCase();
  if (lower.includes('zerodha')) return 'Zerodha';
  if (lower.includes('groww')) return 'Groww';
  if (lower.includes('cams') || lower.includes('kfintech') || lower.includes('consolidated account statement')) {
    return 'CAMS / MF CAS';
  }
  if (lower.includes('robinhood')) return 'Robinhood';
  if (lower.includes('fidelity')) return 'Fidelity';
  if (lower.includes('schwab')) return 'Charles Schwab';
  if (lower.includes('vanguard')) return 'Vanguard';
  if (lower.includes('interactive brokers')) return 'Interactive Brokers';
  if (lower.includes('cdsl') || lower.includes('nsdl')) return 'Demat CAS';
  return 'Brokerage PDF';
}

function inferAssetClass(name: string, symbol: string): AssetClass {
  const hay = `${name} ${symbol}`.toLowerCase();
  if (/\b(mutual fund|direct plan|growth|idcw|nifty 50 index fund|flexi cap|bluechip|elss|liquid fund|paragh? parikh|hdfc mid|sbi small|axis |mirae )\b/.test(hay)) {
    return 'mutual_fund';
  }
  if (/\b(etf|voo|vti|qqq|spy|vxus|schd|niftybees|goldbees|juniorbees|ishares|spdr)\b/.test(hay)) {
    return 'etf';
  }
  if (/\b(bond|treasury|t-bill|sgb|sovereign gold|g-sec|debenture|fixed deposit|tbill)\b/.test(hay)) {
    return 'bond';
  }
  if (/\b(btc|eth|sol|bitcoin|ethereum|crypto|usdc)\b/.test(hay)) {
    return 'crypto';
  }
  if (/\b(cash|money market|spaxx|sweep|usd cash|inr cash)\b/.test(hay)) {
    return 'cash';
  }
  return 'equity';
}

function num(raw: string): number {
  const val = Number(raw.replace(/[₹$,%\s]/g, ''));
  return Number.isFinite(val) ? val : NaN;
}

/**
 * Auto-parses investment statements (Indian MF CAS, Zerodha/Groww, US Robinhood/Fidelity/Schwab/Vanguard)
 * with zero manual format selection required.
 */
export function parseInvestmentStatementText(text: string): {
  broker: string;
  holdings: ParsedHoldingDraft[];
  warnings: string[];
} {
  const broker = detectBroker(text);
  const isINR = /₹|\binr\b|\brs\.?\b|isin:\s*in|zerodha|groww|cams|kfintech|cdsl|nsdl|nse|bse/i.test(text);
  const currency: Currency = isINR ? 'INR' : 'USD';
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const holdings: ParsedHoldingDraft[] = [];
  const warnings: string[] = [];

  // Strategy 1: Indian Mutual Fund CAS blocks (Scheme + ISIN + Units + NAV + Cost + Valuation)
  const casSchemeRe = /^([A-Za-z0-9][A-Za-z0-9\s\-&().\/]{5,80}?)\s*-\s*ISIN\s*[:\-]?\s*(IN[EF][A-Z0-9]{9})/i;
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(casSchemeRe);
    if (!m) continue;
    const schemeName = m[1].trim();
    const isin = m[2].toUpperCase();
    const block = lines.slice(i, Math.min(i + 8, lines.length)).join(' ');

    const unitsM = block.match(/(?:closing unit balance|units|balance)\s*[:\-]?\s*([\d,]+\.\d{2,4})/i);
    const navM = block.match(/\bNAV\s*(?:on\s+[\w\-\/]+)?\s*[:\-]?\s*(?:INR|₹)?\s*([\d,]+\.\d{2,4})/i);
    const valM = block.match(/(?:market value|valuation|current value)\s*(?:on\s+[\w\-\/]+)?\s*[:\-]?\s*(?:INR|₹)?\s*([\d,]+\.\d{2})/i);
    const costM = block.match(/(?:total cost value|cost value|invested)\s*[:\-]?\s*(?:INR|₹)?\s*([\d,]+\.\d{2})/i);

    const quantity = unitsM ? num(unitsM[1]) : 0;
    const currentPrice = navM ? num(navM[1]) : 0;
    const marketValue = valM ? num(valM[1]) : quantity * currentPrice;
    const costBasis = costM ? num(costM[1]) : marketValue;
    const avgCost = quantity > 0 && costBasis > 0 ? costBasis / quantity : currentPrice;

    if (marketValue > 0) {
      holdings.push({
        symbol: isin,
        name: schemeName,
        assetClass: inferAssetClass(schemeName, isin),
        quantity: round4(quantity || 1),
        avgCost: round2(avgCost),
        currentPrice: round2(currentPrice || marketValue / Math.max(1, quantity)),
        marketValue: round2(marketValue),
        costBasis: round2(costBasis),
        currency: 'INR',
        broker,
        selected: true,
      });
    }
  }

  // Strategy 2: Tabular Equity / ETF / Brokerage rows
  // Matches rows like:
  //   AAPL  Apple Inc.           25.00   $178.50   $228.40   $5,710.00
  //   RELIANCE  INE002A01018     40      2450.00   2910.00   116,400.00
  //   VOO   Vanguard S&P 500     12.5    440.00    520.00    6,500.00
  if (holdings.length === 0) {
    const headerSkip =
      /\b(total|grand total|subtotal|portfolio summary|account summary|symbol\s+|ticker\s+|security\s+|closing balance|cash balance|page \d+)\b/i;

    const row4Re =
      /^([A-Z][A-Z0-9.\-]{0,14})(?:\s+(.+?))?\s+([\d,]+(?:\.\d{1,4})?)\s+[₹$]?([\d,]+\.\d{2})\s+[₹$]?([\d,]+\.\d{2})\s+[₹$]?([\d,]+\.\d{2})$/;
    const row3Re =
      /^([A-Z][A-Z0-9.\-]{0,14})(?:\s+(.+?))?\s+([\d,]+(?:\.\d{1,4})?)\s+[₹$]?([\d,]+\.\d{2})\s+[₹$]?([\d,]+\.\d{2})$/;

    for (const line of lines) {
      if (headerSkip.test(line)) continue;
      const m = line.match(row4Re) ?? line.match(row3Re);
      if (!m) continue;

      const symbol = m[1].trim();
      if (/^(DATE|QTY|NAV|USD|INR|BUY|SELL|TOTAL|PAGE|TAX|FEE)$/i.test(symbol)) continue;

      const name = (m[2] && !/^IN[EF][A-Z0-9]{9}$/.test(m[2]) ? m[2] : symbol).trim();
      const quantity = num(m[3]);
      const col2 = num(m[4]);
      const col3 = num(m[5]);
      const col4 = m[6] ? num(m[6]) : NaN;

      if (!Number.isFinite(quantity) || quantity <= 0 || !Number.isFinite(col2) || !Number.isFinite(col3)) {
        continue;
      }

      let avgCost = col2;
      let currentPrice = col3;
      let marketValue = Number.isFinite(col4) ? col4 : quantity * currentPrice;
      let costBasis = quantity * avgCost;

      // Handle statements structured as: Qty | Price | Cost Basis | Market Value
      if (Number.isFinite(col4) && Math.abs(quantity * col2 - col4) < Math.max(5, col4 * 0.03)) {
        currentPrice = col2;
        costBasis = col3;
        marketValue = col4;
        avgCost = costBasis / quantity;
      } else if (!Number.isFinite(col4) && Math.abs(quantity * col2 - col3) < Math.max(5, col3 * 0.03)) {
        // 3-column table: Qty | Price | Market Value
        currentPrice = col2;
        avgCost = col2;
        marketValue = col3;
        costBasis = col3;
      }

      if (marketValue <= 0) continue;

      holdings.push({
        symbol,
        name,
        assetClass: inferAssetClass(name, symbol),
        quantity: round4(quantity),
        avgCost: round2(avgCost),
        currentPrice: round2(currentPrice),
        marketValue: round2(marketValue),
        costBasis: round2(costBasis),
        currency,
        broker,
        selected: true,
      });
    }
  }

  if (holdings.length === 0) {
    warnings.push(
      'Detected an investment statement, but its layout was non-standard. Try "Enhance with OpenAI" in the Import Studio or add holdings manually.',
    );
  }

  return { broker, holdings, warnings };
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}
