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
import type {
  Account,
  AccountType,
  AuthStatusResponse,
  Bucket,
  GitSyncStatus,
  InvestmentHolding,
  NetWorthAccount,
  ServerOcrCapabilities,
  ServerUser,
  SubscriptionItem,
  Transaction,
  UserPreferences,
  VaultData,
  WindowMode,
} from '../types';
import {
  ATM_WITHDRAWAL_RE,
  buildImportHash,
  CARD_BILL_PAYOFF_RE,
  classifyMerchant,
  EARNINGS_SIGNAL_RE,
  INTERNAL_TRANSFER_RE,
  INVESTMENT_CONTRIBUTION_RE,
} from '../parsers/categorizer';
import type { DetectedAccountHint } from '../parsers/types';
import { convertCurrency, summarizeNetWorth, toISODate } from './analytics';
import { createEmptyVault, DEFAULT_MERCHANT_RULES } from './defaults';

const IDB_NAME = 'hisably_vault_cache';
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
  windowMode = $state<WindowMode>('30d');
  selectedAccountId = $state<string>('all'); // 'all' | 'group:credit_card' | 'group:bank' | Account.id
  quickAddOpen = $state(false);

  // One-time recovery key banner shown immediately after registration/rotation
  pendingRecoveryKey = $state<string | null>(null);

  // In-memory only DEK (never persisted to localStorage/cookies)
  private dek: CryptoKey | null = null;
  private syncTimer: ReturnType<typeof setTimeout> | null = null;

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
        this.vault = this.normalizeVault(decrypted);
        this.vaultVersion = rec.version;
        this.lastSyncedAt = rec.lastSyncedAt ?? rec.updatedAt;
        await saveEncryptedCache(this.user.id, {
          version: rec.version,
          ciphertext: rec.ciphertext,
          iv: rec.iv,
          updatedAt: rec.updatedAt,
        });
      } else {
        this.vault = createEmptyVault();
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
  }

  private normalizeVault(raw: Partial<VaultData>): VaultData {
    const base = createEmptyVault();
    const buckets = raw.buckets && raw.buckets.length > 0 ? [...raw.buckets] : base.buckets;

    // Ensure Income + Investments + Loans & EMIs categories exist cleanly in older vaults
    for (const reqId of [
      'income',
      'income-salary',
      'income-other',
      'investments',
      'loans',
      'loans-auto',
      'loans-mortgage',
      'loans-other',
    ]) {
      if (!buckets.some((b) => b.id === reqId)) {
        const def = base.buckets.find((b) => b.id === reqId);
        if (def) buckets.unshift(def);
      }
    }

    // Strip stale frozen copies of legacy DEFAULT_MERCHANT_RULES from older vaults so
    // updated built-in rules (Income, Investments, Loans/EMIs, Card Payoffs) are never shadowed.
    const defaultPatterns = new Set(DEFAULT_MERCHANT_RULES.map((r) => r.pattern.toLowerCase()));
    const legacyPoisonPatterns = new Set([
      'payroll',
      'direct deposit',
      'irs treas',
      'robinhood',
      'rh brokerag',
      'fidelity',
      'vanguard',
      'charles schwab',
      'coinbase',
      'zerodha',
      'groww',
      'tea',
      'ola',
      'pub',
      'bar ',
      'shell',
      'united',
      'delta',
      'metro',
    ]);
    const rawRules = raw.merchantRules ?? [];
    const cleanedRules = rawRules.filter((r) => {
      const p = r.pattern.trim().toLowerCase();
      if (legacyPoisonPatterns.has(p) && r.bucketId === 'transfers') return false;
      if (rawRules.length > 40 && defaultPatterns.has(p)) return false;
      return true;
    });

    // Auto-heal existing vault transactions misclassified by earlier parsers
    const transactions = (raw.transactions ?? []).map((tx) => {
      const hay = `${tx.merchant} ${tx.note ?? ''}`;

      // 0a. Heal inbound Payroll / Expensify / Direct Deposit / Tax Refunds wrongly parsed as debit
      if (
        /\b(des:payroll|direct deposit|des:expensify|expensify|des:expense|irs treas.*tax ref|interest earned)\b/i.test(
          hay,
        ) &&
        (tx.bucketId === 'other' || tx.bucketId === 'transfers' || tx.direction === 'debit')
      ) {
        const isSalary = /\b(payroll|salary|paycheck|direct deposit)\b/i.test(hay);
        return {
          ...tx,
          direction: 'credit' as const,
          bucketId: isSalary ? 'income-salary' : 'income-other',
        };
      }

      // 0b. Heal BofA ATM cash withdrawals wrongly matched as CVS Health
      if (ATM_WITHDRAWAL_RE.test(hay) && tx.bucketId === 'health') {
        return { ...tx, bucketId: 'other' };
      }

      // 1. Internal bank-to-bank transfers & own card bill payoffs -> transfers
      if (INTERNAL_TRANSFER_RE.test(hay) || CARD_BILL_PAYOFF_RE.test(hay)) {
        if (tx.bucketId !== 'transfers') {
          return { ...tx, bucketId: 'transfers' };
        }
      }

      // 2. Brokerage funding (e.g. Rh Brokerage, Fidelity) -> investments
      if (
        tx.direction === 'debit' &&
        (tx.bucketId === 'transfers' || tx.bucketId === 'other') &&
        !CARD_BILL_PAYOFF_RE.test(hay) &&
        INVESTMENT_CONTRIBUTION_RE.test(hay)
      ) {
        return { ...tx, bucketId: 'investments' };
      }

      // 3. Auto loans / Honda PMT / Honda Finance / Mortgage EMIs -> Loans & EMIs
      if (tx.direction === 'debit' && tx.bucketId === 'other') {
        if (/\b(honda pmt|honda fin|american honda|toyota financial|chase auto|ally auto|auto loan|car loan)\b/i.test(hay)) {
          return { ...tx, bucketId: 'loans-auto' };
        }
        if (/\b(mortgage|home loan|rocket mortgage|mr cooper|pennymac)\b/i.test(hay)) {
          return { ...tx, bucketId: 'loans-mortgage' };
        }
      }

      // 4. Payroll / Direct Deposit / Tax Refund credits stuck in transfers/other -> income
      if (
        tx.direction === 'credit' &&
        (tx.bucketId === 'transfers' || tx.bucketId === 'other') &&
        EARNINGS_SIGNAL_RE.test(hay)
      ) {
        const isSalary = /\b(payroll|salary|paycheck|direct deposit)\b/i.test(hay);
        return { ...tx, bucketId: isSalary ? 'income-salary' : 'income-other' };
      }
      return tx;
    });

    // Lossless migration to first-class Account entities (schemaVersion 2)
    const now = new Date().toISOString();
    const accounts: Account[] = [...(raw.accounts ?? [])];
    const ACCOUNT_COLORS: Record<AccountType, string> = {
      credit_card: '#3B82F6',
      checking: '#10B981',
      savings: '#0EA5E9',
      loan: '#F59E0B',
      brokerage: '#8B5CF6',
      wallet: '#F97316',
    };

    const ensureAccountForSource = (src: string, currency: 'INR' | 'USD'): string | undefined => {
      const s = (src || '').trim();
      if (!s || s.toLowerCase() === 'manual') return undefined;
      const lower = s.toLowerCase();
      const existing = accounts.find(
        (a) => a.aliases?.some((al) => al.toLowerCase() === lower) || a.name.toLowerCase() === lower,
      );
      if (existing) return existing.id;

      let institution = 'Bank';
      let type: AccountType = 'checking';
      let name = s.replace(/\s*PDF$/i, '').trim();

      if (lower.includes('bofa')) {
        institution = 'Bank of America';
        type = lower.includes('card') ? 'credit_card' : lower.includes('sav') ? 'savings' : 'checking';
        name =
          type === 'credit_card'
            ? 'BofA Credit Card'
            : type === 'savings'
              ? 'BofA Savings'
              : 'BofA Checking';
      } else if (lower.includes('chase')) {
        institution = 'Chase';
        type = lower.includes('card') || lower.includes('sapphire') || lower.includes('freedom') ? 'credit_card' : 'checking';
        name = type === 'credit_card' ? 'Chase Credit Card' : 'Chase Checking';
      } else if (lower.includes('robinhood')) {
        institution = 'Robinhood';
        type = 'credit_card';
        name = 'Robinhood Gold Card';
      } else if (lower.includes('sbi')) {
        institution = 'SBI';
        type = lower.includes('card') ? 'credit_card' : 'savings';
        name = type === 'credit_card' ? 'SBI Credit Card' : 'SBI Savings';
      } else if (lower.includes('icici')) {
        institution = 'ICICI Bank';
        type = lower.includes('card') ? 'credit_card' : 'savings';
        name = type === 'credit_card' ? 'ICICI Credit Card' : 'ICICI Savings';
      } else if (/\b(gpay|phonepe|paytm|upi|apple pay)\b/i.test(lower)) {
        institution = name;
        type = 'wallet';
      } else if (/\b(card|amex|discover|citi|capital one)\b/i.test(lower)) {
        institution = name;
        type = 'credit_card';
      }

      const byInstType = accounts.find(
        (a) =>
          a.institution.toLowerCase() === institution.toLowerCase() &&
          a.type === type &&
          a.currency === currency,
      );
      if (byInstType) {
        byInstType.aliases = Array.from(new Set([...(byInstType.aliases ?? []), s]));
        return byInstType.id;
      }

      const id = `acc-${institution.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${type}-${currency.toLowerCase()}`;
      accounts.push({
        id,
        name,
        institution,
        type,
        currency,
        color: institution === 'Robinhood' ? '#D97706' : ACCOUNT_COLORS[type],
        aliases: [s],
        includeInNetWorth: true,
        createdAt: now,
        updatedAt: now,
      });
      return id;
    };

    const linkedTransactions = transactions.map((tx) => {
      if (tx.accountId && accounts.some((a) => a.id === tx.accountId)) return tx;
      const inferredId = ensureAccountForSource(tx.source, tx.currency);
      return inferredId ? { ...tx, accountId: inferredId } : tx;
    });

    return {
      ...base,
      ...raw,
      schemaVersion: 2,
      preferences: { ...base.preferences, ...(raw.preferences ?? {}) },
      accounts,
      buckets,
      transactions: linkedTransactions,
      subscriptions: raw.subscriptions ?? [],
      holdings: raw.holdings ?? [],
      netWorthAccounts: raw.netWorthAccounts ?? [],
      netWorthHistory: raw.netWorthHistory ?? [],
      merchantRules: cleanedRules,
      extensions: raw.extensions ?? {},
    };
  }

  reclassifyUncategorized(): number {
    let updated = 0;
    this.mutate((v) => {
      for (const tx of v.transactions) {
        if (tx.bucketId !== 'other') continue;
        const hit = classifyMerchant(tx.merchant, tx.note ?? '', v.merchantRules, tx.direction);
        if (hit.bucketId !== 'other') {
          tx.bucketId = hit.bucketId;
          tx.isSubscription = hit.isSubscription;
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
    if (theme === 'dark') {
      root.classList.add('dark');
    } else if (theme === 'light') {
      root.classList.remove('dark');
    } else {
      const prefersDark = window.matchMedia?.('(prefers-color-scheme: dark)').matches;
      root.classList.toggle('dark', prefersDark);
    }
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
      schema: 'hisably-vault-v1',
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
      if (t.importedHash) keys.add(t.importedHash);
      const base = buildImportHash(t.date, t.amount, t.currency, t.merchant, t.direction, 1);
      const occ = (occCounts.get(base) ?? 0) + 1;
      occCounts.set(base, occ);
      keys.add(buildImportHash(t.date, t.amount, t.currency, t.merchant, t.direction, occ));
      // Also match legacy hashes saved without direction (pre-PR#7)
      const legacyBase = `${t.date}|${t.amount.toFixed(2)}|${t.currency}|${t.merchant
        .toLowerCase()
        .replace(/[^a-z0-9]/g, '')
        .slice(0, 28)}`;
      keys.add(legacyBase);
    }
    return keys;
  }

  isDraftAlreadyImported(
    draft: Pick<Transaction, 'date' | 'amount' | 'currency' | 'merchant' | 'direction' | 'importedHash'>,
    existingKeys = this.buildExistingTxFingerprints(),
  ): boolean {
    if (draft.importedHash && existingKeys.has(draft.importedHash)) return true;
    const base = buildImportHash(
      draft.date,
      draft.amount,
      draft.currency,
      draft.merchant,
      draft.direction,
      1,
    );
    if (!draft.importedHash?.includes('#') && existingKeys.has(base)) return true;
    return false;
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
    const accounts = this.vault.accounts;
    if (hint.last4) {
      const exact = accounts.find(
        (a) =>
          a.last4 === hint.last4 &&
          a.type === hint.type &&
          a.institution.toLowerCase() === hint.institution.toLowerCase(),
      );
      if (exact) return exact;
    }
    const byFp = accounts.find((a) => a.aliases?.includes(hint.fingerprint));
    if (byFp) return byFp;
    return accounts.find(
      (a) =>
        a.institution.toLowerCase() === hint.institution.toLowerCase() &&
        a.type === hint.type &&
        a.currency === hint.currency &&
        (!a.last4 || !hint.last4),
    );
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

  addTransactions(items: Omit<Transaction, 'id' | 'createdAt'>[]) {
    const existingKeys = this.buildExistingTxFingerprints();
    let added = 0;
    let skipped = 0;

    this.mutate((v) => {
      const now = new Date().toISOString();
      for (const item of items) {
        const hash =
          item.importedHash ||
          buildImportHash(item.date, item.amount, item.currency, item.merchant, item.direction, 1);

        if (existingKeys.has(hash)) {
          skipped++;
          continue;
        }
        // Also prevent duplicate against legacy un-directioned hash when occurrence is 1
        if (!hash.includes('#')) {
          const legacyKey = `${item.date}|${item.amount.toFixed(2)}|${item.currency}|${item.merchant
            .toLowerCase()
            .replace(/[^a-z0-9]/g, '')
            .slice(0, 28)}`;
          if (existingKeys.has(legacyKey)) {
            skipped++;
            continue;
          }
        }

        const id = crypto.randomUUID();
        v.transactions.unshift({
          ...item,
          importedHash: hash,
          id,
          createdAt: now,
        });
        existingKeys.add(hash);
        added++;

        // Auto-sync into subscription bucket if marked as subscription
        if (item.isSubscription || item.bucketId === 'subscriptions') {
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
      v.transactions.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
    });

    return { added, skipped };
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
        if (pattern.length >= 3) {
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
      v.transactions = v.transactions.filter((t) => !idSet.has(t.id));
    });
  }

  deleteTransaction(txId: string) {
    this.mutate((v) => {
      v.transactions = v.transactions.filter((t) => t.id !== txId);
    });
  }

  addBucket(bucket: Omit<Bucket, 'id'>): string | null {
    const slug = bucket.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '');
    if (!slug) return null;
    const baseId = bucket.parentId ? `${bucket.parentId}-${slug}` : slug;
    let finalId = baseId;

    this.mutate((v) => {
      let suffix = 2;
      while (v.buckets.some((b) => b.id === finalId)) {
        finalId = `${baseId}-${suffix++}`;
      }
      v.buckets.push({ ...bucket, id: finalId });
    });
    return finalId;
  }

  updateBucket(id: string, patch: Partial<Omit<Bucket, 'id'>>) {
    this.mutate((v) => {
      const b = v.buckets.find((item) => item.id === id);
      if (!b) return;
      Object.assign(b, patch);
    });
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
    if (id === 'other') return;
    const target = fallbackBucketId === id ? 'other' : fallbackBucketId;
    this.mutate((v) => {
      // Reassign any direct transactions or child subcategory transactions safely
      const childIds = new Set(v.buckets.filter((b) => b.parentId === id).map((b) => b.id));
      for (const tx of v.transactions) {
        if (tx.bucketId === id || childIds.has(tx.bucketId)) {
          tx.bucketId = target;
        }
        if (tx.extraBucketIds?.length) {
          tx.extraBucketIds = tx.extraBucketIds.filter((e) => e !== id && !childIds.has(e));
          if (tx.extraBucketIds.length === 0) tx.extraBucketIds = undefined;
        }
      }
      v.buckets = v.buckets.filter((b) => b.id !== id && b.parentId !== id);
    });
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

  upsertHoldings(incoming: Omit<InvestmentHolding, 'id' | 'updatedAt'>[]) {
    const now = new Date().toISOString();
    this.mutate((v) => {
      for (const h of incoming) {
        const idx = v.holdings.findIndex(
          (ex) =>
            ex.symbol.toLowerCase() === h.symbol.toLowerCase() &&
            ex.broker.toLowerCase() === h.broker.toLowerCase(),
        );
        if (idx >= 0) {
          v.holdings[idx] = { ...h, id: v.holdings[idx].id, updatedAt: now };
        } else {
          v.holdings.push({ ...h, id: crypto.randomUUID(), updatedAt: now });
        }
      }
    });
    this.recordNetWorthSnapshot();
  }

  deleteHolding(id: string) {
    this.mutate((v) => {
      v.holdings = v.holdings.filter((h) => h.id !== id);
    });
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
