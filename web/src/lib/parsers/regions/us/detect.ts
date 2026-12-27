import type { AccountType } from '../../../types';
import type { BankDetectionMeta } from '../../shared/statementUtils';

/**
 * PROTECTED US INSTITUTION DETECTION (see repository AGENTS.md).
 * Do NOT modify when adding non-US (e.g., Indian) bank/card parsers.
 */
export function detectUSPriorityBankKind(
  headLower: string,
  lower: string,
  isCard: boolean,
): BankDetectionMeta | null {
  if (
    isCard &&
    (headLower.includes('robinhood gold card') ||
      headLower.includes('robinhood credit') ||
      (headLower.includes('robinhood') && lower.includes('coastal community')))
  ) {
    return {
      kind: 'robinhood_card_statement',
      label: 'Robinhood Gold Card',
      institution: 'Robinhood',
      accountType: 'credit_card',
      isCard: true,
    };
  }
  return null;
}

export function detectUSBankKind(
  headLower: string,
  lower: string,
  isCard: boolean,
  isSavings: boolean,
): BankDetectionMeta | null {
  if (
    headLower.includes('jpmorgan chase') ||
    headLower.includes('chase.com') ||
    headLower.includes('chase total checking') ||
    headLower.includes('chase savings') ||
    headLower.includes('consolidated balance summary') ||
    headLower.includes('ultimate rewards') ||
    headLower.includes('sapphire preferred') ||
    headLower.includes('sapphire reserve') ||
    headLower.includes('freedom unlimited') ||
    headLower.includes('freedom flex')
  ) {
    let label = isCard ? 'Chase Credit Card' : isSavings ? 'Chase Savings' : 'Chase Checking';
    if (isCard) {
      if (lower.includes('sapphire preferred')) label = 'Chase Sapphire Preferred';
      else if (lower.includes('sapphire reserve')) label = 'Chase Sapphire Reserve';
      else if (lower.includes('freedom unlimited')) label = 'Chase Freedom Unlimited';
      else if (lower.includes('freedom flex')) label = 'Chase Freedom Flex';
    }
    return {
      kind: 'chase_statement',
      label,
      institution: 'Chase',
      accountType: isCard ? 'credit_card' : isSavings ? 'savings' : 'checking',
      isCard,
    };
  }

  if (
    headLower.includes('bank of america') ||
    headLower.includes('bankofamerica.com') ||
    headLower.includes('safebalance banking') ||
    headLower.includes('bofa rewards') ||
    lower.includes('bank of america') ||
    lower.includes('bankofamerica.com') ||
    lower.includes('safebalance banking') ||
    lower.includes('bkofamerica') ||
    (isCard && lower.includes('new balance total') && lower.includes('total credit line')) ||
    (lower.includes('deposits and other additions') && lower.includes('withdrawals and other subtractions'))
  ) {
    const accountType: AccountType = isCard ? 'credit_card' : isSavings ? 'savings' : 'checking';
    const label = isCard
      ? 'BofA Credit Card'
      : isSavings
        ? 'BofA Savings'
        : 'BofA Checking';
    return {
      kind: 'bofa_statement',
      label,
      institution: 'Bank of America',
      accountType,
      isCard,
    };
  }

  if (
    lower.includes('jpmorgan chase') ||
    lower.includes('chase.com') ||
    lower.includes('sapphire') ||
    lower.includes('freedom unlimited') ||
    lower.includes('freedom flex')
  ) {
    let label = isCard ? 'Chase Credit Card' : isSavings ? 'Chase Savings' : 'Chase Checking';
    if (isCard) {
      if (lower.includes('sapphire preferred')) label = 'Chase Sapphire Preferred';
      else if (lower.includes('sapphire reserve')) label = 'Chase Sapphire Reserve';
      else if (lower.includes('freedom unlimited')) label = 'Chase Freedom Unlimited';
      else if (lower.includes('freedom flex')) label = 'Chase Freedom Flex';
    }
    return {
      kind: 'chase_statement',
      label,
      institution: 'Chase',
      accountType: isCard ? 'credit_card' : isSavings ? 'savings' : 'checking',
      isCard,
    };
  }

  if (lower.includes('american express') || /\bamex\b/.test(lower)) {
    return {
      kind: 'generic_bank_statement',
      label: 'Amex Credit Card',
      institution: 'American Express',
      accountType: 'credit_card',
      isCard: true,
    };
  }
  if (lower.includes('apple card') || lower.includes('goldman sachs bank usa')) {
    return {
      kind: 'generic_bank_statement',
      label: 'Apple Card',
      institution: 'Apple',
      accountType: 'credit_card',
      isCard: true,
    };
  }
  if (lower.includes('capital one')) {
    return {
      kind: 'generic_bank_statement',
      label: isCard ? 'Capital One Card' : 'Capital One Bank',
      institution: 'Capital One',
      accountType: isCard ? 'credit_card' : 'checking',
      isCard,
    };
  }
  if (lower.includes('citibank') || lower.includes('citi.com')) {
    return {
      kind: 'generic_bank_statement',
      label: isCard ? 'Citi Credit Card' : 'Citi Bank',
      institution: 'Citi',
      accountType: isCard ? 'credit_card' : 'checking',
      isCard,
    };
  }
  if (lower.includes('discover.com') || lower.includes('discover card')) {
    return {
      kind: 'generic_bank_statement',
      label: 'Discover Card',
      institution: 'Discover',
      accountType: 'credit_card',
      isCard: true,
    };
  }

  return null;
}
