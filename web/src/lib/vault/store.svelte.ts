import { api, ApiError } from '../api';
import {
  createRegistrationCryptoBundle,
  decryptVault,
  DEFAULT_KDF_ITERATIONS,
  deriveSecretPair,
  encryptVault,
  generateRecoveryKey,
  normalizeRecoveryKey,
  toBase64,
  unwrapDek,
  wrapDek,
} from '../crypto/e2ee';
import {
  generateInboxKeypair,
  unsealInboxPayload,
} from '../crypto/inboxCrypto';
import {
  buildCaptureCategoryCatalog,
  buildCaptureReimbursement,
  normalizeUpiRef,
  resolveCapturedCategory,
  type DecryptedCapturePayload,
} from '../capture/captureInbox';
import type {
  Account,
  AccountType,
  AuthStatusResponse,
  Bucket,
  CaptureInboxVaultExtension,
  GitSyncStatus,
  InvestmentActivity,
  InvestmentHolding,
  MarketPriceSeries,
  MerchantRule,
  NetWorthAccount,
  PreciousMetalLot,
  ReimbursementInfo,
  ServerOcrCapabilities,
  ServerUser,
  SubscriptionItem,
  Transaction,
  UserPreferences,
  VaultData,
  WindowMode,
} from '../types';
import { buildImportHash, classifyMerchant, isGenericBankPrefix } from '../parsers/categorizer';
import { inferPortfolioAssetClass } from '../parsers/portfolioSheetParser';
import type { DetectedAccountHint } from '../parsers/types';
import { convertCurrency, summarizeNetWorth, toISODate } from './analytics';
import {
  createSimplifiedBuckets,
  resolveBucketIdForVault,
  simplifyVaultCategories,
} from './categories';
import { createEmptyVault } from './defaults';
import {
  buildCanonicalActivityBaseHash,
  canonicalHoldingKey,
  classifyIncomingInvestmentActivities,
  classifyIncomingTransactions,
  normalizeInvestmentActivityHash,
  promotePendingTransactionWithPosted,
  reconcileUpiTransaction,
  type TransactionLike,
} from './dedup';
import {
  applyLiveMarketPricesToHoldings,
  collectMarketRequestSymbols,
  computeMarketStartDate,
  getLiveUsdInrRate,
  lookupHistoricalUsdInrRate,
  mapQuotesToCanonical,
  readLocalMarketCache,
  resolveQuoteCurrency,
  USD_INR_FX_SYMBOL,
  writeLocalMarketCache,
} from './marketPrices';
import {
  applyMerchantRulesToTransactions,
  applyTransactionPatch,
  buildSplitTransactions,
  extractSplitBaseHash,
  normalizeMerchantPattern,
  type SplitLegInput,
  type TransactionPatch,
} from './ledger';
import { findMatchingAccountInList, normalizeVaultData } from './normalize';
import {
  applyReimbursementReopen,
  applyReimbursementSettlement,
  applyReimbursementWriteOff,
  cleanupReimbursementLinksOnRemoval,
  unlinkCreditFromDebit,
} from './reimbursements';

const IDB_NAME = 'hisaably_vault_cache';
const IDB_STORE = 'encrypted_vaults';
const IDB_KEY_STORE = 'session_keys';

