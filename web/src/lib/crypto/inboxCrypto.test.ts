import { describe, expect, it } from 'vitest';
import { generateInboxKeypair, sealInboxPayload, unsealInboxPayload } from './inboxCrypto';

describe('Sealed Quick Capture Inbox Crypto', () => {
  it('generates RSA-OAEP keypair, seals and unseals payload, and rejects wrong key or AAD', async () => {
    const alice = await generateInboxKeypair();
    const bob = await generateInboxKeypair();
    const userId = '11111111-2222-3333-4444-555555555555';

    const sample = {
      schema: 'hisaably-capture-v1',
      date: '2026-12-28',
      merchant: 'Sample Kirana Store',
      amount: 320.5,
      currency: 'INR',
      direction: 'debit',
      category: 'groceries',
      upiRef: '123456789012',
    };

    const sealed = await sealInboxPayload(alice.publicKeySpki, userId, sample);
    expect(sealed.ciphertext).not.toContain('Kirana');

    const unsealed = await unsealInboxPayload<typeof sample>(alice.privateKeyPkcs8, userId, sealed);
    expect(unsealed).toEqual(sample);

    await expect(
      unsealInboxPayload(bob.privateKeyPkcs8, userId, sealed),
    ).rejects.toThrow();

    await expect(
      unsealInboxPayload(alice.privateKeyPkcs8, '99999999-2222-3333-4444-555555555555', sealed),
    ).rejects.toThrow();
  });
});
