export type Currency = 'INR' | 'USD';

export type WindowMode = '7d' | '14d' | '30d' | '90d' | 'custom_days' | 'cycle' | 'ytd' | 'fy';

export type AssetClass =
  | 'equity'
  | 'mutual_fund'
  | 'etf'
  | 'bond'
  | 'crypto'
  | 'cash'
  | 'other';

export type AccountType =
  | 'checking'
  | 'savings'
  | 'credit_card'
  | 'loan'
  | 'brokerage'
  | 'wallet';

export interface Account {
  id: string;
  name: string;
  institution: string;
  type: AccountType;
  last4?: string;
  currency: Currency;
  color: string;
  currentBalance?: number;
  balanceAsOf?: string; // YYYY-MM-DD
  creditLimit?: number;
  apr?: number;
  statementCloseDay?: number; // 1..28
  monthlyPayment?: number;
  originalPrincipal?: number;
  aliases?: string[];
  includeInNetWorth?: boolean;
  archived?: boolean;
  createdAt: string;
  updatedAt: string;
}
export interface Bucket {
  id: string;
  name: string;
  color: string;
  icon: string;
  kind: 'expense' | 'subscription' | 'transfer' | 'income' | 'investment';
  parentId?: string; // undefined => top-level Category; set => Subcategory
  monthlyBudget?: number;
  budgetCurrency?: Currency;
}

export type ReimbursementStatus = 'pending' | 'settled' | 'written_off';

export interface ReimbursementInfo {
  owedAmount: number; // positive, <= tx.amount, in tx.currency
  counterparty: string; // e.g. "Alex", "Office", "Parents"
  status: ReimbursementStatus;
  settledAmount?: number; // tracks partial/full payback (0..owedAmount)
  settledAt?: string; // YYYY-MM-DD when fully settled
  settledByTxIds?: string[]; // linked incoming credit tx IDs
}

export interface Transaction {
  id: string;
  date: string; // YYYY-MM-DD
  merchant: string;
  amount: number; // positive number
  currency: Currency;
  direction: 'debit' | 'credit';
  bucketId: string; // Authoritative primary Category or Subcategory (used exclusively in charts)
  extraBucketIds?: string[]; // Optional cross-category tags (shown in filters, never double-counted in charts)
  source: string; // e.g., "BofA Checking PDF", "BofA Card PDF", "GPay", "Manual"
  accountId?: string; // First-class FK to Account.id
  account?: string;
  note?: string;
  status?: 'posted' | 'pending';
  isSubscription?: boolean;
  upiRef?: string; // 12-digit UPI UTR / RRN for cross-channel reconciliation
  vpa?: string; // normalized payee UPI handle (e.g. "store@okbizax")
  reimbursement?: ReimbursementInfo;
  settlesReimbursementTxId?: string; // set on incoming payback credit tx -> forces neutral 'transfer' role
  importedHash?: string; // occurrence-aware deterministic hash for duplicate prevention
  createdAt: string;
}

export interface SubscriptionItem {
  id: string;
  name: string;
  amount: number;
  currency: Currency;
  cadence: 'monthly' | 'yearly' | 'quarterly' | 'weekly';
  nextBillDate: string; // YYYY-MM-DD
  bucketId: string;
  active: boolean;
  source?: string;
  note?: string;
}

export type InvestmentActivityKind =
  | 'buy'
  | 'sell'
  | 'deposit'
  | 'dividend'
  | 'divtax'
  | 'fee'
  | 'interest'
  | 'shares_in'
  | 'split'
  | 'other';

export interface InvestmentActivity {
  id: string;
  date: string; // YYYY-MM-DD
  kind: InvestmentActivityKind;
  ticker: string; // '' for cash/account-level events (ACH, GOLD, interest)
  name: string; // Security name or clean first-line description
  transCode: string; // Raw broker trans code (Buy, Sell, ACH, CDIV, GOLD, XENT_CC, etc.)
  quantity: number; // >= 0
  price?: number; // per-share price when applicable
  amount: number; // signed cash flow: negative for buys/fees/divtax/withdrawals, positive for sells/deposits/dividends
  currency: Currency;
  broker: string; // e.g., "Robinhood"
  accountId?: string;
  assetClass?: AssetClass;
  cashback?: boolean; // e.g. Robinhood Gold Card XENT_CC cashback deposits
  fxRate?: number; // optional historical USD->INR FX rate paid on trade date (e.g. 92.5)
  costInr?: number; // optional actual INR paid on trade date
  importedHash: string; // occurrence-aware deterministic hash for idempotent deduplication
  createdAt: string;
}

export interface InvestmentHolding {
  id: string;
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
  updatedAt: string;
}

export type NetWorthCategory =
  | 'cash'
  | 'bank'
  | 'investment'
  | 'gold'
  | 'silver'
  | 'precious_metal'
  | 'property'
  | 'credit_card'
  | 'loan'
  | 'other';

export interface NetWorthAccount {
  id: string;
  name: string;
  kind: 'asset' | 'liability';
  category: NetWorthCategory;
  balance: number;
  currency: Currency;
  institution?: string;
  weightGrams?: number;
  purity?: string;
  updatedAt: string;
}

export type PreciousMetalKind = 'gold' | 'silver' | 'platinum' | 'palladium';
export type PreciousMetalUnit = 'g' | 'oz';

