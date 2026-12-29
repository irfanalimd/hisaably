import { describe, expect, it } from 'vitest';
import { createEmptyVault } from '../vault/defaults';
import {
  buildAiSetupPrompt,
  buildCaptureCategoryCatalog,
  buildCaptureReimbursement,
  matchesOwnUpiHandle,
  normalizeUpiRef,
  resolveCapturedCategory,
} from './captureInbox';

describe('Quick Capture inbox helpers', () => {
  const vault = createEmptyVault();

  it('resolves exact IDs, display names, everyday Indian aliases, and fallback rules', () => {
    expect(
      resolveCapturedCategory('groceries', 'Local Shop', '', 'debit', vault.buckets, []).bucketId,
    ).toBe('groceries');

    expect(
      resolveCapturedCategory('Dining Out', 'Corner Place', '', 'debit', vault.buckets, []).bucketId,
    ).toBe('food-dining');

    expect(
      resolveCapturedCategory('snacks', 'Random Stall', '', 'debit', vault.buckets, []).bucketId,
    ).toBe('food-dining');

    expect(
      resolveCapturedCategory('chai', 'Street Vendor', '', 'debit', vault.buckets, []).bucketId,
    ).toBe('beverages-coffee');

    expect(
      resolveCapturedCategory('kirana', 'Ramesh Store', '', 'debit', vault.buckets, []).bucketId,
    ).toBe('groceries');

    expect(
      resolveCapturedCategory('medical', 'Town Chemist', '', 'debit', vault.buckets, []).bucketId,
    ).toBe('health');

    expect(
      resolveCapturedCategory('auto', 'Commute', '', 'debit', vault.buckets, []).bucketId,
    ).toBe('transport');

    // No caption falls back to custom rules / built-in categorizer
    expect(
      resolveCapturedCategory(
        undefined,
        'Neighborhood Mart',
        '',
        'debit',
        vault.buckets,
        [{ pattern: 'neighborhood mart', bucketId: 'groceries' }],
      ).bucketId,
    ).toBe('groceries');
  });

  it('matches own UPI handles including bank-masked XX suffixes', () => {
    const handles = ['4321@oksbi', 'demo.user@okicici'];
    expect(matchesOwnUpiHandle('UPI/Self/XX4321@oksbi/UPI', 'xx4321@oksbi', handles)).toBe(true);
    expect(matchesOwnUpiHandle('Transfer', '••••4321@oksbi', handles)).toBe(true);
    expect(matchesOwnUpiHandle('Demo User', 'demo.user@okicici', handles)).toBe(true);
    expect(matchesOwnUpiHandle('Shopkeeper', 'xx9999@oksbi', handles)).toBe(false);
    expect(matchesOwnUpiHandle('Shopkeeper', 'xx4321@ybl', handles)).toBe(false);

    // Self-transfer overrides explicit caption/merchant classification
    expect(
      resolveCapturedCategory(
        'shopping',
        'Alex Transfer',
        '',
        'debit',
        vault.buckets,
        [],
        handles,
        'xx4321@oksbi',
      ).bucketId,
    ).toBe('transfers');
  });

  it('normalizes strict 12-digit UPI reference numbers', () => {
    expect(normalizeUpiRef('123456789012')).toBe('123456789012');
    expect(normalizeUpiRef('UTR 1234-5678-9012')).toBe('123456789012');
    expect(normalizeUpiRef('12345')).toBeUndefined();
    expect(normalizeUpiRef('12345678901234')).toBeUndefined();
  });

  it('builds a complete setup prompt with endpoint, token, and categories', () => {
    const catalog = buildCaptureCategoryCatalog(vault.buckets);
    const prompt = buildAiSetupPrompt({
      baseUrl: 'https://finance.example.com/',
      rawToken: 'hsb_cap_synthetic_token',
      categories: catalog,
      defaultCurrency: 'INR',
    });

    expect(prompt).toContain('https://finance.example.com/api/v1/capture');
    expect(prompt).toContain('Authorization Header: Bearer hsb_cap_synthetic_token');
    expect(prompt).toContain('upiRef');
    expect(prompt).toContain('owedBy');
    expect(prompt).toContain('owedAmount');
    expect(prompt).toContain('groceries');
    expect(prompt).toContain('health');
  });

  it('builds ReimbursementInfo from decrypted capture payloads safely', () => {
    expect(buildCaptureReimbursement({ owedBy: 'Alex' }, 600, 'debit')).toEqual({
      owedAmount: 600,
      counterparty: 'Alex',
      status: 'pending',
    });
    expect(buildCaptureReimbursement({ owedBy: ' Sam ', owedAmount: 800.456 }, 1200, 'debit')).toEqual({
      owedAmount: 800.46,
      counterparty: 'Sam',
      status: 'pending',
    });
    expect(buildCaptureReimbursement({ owedAmount: 900 }, 500, 'debit')).toEqual({
      owedAmount: 500,
      counterparty: 'Someone',
      status: 'pending',
    });
    expect(buildCaptureReimbursement({ owedBy: 'Alex', owedAmount: 500 }, 500, 'credit')).toBeUndefined();
    expect(buildCaptureReimbursement({}, 500, 'debit')).toBeUndefined();
  });
});