async function openCacheDB(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return null;
  return new Promise((resolve) => {
    const req = indexedDB.open(IDB_NAME, 2);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(IDB_STORE)) {
        req.result.createObjectStore(IDB_STORE, { keyPath: 'userId' });
      }
      if (!req.result.objectStoreNames.contains(IDB_KEY_STORE)) {
        req.result.createObjectStore(IDB_KEY_STORE, { keyPath: 'userId' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
  });
}

async function saveDeviceDek(userId: string, dek: CryptoKey) {
  const db = await openCacheDB();
  if (!db) return;
  let keyToStore = dek;
  // Re-import as non-extractable before persisting in IndexedDB so raw key bytes cannot be exported
  if (dek.extractable) {
    try {
      const raw = await crypto.subtle.exportKey('raw', dek);
      keyToStore = await crypto.subtle.importKey(
        'raw',
        raw,
        { name: 'AES-GCM', length: 256 },
        false,
        ['encrypt', 'decrypt'],
      );
    } catch {
      // keep existing key
    }
  }
  return new Promise<void>((resolve) => {
    const tx = db.transaction(IDB_KEY_STORE, 'readwrite');
    tx.objectStore(IDB_KEY_STORE).put({ userId, key: keyToStore });
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
  });
}

async function readDeviceDek(userId: string): Promise<CryptoKey | null> {
  const db = await openCacheDB();
  if (!db) return null;
  return new Promise((resolve) => {
    const tx = db.transaction(IDB_KEY_STORE, 'readonly');
    const req = tx.objectStore(IDB_KEY_STORE).get(userId);
    req.onsuccess = () => resolve((req.result?.key as CryptoKey | undefined) ?? null);
    req.onerror = () => resolve(null);
  });
}

async function clearDeviceDek(userId?: string) {
  const db = await openCacheDB();
  if (!db) return;
  return new Promise<void>((resolve) => {
    const tx = db.transaction(IDB_KEY_STORE, 'readwrite');
    if (userId) {
      tx.objectStore(IDB_KEY_STORE).delete(userId);
    } else {
      tx.objectStore(IDB_KEY_STORE).clear();
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
  });
}

async function saveEncryptedCache(
  userId: string,
  payload: { version: number; ciphertext: string; iv: string; updatedAt: string },
) {
  const db = await openCacheDB();
  if (!db) return;
  return new Promise<void>((resolve) => {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    tx.objectStore(IDB_STORE).put({ userId, ...payload });
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
  });
}

async function readEncryptedCache(
  userId: string,
): Promise<{ version: number; ciphertext: string; iv: string; updatedAt: string } | null> {
  const db = await openCacheDB();
  if (!db) return null;
  return new Promise((resolve) => {
    const tx = db.transaction(IDB_STORE, 'readonly');
    const req = tx.objectStore(IDB_STORE).get(userId);
    req.onsuccess = () => resolve(req.result ?? null);
    req.onerror = () => resolve(null);
  });
}

export type SyncState = 'idle' | 'syncing' | 'synced' | 'offline' | 'error';
export type SettingsSection = 'general' | 'capture' | 'backups' | 'security' | 'admin';

export type HoldingsDeriver = (
  activities: InvestmentActivity[],
  existingHoldings?: InvestmentHolding[],
  marketPrices?: Record<string, MarketPriceSeries>,
) => Omit<InvestmentHolding, 'id' | 'updatedAt'>[];

class VaultStore {
  // Auth & server state
  booting = $state(true);
  initialized = $state(true);
  user = $state<ServerUser | null>(null);
  serverOcr = $state<ServerOcrCapabilities>({ enabled: false, pdf: false, image: false });
  gitSync = $state<GitSyncStatus>({ configured: false, needsSetup: true });

  // Vault state (decrypted strictly in memory when unlocked)
  unlocked = $state(false);
  vault = $state<VaultData>(createEmptyVault());
  vaultVersion = $state(1);
  syncState = $state<SyncState>('idle');
  lastSyncError = $state('');
  lastSyncedAt = $state<string | null>(null);

  // Active UI controls
  activeModule = $state<string>('overview');
  settingsSection = $state<SettingsSection>('general');
  investmentsSection = $state<'market' | 'metals'>('market');
  privacyMode = $state<boolean>(false);
  private readonly PRIVACY_STORAGE_KEY = 'hisaably_privacy_mode';
  windowMode = $state<WindowMode>('30d');
  selectedAccountId = $state<string>('all'); // 'all' | 'group:credit_card' | 'group:bank' | 'inst:...' | Account.id
  expenseFilterBucket = $state<string>('all');
  expenseSearchQuery = $state<string>('');
  expenseMonthFilter = $state<string>('all'); // 'all' | 'YYYY-MM'
  quickAddOpen = $state(false);

  // Public live market prices state (zero portfolio data ever leaves the browser)
  marketPrices = $state<Record<string, MarketPriceSeries>>({});
  marketRefreshState = $state<'idle' | 'loading' | 'ok' | 'error'>('idle');
  lastMarketRefreshDate = $state<string>('');
  lastMarketRefreshAt = $state<string>('');
  lastMarketError = $state<string>('');
  private cachedMarketStartDate = '';
  private marketRefreshInFlight: Promise<void> | null = null;

  // Quick Capture sealed inbox sync state
  inboxSyncing = $state(false);
  private lastInboxCheckAt = 0;

  constructor() {
    if (typeof window !== 'undefined') {
      try {
        this.privacyMode = window.localStorage.getItem(this.PRIVACY_STORAGE_KEY) === '1';
      } catch {
        this.privacyMode = false;
      }
      this.applyPrivacyMode(this.privacyMode);
    }
  }

  navigateToExpenses(
    opts: { bucketId?: string; query?: string; accountId?: string; month?: string } = {},
  ) {
    if (opts.bucketId !== undefined) this.expenseFilterBucket = opts.bucketId;
    if (opts.query !== undefined) this.expenseSearchQuery = opts.query;
    if (opts.accountId !== undefined) this.selectedAccountId = opts.accountId;
    this.expenseMonthFilter = opts.month ?? 'all';
    this.activeModule = 'expenses';
  }

  navigateToSettings(section: SettingsSection = 'general') {
    this.settingsSection = section;
    this.activeModule = 'settings';
  }

  // One-time recovery key banner shown immediately after registration/rotation
  pendingRecoveryKey = $state<string | null>(null);

  // Lightweight non-blocking toast message (e.g. Quick Entry save confirmation)
  toastMessage = $state<string | null>(null);
  private toastTimer: ReturnType<typeof setTimeout> | null = null;

  showToast(message: string, durationMs = 2200) {
    this.toastMessage = message;
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => {
      this.toastMessage = null;
      this.toastTimer = null;
    }, durationMs);
  }

  dismissToast() {
    if (this.toastTimer) {
      clearTimeout(this.toastTimer);
      this.toastTimer = null;
    }
    this.toastMessage = null;
  }

  // In-memory only DEK (never persisted to localStorage/cookies)
  private dek: CryptoKey | null = null;
  private syncTimer: ReturnType<typeof setTimeout> | null = null;
  private holdingsDeriver: HoldingsDeriver | null = null;
  private holdingsDeriverLoading: Promise<HoldingsDeriver> | null = null;
  private pendingDeriveBrokers = new Set<string>();

  registerHoldingsDeriver(fn: HoldingsDeriver) {
    this.holdingsDeriver = fn;
  }

  async init() {
    this.booting = true;
    try {
      const status: AuthStatusResponse = await api.authStatus();
      this.initialized = status.initialized;
      this.user = status.user;
      this.serverOcr = status.serverOcr;
      this.gitSync = status.gitSync;

      // Stay unlocked seamlessly across page refreshes using the local non-extractable CryptoKey
      if (status.user) {
        const cachedDek = await readDeviceDek(status.user.id);
        if (cachedDek) {
          this.dek = cachedDek;
          try {
            await this.loadAndDecryptVault();
          } catch {
            this.dek = null;
            this.unlocked = false;
            await clearDeviceDek(status.user.id);
          }
        }
      }
    } catch {
      // Server unreachable
    } finally {
      this.booting = false;
    }
  }

  async refreshStatus() {
    const status = await api.authStatus();
    this.initialized = status.initialized;
    this.user = status.user;
    this.serverOcr = status.serverOcr;
    this.gitSync = status.gitSync;
  }

  async register(input: {
    email: string;
    displayName: string;
    password: string;
    inviteCode: string;
  }) {
    const emptyVault = createEmptyVault();
    emptyVault.buckets = createSimplifiedBuckets();
    const bundle = await createRegistrationCryptoBundle(input.password, emptyVault);

    const { user } = await api.register({
      email: input.email,
      displayName: input.displayName,
      inviteCode: input.inviteCode,
      authVerifier: bundle.authVerifier,
      recoveryAuthVerifier: bundle.recoveryAuthVerifier,
      kdfSalt: bundle.kdfSalt,
      kdfIterations: bundle.kdfIterations,
      wrappedDek: bundle.wrappedDek,
      wrappedDekIv: bundle.wrappedDekIv,
      recoverySalt: bundle.recoverySalt,
      recoveryWrappedDek: bundle.recoveryWrappedDek,
      recoveryWrappedDekIv: bundle.recoveryWrappedDekIv,
      initialCiphertext: bundle.initialCiphertext,
      initialIv: bundle.initialIv,
      initialChecksum: bundle.initialChecksum,
    });

    this.dek = bundle.dek;
    this.user = user;
    this.initialized = true;
    this.vault = emptyVault;
    this.vaultVersion = 1;
    this.windowMode = emptyVault.preferences.defaultWindowMode;
    this.unlocked = true;
    this.syncState = 'synced';
    this.pendingRecoveryKey = bundle.recoveryKey;
    this.applyTheme(emptyVault.preferences.theme);

    await saveDeviceDek(user.id, bundle.dek);
    await saveEncryptedCache(user.id, {
      version: 1,
      ciphertext: bundle.initialCiphertext,
      iv: bundle.initialIv,
      updatedAt: emptyVault.updatedAt,
    });
    await this.refreshStatus();
  }

  async login(email: string, password: string) {
    const saltBundle = await api.authSalt(email);
    const { authVerifier, kek } = await deriveSecretPair(
      password,
      saltBundle.kdfSalt,
      saltBundle.kdfIterations,
    );
    const { user } = await api.login(email, authVerifier);
    const dek = await unwrapDek(user.wrappedDek, user.wrappedDekIv, kek);
    this.dek = dek;
    this.user = user;
    await saveDeviceDek(user.id, dek);
    await this.loadAndDecryptVault();
    await this.refreshStatus();
  }

  async unlockExistingSession(password: string) {
    if (!this.user) throw new Error('No active session');
    const { kek } = await deriveSecretPair(password, this.user.kdfSalt, this.user.kdfIterations);
    const dek = await unwrapDek(this.user.wrappedDek, this.user.wrappedDekIv, kek);
    this.dek = dek;
    await saveDeviceDek(this.user.id, dek);
    await this.loadAndDecryptVault();
  }

  async recoverWithKey(email: string, recoveryKey: string, newPassword: string) {
    const saltBundle = await api.authSalt(email);
    const recPair = await deriveSecretPair(
      normalizeRecoveryKey(recoveryKey),
      saltBundle.recoverySalt,
      saltBundle.kdfIterations,
    );
    const verified = await api.recoverVerify(email, recPair.authVerifier);
    const dek = await unwrapDek(
      verified.recoveryWrappedDek,
      verified.recoveryWrappedDekIv,
      recPair.kek,
      true,
    );

    const newSaltBytes = new Uint8Array(16);
    crypto.getRandomValues(newSaltBytes);
    const newKdfSalt = toBase64(newSaltBytes);

    const newRecSaltBytes = new Uint8Array(16);
    crypto.getRandomValues(newRecSaltBytes);
    const newRecoverySalt = toBase64(newRecSaltBytes);
    const nextRecoveryKey = generateRecoveryKey();

    const newPassPair = await deriveSecretPair(newPassword, newKdfSalt, DEFAULT_KDF_ITERATIONS);
    const newRecPair = await deriveSecretPair(
      normalizeRecoveryKey(nextRecoveryKey),
      newRecoverySalt,
      DEFAULT_KDF_ITERATIONS,
    );

    const wrappedPass = await wrapDek(dek, newPassPair.kek);
    const wrappedRec = await wrapDek(dek, newRecPair.kek);

    const { user } = await api.recoverComplete({
      recoveryToken: verified.recoveryToken,
      newAuthVerifier: newPassPair.authVerifier,
      newKdfSalt,
      newKdfIterations: DEFAULT_KDF_ITERATIONS,
      newWrappedDek: wrappedPass.wrappedDek,
      newWrappedDekIv: wrappedPass.wrappedDekIv,
      newRecoveryAuthVerifier: newRecPair.authVerifier,
      newRecoverySalt,
      newRecoveryWrappedDek: wrappedRec.wrappedDek,
      newRecoveryWrappedDekIv: wrappedRec.wrappedDekIv,
    });

    this.dek = dek;
    this.user = user;
    this.pendingRecoveryKey = nextRecoveryKey;
    await saveDeviceDek(user.id, dek);
    await this.loadAndDecryptVault();
    await this.refreshStatus();
  }

  async loadAndDecryptVault() {
    if (!this.dek || !this.user) throw new Error('Vault key not available');
    try {
      const rec = await api.getVault();
      if (rec.ciphertext && rec.iv) {
        const decrypted = await decryptVault(this.dek, rec.ciphertext, rec.iv);
        const normalized = this.normalizeVault(decrypted);
        const healedOrDeduped =
          normalized.accounts.length !== (decrypted.accounts?.length ?? 0) ||
          normalized.accounts.some((acc, idx) => {
            const orig = decrypted.accounts?.[idx];
            return !orig || orig.type !== acc.type || orig.name !== acc.name;
          }) ||
          normalized.transactions.length !== (decrypted.transactions?.length ?? 0) ||
          normalized.investmentActivities.length !== (decrypted.investmentActivities?.length ?? 0) ||
          normalized.holdings.length !== (decrypted.holdings?.length ?? 0) ||
          normalized.merchantRules.length !== (decrypted.merchantRules?.length ?? 0) ||
          normalized.transactions.some((tx, idx) => {
            const orig = decrypted.transactions?.[idx];
            return (
              !orig ||
              orig.direction !== tx.direction ||
              orig.bucketId !== tx.bucketId ||
              orig.accountId !== tx.accountId ||
              orig.note !== tx.note ||
              orig.date !== tx.date
            );
          });
        this.vault = normalized;
        this.vaultVersion = rec.version;
        this.lastSyncedAt = rec.lastSyncedAt ?? rec.updatedAt;
        await saveEncryptedCache(this.user.id, {
          version: rec.version,
          ciphertext: rec.ciphertext,
          iv: rec.iv,
          updatedAt: rec.updatedAt,
        });
        if (healedOrDeduped) {
          // Persist auto-healed/deduplicated vault automatically once unlocked
          this.vault.updatedAt = new Date().toISOString();
          setTimeout(() => this.scheduleEncryptedSync(), 300);
        }
      } else {
        const fresh = createEmptyVault();
        fresh.buckets = createSimplifiedBuckets();
        this.vault = fresh;
        this.vaultVersion = rec.version || 1;
      }
      this.syncState = 'synced';
    } catch (err) {
      // Offline fallback from local encrypted IndexedDB cache
      const cached = await readEncryptedCache(this.user.id);
      if (cached) {
        const decrypted = await decryptVault(this.dek, cached.ciphertext, cached.iv);
        this.vault = this.normalizeVault(decrypted);
        this.vaultVersion = cached.version;
        this.syncState = 'offline';
      } else {
        throw err;
      }
    }

    this.windowMode = this.vault.preferences.defaultWindowMode || '30d';
    this.unlocked = true;
    this.applyTheme(this.vault.preferences.theme);
    this.hydrateLocalMarketCache();
    void this.refreshLiveMarketPrices({ force: false });
    void this.syncCaptureInbox({ silent: true });
  }

  private hydrateLocalMarketCache() {
    const cached = readLocalMarketCache();
    if (!cached) return;
    if (Object.keys(this.marketPrices).length === 0) {
      this.marketPrices = cached.quotes;
    }
    if (!this.lastMarketRefreshDate && cached.lastMarketRefreshDate) {
      this.lastMarketRefreshDate = cached.lastMarketRefreshDate;
    }
    if (!this.lastMarketRefreshAt && cached.lastMarketRefreshAt) {
      this.lastMarketRefreshAt = cached.lastMarketRefreshAt;
    }
    if (!this.cachedMarketStartDate && cached.startDate) {
      this.cachedMarketStartDate = cached.startDate;
    }
  }

  /**
   * Refreshes public live market prices (SPY benchmark, optional precious metals, and live INR=X)
   * once per day automatically or immediately when `force: true`. Updates open holdings,
   * auto-syncs live USD->INR when enabled, and records today's Net Worth snapshot client-side.
   */
  async refreshLiveMarketPrices(
    opts: { force?: boolean; includeMetals?: boolean } = {},
  ): Promise<void> {
    const force = Boolean(opts.force);
    if (!this.unlocked) return;

    this.hydrateLocalMarketCache();

    const metalLots = this.vault.preciousMetalLots ?? [];
    const includeDefaultMetalSpots = Boolean(
      opts.includeMetals || this.investmentsSection === 'metals',
    );
    const hasInrData =
      this.vault.preferences.displayCurrency === 'INR' ||
      this.vault.accounts.some((a) => a.currency === 'INR') ||
      this.vault.holdings.some((h) => h.currency === 'INR') ||
      this.vault.investmentActivities.some((a) => a.currency === 'INR') ||
      this.vault.netWorthAccounts.some((a) => a.currency === 'INR') ||
      this.vault.subscriptions.some((s) => s.currency === 'INR') ||
      metalLots.some((l) => l.currency === 'INR') ||
      this.vault.transactions.some((t) => t.currency === 'INR');
    const hasUsdData =
      this.vault.accounts.some((a) => a.currency === 'USD') ||
      this.vault.holdings.some((h) => h.currency === 'USD') ||
      this.vault.investmentActivities.some((a) => a.currency === 'USD') ||
      this.vault.netWorthAccounts.some((a) => a.currency === 'USD') ||
      this.vault.subscriptions.some((s) => s.currency === 'USD') ||
      metalLots.some((l) => l.currency === 'USD') ||
      this.vault.transactions.some((t) => t.currency === 'USD');
    const needsFx =
      this.vault.preferences.autoSyncUsdToInr !== false &&
      (this.vault.preferences.displayCurrency === 'INR' || (hasInrData && hasUsdData));

    const plan = collectMarketRequestSymbols(
      this.vault.holdings,
      this.vault.investmentActivities,
      this.vault.preferences.displayCurrency,
      {
        metalLots,
        includeDefaultMetalSpots,
        needsFx,
      },
    );
    if (plan.querySymbols.length === 0) return;

    const today = toISODate(new Date());
    const start = computeMarketStartDate(this.vault.investmentActivities, today, metalLots);

    const allCached =
      this.lastMarketRefreshDate === today &&
      (!this.cachedMarketStartDate || this.cachedMarketStartDate <= start) &&
      plan.canonicalSymbols.every((sym) => Boolean(this.marketPrices[sym]?.series?.length));

    if (!force && allCached) {
      this.syncLiveUsdInrPreference(this.marketPrices);
      this.applyMarketPricesToVaultHoldings(
        this.lastMarketRefreshAt || new Date().toISOString(),
      );
      if (this.marketRefreshState === 'idle') {
        this.marketRefreshState = 'ok';
      }
      return;
    }

    if (this.marketRefreshInFlight && !force) {
      return this.marketRefreshInFlight;
    }

    const run = async () => {
      this.marketRefreshState = 'loading';
      this.lastMarketError = '';

      try {
        const resp = await api.fetchMarketPrices(plan.querySymbols, start, force);
        const mapped = mapQuotesToCanonical(resp.quotes ?? {}, plan.yahooToCanonical);
        const merged: Record<string, MarketPriceSeries> = {
          ...this.marketPrices,
          ...mapped,
        };
        const fetchedAt = resp.fetchedAt || new Date().toISOString();

        this.marketPrices = merged;
        this.lastMarketRefreshDate = today;
        this.lastMarketRefreshAt = fetchedAt;
        this.cachedMarketStartDate =
          this.cachedMarketStartDate && this.cachedMarketStartDate < start
            ? this.cachedMarketStartDate
            : start;
        this.marketRefreshState = 'ok';

        writeLocalMarketCache({
          lastMarketRefreshDate: today,
          lastMarketRefreshAt: fetchedAt,
          startDate: this.cachedMarketStartDate,
          quotes: merged,
        });

        this.syncLiveUsdInrPreference(merged);
        this.applyMarketPricesToVaultHoldings(fetchedAt);
      } catch (err) {
        this.marketRefreshState = 'error';
        this.lastMarketError =
          err instanceof Error ? err.message : 'Unable to refresh live market prices';
      } finally {
        if (this.marketRefreshInFlight === promise) {
          this.marketRefreshInFlight = null;
        }
      }
    };

    const promise = run();
    this.marketRefreshInFlight = promise;
    return promise;
  }

  private syncLiveUsdInrPreference(quotes: Record<string, MarketPriceSeries>) {
    if (!this.unlocked || this.vault.preferences.autoSyncUsdToInr === false) return;
    const live = getLiveUsdInrRate(quotes, this.vault.preferences.usdToInrRate);
    if (!live.isLive) return;
    const rounded = Math.round(live.rate * 100) / 100;
    if (Math.abs(rounded - this.vault.preferences.usdToInrRate) >= 0.01) {
      this.mutate((v) => {
        v.preferences.usdToInrRate = rounded;
      });
      this.recordNetWorthSnapshot();
    }
  }

  private applyMarketPricesToVaultHoldings(nowIso: string) {
    if (!this.unlocked || this.vault.holdings.length === 0) return;
    const { holdings: updated, updatedCount } = applyLiveMarketPricesToHoldings(
      this.vault.holdings,
      this.marketPrices,
      this.vault.preferences.usdToInrRate,
      nowIso,
    );
    if (updatedCount > 0) {
      this.mutate((v) => {
        v.holdings = updated;
      });
      this.recordNetWorthSnapshot();
    }
  }

  /**
   * Looks up the historical USD→INR FX rate (Yahoo Finance INR=X) for a given YYYY-MM-DD
   * trade date, fetching and caching the FX series on demand when not already cached.
   */
  async lookupUsdInrRateForDate(dateIso: string): Promise<number | null> {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateIso)) return null;
    this.hydrateLocalMarketCache();
    const cached = lookupHistoricalUsdInrRate(this.marketPrices, dateIso);
    if (cached !== null) return cached;

    try {
      const existingStart = this.marketPrices[USD_INR_FX_SYMBOL]?.series?.[0]?.[0];
      const start = existingStart && existingStart < dateIso ? existingStart : dateIso;
      const resp = await api.fetchMarketPrices([USD_INR_FX_SYMBOL], start, false);
      const quote = resp.quotes?.[USD_INR_FX_SYMBOL];
      if (!quote || !Array.isArray(quote.series) || quote.series.length === 0) {
        return null;
      }
      const merged: Record<string, MarketPriceSeries> = {
        ...this.marketPrices,
        [USD_INR_FX_SYMBOL]: { ...quote, symbol: USD_INR_FX_SYMBOL },
      };
      this.marketPrices = merged;
      writeLocalMarketCache({
        lastMarketRefreshDate: this.lastMarketRefreshDate,
        lastMarketRefreshAt: this.lastMarketRefreshAt || resp.fetchedAt || new Date().toISOString(),
        startDate: this.cachedMarketStartDate,
        quotes: merged,
      });
      return lookupHistoricalUsdInrRate(merged, dateIso);
    } catch {
      return null;
    }
  }

  private normalizeVault(raw: Partial<VaultData>): VaultData {
    return normalizeVaultData(raw);
  }

  reclassifyUncategorized(): number {
    let updated = 0;
    this.mutate((v) => {
      for (const tx of v.transactions) {
        if (tx.bucketId !== 'other') continue;
        const hit = classifyMerchant(tx.merchant, tx.note ?? '', v.merchantRules, tx.direction);
        const resolvedId = resolveBucketIdForVault(hit.bucketId, v.buckets);
        if (resolvedId !== 'other') {
          tx.bucketId = resolvedId;
          tx.isSubscription = hit.isSubscription || resolvedId === 'subscriptions';
          updated++;
        }
      }
    });
    return updated;
  }

  lockVault() {
    const uid = this.user?.id;
    this.dek = null;
    this.unlocked = false;
    this.vault = createEmptyVault();
    this.pendingRecoveryKey = null;
    this.marketPrices = {};
    this.marketRefreshState = 'idle';
    this.lastMarketError = '';
    void clearDeviceDek(uid);
  }

  async logout() {
    try {
      await api.logout();
    } catch {
      // ignore
    }
    this.lockVault();
    this.user = null;
  }

  dismissRecoveryKey() {
    this.pendingRecoveryKey = null;
  }

  applyTheme(theme: UserPreferences['theme']) {
    if (typeof document === 'undefined') return;
    const root = document.documentElement;
    const prefersDark = window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
    const effectiveDark = theme === 'dark' || (theme === 'system' && prefersDark);
    root.classList.toggle('dark', effectiveDark);
    root.classList.toggle('light', theme === 'light');

    const metaList = document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]');
    if (metaList.length > 0) {
      const effectiveColor = effectiveDark ? '#131312' : '#f5f3ee';
      for (const meta of metaList) {
        if (theme === 'system') {
          const media = meta.getAttribute('media') ?? '';
          meta.content = media.includes('dark')
            ? '#131312'
            : media.includes('light')
              ? '#f5f3ee'
              : effectiveColor;
        } else {
          meta.content = effectiveColor;
        }
      }
    }
  }

  applyPrivacyMode(enabled: boolean) {
    if (typeof document === 'undefined') return;
    document.documentElement.classList.toggle('privacy-mode', enabled);
  }

  setPrivacyMode(enabled: boolean) {
    this.privacyMode = enabled;
    if (typeof window !== 'undefined') {
      try {
        window.localStorage.setItem(this.PRIVACY_STORAGE_KEY, enabled ? '1' : '0');
      } catch {
        // ignore storage restrictions
      }
    }
    this.applyPrivacyMode(enabled);
  }

  togglePrivacyMode() {
    this.setPrivacyMode(!this.privacyMode);
  }

  mutate(updater: (draft: VaultData) => void) {
    updater(this.vault);
    this.vault.updatedAt = new Date().toISOString();
    this.scheduleEncryptedSync();
  }

  scheduleEncryptedSync() {
    if (!this.unlocked || !this.dek || !this.user) return;
    this.syncState = 'syncing';
    if (this.syncTimer) clearTimeout(this.syncTimer);
    this.syncTimer = setTimeout(() => {
      void this.flushEncryptedSync();
    }, 450);
  }

  async exportEncryptedBackup(): Promise<string> {
    if (!this.unlocked || !this.dek || !this.user) {
      throw new Error('Unlock your vault first to export an encrypted backup');
    }
    const snapshot = $state.snapshot(this.vault) as VaultData;
    const enc = await encryptVault(this.dek, snapshot);
    const payload = {
      schema: 'hisaably-vault-v1',
      userId: this.user.id,
      version: this.vaultVersion,
      updatedAt: new Date().toISOString(),
      checksum: enc.checksum,
      iv: enc.iv,
      ciphertext: enc.ciphertext,
      keyEnvelope: {
        kdfSalt: this.user.kdfSalt,
        kdfIterations: this.user.kdfIterations,
        wrappedDek: this.user.wrappedDek,
        wrappedDekIv: this.user.wrappedDekIv,
        recoverySalt: this.user.recoverySalt,
      },
    };
    return JSON.stringify(payload, null, 2);
  }

  /**
   * Restores a user's encrypted vault snapshot from the private GitHub backup repository.
   * Uses the active session DEK by default, or unwraps the backup's DEK directly using
   * a supplied One-Time Recovery Key if the backup came from an earlier key/recovery cycle.
   */
  async restoreFromEncryptedBackup(backupId: string, recoveryKey?: string): Promise<number> {
    if (!this.user) throw new Error('Sign in first to restore a backup');
    const snap = await api.fetchVaultBackup(backupId);
    if (!snap.ciphertext || !snap.iv) {
      throw new Error('Backup snapshot is empty');
    }

    let decryptKey = this.dek;
    if (recoveryKey && recoveryKey.trim()) {
      const env = snap.keyEnvelope;
      if (!env?.recoverySalt || !env.recoveryWrappedDek || !env.recoveryWrappedDekIv) {
        throw new Error('This snapshot does not contain a recovery key envelope');
      }
      const recPair = await deriveSecretPair(
        normalizeRecoveryKey(recoveryKey),
        env.recoverySalt,
        env.kdfIterations || DEFAULT_KDF_ITERATIONS,
      );
      decryptKey = await unwrapDek(env.recoveryWrappedDek, env.recoveryWrappedDekIv, recPair.kek);
    }

    if (!decryptKey) {
      throw new Error('Unlock your vault or enter your One-Time Recovery Key to decrypt this backup');
    }

    const decrypted = await decryptVault(decryptKey, snap.ciphertext, snap.iv);
    this.vault = this.normalizeVault(decrypted);
    this.unlocked = true;
    this.scheduleEncryptedSync();
    return this.vault.transactions.length;
  }

  async flushEncryptedSync() {
    if (!this.unlocked || !this.dek || !this.user) return;
    this.syncState = 'syncing';
    this.lastSyncError = '';

    try {
      const snapshot = $state.snapshot(this.vault) as VaultData;
      const enc = await encryptVault(this.dek, snapshot);
      const updated = await api.updateVault({
        expectedVersion: this.vaultVersion,
        ciphertext: enc.ciphertext,
        iv: enc.iv,
        checksum: enc.checksum,
      });
      this.vaultVersion = updated.version;
      this.lastSyncedAt = updated.updatedAt;
      this.syncState = 'synced';
      await saveEncryptedCache(this.user.id, {
        version: updated.version,
        ciphertext: enc.ciphertext,
        iv: enc.iv,
        updatedAt: updated.updatedAt,
      });
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        this.lastSyncError = 'Updated from another device — refreshing latest vault.';
        await this.loadAndDecryptVault();
        return;
      }
      this.syncState = 'error';
      this.lastSyncError = err instanceof Error ? err.message : 'Sync failed';
    }
  }

  // --- Bulletproof Deduplication & Account Helpers ---

  /**
   * Builds a set of all canonical fingerprints already stored in the vault,
   * supporting BOTH occurrence-indexed hashes (`...#2`) and legacy unindexed hashes.
   */
  buildExistingTxFingerprints(): Set<string> {
    const keys = new Set<string>();
    const occCounts = new Map<string, number>();

    for (const t of this.vault.transactions) {
      if (t.importedHash) {
        keys.add(t.importedHash);
        const splitBase = extractSplitBaseHash(t.importedHash);
        if (splitBase !== t.importedHash) {
          keys.add(splitBase);
        }
      }
      const base = buildImportHash(t.date, t.amount, t.currency, t.merchant, t.direction, 1);
      const occ = (occCounts.get(base) ?? 0) + 1;
      occCounts.set(base, occ);
      keys.add(buildImportHash(t.date, t.amount, t.currency, t.merchant, t.direction, occ));
    }
    return keys;
  }

  isDraftAlreadyImported(
    draft: Pick<
      Transaction,
      'date' | 'amount' | 'currency' | 'merchant' | 'direction' | 'importedHash' | 'source' | 'accountId' | 'account' | 'note' | 'status'
    >,
    _existingKeys?: Set<string>,
    extraExisting: Transaction[] = [],
  ): boolean {
    void _existingKeys;
    const pool =
      extraExisting.length > 0
        ? [...this.vault.transactions, ...extraExisting]
        : this.vault.transactions;
    return classifyIncomingTransactions([draft], pool).isDuplicate[0] ?? false;
  }

  hasAccountForInstitution(institution: string, type?: AccountType): boolean {
    const needle = institution.toLowerCase();
    return this.vault.accounts.some(
      (a) =>
        !a.archived &&
        a.institution.toLowerCase().includes(needle) &&
        (!type || a.type === type),
    );
  }

  findMatchingAccount(hint: DetectedAccountHint): Account | undefined {
    return findMatchingAccountInList(this.vault.accounts, hint);
  }

  upsertAccountFromHint(hint: DetectedAccountHint, updateBalance = true): Account {
    const existing = this.findMatchingAccount(hint);
    const now = new Date().toISOString();

    if (existing) {
      this.mutate((v) => {
        const target = v.accounts.find((a) => a.id === existing.id);
        if (!target) return;
        if (hint.last4 && !target.last4) {
          target.last4 = hint.last4;
          if (!target.name.includes(hint.last4)) {
            target.name = `${target.name} ···${hint.last4}`;
          }
        }
        if (hint.creditLimit && !target.creditLimit) target.creditLimit = hint.creditLimit;
        if (hint.statementCloseDay && !target.statementCloseDay) {
          target.statementCloseDay = hint.statementCloseDay;
        }
        if (
          updateBalance &&
          typeof hint.endingBalance === 'number' &&
          (!target.balanceAsOf || !hint.balanceAsOf || hint.balanceAsOf >= target.balanceAsOf)
        ) {
          target.currentBalance = hint.endingBalance;
          if (hint.balanceAsOf) target.balanceAsOf = hint.balanceAsOf;
        }
        target.aliases = Array.from(new Set([...(target.aliases ?? []), hint.fingerprint]));
        target.updatedAt = now;
      });
      return this.vault.accounts.find((a) => a.id === existing.id)!;
    }

    const palette: Record<AccountType, string> = {
      credit_card: '#3B82F6',
      checking: '#10B981',
      savings: '#0EA5E9',
      loan: '#F59E0B',
      brokerage: '#8B5CF6',
      wallet: '#F97316',
    };
    const created: Account = {
      id: crypto.randomUUID(),
      name: hint.suggestedName,
      institution: hint.institution,
      type: hint.type,
      last4: hint.last4,
      currency: hint.currency,
      color: hint.color ?? palette[hint.type],
      currentBalance: updateBalance ? hint.endingBalance : undefined,
      balanceAsOf: updateBalance ? hint.balanceAsOf : undefined,
      creditLimit: hint.creditLimit,
      statementCloseDay: hint.statementCloseDay,
      aliases: [hint.fingerprint],
      includeInNetWorth: true,
      createdAt: now,
      updatedAt: now,
    };
    this.mutate((v) => {
      v.accounts.push(created);
    });
    return created;
  }

  upsertAccount(acc: Omit<Account, 'id' | 'createdAt' | 'updatedAt'> & { id?: string }): string {
    const now = new Date().toISOString();
    let finalId = acc.id ?? crypto.randomUUID();
    this.mutate((v) => {
      if (acc.id) {
        const idx = v.accounts.findIndex((a) => a.id === acc.id);
        if (idx >= 0) {
          v.accounts[idx] = { ...v.accounts[idx], ...acc, id: acc.id, updatedAt: now };
          return;
        }
      }
      v.accounts.push({ ...acc, id: finalId, createdAt: now, updatedAt: now });
    });
    this.recordNetWorthSnapshot();
    return finalId;
  }

  mergeAccounts(fromId: string, toId: string) {
    if (fromId === toId) return;
    this.mutate((v) => {
      const src = v.accounts.find((a) => a.id === fromId);
      const dst = v.accounts.find((a) => a.id === toId);
      if (!src || !dst) return;
      for (const tx of v.transactions) {
        if (tx.accountId === fromId) tx.accountId = toId;
      }
      dst.aliases = Array.from(new Set([...(dst.aliases ?? []), ...(src.aliases ?? []), src.name]));
      v.accounts = v.accounts.filter((a) => a.id !== fromId);
    });
    if (this.selectedAccountId === fromId) this.selectedAccountId = toId;
    this.recordNetWorthSnapshot();
  }

  deleteAccount(id: string) {
    this.mutate((v) => {
      for (const tx of v.transactions) {
        if (tx.accountId === id) tx.accountId = undefined;
      }
      v.accounts = v.accounts.filter((a) => a.id !== id);
    });
    if (this.selectedAccountId === id) this.selectedAccountId = 'all';
    this.recordNetWorthSnapshot();
  }

  // --- Domain Helpers ---

  promotePendingTransactions(upgrades: { pendingId: string; posted: TransactionLike }[]): number {
    if (upgrades.length === 0) return 0;
    let upgraded = 0;
    const seenPendingIds = new Set<string>();
    this.mutate((v) => {
      for (const { pendingId, posted } of upgrades) {
        if (seenPendingIds.has(pendingId)) continue;
        seenPendingIds.add(pendingId);
        const idx = v.transactions.findIndex((t) => t.id === pendingId);
        if (idx < 0) continue;
        v.transactions[idx] = promotePendingTransactionWithPosted(v.transactions[idx], posted);
        upgraded++;
      }
      if (upgraded > 0) {
        v.transactions.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
      }
    });
    return upgraded;
  }

  reconcileUpiTransactions(updates: { targetId: string; incoming: TransactionLike }[]): number {
    if (updates.length === 0) return 0;
    let reconciled = 0;
    const seenIds = new Set<string>();
    this.mutate((v) => {
      for (const { targetId, incoming } of updates) {
        if (seenIds.has(targetId)) continue;
        seenIds.add(targetId);
        const idx = v.transactions.findIndex((t) => t.id === targetId);
        if (idx < 0) continue;
        v.transactions[idx] = reconcileUpiTransaction(v.transactions[idx], incoming);
        reconciled++;
      }
      if (reconciled > 0) {
        v.transactions.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
      }
    });
    return reconciled;
  }

  getCaptureInboxExtension(): CaptureInboxVaultExtension | null {
    const raw = this.vault.extensions?.captureInbox as Partial<CaptureInboxVaultExtension> | undefined;
    if (raw && typeof raw.publicKeySpki === 'string' && typeof raw.privateKeyPkcs8 === 'string' && raw.publicKeySpki && raw.privateKeyPkcs8) {
      return {
        publicKeySpki: raw.publicKeySpki,
        privateKeyPkcs8: raw.privateKeyPkcs8,
        createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : new Date().toISOString(),
      };
    }
    return null;
  }

  async ensureCaptureInboxKeypair(): Promise<CaptureInboxVaultExtension> {
    const existing = this.getCaptureInboxExtension();
    if (existing) return existing;
    const pair = await generateInboxKeypair();
    const ext: CaptureInboxVaultExtension = {
      publicKeySpki: pair.publicKeySpki,
      privateKeyPkcs8: pair.privateKeyPkcs8,
      createdAt: new Date().toISOString(),
    };
    this.mutate((v) => {
      v.extensions = { ...(v.extensions ?? {}), captureInbox: ext };
    });
    await this.flushEncryptedSync();
    return ext;
  }

  async syncCaptureConfigToServer(): Promise<void> {
    if (!this.unlocked || !this.user) return;
    const ext = this.getCaptureInboxExtension();
    if (!ext) return;
    try {
      await api.updateCaptureConfig({
        publicKeySpki: ext.publicKeySpki,
        categories: buildCaptureCategoryCatalog(this.vault.buckets),
        defaultCurrency: this.vault.preferences.displayCurrency,
      });
    } catch {
      // Non-fatal background sync
    }
  }

  async syncCaptureInbox(opts: { silent?: boolean } = {}): Promise<{
    added: number;
    reconciled: number;
    skipped: number;
  }> {
    const silent = Boolean(opts.silent);
    if (!this.unlocked || !this.user || this.inboxSyncing) {
      return { added: 0, reconciled: 0, skipped: 0 };
    }
    const ext = this.getCaptureInboxExtension();
    if (!ext) {
      return { added: 0, reconciled: 0, skipped: 0 };
    }
    const nowMs = Date.now();
    if (silent && nowMs - this.lastInboxCheckAt < 30_000) {
      return { added: 0, reconciled: 0, skipped: 0 };
    }
    this.lastInboxCheckAt = nowMs;
    this.inboxSyncing = true;

    try {
      const { items } = await api.listInbox();
      if (!items || items.length === 0) {
        return { added: 0, reconciled: 0, skipped: 0 };
      }

      const processedIds: string[] = [];
      const incomingTxs: (Omit<Transaction, 'id' | 'createdAt'> & { status?: 'posted' | 'pending' })[] = [];

      for (const sealed of items) {
        try {
          const payload = await unsealInboxPayload<DecryptedCapturePayload>(
            ext.privateKeyPkcs8,
            this.user.id,
            sealed,
          );
          if (!payload || typeof payload.amount !== 'number' || payload.amount <= 0 || !payload.merchant) {
            continue;
          }
          const currency = payload.currency === 'USD' ? 'USD' : 'INR';
          const direction: 'debit' | 'credit' = payload.direction === 'credit' ? 'credit' : 'debit';
          const date = /^\d{4}-\d{2}-\d{2}$/.test(payload.date)
            ? payload.date
            : toISODate(new Date(sealed.createdAt));
          const merchant = payload.merchant.trim();
          const upiRef = normalizeUpiRef(payload.upiRef);
          const vpa = payload.vpa?.trim().toLowerCase() || undefined;
          const noteParts: string[] = [];
          if (payload.note?.trim()) noteParts.push(payload.note.trim());
          if (upiRef && !noteParts.some((n) => n.includes(upiRef))) noteParts.push(`Ref ${upiRef}`);
          const note = noteParts.join(' · ') || undefined;
          const source = (payload.source || sealed.source || 'Capture API').trim();

          const { bucketId, isSubscription } = resolveCapturedCategory(
            payload.category,
            merchant,
            note ?? '',
            direction,
            this.vault.buckets,
            this.vault.merchantRules,
            this.vault.preferences.ownUpiHandles,
            vpa,
          );

          let matchedAccountId: string | undefined;
          if (payload.accountLast4) {
            const matches = this.vault.accounts.filter(
              (a) => !a.archived && a.last4 === payload.accountLast4 && a.currency === currency,
            );
            if (matches.length === 1) matchedAccountId = matches[0].id;
          }

          const roundedAmount = Math.round(payload.amount * 100) / 100;
          const reimbursement = buildCaptureReimbursement(payload, roundedAmount, direction);

          incomingTxs.push({
            date,
            merchant,
            amount: roundedAmount,
            currency,
            direction,
            bucketId,
            isSubscription,
            source,
            accountId: matchedAccountId,
            note,
            upiRef,
            vpa,
            reimbursement,
            importedHash: buildImportHash(date, payload.amount, currency, merchant, direction, 1),
          });
          processedIds.push(sealed.id);
        } catch {
          // Leave unreadable/mismatched items unacked so nothing is silently lost
        }
      }

      if (incomingTxs.length === 0) {
        return { added: 0, reconciled: 0, skipped: 0 };
      }

      const res = this.addTransactions(incomingTxs);
      await this.flushEncryptedSync();
      // Only acknowledge AFTER the encrypted vault has safely persisted to the server without conflict
      if (this.syncState === 'synced' && !this.lastSyncError && processedIds.length > 0) {
        await api.ackInbox(processedIds);
      }

      if (res.added > 0 || res.reconciled > 0) {
        const msgParts: string[] = [];
        if (res.added > 0) msgParts.push(`${res.added} new payment${res.added === 1 ? '' : 's'}`);
        if (res.reconciled > 0) msgParts.push(`${res.reconciled} matched by UTR`);
        this.showToast(`Synced from Quick Capture: ${msgParts.join(', ')}`);
      }

      return { added: res.added, reconciled: res.reconciled, skipped: res.skipped };
    } catch {
      return { added: 0, reconciled: 0, skipped: 0 };
    } finally {
      this.inboxSyncing = false;
    }
  }

  addTransactions(items: (Omit<Transaction, 'id' | 'createdAt'> & { _fileIdx?: number; status?: 'posted' | 'pending' })[]) {
    let added = 0;
    let skipped = 0;
    let upgraded = 0;
    let reconciled = 0;

    this.mutate((v) => {
      const now = new Date().toISOString();
      const prepared = items.map((item) => {
        const hash =
          item.importedHash ||
          buildImportHash(item.date, item.amount, item.currency, item.merchant, item.direction, 1);
        return { ...item, importedHash: hash };
      });

      const { isDuplicate, upgradeTargetIds, reconcileTargetIds } = classifyIncomingTransactions(
        prepared,
        v.transactions,
      );

      for (let i = 0; i < prepared.length; i++) {
        const item = prepared[i];
        const upgradeId = upgradeTargetIds[i];
        if (upgradeId) {
          const targetIdx = v.transactions.findIndex((t) => t.id === upgradeId);
          if (targetIdx >= 0) {
            v.transactions[targetIdx] = promotePendingTransactionWithPosted(
              v.transactions[targetIdx],
              item,
            );
            upgraded++;
          } else {
            skipped++;
          }
          continue;
        }
        const reconcileId = reconcileTargetIds[i];
        if (reconcileId) {
          const targetIdx = v.transactions.findIndex((t) => t.id === reconcileId);
          if (targetIdx >= 0) {
            v.transactions[targetIdx] = reconcileUpiTransaction(
              v.transactions[targetIdx],
              item,
            );
            reconciled++;
          } else {
            skipped++;
          }
          continue;
        }
        if (isDuplicate[i]) {
          skipped++;
          continue;
        }

        const { _fileIdx: _unusedFileIdx, ...txFields } = item;
        void _unusedFileIdx;
        const id = crypto.randomUUID();
        const debitTargetIdx =
          item.direction === 'credit' && item.settlesReimbursementTxId
            ? v.transactions.findIndex(
                (t) =>
                  t.id === item.settlesReimbursementTxId &&
                  t.direction === 'debit' &&
                  Boolean(t.reimbursement),
              )
            : -1;
        const settlesTargetId = debitTargetIdx >= 0 ? item.settlesReimbursementTxId : undefined;
        let sanitizedReimbursement: ReimbursementInfo | undefined;
        if (item.direction === 'debit' && item.reimbursement) {
          const rawOwed = Number.isFinite(item.reimbursement.owedAmount)
            ? item.reimbursement.owedAmount
            : 0;
          const clampedOwed = Math.min(
            item.amount,
            Math.max(0, Math.round(rawOwed * 100) / 100),
          );
          if (clampedOwed > 0) {
            sanitizedReimbursement = {
              ...item.reimbursement,
              owedAmount: clampedOwed,
              counterparty: item.reimbursement.counterparty.trim() || 'Someone',
            };
          }
        }
        const resolvedBucketId = settlesTargetId
          ? 'transfers'
          : resolveBucketIdForVault(txFields.bucketId, v.buckets);
        const nextExtraBuckets = settlesTargetId && txFields.extraBucketIds?.length
          ? txFields.extraBucketIds.filter((eid) => eid !== 'transfers')
          : txFields.extraBucketIds;
        const resolvedIsSubscription =
          resolvedBucketId === 'subscriptions' ? true : item.isSubscription;
        v.transactions.unshift({
          ...txFields,
          bucketId: resolvedBucketId,
          isSubscription: resolvedIsSubscription,
          extraBucketIds: nextExtraBuckets?.length ? nextExtraBuckets : undefined,
          reimbursement: sanitizedReimbursement,
          settlesReimbursementTxId: settlesTargetId,
          status: item.status === 'pending' ? 'pending' : item.status === 'posted' ? 'posted' : undefined,
          importedHash: item.importedHash,
          id,
          createdAt: now,
        });
        if (settlesTargetId) {
          const debitIdx = v.transactions.findIndex((t) => t.id === settlesTargetId);
          if (debitIdx >= 0) {
            v.transactions[debitIdx] = applyReimbursementSettlement(
              v.transactions[debitIdx],
              item.amount,
              id,
              item.date,
            );
          }
        }
        added++;

        // Auto-sync into subscription bucket if marked as subscription
        if (resolvedIsSubscription || resolvedBucketId === 'subscriptions') {
          const norm = item.merchant.trim().toLowerCase();
          const exists = v.subscriptions.some((s) => s.name.trim().toLowerCase() === norm);
          if (!exists && item.direction === 'debit') {
            const nextDate = new Date(item.date + 'T00:00:00');
            nextDate.setMonth(nextDate.getMonth() + 1);
            v.subscriptions.push({
              id: crypto.randomUUID(),
              name: item.merchant,
              amount: item.amount,
              currency: item.currency,
              cadence: 'monthly',
              nextBillDate: toISODate(nextDate),
              bucketId: 'subscriptions',
              active: true,
              source: item.source,
            });
          }
        }
      }
      if (added > 0 || upgraded > 0 || reconciled > 0) {
        v.transactions.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
      }
    });

    return { added, skipped, upgraded, reconciled };
  }

  /**
   * Moves a transaction's authoritative primary category or subcategory.
   * Returns the number of OTHER transactions sharing the same normalized merchant name
   * so the UI can offer a 1-click "Also move N other expenses from <merchant>?" toast.
   */
  updateTransactionBucket(txId: string, bucketId: string, learnMerchantRule = true): {
    merchant: string;
    otherMatches: number;
  } {
    let merchant = '';
    let otherMatches = 0;

    this.mutate((v) => {
      const tx = v.transactions.find((t) => t.id === txId);
      if (!tx) return;
      merchant = tx.merchant;
      tx.bucketId = bucketId;
      tx.isSubscription = bucketId === 'subscriptions';
      // Remove from secondary cross-tags if it just became the primary bucket
      if (tx.extraBucketIds?.length) {
        tx.extraBucketIds = tx.extraBucketIds.filter((id) => id !== bucketId);
      }

      const normMerchant = tx.merchant.trim().toLowerCase();
      otherMatches = v.transactions.filter(
        (other) =>
          other.id !== txId &&
          other.merchant.trim().toLowerCase() === normMerchant &&
          other.bucketId !== bucketId,
      ).length;

      if (learnMerchantRule && tx.merchant.trim().length >= 3) {
        const pattern = tx.merchant
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9\s]/g, '')
          .split(/\s+/)
          .slice(0, 2)
          .join(' ');
        if (pattern.length >= 3 && !isGenericBankPrefix(pattern)) {
          const existing = v.merchantRules.find((r) => r.pattern === pattern);
          if (existing) {
            existing.bucketId = bucketId;
            existing.isSubscription = bucketId === 'subscriptions';
          } else {
            v.merchantRules.unshift({
              pattern,
              bucketId,
              isSubscription: bucketId === 'subscriptions',
            });
          }
        }
      }
    });

    return { merchant, otherMatches };
  }

  applyBucketToMerchant(merchant: string, bucketId: string): number {
    const norm = merchant.trim().toLowerCase();
    let count = 0;
    this.mutate((v) => {
      for (const tx of v.transactions) {
        if (tx.merchant.trim().toLowerCase() === norm && tx.bucketId !== bucketId) {
          tx.bucketId = bucketId;
          tx.isSubscription = bucketId === 'subscriptions';
          if (tx.extraBucketIds?.length) {
            tx.extraBucketIds = tx.extraBucketIds.filter((id) => id !== bucketId);
          }
          count++;
        }
      }
    });
    return count;
  }

  toggleTransactionExtraBucket(txId: string, extraBucketId: string) {
    this.mutate((v) => {
      const tx = v.transactions.find((t) => t.id === txId);
      if (!tx || tx.bucketId === extraBucketId) return;
      const list = new Set(tx.extraBucketIds ?? []);
      if (list.has(extraBucketId)) {
        list.delete(extraBucketId);
      } else {
        list.add(extraBucketId);
      }
      tx.extraBucketIds = list.size > 0 ? Array.from(list) : undefined;
    });
  }

  bulkMoveTransactions(txIds: string[], targetBucketId: string): number {
    const idSet = new Set(txIds);
    let moved = 0;
    this.mutate((v) => {
      for (const tx of v.transactions) {
        if (!idSet.has(tx.id)) continue;
        tx.bucketId = targetBucketId;
        tx.isSubscription = targetBucketId === 'subscriptions';
        if (tx.extraBucketIds?.length) {
          tx.extraBucketIds = tx.extraBucketIds.filter((id) => id !== targetBucketId);
        }
        moved++;
      }
    });
    return moved;
  }

  bulkAddExtraBucket(txIds: string[], extraBucketId: string): number {
    const idSet = new Set(txIds);
    let tagged = 0;
    this.mutate((v) => {
      for (const tx of v.transactions) {
        if (!idSet.has(tx.id) || tx.bucketId === extraBucketId) continue;
        const list = new Set(tx.extraBucketIds ?? []);
        if (!list.has(extraBucketId)) {
          list.add(extraBucketId);
          tx.extraBucketIds = Array.from(list);
          tagged++;
        }
      }
    });
    return tagged;
  }

  bulkDeleteTransactions(txIds: string[]) {
    const idSet = new Set(txIds);
    this.mutate((v) => {
      const removed = v.transactions.filter((t) => idSet.has(t.id));
      v.transactions = cleanupReimbursementLinksOnRemoval(
        v.transactions.filter((t) => !idSet.has(t.id)),
        removed,
      );
    });
  }

  deleteTransaction(txId: string) {
    this.mutate((v) => {
      const removed = v.transactions.filter((t) => t.id === txId);
      v.transactions = cleanupReimbursementLinksOnRemoval(
        v.transactions.filter((t) => t.id !== txId),
        removed,
      );
    });
  }

  updateTransaction(txId: string, patch: TransactionPatch) {
    this.mutate((v) => {
      const idx = v.transactions.findIndex((t) => t.id === txId);
      if (idx < 0) return;
      const prev = v.transactions[idx];
      let updated = applyTransactionPatch(prev, patch);
      const dateChanged = updated.date !== prev.date;
      v.transactions[idx] = updated;

      if (prev.reimbursement && !updated.reimbursement) {
        const linkedIds = new Set(prev.reimbursement.settledByTxIds ?? []);
        for (let i = 0; i < v.transactions.length; i++) {
          const cand = v.transactions[i];
          if (linkedIds.has(cand.id) || cand.settlesReimbursementTxId === txId) {
            v.transactions[i] = { ...cand, settlesReimbursementTxId: undefined };
          }
        }
      }

      if (prev.settlesReimbursementTxId) {
        const debitIdx = v.transactions.findIndex(
          (t) => t.id === prev.settlesReimbursementTxId,
        );
        const currencyChanged =
          debitIdx >= 0 && updated.currency !== v.transactions[debitIdx].currency;
        const unlinkedOrChanged =
          updated.direction !== 'credit' ||
          !updated.settlesReimbursementTxId ||
          updated.settlesReimbursementTxId !== prev.settlesReimbursementTxId ||
          currencyChanged;
        if (unlinkedOrChanged) {
          if (currencyChanged) {
            updated = { ...updated, settlesReimbursementTxId: undefined };
            v.transactions[idx] = updated;
          }
          if (debitIdx >= 0 && v.transactions[debitIdx].reimbursement) {
            v.transactions[debitIdx] = unlinkCreditFromDebit(
              v.transactions[debitIdx],
              txId,
              prev.amount,
              v.transactions,
            );
          }
        } else if (
          updated.amount !== prev.amount &&
          debitIdx >= 0 &&
          v.transactions[debitIdx].reimbursement
        ) {
          const unlinked = unlinkCreditFromDebit(
            v.transactions[debitIdx],
            txId,
            prev.amount,
            v.transactions,
          );
          v.transactions[debitIdx] = applyReimbursementSettlement(
            unlinked,
            updated.amount,
            txId,
            updated.date,
          );
        }
      }

      if (dateChanged) {
        v.transactions.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
      }
    });
  }

  setTransactionReimbursement(txId: string, reimbursement: ReimbursementInfo | undefined) {
    this.updateTransaction(txId, { reimbursement });
  }

  settleReimbursement(debitTxId: string, payAmount?: number, linkedCreditTxId?: string) {
    let settledMsg = '';
    this.mutate((v) => {
      const debitIdx = v.transactions.findIndex((t) => t.id === debitTxId);
      if (debitIdx < 0) return;
      const debit = v.transactions[debitIdx];
      if (debit.direction !== 'debit' || !debit.reimbursement) return;

      let settledDate: string | undefined;
      if (linkedCreditTxId) {
        const creditIdx = v.transactions.findIndex((t) => t.id === linkedCreditTxId);
        if (creditIdx < 0 || v.transactions[creditIdx].direction !== 'credit') return;
        const cred = v.transactions[creditIdx];
        if (debit.reimbursement.settledByTxIds?.includes(linkedCreditTxId)) return;
        if (cred.settlesReimbursementTxId && cred.settlesReimbursementTxId !== debitTxId) {
          const prevDebitIdx = v.transactions.findIndex(
            (t) => t.id === cred.settlesReimbursementTxId,
          );
          if (prevDebitIdx >= 0 && v.transactions[prevDebitIdx].reimbursement) {
            v.transactions[prevDebitIdx] = unlinkCreditFromDebit(
              v.transactions[prevDebitIdx],
              linkedCreditTxId,
              cred.amount,
              v.transactions,
            );
          }
        }
        settledDate = cred.date;
      }

      const nextDebit = applyReimbursementSettlement(
        debit,
        payAmount,
        linkedCreditTxId,
        settledDate,
      );
      v.transactions[debitIdx] = nextDebit;

      if (linkedCreditTxId) {
        const creditIdx = v.transactions.findIndex((t) => t.id === linkedCreditTxId);
        if (creditIdx >= 0 && v.transactions[creditIdx].direction === 'credit') {
          const cred = v.transactions[creditIdx];
          const extra = cred.extraBucketIds?.filter((id) => id !== 'transfers');
          v.transactions[creditIdx] = {
            ...cred,
            bucketId: 'transfers',
            extraBucketIds: extra?.length ? extra : undefined,
            settlesReimbursementTxId: debitTxId,
          };
        }
      }

      const name = nextDebit.reimbursement?.counterparty ?? 'Someone';
      settledMsg =
        nextDebit.reimbursement?.status === 'settled'
          ? `Marked ${name} as paid back`
          : `Recorded partial payback from ${name}`;
    });
    if (settledMsg) this.showToast(settledMsg);
  }

  writeOffReimbursement(debitTxId: string) {
    let updated = false;
    this.mutate((v) => {
      const idx = v.transactions.findIndex((t) => t.id === debitTxId);
      if (idx < 0) return;
      const tx = v.transactions[idx];
      if (tx.direction !== 'debit' || !tx.reimbursement) return;
      v.transactions[idx] = applyReimbursementWriteOff(tx);
      updated = true;
    });
    if (updated) this.showToast('Counted remaining amount as your expense');
  }

  reopenReimbursement(debitTxId: string) {
    let name = '';
    this.mutate((v) => {
      const idx = v.transactions.findIndex((t) => t.id === debitTxId);
      if (idx < 0) return;
      const tx = v.transactions[idx];
      if (tx.direction !== 'debit' || !tx.reimbursement) return;
      const linkedIds = new Set(tx.reimbursement.settledByTxIds ?? []);
      v.transactions[idx] = applyReimbursementReopen(tx);
      name = v.transactions[idx].reimbursement?.counterparty ?? '';
      for (let i = 0; i < v.transactions.length; i++) {
        const cand = v.transactions[i];
        if (linkedIds.has(cand.id) || cand.settlesReimbursementTxId === debitTxId) {
          v.transactions[i] = { ...cand, settlesReimbursementTxId: undefined };
        }
      }
    });
    if (name) this.showToast(`Reopened ${name} as owed to you`);
  }

  unlinkReimbursementCredit(creditTxId: string) {
    let unlinked = false;
    this.mutate((v) => {
      const credIdx = v.transactions.findIndex((t) => t.id === creditTxId);
      if (credIdx < 0) return;
      const cred = v.transactions[credIdx];
      const debitId = cred.settlesReimbursementTxId;
      if (!debitId) return;

      v.transactions[credIdx] = { ...cred, settlesReimbursementTxId: undefined };
      const debitIdx = v.transactions.findIndex((t) => t.id === debitId);
      if (debitIdx >= 0 && v.transactions[debitIdx].reimbursement) {
        v.transactions[debitIdx] = unlinkCreditFromDebit(
          v.transactions[debitIdx],
          creditTxId,
          cred.amount,
          v.transactions,
        );
      }
      unlinked = true;
    });
    if (unlinked) this.showToast('Unlinked payback transaction');
  }

  splitTransaction(txId: string, legs: SplitLegInput[]): Transaction[] {
    const original = this.vault.transactions.find((t) => t.id === txId);
    if (!original) {
      throw new Error('Transaction not found');
    }
    const splitItems = buildSplitTransactions(original, legs);
    this.mutate((v) => {
      const idx = v.transactions.findIndex((t) => t.id === txId);
      if (idx < 0) return;
      v.transactions.splice(idx, 1, ...splitItems);
      v.transactions = cleanupReimbursementLinksOnRemoval(v.transactions, [original]);
    });
    return splitItems;
  }

  upsertMerchantRule(rule: MerchantRule) {
    const pattern = normalizeMerchantPattern(rule.pattern);
    if (!pattern || !rule.bucketId) return;
    this.mutate((v) => {
      const existing = v.merchantRules.find(
        (r) => normalizeMerchantPattern(r.pattern) === pattern,
      );
      const isSubscription = Boolean(rule.isSubscription || rule.bucketId === 'subscriptions');
      if (existing) {
        existing.pattern = pattern;
        existing.bucketId = rule.bucketId;
        existing.isSubscription = isSubscription;
      } else {
        v.merchantRules.unshift({
          pattern,
          bucketId: rule.bucketId,
          isSubscription,
        });
      }
    });
  }

  deleteMerchantRule(pattern: string) {
    const norm = normalizeMerchantPattern(pattern);
    this.mutate((v) => {
      v.merchantRules = v.merchantRules.filter(
        (r) => normalizeMerchantPattern(r.pattern) !== norm,
      );
    });
  }

  applyAllMerchantRules(): number {
    let updated = 0;
    this.mutate((v) => {
      const bucketMap = new Map(v.buckets.map((b) => [b.id, b]));
      updated = applyMerchantRulesToTransactions(v.transactions, v.merchantRules, bucketMap);
    });
    return updated;
  }

  addBucket(bucket: Omit<Bucket, 'id'> & { preferredId?: string }): string | null {
    const { preferredId, ...rest } = bucket;
    const slug = rest.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '');
    if (!slug) return null;
    const baseId = rest.parentId ? `${rest.parentId}-${slug}` : slug;
    let finalId = preferredId?.trim() || baseId;

    this.mutate((v) => {
      if (v.buckets.some((b) => b.id === finalId)) {
        finalId = baseId;
        let suffix = 2;
        while (v.buckets.some((b) => b.id === finalId)) {
          finalId = `${baseId}-${suffix++}`;
        }
      }
      v.buckets.push({ ...rest, id: finalId });
    });
    void this.syncCaptureConfigToServer();
    return finalId;
  }

  simplifyCategories(): { removedBucketsCount: number; remappedTxCount: number } {
    let summary = { removedBucketsCount: 0, remappedTxCount: 0 };
    this.mutate((v) => {
      const res = simplifyVaultCategories({
        buckets: v.buckets,
        transactions: v.transactions,
        subscriptions: v.subscriptions,
        merchantRules: v.merchantRules,
      });
      v.buckets = res.buckets;
      v.transactions = res.transactions;
      v.subscriptions = res.subscriptions;
      v.merchantRules = res.merchantRules;
      summary = {
        removedBucketsCount: res.removedBucketsCount,
        remappedTxCount: res.remappedTxCount,
      };
    });
    if (
      this.expenseFilterBucket !== 'all' &&
      !this.vault.buckets.some((b) => b.id === this.expenseFilterBucket)
    ) {
      this.expenseFilterBucket = resolveBucketIdForVault(
        this.expenseFilterBucket,
        this.vault.buckets,
      );
    }
    void this.syncCaptureConfigToServer();
    this.showToast(
      summary.removedBucketsCount > 0
        ? `Simplified categories (removed ${summary.removedBucketsCount} unused, updated ${summary.remappedTxCount} entries)`
        : 'Categories are already simplified',
    );
    return summary;
  }

  updateBucket(id: string, patch: Partial<Omit<Bucket, 'id'>>) {
    this.mutate((v) => {
      const b = v.buckets.find((item) => item.id === id);
      if (!b) return;
      Object.assign(b, patch);
    });
    void this.syncCaptureConfigToServer();
  }

  moveAllInBucket(fromBucketId: string, toBucketId: string): number {
    if (fromBucketId === toBucketId) return 0;
    let moved = 0;
    this.mutate((v) => {
      for (const tx of v.transactions) {
        if (tx.bucketId === fromBucketId) {
          tx.bucketId = toBucketId;
          tx.isSubscription = toBucketId === 'subscriptions';
          if (tx.extraBucketIds?.length) {
            tx.extraBucketIds = tx.extraBucketIds.filter((id) => id !== toBucketId);
          }
          moved++;
        }
        if (tx.extraBucketIds?.includes(fromBucketId)) {
          const next = new Set(tx.extraBucketIds.filter((id) => id !== fromBucketId));
          if (tx.bucketId !== toBucketId) next.add(toBucketId);
          tx.extraBucketIds = next.size > 0 ? Array.from(next) : undefined;
        }
      }
    });
    return moved;
  }

  deleteBucket(id: string, fallbackBucketId = 'other') {
    const protectedRootIds = new Set(['income', 'investments', 'transfers', 'other']);
    if (protectedRootIds.has(id)) return;
    const target = fallbackBucketId === id ? 'other' : fallbackBucketId;
    const childIds = new Set<string>();
    this.mutate((v) => {
      // Reassign any direct or child subcategory transactions, subscriptions, and rules safely
      for (const b of v.buckets) {
        if (b.parentId === id) childIds.add(b.id);
      }
      for (const tx of v.transactions) {
        if (tx.bucketId === id || childIds.has(tx.bucketId)) {
          tx.bucketId = target;
        }
        if (tx.extraBucketIds?.length) {
          tx.extraBucketIds = tx.extraBucketIds.filter((e) => e !== id && !childIds.has(e));
          if (tx.extraBucketIds.length === 0) tx.extraBucketIds = undefined;
        }
      }
      for (const sub of v.subscriptions) {
        if (sub.bucketId === id || childIds.has(sub.bucketId)) {
          sub.bucketId = target;
        }
      }
      for (const rule of v.merchantRules) {
        if (rule.bucketId === id || childIds.has(rule.bucketId)) {
          rule.bucketId = target;
        }
      }
      v.buckets = v.buckets.filter((b) => b.id !== id && b.parentId !== id);
    });
    if (this.expenseFilterBucket === id || childIds.has(this.expenseFilterBucket)) {
      this.expenseFilterBucket = 'all';
    }
    void this.syncCaptureConfigToServer();
  }

  upsertSubscription(sub: Omit<SubscriptionItem, 'id'> & { id?: string }) {
    this.mutate((v) => {
      if (sub.id) {
        const idx = v.subscriptions.findIndex((s) => s.id === sub.id);
        if (idx >= 0) {
          v.subscriptions[idx] = { ...sub, id: sub.id };
          return;
        }
      }
      v.subscriptions.push({ ...sub, id: crypto.randomUUID() });
    });
  }

  deleteSubscription(id: string) {
    this.mutate((v) => {
      v.subscriptions = v.subscriptions.filter((s) => s.id !== id);
    });
  }

  upsertHoldings(
    incoming: Omit<InvestmentHolding, 'id' | 'updatedAt'>[],
    opts: { preserveExistingMark?: boolean } = {},
  ) {
    const now = new Date().toISOString();
    this.mutate((v) => {
      for (const raw of incoming) {
        const h = {
          ...raw,
          symbol: raw.symbol.trim().toUpperCase(),
          broker: raw.broker.trim(),
        };
        const key = canonicalHoldingKey(h.broker, h.symbol);
        const idx = v.holdings.findIndex(
          (ex) => canonicalHoldingKey(ex.broker, ex.symbol) === key,
        );
        if (idx >= 0) {
          const prev = v.holdings[idx];
          if (opts.preserveExistingMark && prev.currentPrice > 0) {
            const currentPrice = prev.currentPrice;
            const marketValue = Math.round(h.quantity * currentPrice * 100) / 100;
            v.holdings[idx] = {
              ...h,
              currentPrice,
              marketValue,
              id: prev.id,
              updatedAt: prev.updatedAt || now,
            };
          } else {
            v.holdings[idx] = { ...h, id: prev.id, updatedAt: now };
          }
        } else {
          v.holdings.push({ ...h, id: crypto.randomUUID(), updatedAt: now });
        }
      }
    });
    this.recordNetWorthSnapshot();
    if (incoming.length > 0) {
      void this.refreshLiveMarketPrices({ force: false });
    }
  }

  deleteHolding(id: string) {
    this.mutate((v) => {
      v.holdings = v.holdings.filter((h) => h.id !== id);
    });
  }

  buildExistingInvestmentActivityHashes(): Set<string> {
    const keys = new Set<string>();
    const unhashedOccByMinute = new Map<string, number>();
    for (const act of this.vault.investmentActivities) {
      if (act.importedHash && act.importedHash.trim()) {
        keys.add(normalizeInvestmentActivityHash(act.importedHash));
      } else {
        const base = buildCanonicalActivityBaseHash(act);
        const minBucket = (act.createdAt || '').slice(0, 16);
        const minKey = `${minBucket}::${base}`;
        const occ = (unhashedOccByMinute.get(minKey) ?? 0) + 1;
        unhashedOccByMinute.set(minKey, occ);
        keys.add(occ > 1 ? `${base}#${occ}` : base);
      }
    }
    return keys;
  }

  private syncBrokerHoldingsFromActivities(v: VaultData, brokers: Set<string>) {
    if (!this.holdingsDeriver) {
      for (const b of brokers) this.pendingDeriveBrokers.add(b);
      if (!this.holdingsDeriverLoading) {
        this.holdingsDeriverLoading = import('./portfolioAnalytics').then((m) => {
          this.registerHoldingsDeriver(m.deriveHoldingsFromActivities);
          const pending = new Set(this.pendingDeriveBrokers);
          this.pendingDeriveBrokers.clear();
          this.holdingsDeriverLoading = null;
          if (pending.size > 0 && this.unlocked) {
            this.mutate((draft) => {
              this.syncBrokerHoldingsFromActivities(draft, pending);
            });
            this.recordNetWorthSnapshot();
            void this.refreshLiveMarketPrices({ force: false });
          }
          return m.deriveHoldingsFromActivities;
        });
      }
      return;
    }

    const now = new Date().toISOString();
    const brokerLower = new Set(Array.from(brokers).map((b) => b.trim().toLowerCase()));
    const scopedActs = v.investmentActivities.filter((a) =>
      brokerLower.has((a.broker || 'Robinhood').trim().toLowerCase()),
    );
    const derived = this.holdingsDeriver(scopedActs, v.holdings, this.marketPrices);

    // Keep holdings from other brokers intact; replace holdings for affected brokers with derived open positions
    const retained: InvestmentHolding[] = v.holdings.filter(
      (h) => !brokerLower.has(h.broker.trim().toLowerCase()),
    );
    for (const d of derived) {
      const key = canonicalHoldingKey(d.broker, d.symbol);
      const prev = v.holdings.find(
        (ex) => canonicalHoldingKey(ex.broker, ex.symbol) === key,
      );
      retained.push({
        ...d,
        symbol: d.symbol.trim().toUpperCase(),
        broker: d.broker.trim(),
        id: prev?.id ?? crypto.randomUUID(),
        updatedAt: now,
      });
    }
    v.holdings = retained;
  }

  addInvestmentActivities(
    items: (Omit<InvestmentActivity, 'id' | 'createdAt' | 'importedHash'> & {
      importedHash?: string;
      _fileIdx?: number;
    })[],
  ) {
    let added = 0;
    let skipped = 0;
    const touchedBrokers = new Set<string>();

    this.mutate((v) => {
      const now = new Date().toISOString();
      const { isDuplicate, canonicalHashes } = classifyIncomingInvestmentActivities(
        items,
        v.investmentActivities,
      );

      for (let i = 0; i < items.length; i++) {
        if (isDuplicate[i]) {
          skipped++;
          continue;
        }
        const item = items[i];
        const { _fileIdx: _unusedFileIdx, ...actFields } = item;
        void _unusedFileIdx;
        const broker = (item.broker || 'Robinhood').trim() || 'Robinhood';
        v.investmentActivities.push({
          ...actFields,
          broker,
          ticker: (item.ticker || '').trim().replace(/\s+/g, '').toUpperCase(),
          importedHash: canonicalHashes[i],
          id: crypto.randomUUID(),
          createdAt: now,
        });
        touchedBrokers.add(broker);
        added++;
      }

      if (added > 0) {
        v.investmentActivities.sort((a, b) => {
          if (a.date !== b.date) return a.date < b.date ? -1 : 1;
          if (a.ticker !== b.ticker) return a.ticker < b.ticker ? -1 : 1;
          if (a.kind !== b.kind) return a.kind < b.kind ? -1 : 1;
          if (a.amount !== b.amount) return a.amount - b.amount;
          return a.importedHash.localeCompare(b.importedHash);
        });
        this.syncBrokerHoldingsFromActivities(v, touchedBrokers);
      }
    });

    if (added > 0) {
      this.recordNetWorthSnapshot();
      void this.refreshLiveMarketPrices({ force: false });
    }
    return { added, skipped };
  }

  updateHoldingPrice(symbol: string, broker: string, newPrice: number) {
    if (!Number.isFinite(newPrice) || newPrice <= 0) return;
    const now = new Date().toISOString();
    const symUpper = symbol.trim().toUpperCase();
    let holdingCurrency: 'USD' | 'INR' = this.vault.preferences.displayCurrency;
    this.mutate((v) => {
      const h = v.holdings.find(
        (ex) =>
          ex.symbol.toUpperCase() === symUpper &&
          ex.broker.toLowerCase() === broker.toLowerCase(),
      );
      if (!h) return;
      holdingCurrency = h.currency;
      h.currentPrice = Math.round(newPrice * 100) / 100;
      h.marketValue = Math.round(h.quantity * h.currentPrice * 100) / 100;
      h.updatedAt = now;
    });
    const existingQuote = this.marketPrices[symUpper];
    if (existingQuote) {
      const qCurr = resolveQuoteCurrency(existingQuote);
      const overrideInQuoteCurr = convertCurrency(
        newPrice,
        holdingCurrency,
        qCurr,
        this.vault.preferences.usdToInrRate,
      );
      const rounded = Math.round(overrideInQuoteCurr * 10000) / 10000;
      const todayIso = toISODate(new Date());
      const nextSeries = existingQuote.series.map(
        ([d, c]): [string, number] => [d, c],
      );
      const last = nextSeries[nextSeries.length - 1];
      if (last && last[0] === todayIso) {
        last[1] = rounded;
      } else {
        nextSeries.push([todayIso, rounded]);
      }
      this.marketPrices = {
        ...this.marketPrices,
        [symUpper]: {
          ...existingQuote,
          price: rounded,
          asOf: todayIso,
          series: nextSeries,
        },
      };
    }
    this.recordNetWorthSnapshot();
  }

  updateInvestmentActivity(
    id: string,
    patch: Partial<
      Pick<
        InvestmentActivity,
        | 'date'
        | 'kind'
        | 'ticker'
        | 'name'
        | 'transCode'
        | 'quantity'
        | 'price'
        | 'amount'
        | 'currency'
        | 'broker'
        | 'assetClass'
        | 'fxRate'
        | 'costInr'
      >
    >,
  ): boolean {
    let updated = false;
    let tickerChanged = false;
    let dateEarlier = false;
    let needsFxRefresh = false;

    this.mutate((v) => {
      const idx = v.investmentActivities.findIndex((a) => a.id === id);
      if (idx < 0) return;
      const prev = v.investmentActivities[idx];

      const nextDate =
        typeof patch.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(patch.date.trim())
          ? patch.date.trim()
          : prev.date;
      const nextKind = patch.kind ?? prev.kind;
      const nextTicker =
        'ticker' in patch
          ? (patch.ticker ?? '').trim().replace(/\s+/g, '').toUpperCase()
          : prev.ticker;
      const nextName =
        'name' in patch
          ? (patch.name ?? '').trim() || nextTicker || prev.name
          : prev.name;
      const nextBroker =
        'broker' in patch ? (patch.broker ?? '').trim() || 'Robinhood' : prev.broker || 'Robinhood';
      const nextCurrency = patch.currency ?? prev.currency;
      const nextQuantity =
        'quantity' in patch && typeof patch.quantity === 'number' && Number.isFinite(patch.quantity)
          ? Math.max(0, Math.round(patch.quantity * 1_000_000) / 1_000_000)
          : prev.quantity;

      let nextAmount = prev.amount;
      if ('amount' in patch && typeof patch.amount === 'number' && Number.isFinite(patch.amount)) {
        const roundedAmt = Math.round(patch.amount * 100) / 100;
        if (nextKind === 'buy') nextAmount = -Math.abs(roundedAmt);
        else if (nextKind === 'sell') nextAmount = Math.abs(roundedAmt);
        else nextAmount = roundedAmt;
      } else if (nextKind !== prev.kind && (nextKind === 'buy' || nextKind === 'sell')) {
        nextAmount = nextKind === 'buy' ? -Math.abs(prev.amount) : Math.abs(prev.amount);
      }

      let nextPrice: number | undefined = prev.price;
      if ('price' in patch) {
        nextPrice =
          typeof patch.price === 'number' && Number.isFinite(patch.price) && patch.price > 0
            ? Math.round(patch.price * 10000) / 10000
            : undefined;
      }
      if (
        (nextKind === 'buy' || nextKind === 'sell') &&
        !nextPrice &&
        nextQuantity > 0 &&
        Math.abs(nextAmount) > 0
      ) {
        nextPrice = Math.round((Math.abs(nextAmount) / nextQuantity) * 10000) / 10000;
      }

      let nextTransCode = prev.transCode;
      if ('transCode' in patch && patch.transCode?.trim()) {
        nextTransCode = patch.transCode.trim().toUpperCase();
      } else if (nextKind !== prev.kind && prev.transCode.toUpperCase() === prev.kind.toUpperCase()) {
        nextTransCode = nextKind.toUpperCase();
      }

      const nextAssetClass =
        'assetClass' in patch
          ? patch.assetClass
          : nextTicker && nextTicker !== prev.ticker
            ? inferPortfolioAssetClass(nextTicker, nextName)
            : prev.assetClass;

      let nextFxRate: number | undefined;
      let nextCostInr: number | undefined;
      if (nextCurrency === 'USD') {
        const rawFx = 'fxRate' in patch ? patch.fxRate : prev.fxRate;
        const rawInr = 'costInr' in patch ? patch.costInr : prev.costInr;
        nextFxRate =
          typeof rawFx === 'number' && Number.isFinite(rawFx) && rawFx > 0
            ? Math.round(rawFx * 10000) / 10000
            : undefined;
        nextCostInr =
          typeof rawInr === 'number' && Number.isFinite(rawInr) && rawInr > 0
            ? Math.round(rawInr * 100) / 100
            : undefined;

        const absAmt = Math.abs(nextAmount);
        if (absAmt > 0) {
          if (nextFxRate && !nextCostInr) {
            nextCostInr = Math.round(absAmt * nextFxRate * 100) / 100;
          } else if (nextCostInr && !nextFxRate) {
            nextFxRate = Math.round((nextCostInr / absAmt) * 10000) / 10000;
          }
        }
      }

      const nextBase: InvestmentActivity = {
        ...prev,
        date: nextDate,
        kind: nextKind,
        ticker: nextTicker,
        name: nextName,
        transCode: nextTransCode,
        quantity: nextQuantity,
        price: nextPrice,
        amount: nextAmount,
        currency: nextCurrency,
        broker: nextBroker,
        assetClass: nextAssetClass,
        fxRate: nextFxRate,
        costInr: nextCostInr,
      };

      const usedHashes = new Set<string>();
      for (const other of v.investmentActivities) {
        if (other.id === id) continue;
        if (other.importedHash && other.importedHash.trim()) {
          usedHashes.add(normalizeInvestmentActivityHash(other.importedHash));
        }
      }
      const baseHash = buildCanonicalActivityBaseHash(nextBase);
      let candidate = baseHash;
      let occ = 2;
      while (usedHashes.has(candidate)) {
        candidate = `${baseHash}#${occ}`;
        occ++;
      }
      nextBase.importedHash = candidate;

      tickerChanged = Boolean(nextTicker && nextTicker !== prev.ticker);
      dateEarlier = nextDate < prev.date;
      needsFxRefresh =
        Boolean(nextFxRate || nextCostInr) &&
        !this.marketPrices[USD_INR_FX_SYMBOL]?.series?.length;

      v.investmentActivities[idx] = nextBase;
      v.investmentActivities.sort((a, b) => {
        if (a.date !== b.date) return a.date < b.date ? -1 : 1;
        if (a.ticker !== b.ticker) return a.ticker < b.ticker ? -1 : 1;
        if (a.kind !== b.kind) return a.kind < b.kind ? -1 : 1;
        if (a.amount !== b.amount) return a.amount - b.amount;
        return a.importedHash.localeCompare(b.importedHash);
      });
      this.syncBrokerHoldingsFromActivities(v, new Set([prev.broker || 'Robinhood', nextBroker]));
      updated = true;
    });

    if (updated) {
      this.recordNetWorthSnapshot();
      if (tickerChanged || dateEarlier || needsFxRefresh) {
        void this.refreshLiveMarketPrices({ force: false });
      }
    }
    return updated;
  }

  deleteInvestmentActivity(id: string) {
    this.mutate((v) => {
      const target = v.investmentActivities.find((a) => a.id === id);
      if (!target) return;
      const broker = target.broker || 'Robinhood';
      v.investmentActivities = v.investmentActivities.filter((a) => a.id !== id);
      this.syncBrokerHoldingsFromActivities(v, new Set([broker]));
    });
    this.recordNetWorthSnapshot();
  }

  clearInvestmentActivities(broker?: string) {
    this.mutate((v) => {
      const affected = new Set<string>();
      if (broker && broker !== 'all') {
        affected.add(broker);
        v.investmentActivities = v.investmentActivities.filter(
          (a) => (a.broker || 'Robinhood').toLowerCase() !== broker.toLowerCase(),
        );
      } else {
        for (const a of v.investmentActivities) affected.add(a.broker || 'Robinhood');
        v.investmentActivities = [];
      }
      if (affected.size > 0) {
        this.syncBrokerHoldingsFromActivities(v, affected);
      }
    });
    this.recordNetWorthSnapshot();
  }

  upsertPreciousMetalLot(
    lot: Omit<PreciousMetalLot, 'id' | 'createdAt' | 'updatedAt'> & { id?: string },
  ) {
    const now = new Date().toISOString();
    const weightGrams = Math.round(Math.max(0, lot.weightGrams) * 10000) / 10000;
    const costPaid = Math.round(Math.max(0, lot.costPaid) * 100) / 100;
    if (weightGrams <= 0 || costPaid <= 0) return;

    const cleanName = lot.name.trim() || `${lot.purity} ${lot.metal}`;
    const cleanStorage = lot.storage?.trim() || undefined;
    const cleanNotes = lot.notes?.trim() || undefined;

    this.mutate((v) => {
      if (!Array.isArray(v.preciousMetalLots)) v.preciousMetalLots = [];
      if (lot.id) {
        const idx = v.preciousMetalLots.findIndex((l) => l.id === lot.id);
        if (idx >= 0) {
          v.preciousMetalLots[idx] = {
            ...v.preciousMetalLots[idx],
            ...lot,
            id: lot.id,
            name: cleanName,
            weightGrams,
            costPaid,
            storage: cleanStorage,
            notes: cleanNotes,
            updatedAt: now,
          };
          v.preciousMetalLots.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
          return;
        }
      }
      v.preciousMetalLots.push({
        ...lot,
        id: crypto.randomUUID(),
        name: cleanName,
        weightGrams,
        costPaid,
        storage: cleanStorage,
        notes: cleanNotes,
        createdAt: now,
        updatedAt: now,
      });
      v.preciousMetalLots.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    });
    this.recordNetWorthSnapshot();
    void this.refreshLiveMarketPrices({ force: false, includeMetals: true });
  }

  deletePreciousMetalLot(id: string) {
    this.mutate((v) => {
      v.preciousMetalLots = (v.preciousMetalLots ?? []).filter((l) => l.id !== id);
    });
    this.recordNetWorthSnapshot();
  }

  upsertNetWorthAccount(acc: Omit<NetWorthAccount, 'id' | 'updatedAt'> & { id?: string }) {
    const now = new Date().toISOString();
    this.mutate((v) => {
      if (acc.id) {
        const idx = v.netWorthAccounts.findIndex((a) => a.id === acc.id);
        if (idx >= 0) {
          v.netWorthAccounts[idx] = { ...acc, id: acc.id, updatedAt: now };
          return;
        }
      }
      v.netWorthAccounts.push({ ...acc, id: crypto.randomUUID(), updatedAt: now });
    });
    this.recordNetWorthSnapshot();
  }

  deleteNetWorthAccount(id: string) {
    this.mutate((v) => {
      v.netWorthAccounts = v.netWorthAccounts.filter((a) => a.id !== id);
    });
    this.recordNetWorthSnapshot();
  }

  recordNetWorthSnapshot() {
    this.mutate((v) => {
      const today = toISODate(new Date());
      const inrSummary = summarizeNetWorth(
        v.netWorthAccounts,
        v.holdings,
        {
          displayCurrency: 'INR',
          usdToInrRate: v.preferences.usdToInrRate,
        },
        v.accounts,
        v.investmentActivities,
        v.preciousMetalLots ?? [],
        this.marketPrices,
      );
      const snap = {
        date: today,
        totalAssetsINR: Math.round(inrSummary.assets),
        totalLiabilitiesINR: Math.round(inrSummary.liabilities),
        netWorthINR: Math.round(inrSummary.netWorth),
      };
      const idx = v.netWorthHistory.findIndex((s) => s.date === today);
      if (idx >= 0) {
        v.netWorthHistory[idx] = snap;
      } else {
        v.netWorthHistory.push(snap);
        v.netWorthHistory.sort((a, b) => (a.date < b.date ? -1 : 1));
      }
    });
  }

  updatePreferences(patch: Partial<UserPreferences>) {
    this.mutate((v) => {
      v.preferences = { ...v.preferences, ...patch };
    });
    if (patch.theme) this.applyTheme(patch.theme);
    if (patch.defaultWindowMode) this.windowMode = patch.defaultWindowMode;
    if (patch.displayCurrency) {
      void this.syncCaptureConfigToServer();
      void this.refreshLiveMarketPrices({ force: false });
    } else if (patch.autoSyncUsdToInr === true) {
      void this.refreshLiveMarketPrices({ force: false });
    }
  }

  /**
   * Cleanly wipes selected sections of the encrypted vault so the user can re-import
   * statements from scratch without losing their login, encryption keys, or GitHub backups.
   */
  async resetVaultData(opts: {
    clearStatementsAndAccounts?: boolean;
    clearInvestments?: boolean;
    clearSubscriptions?: boolean;
    clearManualNetWorth?: boolean;
    clearRulesAndCategories?: boolean;
  }) {
    this.mutate((v) => {
      if (opts.clearStatementsAndAccounts) {
        v.transactions = [];
        v.accounts = [];
        v.netWorthHistory = [];
      }
      if (opts.clearInvestments) {
        v.holdings = [];
        v.investmentActivities = [];
        v.preciousMetalLots = [];
      }
      if (opts.clearSubscriptions) {
        v.subscriptions = [];
      }
      if (opts.clearManualNetWorth) {
        v.netWorthAccounts = [];
      }
      if (opts.clearRulesAndCategories) {
        v.buckets = createSimplifiedBuckets();
        v.merchantRules = [];
      }
    });
    if (opts.clearStatementsAndAccounts) {
      this.selectedAccountId = 'all';
    }
    await this.flushEncryptedSync();
  }

  // Helper to convert any snapshot value from INR to display currency
  snapshotValue(inrAmount: number): number {
    return convertCurrency(
      inrAmount,
      'INR',
      this.vault.preferences.displayCurrency,
      this.vault.preferences.usdToInrRate,
    );
  }
}

export const vaultStore = new VaultStore();
