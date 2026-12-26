import type { AssetClass, Currency } from '../types';

export type DetectedDocumentKind =
  | 'sbi_statement'
  | 'icici_statement'
  | 'bofa_statement'
  | 'chase_statement'
  | 'generic_bank_statement'
  | 'apple_pay_screenshot'
  | 'gpay_screenshot'
  | 'phonepe_screenshot'
  | 'paytm_screenshot'
  | 'upi_screenshot'
  | 'investment_statement'
  | 'unknown';

export interface ParsedTransactionDraft {
  date: string; // YYYY-MM-DD
  merchant: string;
  amount: number;
  currency: Currency;
  direction: 'debit' | 'credit';
  bucketId: string;
  isSubscription: boolean;
  source: string;
  account?: string;
  note?: string;
  confidence: number; // 0..1
  importedHash: string;
  selected: boolean;
}

export interface ParsedHoldingDraft {
  symbol: string;
  name: string;
  assetClass: AssetClass;
  quantity: number;
  avgCost: number;
  currentPrice: number;
  marketValue: number;
  costBasis: number;
  currency: Currency;
  broker: string;
  selected: boolean;
}

export interface IngestResult {
  filename: string;
  kind: DetectedDocumentKind;
  kindLabel: string;
  engine: string;
  rawText: string;
  transactions: ParsedTransactionDraft[];
  holdings: ParsedHoldingDraft[];
  warnings: string[];
}
