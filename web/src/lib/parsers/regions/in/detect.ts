import type { BankDetectionMeta } from '../../shared/statementUtils';

/**
 * INDIA INSTITUTION DETECTION (see repository AGENTS.md).
 * Add new Indian banks & credit cards (HDFC, Axis, Kotak, IDFC First, RuPay, etc.) here.
 * Keep detection anchored to `headLower` and/or INR/IFSC signals so US bank statements
 * are never misclassified as Indian statements.
 */
export function detectIndianPrimaryBankKind(
  headLower: string,
  text: string,
  isCard: boolean,
): BankDetectionMeta | null {
  if (
    headLower.includes('state bank of india') ||
    headLower.includes('sbi card') ||
    headLower.includes('onlinesbi') ||
    headLower.includes('sbin0') ||
    (/\bsbi\b/.test(headLower) && /₹|\binr\b|\brs\.?\b|ifsc/i.test(text))
  ) {
    return {
      kind: 'sbi_statement',
      label: isCard ? 'SBI Credit Card' : 'SBI Bank Account',
      institution: 'SBI',
      accountType: isCard ? 'credit_card' : 'savings',
      isCard,
    };
  }

  if (
    headLower.includes('icici bank') ||
    headLower.includes('icic0') ||
    (/\bicici\b/.test(headLower) && /₹|\binr\b|\brs\.?\b|ifsc/i.test(text))
  ) {
    return {
      kind: 'icici_statement',
      label: isCard ? 'ICICI Credit Card' : 'ICICI Bank Account',
      institution: 'ICICI Bank',
      accountType: isCard ? 'credit_card' : 'savings',
      isCard,
    };
  }

  return null;
}

export function detectIndianFallbackBankKind(
  lower: string,
  isCard: boolean,
): BankDetectionMeta | null {
  if (lower.includes('hdfc bank')) {
    return {
      kind: 'generic_bank_statement',
      label: isCard ? 'HDFC Credit Card' : 'HDFC Bank',
      institution: 'HDFC Bank',
      accountType: isCard ? 'credit_card' : 'savings',
      isCard,
    };
  }
  return null;
}
