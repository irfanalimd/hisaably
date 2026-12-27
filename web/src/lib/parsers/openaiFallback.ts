import type { Bucket, Currency } from '../types';
import { buildImportHash } from './categorizer';
import type { ParsedHoldingDraft, ParsedTransactionDraft } from './types';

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
 * Supports both raw extracted PDF text and Vision directly on payment screenshots.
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
}> {
  const bucketList = opts.buckets.map((b) => `${b.id} (${b.name})`).join(', ');
  const systemPrompt = `You are a precision personal finance parser for Hisaably.
Extract either bank/payment transactions OR investment portfolio holdings from the user's input.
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
  ]
}
Use today's date (${new Date().toISOString().slice(0, 10)}) only if no date is visible. Prefer INR for ₹/UPI/Indian entities and USD for $/US entities.`;

  const userContent: unknown[] = [
    {
      type: 'text',
      text: opts.rawText
        ? `Filename: ${opts.filename}\n\nExtracted document text:\n${opts.rawText.slice(0, 28000)}`
        : `Filename: ${opts.filename}\nExtract all payment/transaction details from this screenshot.`,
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

  return { transactions, holdings };
}
