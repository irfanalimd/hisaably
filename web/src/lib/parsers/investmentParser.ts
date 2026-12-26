import type { AssetClass, Currency } from '../types';
import type { ParsedHoldingDraft } from './types';

const BANK_STATEMENT_STRUCTURAL_RE =
  /\b(withdrawals and other subtractions|deposits and other additions|atm and debit card subtractions|beginning balance|ending balance|checking summary|savings summary|bank of america advantage|minimum payment due|payment thank you|opening balance|closing balance|txn date\s+value date)\b/i;

const HOLDINGS_TABLE_HEADER_RE =
  /\b(closing unit balance|cost basis|portfolio valuation|equity holdings|demat holding|isin\s*[:\-]?\s*in[ef][a-z0-9]{9})\b/i;

const INVESTMENT_HEADER_BROKERS_RE =
  /\b(consolidated account statement|cams|kfintech|zerodha|coin by zerodha|cdsl|nsdl|groww|kuvera|upstox|robinhood securities|fidelity investments|charles schwab|vanguard brokerage|interactive brokers|e\*trade)\b/i;

export function isLikelyInvestmentStatement(text: string): boolean {
  const head = text.slice(0, 1200);
  const hasBankStructure = BANK_STATEMENT_STRUCTURAL_RE.test(text);
  const hasExplicitHoldings = HOLDINGS_TABLE_HEADER_RE.test(text);

  // Never hijack a real bank/checking/card statement just because a transaction mentions Robinhood/Fidelity
  // or a footer disclaimer mentions brokerage/mutual funds.
  if (hasBankStructure && !hasExplicitHoldings) {
    return false;
  }

  if (/\b(isin\s*[:\-]?\s*in[ef][a-z0-9]{9})\b/i.test(text)) {
    return true;
  }

  const hasBrokerInHeader = INVESTMENT_HEADER_BROKERS_RE.test(head);
  const hasMarketAndQty =
    /\b(market value|present value|current value)\b/i.test(text) &&
    /\b(shares|quantity|qty|units|nav|ticker|symbol)\b/i.test(text);

  if (hasBrokerInHeader && (hasExplicitHoldings || hasMarketAndQty)) {
    return true;
  }
  if (hasExplicitHoldings && hasMarketAndQty) {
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
