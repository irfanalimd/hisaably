import type { Bucket, Currency, InvestmentActivityKind } from '../types';
import { buildInvestmentActivityHash } from './brokerageCsvParser';
import { buildImportHash } from './categorizer';
import { inferPortfolioAssetClass } from './portfolioSheetParser';
import type {
  ParsedHoldingDraft,
  ParsedInvestmentActivityDraft,
  ParsedTransactionDraft,
} from './types';

function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Failed to read image'));
    reader.readAsDataURL(file);
  });
}

/**
 * Optional BYO OpenAI fallback (user's own API key decrypted from their E2EE vault).
 * Supports both raw extracted PDF text and Vision directly on payment or portfolio screenshots.
 */
export async function parseWithOpenAI(opts: {
  apiKey: string;
  model: string;
  buckets: Bucket[];
  rawText?: string;
  imageFile?: File;
  filename: string;
}): Promise<{
  transactions: ParsedTransactionDraft[];
  holdings: ParsedHoldingDraft[];
  investmentActivities: ParsedInvestmentActivityDraft[];
}> {
  const bucketList = opts.buckets.map((b) => `${b.id} (${b.name})`).join(', ');
  const systemPrompt = `You are a precision personal finance parser for Hisaably.
Extract ONE of the following from the user's input: bank/payment transactions, investment portfolio holdings snapshots, OR dated stock/ETF purchase lots.
Return strict JSON ONLY with this exact schema:
{
  "transactions": [
    {
      "date": "YYYY-MM-DD",
      "merchant": "Clean merchant name",
      "amount": 123.45,
      "currency": "INR" | "USD",
      "direction": "debit" | "credit",
      "bucketId": "one of: ${bucketList}",
      "isSubscription": false,
      "source": "SBI PDF | ICICI PDF | BofA PDF | Chase PDF | Apple Pay | GPay | PhonePe | Paytm | UPI",
      "note": "brief note"
    }
  ],
  "holdings": [
    {
      "symbol": "TICKER or ISIN",
      "name": "Full security or fund name",
      "assetClass": "equity" | "mutual_fund" | "etf" | "bond" | "crypto" | "cash" | "other",
      "quantity": 10,
      "avgCost": 100,
      "currentPrice": 120,
      "marketValue": 1200,
      "costBasis": 1000,
      "currency": "INR" | "USD",
      "broker": "Broker name"
    }
  ],
  "investmentActivities": [
    {
      "date": "YYYY-MM-DD",
      "kind": "buy" | "sell",
      "ticker": "AAPL",
      "name": "Apple Inc.",
      "quantity": 2.5,
      "price": 200.0,
      "amount": 500.0,
      "currency": "USD" | "INR",
      "broker": "Personal Portfolio",
      "fxRate": 88.5,
      "costInr": 44250.0
    }
  ]
}
If the input is a dated stock purchase/portfolio table (e.g., Date, Symbol, Name, Price (Avg), Price Paid, Shares, optional Current Price / Gain / USD-INR Rate / Price Paid INR), extract every dated buy/sell lot into "investmentActivities" (ignoring totals and changing market columns like Current Price, % Change, Portfolio Price, Gain) and leave "transactions" and "holdings" empty. Omit fxRate and costInr if not shown.
Use today's date (${new Date().toISOString().slice(0, 10)}) only if no date is visible. Prefer INR for ₹/UPI/Indian entities and USD for $/US entities.`;

  const userContent: unknown[] = [
    {
      type: 'text',
      text: opts.rawText
        ? `Filename: ${opts.filename}\n\nExtracted document text:\n${opts.rawText.slice(0, 28000)}`
        : `Filename: ${opts.filename}\nExtract all payment/transaction or dated portfolio purchase rows from this screenshot.`,
    },
  ];

  if (opts.imageFile) {
    const dataUrl = await fileToDataUrl(opts.imageFile);
    userContent.push({
      type: 'image_url',
      image_url: { url: dataUrl, detail: 'high' },
    });
  }

  const resp = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${opts.apiKey.trim()}`,
    },
    body: JSON.stringify({
      model: opts.model || 'gpt-4o-mini',
      temperature: 0,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userContent },
      ],
    }),
  });

  if (!resp.ok) {
    const errText = await resp.text();
    throw new Error(`OpenAI API error (${resp.status}): ${errText.slice(0, 180)}`);
  }

  const json = await resp.json();
  const content = json.choices?.[0]?.message?.content;
  if (!content) throw new Error('OpenAI returned an empty response');
  const parsed = JSON.parse(content);

  const validBuckets = new Set(opts.buckets.map((b) => b.id));
  const occCounts = new Map<string, number>();
  const transactions: ParsedTransactionDraft[] = (parsed.transactions ?? [])
    .filter((t: Record<string, unknown>) => Number(t.amount) > 0)
    .map((t: Record<string, unknown>) => {
      const currency: Currency = t.currency === 'USD' ? 'USD' : 'INR';
      const bucketId = validBuckets.has(String(t.bucketId)) ? String(t.bucketId) : 'other';
      const date = String(t.date || new Date().toISOString().slice(0, 10)).slice(0, 10);
      const merchant = String(t.merchant || 'Merchant').trim();
      const amount = Math.round(Math.abs(Number(t.amount)) * 100) / 100;
      const direction: 'debit' | 'credit' = t.direction === 'credit' ? 'credit' : 'debit';
      const baseHash = buildImportHash(date, amount, currency, merchant, direction, 1);
      const occ = (occCounts.get(baseHash) ?? 0) + 1;
      occCounts.set(baseHash, occ);
      return {
        date,
        merchant,
        amount,
        currency,
        direction,
        bucketId,
        isSubscription: Boolean(t.isSubscription || bucketId === 'subscriptions'),
        source: String(t.source || 'OpenAI'),
        note: String(t.note || 'Parsed with OpenAI'),
        confidence: 0.95,
        importedHash: buildImportHash(date, amount, currency, merchant, direction, occ),
        selected: bucketId !== 'transfers',
      };
    });

  const holdings: ParsedHoldingDraft[] = (parsed.holdings ?? [])
    .filter((h: Record<string, unknown>) => Number(h.marketValue) > 0)
    .map((h: Record<string, unknown>) => ({
      symbol: String(h.symbol || 'HOLDING').trim(),
      name: String(h.name || h.symbol || 'Holding').trim(),
      assetClass: h.assetClass || 'equity',
      quantity: Number(h.quantity) || 1,
      avgCost: Number(h.avgCost) || 0,
      currentPrice: Number(h.currentPrice) || 0,
      marketValue: Number(h.marketValue) || 0,
      costBasis: Number(h.costBasis) || Number(h.marketValue) || 0,
      currency: h.currency === 'USD' ? 'USD' : 'INR',
      broker: String(h.broker || 'Brokerage PDF'),
      selected: true,
    }));

  const rawActivities: Omit<ParsedInvestmentActivityDraft, 'importedHash' | 'selected'>[] = [];
  for (const a of (parsed.investmentActivities ?? []) as Record<string, unknown>[]) {
    const ticker = String(a.ticker || '').trim().replace(/\s+/g, '').toUpperCase();
    const date = String(a.date || '').slice(0, 10);
    if (!ticker || !/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    let quantity = Math.abs(Number(a.quantity) || 0);
    let price = Math.abs(Number(a.price) || 0);
    let paid = Math.abs(Number(a.amount) || 0);
    if (quantity <= 0 && paid > 0 && price > 0) quantity = paid / price;
    else if (paid <= 0 && quantity > 0 && price > 0) paid = quantity * price;
    else if (price <= 0 && paid > 0 && quantity > 0) price = paid / quantity;
    if (quantity <= 0 || paid <= 0) continue;
    const kind: InvestmentActivityKind = String(a.kind || 'buy').toLowerCase() === 'sell' ? 'sell' : 'buy';
    const currency: Currency = a.currency === 'INR' ? 'INR' : 'USD';
    const name = String(a.name || ticker).trim() || ticker;
    const broker = String(a.broker || 'Personal Portfolio').trim() || 'Personal Portfolio';
    const fxRaw = Number(a.fxRate);
    const inrRaw = Number(a.costInr);
    const fxRate = Number.isFinite(fxRaw) && fxRaw > 0 ? Math.round(fxRaw * 10000) / 10000 : undefined;
    const costInr = Number.isFinite(inrRaw) && inrRaw > 0 ? Math.round(inrRaw * 100) / 100 : undefined;
    rawActivities.push({
      date,
      kind,
      ticker,
      name,
      transCode: kind.toUpperCase(),
      quantity: Math.round(quantity * 1_000_000) / 1_000_000,
      price: price > 0 ? Math.round(price * 10000) / 10000 : undefined,
      amount: kind === 'buy' ? -Math.round(paid * 100) / 100 : Math.round(paid * 100) / 100,
      currency,
      broker,
      assetClass: inferPortfolioAssetClass(ticker, name),
      fxRate,
      costInr,
    });
  }

  rawActivities.sort((a, b) => {
    if (a.date !== b.date) return a.date < b.date ? -1 : 1;
    if (a.ticker !== b.ticker) return a.ticker < b.ticker ? -1 : 1;
    if (a.kind !== b.kind) return a.kind < b.kind ? -1 : 1;
    if (a.quantity !== b.quantity) return a.quantity - b.quantity;
    return a.amount - b.amount;
  });
  const actOcc = new Map<string, number>();
  const investmentActivities: ParsedInvestmentActivityDraft[] = rawActivities.map((item) => {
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
    const occ = (actOcc.get(baseKey) ?? 0) + 1;
    actOcc.set(baseKey, occ);
    return {
      ...item,
      importedHash: buildInvestmentActivityHash(
        item.date,
        item.kind,
        item.ticker,
        item.quantity,
        item.amount,
        item.transCode,
        item.broker,
        occ,
      ),
      selected: true,
    };
  });

  return { transactions, holdings, investmentActivities };
}
