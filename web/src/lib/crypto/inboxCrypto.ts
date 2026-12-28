import { fromBase64, toBase64 } from './e2ee';

const enc = new TextEncoder();
const dec = new TextDecoder();

export interface InboxKeypair {
  publicKeySpki: string;
  privateKeyPkcs8: string;
}

export interface SealedEnvelope {
  wrappedKey: string;
  iv: string;
  ciphertext: string;
}

/**
 * Generates an RSA-OAEP (2048-bit, SHA-256) keypair for the sealed Quick Capture inbox.
 * The SPKI public key is uploaded to the server so external capture webhooks can encrypt
 * new items without ever holding read access. The PKCS8 private key lives exclusively
 * inside the user's E2EE vault.
 */
export async function generateInboxKeypair(): Promise<InboxKeypair> {
  const pair = await crypto.subtle.generateKey(
    {
      name: 'RSA-OAEP',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['encrypt', 'decrypt'],
  );
  const spki = new Uint8Array(await crypto.subtle.exportKey('spki', pair.publicKey));
  const pkcs8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey));
  return {
    publicKeySpki: toBase64(spki),
    privateKeyPkcs8: toBase64(pkcs8),
  };
}

/**
 * Hybrid-encrypts a payload using RSA-OAEP-SHA256 + AES-256-GCM matching Go's `capture.SealPayload`.
 */
export async function sealInboxPayload(
  publicKeySpki: string,
  userId: string,
  payload: unknown,
): Promise<SealedEnvelope> {
  const pubKey = await crypto.subtle.importKey(
    'spki',
    fromBase64(publicKeySpki) as BufferSource,
    { name: 'RSA-OAEP', hash: 'SHA-256' },
    false,
    ['encrypt'],
  );
  const aesKeyBytes = new Uint8Array(32);
  crypto.getRandomValues(aesKeyBytes);
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);

  const aesKey = await crypto.subtle.importKey(
    'raw',
    aesKeyBytes as BufferSource,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt'],
  );
  const plaintext = enc.encode(JSON.stringify(payload));
  const aad = enc.encode(userId);
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: iv as BufferSource, additionalData: aad as BufferSource },
      aesKey,
      plaintext as BufferSource,
    ),
  );
  const wrappedKey = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'RSA-OAEP' }, pubKey, aesKeyBytes as BufferSource),
  );
  aesKeyBytes.fill(0);

  return {
    wrappedKey: toBase64(wrappedKey),
    iv: toBase64(iv),
    ciphertext: toBase64(ciphertext),
  };
}

/**
 * Unseals a hybrid-encrypted inbox envelope using the user's RSA-OAEP private key
 * and verifies AES-GCM AAD bound to `userId`.
 */
export async function unsealInboxPayload<T>(
  privateKeyPkcs8: string,
  userId: string,
  sealed: SealedEnvelope,
): Promise<T> {
  const privKey = await crypto.subtle.importKey(
    'pkcs8',
    fromBase64(privateKeyPkcs8) as BufferSource,
    { name: 'RSA-OAEP', hash: 'SHA-256' },
    false,
    ['decrypt'],
  );
  const rawAesKey = new Uint8Array(
    await crypto.subtle.decrypt(
      { name: 'RSA-OAEP' },
      privKey,
      fromBase64(sealed.wrappedKey) as BufferSource,
    ),
  );
  const aesKey = await crypto.subtle.importKey(
    'raw',
    rawAesKey as BufferSource,
    { name: 'AES-GCM', length: 256 },
    false,
    ['decrypt'],
  );
  rawAesKey.fill(0);

  const aad = enc.encode(userId);
  const plainBuf = await crypto.subtle.decrypt(
    {
      name: 'AES-GCM',
      iv: fromBase64(sealed.iv) as BufferSource,
      additionalData: aad as BufferSource,
    },
    aesKey,
    fromBase64(sealed.ciphertext) as BufferSource,
  );
  return JSON.parse(dec.decode(plainBuf)) as T;
}
