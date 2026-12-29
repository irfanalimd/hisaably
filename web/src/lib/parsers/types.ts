import type { AccountType, AssetClass, Currency, InvestmentActivityKind, ReimbursementInfo } from '../types';

export type DetectedDocumentKind =
  | 'sbi_statement'
  | 'icici_statement'
  | 'bofa_statement'
  | 'chase_statement'
  | 'robinhood_card_statement'
  | 'robinhood_card_csv'
  | 'robinhood_brokerage_csv'
  | 'brokerage_activity_csv'
  | 'generic_csv_statement'
  | 'generic_bank_statement'
  | 'apple_pay_screenshot'
  | 'gpay_screenshot'
  | 'phonepe_screenshot'
  | 'paytm_screenshot'
  | 'upi_screenshot'
  | 'investment_statement'
  | 'portfolio_lot_sheet'
  | 'unknown';

export interface DetectedAccountHint {
  institution: string;
  suggestedName: string;
  type: AccountType;
  last4?: string;
  currency: Currency;
  color?: string;
  endingBalance?: number;
  balanceAsOf?: string;
  creditLimit?: number;
  statementCloseDay?: number;
  fingerprint: string;
}

export interface ParsedTransactionDraft {
  date: string; // YYYY-MM-DD
  merchant: string;
  amount: number;
  currency: Currency;
  direction: 'debit' | 'credit';
  bucketId: string;
  isSubscription: boolean;
  source: string;
  accountId?: string;
  account?: string;
  note?: string;
  status?: 'posted' | 'pending';
  confidence: number; // 0..1
  categoryConfidence?: 'high' | 'medium' | 'low';
  needsCategoryReview?: boolean;
  suggestedBucketId?: string;
  suggestedAlternatives?: string[];
  suggestionReason?: string;
  upiRef?: string;
  vpa?: string;
  accountLast4?: string;
  reimbursement?: ReimbursementInfo;
  importedHash: string;
  selected: boolean;
  alreadyImported?: boolean;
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

export interface ParsedInvestmentActivityDraft {
  date: string; // YYYY-MM-DD
  kind: InvestmentActivityKind;
  ticker: string;
  name: string;
  transCode: string;
  quantity: number;
  price?: number;
  amount: number; // signed cash flow
  currency: Currency;
  broker: string;
  accountId?: string;
  assetClass?: AssetClass;
  cashback?: boolean;
  fxRate?: number;
  costInr?: number;
  needsReviewNote?: string;
  importedHash: string;
  selected: boolean;
  alreadyImported?: boolean;
}

export interface IngestResult {
  filename: string;
  kind: DetectedDocumentKind;
  kindLabel: string;
  engine: string;
  rawText: string;
  accountHint?: DetectedAccountHint;
  accountHints?: DetectedAccountHint[];
  transactions: ParsedTransactionDraft[];
  holdings: ParsedHoldingDraft[];
  investmentActivities?: ParsedInvestmentActivityDraft[];
  warnings: string[];
}
