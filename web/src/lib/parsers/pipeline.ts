import type { MerchantRule, ServerOcrCapabilities } from '../types';
import { parseBankStatementText } from './bankParsers';
import { extractFileText, type ExtractProgress } from './extractors';
import { isLikelyInvestmentStatement, parseInvestmentStatementText } from './investmentParser';
import { parsePaymentScreenshotText } from './paymentOcrParsers';
import type { IngestResult } from './types';

/**
 * Unified auto-detecting local ingestion pipeline.
 * Automatically identifies whether an uploaded file is:
 *  - Payment screenshot (Apple Pay, GPay, PhonePe, Paytm, UPI)
 *  - Investment PDF (CAMS/CAS, Zerodha, Groww, Robinhood, Fidelity, Schwab, Vanguard)
 *  - Bank statement PDF (SBI, ICICI, Bank of America, Chase, Generic)
 */
export function parseExtractedText(
  filename: string,
  rawText: string,
  isImage: boolean,
  engine: string,
  customRules: MerchantRule[] = [],
): IngestResult {
  if (isImage) {
    const ocrRes = parsePaymentScreenshotText(rawText, customRules);
    return {
      filename,
      kind: ocrRes.kind,
      kindLabel: ocrRes.kindLabel,
      engine,
      rawText,
      transactions: ocrRes.transactions,
      holdings: [],
      warnings: ocrRes.warnings,
    };
  }

  // Auto-detect Investment PDFs without asking the user; if 0 holdings extract,
  // fall through cleanly to bank statement parsing so bank statements mentioning
  // brokerages (e.g. BofA transfers to Robinhood) are never dropped.
  if (isLikelyInvestmentStatement(rawText)) {
    const invRes = parseInvestmentStatementText(rawText);
    if (invRes.holdings.length > 0) {
      return {
        filename,
        kind: 'investment_statement',
        kindLabel: `${invRes.broker} Investment Statement`,
        engine,
        rawText,
        transactions: [],
        holdings: invRes.holdings,
        warnings: invRes.warnings,
      };
    }

    const fallbackBank = parseBankStatementText(rawText, customRules);
    if (fallbackBank.transactions.length > 0) {
      return {
        filename,
        kind: fallbackBank.kind,
        kindLabel: fallbackBank.kindLabel,
        engine,
        rawText,
        transactions: fallbackBank.transactions,
        holdings: [],
        warnings: [],
      };
    }

    return {
      filename,
      kind: 'investment_statement',
      kindLabel: `${invRes.broker} Investment Statement`,
      engine,
      rawText,
      transactions: [],
      holdings: [],
      warnings: invRes.warnings.map((w) => `[${filename}] ${w}`),
    };
  }

  // Otherwise parse as Bank / Credit Card statement PDF
  const bankRes = parseBankStatementText(rawText, customRules);
  const warnings: string[] = [];
  if (bankRes.transactions.length === 0) {
    warnings.push(
      `[${filename}] No tabular transactions matched automatically. Check raw text preview or click "Enhance with OpenAI" if configured.`,
    );
  }
  return {
    filename,
    kind: bankRes.kind,
    kindLabel: bankRes.kindLabel,
    engine,
    rawText,
    transactions: bankRes.transactions,
    holdings: [],
    warnings,
  };
}

export async function ingestFile(
  file: File,
  opts: {
    customRules: MerchantRule[];
    serverOcr: ServerOcrCapabilities;
    preferServerFallback: boolean;
    forceServer?: boolean;
    onProgress?: (p: ExtractProgress) => void;
  },
): Promise<IngestResult> {
  const isImage =
    file.type.startsWith('image/') ||
    /\.(png|jpe?g|webp|heic|bmp|tiff?)$/i.test(file.name);

  const { text, engine } = await extractFileText(file, {
    serverOcr: opts.serverOcr,
    preferServerFallback: opts.preferServerFallback,
    forceServer: opts.forceServer,
    onProgress: opts.onProgress,
  });

  return parseExtractedText(file.name, text, isImage, engine, opts.customRules);
}
