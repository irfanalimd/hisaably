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

  const hasIciciDetailedTable =
    /transaction\s+remarks/i.test(headLower) &&
    (/withdrawal\s+amount\s*\(\s*inr\s*\)/i.test(headLower) ||
      /deposit\s+amount\s*\(\s*inr\s*\)/i.test(headLower) ||
      (/withdrawal\s+amount/i.test(headLower) &&
        /deposit\s+amount/i.test(headLower) &&
        /balance\s*\(\s*inr\s*\)/i.test(headLower)));

  const hasIciciSerialRemarks =
    /\b(?:s|sl)\.?\s*no\.?\b/i.test(headLower) &&
    /\btransaction\s+date\b/i.test(headLower) &&
    /\btransaction\s+remarks\b/i.test(headLower) &&
    (/\/ici[0-9a-f]{8,}/i.test(text) || /\binr\b|₹/i.test(text));

  if (hasIciciDetailedTable || hasIciciSerialRemarks) {
    return {
      kind: 'icici_statement',
      label: 'ICICI Bank Account',
      institution: 'ICICI Bank',
      accountType: 'savings',
      isCard: false,
    };
  }

  const hasIciciCardHeader =
    headLower.includes('amazon pay icici') ||
    ((/\b(?:coral|rubyx|sapphiro)\b/i.test(headLower) || /\bicici\b/i.test(headLower)) &&
      /\binr\b|₹/i.test(text) &&
      isCard) ||
    (/\bserno\.?\b/i.test(headLower) &&
      /\btransaction\s+details\b/i.test(headLower) &&
      /\breward\s+points?\b/i.test(headLower) &&
      /\binr\b|₹/i.test(text));

  if (hasIciciCardHeader) {
    return {
      kind: 'icici_statement',
      label: 'ICICI Credit Card',
      institution: 'ICICI Bank',
      accountType: 'credit_card',
      isCard: true,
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