export interface PreciousMetalLot {
  id: string;
  date: string; // YYYY-MM-DD
  metal: PreciousMetalKind;
  name: string;
  weightGrams: number; // canonical weight in grams (> 0)
  unit?: PreciousMetalUnit; // display/input preference ('g' | 'oz')
  purity: string; // e.g., '24K', '22K', '18K', '14K', '999', '925', '950'
  purityFactor: number; // 0..1 pure metal fraction
  costPaid: number; // total amount paid in `currency` (> 0)
  currency: Currency;
  storage?: string;
  notes?: string;
  createdAt: string;
  updatedAt: string;
}

export interface NetWorthSnapshot {
  date: string; // YYYY-MM-DD
  totalAssetsINR: number;
  totalLiabilitiesINR: number;
  netWorthINR: number;
}

export interface MerchantRule {
  pattern: string; // lowercase substring
  bucketId: string;
  isSubscription?: boolean;
}

export interface UserPreferences {
  displayCurrency: Currency;
  usdToInrRate: number; // e.g. 85.5
  autoSyncUsdToInr?: boolean; // when true/undefined, auto-syncs usdToInrRate from live INR=X
  billingCycleStartDay: number; // 1..28
  defaultWindowMode: WindowMode;
  customRollingDays: number; // e.g. 45
  theme: 'system' | 'light' | 'dark';
  openaiApiKey?: string; // stored ONLY inside encrypted E2EE vault
  openaiModel?: string; // e.g. "gpt-4o-mini"
  preferServerOcrForLargeFiles: boolean;
  ownUpiHandles?: string[]; // optional user-owned UPI handles / suffixes (e.g. "4321@oksbi")
}

export interface VaultData {
  schemaVersion: 1 | 2;
  updatedAt: string;
  preferences: UserPreferences;
  accounts: Account[];
  buckets: Bucket[];
  transactions: Transaction[];
  subscriptions: SubscriptionItem[];
  holdings: InvestmentHolding[];
  investmentActivities: InvestmentActivity[];
  preciousMetalLots?: PreciousMetalLot[];
  netWorthAccounts: NetWorthAccount[];
  netWorthHistory: NetWorthSnapshot[];
  merchantRules: MerchantRule[];
  // Extensible namespace for future modular plugins without touching core schema
  extensions: Record<string, unknown>;
}

export interface ServerUser {
  id: string;
  email: string;
  displayName: string;
  role: 'admin' | 'user';
  kdfSalt: string;
  kdfIterations: number;
  wrappedDek: string;
  wrappedDekIv: string;
  recoverySalt: string;
  createdAt: string;
}

export interface GitSyncStatus {
  configured: boolean;
  needsSetup: boolean;
  repo?: string;
  repoUrl?: string;
  branch?: string;
  isPrivate?: boolean;
  autoCreated?: boolean;
  lastSyncAt?: string;
  lastNightlyBackupAt?: string;
  nightlySchedule?: string;
  lastError?: string;
}

export interface VaultBackupSummary {
  id: string; // "latest" or "YYYY-MM-DD"
  path: string;
  kind: 'live' | 'nightly';
}

export interface EncryptedBackupSnapshot {
  schema: string;
  userId: string;
  version: number;
  updatedAt: string;
  checksum: string;
  iv: string;
  ciphertext: string;
  keyEnvelope?: {
    kdfSalt?: string;
    kdfIterations?: number;
    wrappedDek?: string;
    wrappedDekIv?: string;
    recoverySalt?: string;
    recoveryWrappedDek?: string;
    recoveryWrappedDekIv?: string;
  };
}

export interface ServerOcrCapabilities {
  enabled: boolean;
  pdf: boolean;
  image: boolean;
}

export interface AuthStatusResponse {
  initialized: boolean;
  user: ServerUser | null;
  serverOcr: ServerOcrCapabilities;
  gitSync: GitSyncStatus;
}

export interface VaultRecordResponse {
  version: number;
  ciphertext: string;
  iv: string;
  checksum: string;
  updatedAt: string;
  lastSyncedSha?: string;
  lastSyncedAt?: string;
}

export interface InviteRecord {
  code: string;
  note: string;
  maxUses: number;
  uses: number;
  expiresAt?: string;
  revoked: boolean;
  createdAt: string;
}

export interface AdminUserSummary {
  id: string;
  email: string;
  displayName: string;
  role: string;
  vaultVersion: number;
  lastSyncedAt?: string;
  createdAt: string;
}

export interface SessionInfo {
  id: string;
  userAgent: string;
  createdAt: string;
  expiresAt: string;
  isCurrent: boolean;
}

export interface MarketPriceSeries {
  symbol: string;
  name: string;
  type: string;
  currency?: string;
  price: number;
  previousClose: number;
  asOf: string; // YYYY-MM-DD
  series: [string, number][]; // [YYYY-MM-DD, close]
  splits: [string, number][]; // [YYYY-MM-DD, ratio]
}

export interface MarketPricesResponse {
  fetchedAt: string;
  quotes: Record<string, MarketPriceSeries>;
}

export interface CaptureCategorySummary {
  id: string;
  name: string;
  parentName?: string;
  kind: Bucket['kind'];
}

export interface CaptureConfigStatus {
  configured: boolean;
  defaultCurrency: Currency;
  categories: CaptureCategorySummary[];
  updatedAt?: string;
}

export interface CaptureTokenInfo {
  id: string;
  label: string;
  prefix: string;
  revoked: boolean;
  lastUsedAt?: string;
  createdAt: string;
}

export interface SealedInboxItem {
  id: string;
  wrappedKey: string;
  iv: string;
  ciphertext: string;
  source: string;
  createdAt: string;
}

export interface CaptureInboxVaultExtension {
  publicKeySpki: string;
  privateKeyPkcs8: string;
  createdAt: string;
}
