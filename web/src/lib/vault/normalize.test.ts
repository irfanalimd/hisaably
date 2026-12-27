import { describe, expect, it } from 'vitest';
import type { DetectedAccountHint } from '../parsers/types';
import { findMatchingAccountInList, normalizeVaultData } from './normalize';

describe('Vault Normalizer & Ecosystem Account Linking', () => {
  it('auto-heals CHASE CREDIT CRD EPAY and Online Realtime Transfer into transfers and links BofA/Chase/Robinhood cleanly without duplicates', () => {
    const legacyVault = {
      transactions: [
        {
          id: 'tx-epay',
          date: '2026-10-11',
          merchant: 'CHASE CREDIT CRD EPAY',
          amount: 650,
          currency: 'USD' as const,
          direction: 'debit' as const,
          bucketId: 'other',
          isSubscription: true,
          source: 'BofA Checking PDF',
          createdAt: '2026-10-11T00:00:00Z',
        },
        {
          id: 'tx-rt',
          date: '2026-10-29',
          merchant: 'Online Realtime Transfer To Bofa Checking 7825',
          amount: 2500,
          currency: 'USD' as const,
          direction: 'debit' as const,
          bucketId: 'other',
          source: 'Chase Checking PDF',
          createdAt: '2026-10-29T00:00:00Z',
        },
        {
          id: 'tx-sav-int',
          date: '2026-11-12',
          merchant: 'Interest Payment',
          amount: 0.02,
          currency: 'USD' as const,
          direction: 'credit' as const,
          bucketId: 'income-other',
          source: 'Chase Savings PDF',
          accountId: 'acc-chase-checking-usd', // Simulate older mislinked savings tx
          createdAt: '2026-11-12T00:00:00Z',
        },
        {
          id: 'tx-sapphire',
          date: '2026-07-02',
          merchant: 'Springhill Suites Reno',
          amount: 233.9,
          currency: 'USD' as const,
          direction: 'debit' as const,
          bucketId: 'travel',
          source: 'Chase Sapphire Preferred PDF',
          createdAt: '2026-07-02T00:00:00Z',
        },
        {
          id: 'tx-rh',
          date: '2026-12-23',
          merchant: "BJ's Wholesale Club",
          amount: 112.69,
          currency: 'USD' as const,
          direction: 'debit' as const,
          bucketId: 'groceries',
          source: 'Robinhood Gold Card CSV',
          createdAt: '2026-12-23T00:00:00Z',
        },
      ],
    };

    const normalized = normalizeVaultData(legacyVault);

    // 1. Auto-healed transfer transactions
    const epay = normalized.transactions.find((t) => t.id === 'tx-epay')!;
    expect(epay.bucketId).toBe('transfers');
    expect(epay.isSubscription).toBe(false);

    const rt = normalized.transactions.find((t) => t.id === 'tx-rt')!;
    expect(rt.bucketId).toBe('transfers');

    // 2. Clean distinct accounts created for BofA Checking, Chase Checking, Chase Savings, Chase Sapphire Preferred, Robinhood Gold Card
    expect(normalized.accounts).toHaveLength(5);

    const chaseChkAcc = normalized.accounts.find((a) => a.institution === 'Chase' && a.type === 'checking')!;
    const chaseSavAcc = normalized.accounts.find((a) => a.institution === 'Chase' && a.type === 'savings')!;
    const chaseCardAcc = normalized.accounts.find((a) => a.institution === 'Chase' && a.type === 'credit_card')!;
    const rhAcc = normalized.accounts.find((a) => a.institution === 'Robinhood' && a.type === 'credit_card')!;

    expect(chaseSavAcc.name).toBe('Chase Savings');
    expect(chaseCardAcc.name).toBe('Chase Sapphire Preferred');
    expect(rhAcc.name).toBe('Robinhood Gold Card');

    // Savings tx healed off Chase Checking onto Chase Savings
    expect(normalized.transactions.find((t) => t.id === 'tx-sav-int')!.accountId).toBe(chaseSavAcc.id);
    expect(normalized.transactions.find((t) => t.id === 'tx-sapphire')!.accountId).toBe(chaseCardAcc.id);
    expect(normalized.transactions.find((t) => t.id === 'tx-rh')!.accountId).toBe(rhAcc.id);

    // 3. Re-normalizing is strictly idempotent (zero duplicate accounts)
    const reNormalized = normalizeVaultData(normalized);
    expect(reNormalized.accounts).toHaveLength(5);

    // 4. Subsequent statement import hints match existing accounts cleanly without duplicating
    const hints: DetectedAccountHint[] = [
      {
        institution: 'Chase',
        suggestedName: 'Chase Total Checking ···3931',
        type: 'checking',
        last4: '3931',
        currency: 'USD',
        fingerprint: 'chase:checking:3931',
      },
      {
        institution: 'Chase',
        suggestedName: 'Chase Savings ···3997',
        type: 'savings',
        last4: '3997',
        currency: 'USD',
        fingerprint: 'chase:savings:3997',
      },
      {
        institution: 'Chase',
        suggestedName: 'Chase Sapphire Preferred ···0049',
        type: 'credit_card',
        last4: '0049',
        currency: 'USD',
        fingerprint: 'chase:credit_card:0049',
      },
      {
        institution: 'Robinhood',
        suggestedName: 'Robinhood Gold Card',
        type: 'credit_card',
        currency: 'USD',
        fingerprint: 'robinhood:credit_card:default',
      },
    ];

    expect(findMatchingAccountInList(normalized.accounts, hints[0])?.id).toBe(chaseChkAcc.id);
    expect(findMatchingAccountInList(normalized.accounts, hints[1])?.id).toBe(chaseSavAcc.id);
    expect(findMatchingAccountInList(normalized.accounts, hints[2])?.id).toBe(chaseCardAcc.id);
    expect(findMatchingAccountInList(normalized.accounts, hints[3])?.id).toBe(rhAcc.id);
  });

  it('auto-heals misclassified BofA Savings (previously typed as Checking) and merges orphan BofA Checking into 3 clean BofA accounts', () => {
    const brokenBofaVault = {
      accounts: [
        {
          id: 'acc-bofa-orphan',
          name: 'BofA Checking',
          institution: 'Bank of America',
          type: 'checking' as const,
          currency: 'USD' as const,
          color: '#10B981',
          aliases: ['BofA Checking PDF', 'bankofamerica:checking:default'],
          includeInNetWorth: true,
          createdAt: '2026-01-01T00:00:00Z',
          updatedAt: '2026-01-01T00:00:00Z',
        },
        {
          id: 'acc-bofa-7825',
          name: 'BofA Checking ···7825',
          institution: 'Bank of America',
          type: 'checking' as const,
          last4: '7825',
          currency: 'USD' as const,
          color: '#10B981',
          currentBalance: 2128.82,
          balanceAsOf: '2026-06-09',
          aliases: ['bankofamerica:checking:7825'],
          includeInNetWorth: true,
          createdAt: '2026-01-01T00:00:00Z',
          updatedAt: '2026-06-09T00:00:00Z',
        },
        {
          id: 'acc-bofa-7854-wrong',
          name: 'BofA Checking ···7854',
          institution: 'Bank of America',
          type: 'checking' as const,
          last4: '7854',
          currency: 'USD' as const,
          color: '#10B981',
          currentBalance: 4982.24,
          balanceAsOf: '2026-06-16',
          aliases: ['bankofamerica:checking:7854'],
          includeInNetWorth: true,
          createdAt: '2026-01-01T00:00:00Z',
          updatedAt: '2026-06-16T00:00:00Z',
        },
        {
          id: 'acc-bofa-card-1753',
          name: 'BofA Credit Card ···1753',
          institution: 'Bank of America',
          type: 'credit_card' as const,
          last4: '1753',
          currency: 'USD' as const,
          color: '#3B82F6',
          currentBalance: 56.49,
          balanceAsOf: '2026-06-17',
          aliases: ['bankofamerica:credit_card:1753'],
          includeInNetWorth: true,
          createdAt: '2026-01-01T00:00:00Z',
          updatedAt: '2026-06-17T00:00:00Z',
        },
      ],
      transactions: [
        {
          id: 'tx-chk-1',
          date: '2026-05-26',
          merchant: 'Online Banking transfer to SAV 7854',
          note: 'Online Banking transfer to SAV 7854 Confirmation# 827559851',
          amount: 3800,
          currency: 'USD' as const,
          direction: 'debit' as const,
          bucketId: 'transfers',
          isSubscription: false,
          source: 'BofA Checking PDF',
          accountId: 'acc-bofa-7825',
          createdAt: '2026-05-26T00:00:00Z',
        },
        {
          id: 'tx-orphan-1',
          date: '2026-05-22',
          merchant: 'Acme Payroll',
          amount: 1931.65,
          currency: 'USD' as const,
          direction: 'credit' as const,
          bucketId: 'income-salary',
          isSubscription: false,
          source: 'BofA Checking PDF',
          accountId: 'acc-bofa-orphan',
          createdAt: '2026-05-22T00:00:00Z',
        },
        {
          id: 'tx-sav-1',
          date: '2026-06-16',
          merchant: 'Interest Earned',
          amount: 0.13,
          currency: 'USD' as const,
          direction: 'credit' as const,
          bucketId: 'income-other',
          isSubscription: false,
          source: 'BofA Checking PDF',
          accountId: 'acc-bofa-7854-wrong',
          createdAt: '2026-06-16T00:00:00Z',
        },
      ],
    };

    const healed = normalizeVaultData(brokenBofaVault);
    const bofa = healed.accounts.filter((a) => a.institution === 'Bank of America');
    expect(bofa).toHaveLength(3);

    const chk = bofa.find((a) => a.type === 'checking')!;
    const sav = bofa.find((a) => a.type === 'savings')!;
    const card = bofa.find((a) => a.type === 'credit_card')!;

    expect(chk.last4).toBe('7825');
    expect(sav.last4).toBe('7854');
    expect(sav.name).toBe('BofA Savings ···7854');
    expect(card.last4).toBe('1753');

    // Orphan checking tx reassigned to numbered checking account
    expect(healed.transactions.find((t) => t.id === 'tx-orphan-1')!.accountId).toBe(chk.id);
    // Savings tx remains on healed savings account
    expect(healed.transactions.find((t) => t.id === 'tx-sav-1')!.accountId).toBe(sav.id);
  });
});
