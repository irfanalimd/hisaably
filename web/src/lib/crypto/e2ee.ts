import type { VaultData } from '../types';

export const DEFAULT_KDF_ITERATIONS = 310_000;

const enc = new TextEncoder();
const dec = new TextDecoder();

export function toBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function fromBase64(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function randomBytes(length: number): Uint8Array {
  const buf = new Uint8Array(length);
  crypto.getRandomValues(buf);
  return buf;
}

/**
 * Generates a human-readable 100-bit one-time recovery key (e.g. HSBR-A7K9-M2P4-...)
 */
export function generateRecoveryKey(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = randomBytes(20);
  let chars = '';
  for (let i = 0; i < bytes.length; i++) {
    chars += alphabet[bytes[i] % alphabet.length];
  }
  return `HSBR-${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}-${chars.slice(12, 16)}-${chars.slice(16, 20)}`;
}

export function normalizeRecoveryKey(input: string): string {
  return input.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/**
 * Derives two cryptographically independent 256-bit keys from a secret + salt via PBKDF2-SHA256:
 * - authVerifier: sent to server for login authentication (server hashes with bcrypt)
 * - kek: stays strictly in browser memory to wrap/unwrap the random 256-bit DEK
 */
export async function deriveSecretPair(
  secret: string,
  saltB64: string,
  iterations = DEFAULT_KDF_ITERATIONS,
): Promise<{ authVerifier: string; kek: CryptoKey }> {
  const salt = fromBase64(saltB64);
  const baseKey = await crypto.subtle.importKey('raw', enc.encode(secret), 'PBKDF2', false, [
    'deriveBits',
  ]);
  const bits = new Uint8Array(
    await crypto.subtle.deriveBits(
      {
        name: 'PBKDF2',
        salt: salt as BufferSource,
        iterations,
        hash: 'SHA-256',
      },
      baseKey,
      512,
    ),
  );

  const authHalf = bits.slice(0, 32);
  const kekHalf = bits.slice(32, 64);

  const kek = await crypto.subtle.importKey(
    'raw',
    kekHalf,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );

  return {
    authVerifier: toBase64(authHalf),
    kek,
  };
}

export async function generateDek(): Promise<CryptoKey> {
  return crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
}

export async function wrapDek(
  dek: CryptoKey,
  kek: CryptoKey,
): Promise<{ wrappedDek: string; wrappedDekIv: string }> {
  const rawDek = new Uint8Array(await crypto.subtle.exportKey('raw', dek));
  const iv = randomBytes(12);
  const encrypted = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv as BufferSource }, kek, rawDek),
  );
  return {
    wrappedDek: toBase64(encrypted),
    wrappedDekIv: toBase64(iv),
  };
}

export async function unwrapDek(
  wrappedDekB64: string,
  wrappedDekIvB64: string,
  kek: CryptoKey,
  extractable = false,
): Promise<CryptoKey> {
  const iv = fromBase64(wrappedDekIvB64);
  const ciphertext = fromBase64(wrappedDekB64);
  const rawDek = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: iv as BufferSource },
    kek,
    ciphertext as BufferSource,
  );
  return crypto.subtle.importKey('raw', rawDek, { name: 'AES-GCM', length: 256 }, extractable, [
    'encrypt',
    'decrypt',
  ]);
}

export async function createRegistrationCryptoBundle(
  password: string,
  initialVault: VaultData,
  iterations = DEFAULT_KDF_ITERATIONS,
) {
  const dek = await generateDek();
  const kdfSalt = toBase64(randomBytes(16));
  const recoverySalt = toBase64(randomBytes(16));
  const recoveryKey = generateRecoveryKey();

  const passPair = await deriveSecretPair(password, kdfSalt, iterations);
  const recPair = await deriveSecretPair(normalizeRecoveryKey(recoveryKey), recoverySalt, iterations);

  const wrappedByPass = await wrapDek(dek, passPair.kek);
  const wrappedByRec = await wrapDek(dek, recPair.kek);
  const encryptedVault = await encryptVault(dek, initialVault);

  return {
    dek,
    recoveryKey,
    kdfSalt,
    kdfIterations: iterations,
    authVerifier: passPair.authVerifier,
    wrappedDek: wrappedByPass.wrappedDek,
    wrappedDekIv: wrappedByPass.wrappedDekIv,
    recoverySalt,
    recoveryAuthVerifier: recPair.authVerifier,
    recoveryWrappedDek: wrappedByRec.wrappedDek,
    recoveryWrappedDekIv: wrappedByRec.wrappedDekIv,
    initialCiphertext: encryptedVault.ciphertext,
    initialIv: encryptedVault.iv,
    initialChecksum: encryptedVault.checksum,
  };
}

export async function encryptVault(
  dek: CryptoKey,
  vault: VaultData,
): Promise<{ ciphertext: string; iv: string; checksum: string }> {
  const iv = randomBytes(12);
  const plaintext = enc.encode(JSON.stringify(vault));
  const encrypted = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv as BufferSource }, dek, plaintext),
  );
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', encrypted));
  const checksum = Array.from(digest.slice(0, 12))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');

  return {
    ciphertext: toBase64(encrypted),
    iv: toBase64(iv),
    checksum,
  };
}

export async function decryptVault(
  dek: CryptoKey,
  ciphertextB64: string,
  ivB64: string,
): Promise<VaultData> {
  const iv = fromBase64(ivB64);
  const ciphertext = fromBase64(ciphertextB64);
  const plainBuf = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: iv as BufferSource },
    dek,
    ciphertext as BufferSource,
  );
  return JSON.parse(dec.decode(plainBuf)) as VaultData;
}
