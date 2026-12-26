import { describe, expect, it } from 'vitest';
import {
  createRegistrationCryptoBundle,
  decryptVault,
  deriveSecretPair,
  encryptVault,
  normalizeRecoveryKey,
  unwrapDek,
} from './e2ee';
import { createEmptyVault } from '../vault/defaults';

describe('Zero-Knowledge E2EE Vault Crypto', () => {
  it('encrypts, decrypts, and recovers DEK via one-time recovery key', async () => {
    const vault = createEmptyVault();
    vault.transactions.push({
      id: 'tx-1',
      date: '2026-10-14',
      merchant: 'Blue Tokai Coffee',
      amount: 340,
      currency: 'INR',
      direction: 'debit',
      bucketId: 'beverages',
      source: 'GPay',
      createdAt: '2026-10-14T10:00:00Z',
    });

    const bundle = await createRegistrationCryptoBundle('Correct-Horse-42!', vault, 100_000);
    expect(bundle.recoveryKey).toMatch(/^HSBR-[A-Z0-9]{4}-/);
    expect(bundle.initialCiphertext).not.toContain('Blue Tokai');

    // Login path: password -> unwrap DEK -> decrypt vault
    const passPair = await deriveSecretPair('Correct-Horse-42!', bundle.kdfSalt, 100_000);
    expect(passPair.authVerifier).toBe(bundle.authVerifier);
    const dekFromPass = await unwrapDek(bundle.wrappedDek, bundle.wrappedDekIv, passPair.kek);
    const decrypted = await decryptVault(dekFromPass, bundle.initialCiphertext, bundle.initialIv);
    expect(decrypted.transactions[0].merchant).toBe('Blue Tokai Coffee');
    expect(decrypted.transactions[0].amount).toBe(340);

    // Wrong password must fail to unwrap DEK
    const badPair = await deriveSecretPair('WrongPassword!', bundle.kdfSalt, 100_000);
    await expect(
      unwrapDek(bundle.wrappedDek, bundle.wrappedDekIv, badPair.kek),
    ).rejects.toThrow();

    // Recovery path: one-time recovery key -> unwrap same DEK -> decrypt updated vault
    vault.transactions.push({
      id: 'tx-2',
      date: '2026-10-15',
      merchant: 'Swiggy',
      amount: 520,
      currency: 'INR',
      direction: 'debit',
      bucketId: 'food',
      source: 'PhonePe',
      createdAt: '2026-10-15T12:00:00Z',
    });
    const updatedEnc = await encryptVault(dekFromPass, vault);

    const recPair = await deriveSecretPair(
      normalizeRecoveryKey(bundle.recoveryKey),
      bundle.recoverySalt,
      100_000,
    );
    expect(recPair.authVerifier).toBe(bundle.recoveryAuthVerifier);
    const dekFromRecovery = await unwrapDek(
      bundle.recoveryWrappedDek,
      bundle.recoveryWrappedDekIv,
      recPair.kek,
    );
    const recoveredVault = await decryptVault(dekFromRecovery, updatedEnc.ciphertext, updatedEnc.iv);
    expect(recoveredVault.transactions).toHaveLength(2);
    expect(recoveredVault.transactions[1].merchant).toBe('Swiggy');
  });
});
