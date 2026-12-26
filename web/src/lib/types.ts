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

export interface Transaction {
  id: string;
  date: string; // YYYY-MM-DD
  merchant: string;
  amount: number; // positive number
  currency: Currency;
  direction: 'debit' | 'credit';
  bucketId: string; // Authoritative primary Category or Subcategory (used exclusively in charts)
  extraBucketIds?: string[]; // Optional cross-category tags (shown in filters, never double-counted in charts)
  source: string; // e.g., "GPay", "Apple Pay", "SBI PDF", "Chase PDF", "Manual"
  account?: string;
  note?: string;
  isSubscription?: boolean;
  importedHash?: string; // for duplicate detection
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

export interface NetWorthAccount {
  id: string;
  name: string;
  kind: 'asset' | 'liability';
  category: 'cash' | 'bank' | 'investment' | 'property' | 'credit_card' | 'loan' | 'other';
  balance: number;
  currency: Currency;
  institution?: string;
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
  billingCycleStartDay: number; // 1..28
  defaultWindowMode: WindowMode;
  customRollingDays: number; // e.g. 45
  theme: 'system' | 'light' | 'dark';
  openaiApiKey?: string; // stored ONLY inside encrypted E2EE vault
  openaiModel?: string; // e.g. "gpt-4o-mini"
  preferServerOcrForLargeFiles: boolean;
}

export interface VaultData {
  schemaVersion: 1;
  updatedAt: string;
  preferences: UserPreferences;
  buckets: Bucket[];
  transactions: Transaction[];
  subscriptions: SubscriptionItem[];
  holdings: InvestmentHolding[];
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
  lastError?: string;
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
