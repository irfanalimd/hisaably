import type { MerchantRule, ServerOcrCapabilities } from '../types';
import { parseBankStatementText, type ParseOptions } from './bankParsers';
import { isLikelyCsvText, parseCsvStatementText } from './csvParser';
import { extractFileText, type ExtractProgress } from './extractors';
import { isLikelyInvestmentStatement, parseInvestmentStatementText } from './investmentParser';
import { parsePaymentScreenshotText } from './paymentOcrParsers';
import {
  hasPortfolioTableHeader,
  isLikelyPortfolioLotTable,
  parsePortfolioLotText,
} from './portfolioSheetParser';
import type { IngestResult } from './types';

export function parseExtractedText(
  filename: string,
  rawText: string,
  isImage: boolean,
  engine: string,
  customRules: MerchantRule[] = [],
  parseOpts: ParseOptions = {},
): IngestResult {
  if (isImage) {
    const isTabularStatement =
      (/\btransaction\s+date\b/i.test(rawText) &&
        /\b(transaction\s+remarks|withdrawal\s+amount|deposit\s+amount|balance\s*\(inr\))\b/i.test(rawText)) ||
      (/\bserno\.?\b/i.test(rawText) && /\btransaction\s+details\b/i.test(rawText));

    if (isTabularStatement) {
      const bankRes = parseBankStatementText(rawText, customRules, parseOpts);
      if (bankRes.transactions.length > 0) {
        return {
          filename,
          kind: bankRes.kind,
          kindLabel: bankRes.kindLabel,
          engine,
          rawText,
          accountHint: bankRes.accountHint,
          accountHints: bankRes.accountHints,
          transactions: bankRes.transactions,
          holdings: [],
          warnings: [],
        };
      }
    }

    const looksPortfolio = isLikelyPortfolioLotTable(rawText);
    const hasPortfolioHdr = hasPortfolioTableHeader(rawText);
    if (looksPortfolio || hasPortfolioHdr) {
      const sheetRes = parsePortfolioLotText(filename, rawText);
      if (sheetRes.activities.length > 0 || hasPortfolioHdr) {
        return {
          filename,
          kind: sheetRes.kind,
          kindLabel: sheetRes.kindLabel,
          engine,
          rawText,
          accountHint: sheetRes.accountHint,
          transactions: [],
          holdings: [],
          investmentActivities: sheetRes.activities,
          warnings: sheetRes.warnings,
        };
      }
    }

    const ocrRes = parsePaymentScreenshotText(rawText, customRules);
    if (ocrRes.transactions.length === 0) {
      const bankRes = parseBankStatementText(rawText, customRules, parseOpts);
      if (bankRes.transactions.length > 0) {
        return {
          filename,
          kind: bankRes.kind,
          kindLabel: bankRes.kindLabel,
          engine,
          rawText,
          accountHint: bankRes.accountHint,
          accountHints: bankRes.accountHints,
          transactions: bankRes.transactions,
          holdings: [],
          warnings: [],
        };
      }
    }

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

  if (!isImage && isLikelyCsvText(filename, rawText)) {
    const csvRes = parseCsvStatementText(filename, rawText, customRules, parseOpts);
    return {
      filename,
      kind: csvRes.kind,
      kindLabel: csvRes.kindLabel,
      engine,
      rawText,
      accountHint: csvRes.accountHint,
      transactions: csvRes.transactions,
      holdings: [],
      investmentActivities: csvRes.investmentActivities,
      warnings: csvRes.warnings,
    };
  }

  if (isLikelyPortfolioLotTable(rawText)) {
    const sheetRes = parsePortfolioLotText(filename, rawText);
    if (sheetRes.activities.length > 0) {
      return {
        filename,
        kind: sheetRes.kind,
        kindLabel: sheetRes.kindLabel,
        engine,
        rawText,
        accountHint: sheetRes.accountHint,
        transactions: [],
        holdings: [],
        investmentActivities: sheetRes.activities,
        warnings: sheetRes.warnings,
      };
    }
  }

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

    const fallbackBank = parseBankStatementText(rawText, customRules, parseOpts);
    if (fallbackBank.transactions.length > 0) {
      return {
        filename,
        kind: fallbackBank.kind,
        kindLabel: fallbackBank.kindLabel,
        engine,
        rawText,
        accountHint: fallbackBank.accountHint,
        accountHints: fallbackBank.accountHints,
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

  const bankRes = parseBankStatementText(rawText, customRules, parseOpts);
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
    accountHint: bankRes.accountHint,
    accountHints: bankRes.accountHints,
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
    parseOpts?: ParseOptions;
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

  return parseExtractedText(file.name, text, isImage, engine, opts.customRules, opts.parseOpts);
}
