import type { InvestmentActivity, InvestmentHolding, ReimbursementInfo, Transaction } from '../types';
import { cleanMerchantName } from '../parsers/categorizer';

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const OCCURRENCE_SUFFIX_RE = /#(\d+)$/;

const US_STATE_CODES = new Set([
  'al','ak','az','ar','ca','co','ct','de','fl','ga','hi','id','il','in','ia','ks','ky','la','me','md',
  'ma','mi','mn','ms','mo','mt','ne','nv','nh','nj','nm','ny','nc','nd','oh','or','pa','ri','sc',
  'sd','tn','tx','ut','vt','va','wa','wv','wi','wy','dc',
]);

/**
 * Generic single words / payment rails / cities that must NEVER independently match two different
 * merchants or P2P recipients (e.g. "Zelle Payment To Alice" vs "Zelle Payment To Bob",
 * "Coffee" vs "Blue Bottle Coffee", "Delta" vs "Delta Dental", "Boston Medical Center" vs
 * "Cambridge Medical Center").
 */
const GENERIC_MERCHANT_STOPWORDS = new Set([
  'coffee', 'cafe', 'chai', 'pizza', 'burger', 'burgers', 'sushi', 'taco', 'tacos',
  'market', 'markets', 'foods', 'grocery', 'supermarket', 'store', 'stores', 'shop',
  'grill', 'kitchen', 'diner', 'bistro', 'bakery', 'restaurant', 'dining', 'deli',
  'hotel', 'hotels', 'inn', 'suites', 'motel', 'resort', 'travel', 'airline', 'airways',
  'transit', 'parking', 'fuel', 'station', 'energy', 'pharmacy', 'clinic', 'health',
  'dental', 'medical', 'hospital', 'center', 'centre', 'bank', 'banking', 'credit',
  'debit', 'card', 'payment', 'payments', 'transfer', 'transfers', 'deposit', 'deposits',
  'withdrawal', 'refund', 'charge', 'billing', 'bill', 'service', 'services', 'online',
  'mobile', 'order', 'purchase', 'check', 'payroll', 'salary', 'bonus', 'interest',
  'dividend', 'annual', 'monthly', 'subscription', 'membership', 'auto', 'insurance',
  'electric', 'water', 'utility', 'wireless', 'internet', 'chase', 'bofa', 'america',
  'american', 'robinhood', 'wells', 'fargo', 'capital', 'citi', 'zelle', 'venmo',
  'paypal', 'cashapp', 'ach', 'wire', 'green', 'whole', 'delta', 'state', 'united',
  'first', 'national', 'city', 'county', 'group', 'partners', 'associates', 'company',
  'express', 'direct', 'global', 'digital', 'tech', 'solutions', 'systems', 'retail',
  'com', 'net', 'org', 'www', 'boston', 'quincy', 'cambridge', 'somerville', 'brookline',
  'newton', 'burlington', 'braintree', 'seattle', 'chicago', 'austin', 'denver', 'miami',
  'francisco', 'angeles', 'york', 'india', 'bangalore', 'mumbai', 'delhi', 'chennai',
  'hyderabad', 'pune',
]);

function parseUtcDayNumber(iso: string): number | null {
  const m = ISO_DATE_RE.exec(iso);
  if (!m) return null;
  return Math.floor(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 86_400_000);
}

export function isSplitTransactionHash(hash?: string): boolean {
  return Boolean(hash && /\|split-\d+/i.test(hash));
}

function stripSplitSuffix(hash: string): string {
  return hash.replace(/(?:\|split-\d+)+$/i, '');
}

function parseHashOccurrence(hash?: string): { base: string; occ: number } | null {
  if (!hash) return null;
  const trimmed = hash.trim();
  if (!trimmed) return null;
  const match = OCCURRENCE_SUFFIX_RE.exec(trimmed);
  if (match) {
    const occ = Number(match[1]);
    return { base: trimmed.slice(0, match.index), occ: Number.isFinite(occ) && occ >= 1 ? occ : 1 };
  }
  return { base: trimmed, occ: 1 };
}

const EXPLICIT_PENDING_NOTE_RE = /(?:^|[·(\s,])pending(?:$|[·)\s,])/i;
const NON_STATUS_PENDING_PHRASE_RE =
  /\b(?:refund|dispute|return|reimbursement|credit|claim|approval|settlement|delivery|shipping)\s+pending\b/i;

export function isPendingTransaction(
  tx: Pick<Transaction, 'note'> & { status?: 'posted' | 'pending' },
): boolean {
  if (tx.status === 'pending') return true;
  if (tx.status === 'posted') return false;
  const note = tx.note || '';
  if (!note || !EXPLICIT_PENDING_NOTE_RE.test(note)) return false;
  if (NON_STATUS_PENDING_PHRASE_RE.test(note)) return false;
  return true;
}

function stripPendingFromNote(note?: string): string | undefined {
  if (!note) return undefined;
  if (NON_STATUS_PENDING_PHRASE_RE.test(note)) {
    return note.trim() || undefined;
  }
  const cleaned = note
    .replace(/\s*·\s*\bpending(?:\s+(?:charge|authorization|auth|transaction))?\b\s*(?=·|$)/gi, '')
    .replace(/^\s*\bpending(?:\s+(?:charge|authorization|auth|transaction))?\b\s*·?\s*/gi, '')
    .replace(/\s*\(\s*pending\s*\)\s*/gi, ' ')
    .replace(/\s*\bpending\s+charge\b\s*/gi, ' ')
    .replace(/\s{2,}/g, ' ')
    .replace(/^·\s*|\s*·$/g, '')
    .trim();
  return cleaned || undefined;
}

/**
 * Returns true ONLY when two transactions are genuinely distinct multi-occurrence charges
 * from the exact same statement batch (e.g., two $500 Robinhood deposits or two $2.40 MBTA
 * rides on the same day with `#1` vs `#2` occurrence hashes from the same source).
 */
export function isIntentionalSameBatchOccurrence(a: Transaction, b: Transaction): boolean {
  if (a.date !== b.date) return false;
  if ((a.source || '').toLowerCase() !== (b.source || '').toLowerCase()) return false;
  const pa = parseHashOccurrence(a.importedHash);
  const pb = parseHashOccurrence(b.importedHash);
  if (!pa || !pb) return false;
  return pa.base === pb.base && pa.occ !== pb.occ;
}

/**
 * Produces a normalized canonical core merchant string by stripping processor prefixes,
 * order codes, store/terminal numbers, trailing US state codes, phone numbers, and noise words so
 * "HALAL EATZ BURLINGTON MA" and "Halal Eatz", "APPLE.COM/BILL 866-712-7753 CA" and "Apple",
 * and "AMZN MKTP US*AB12CD" and "Amazon.com" match cleanly — without mangling real words like "Retail".
 */
export function canonicalMerchantCore(merchant: string): string {
  const cleaned = cleanMerchantName(merchant)
    .toLowerCase()
    .replace(/^refund:\s*/i, '')
    .replace(/['’]/g, '') // "BJ's" -> "bjs", "Dave's" -> "daves", "Trader Joe's" -> "trader joes"
    .replace(/\b\d{3}[-.\s]?\d{3}[-.\s]?\d{4}\b/g, ' ') // phone numbers
    .replace(/#\s*[a-z0-9-]+/gi, ' ') // store numbers (#0017, #9353)
    .replace(/\bamzn\.com\/bill(?:\s*[a-z]{2})?\b/gi, 'amazon')
    .replace(/\bamazon\.com(?:\/[a-z0-9.-]*)?\b/gi, 'amazon')
    .replace(/\bapple\.com\/bill(?:\s*[a-z]{2})?\b/gi, 'apple')
    .replace(/\bwww\.[a-z0-9.-]+\b/gi, ' ')
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/\bamzn\b/gi, 'amazon')
    .replace(/\*[a-z0-9-]+/gi, ' ') // strip processor/order codes right after `*` (e.g. *AB12CD, *9O17Y8SF3)
    .replace(/\bamazon\s+reta\b/gi, 'amazon') // "AMAZON RETA* VG6YD9N23" -> "amazon"
    .replace(/\bmktpl?\b/gi, ' ')
    .replace(/\b[a-z]{2}\d[a-z0-9]{4,}\b/gi, ' ') // standalone alphanumeric order codes
    .replace(/\b\d{4,}\b/g, ' ') // standalone terminal / store IDs (MBTA-7022, CVS 0412)
    .replace(/\b(inc|llc|corp|co|store|online|order|purchase|pmts|us|bill|com)\b/gi, ' ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const words = cleaned.split(' ').filter(Boolean);
  while (words.length >= 2 && US_STATE_CODES.has(words[words.length - 1])) {
    words.pop();
  }
  return words.join(' ').trim();
}

export function merchantCompactKey(merchant: string): string {
  return canonicalMerchantCore(merchant).replace(/\s+/g, '');
}

/**
 * Checks whether two merchant strings refer to the same underlying merchant across
 * CSV, PDF, OCR, or historical parser versions.
 * Returns a similarity score in [0, 1] (0 = not equivalent, 1 = exact match).
 */
export function merchantEquivalenceScore(merchantA: string, merchantB: string): number {
  const rawA = merchantA.toLowerCase().replace(/[^a-z0-9]/g, '');
  const rawB = merchantB.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!rawA || !rawB) return 0;
  if (rawA === rawB) return 1.0;

  const coreA = canonicalMerchantCore(merchantA);
  const coreB = canonicalMerchantCore(merchantB);
  const compactA = coreA.replace(/\s+/g, '');
  const compactB = coreB.replace(/\s+/g, '');
  if (!compactA || !compactB) return 0;
  if (compactA === compactB) return 0.96;

  const wordsA = coreA.split(' ').filter(Boolean);
  const wordsB = coreB.split(' ').filter(Boolean);
  const shorterCompact = compactA.length <= compactB.length ? compactA : compactB;
  const longerCompact = compactA.length <= compactB.length ? compactB : compactA;
  const shorterWords = compactA.length <= compactB.length ? wordsA : wordsB;
  const longerWords = compactA.length <= compactB.length ? wordsB : wordsA;

  // Multi-word prefix / word-boundary containment (e.g. "halal eatz" inside "halal eatz burlington",
  // "stop shop" inside "stopshop quincy", "halal eatz" inside "doordash halaleatz").
  if (shorterWords.length >= 2 && shorterCompact.length >= 5) {
    if (longerCompact.startsWith(shorterCompact)) {
      return 0.88;
    }
    for (let k = 0; k < longerWords.length; k++) {
      const suffixCompact = longerWords.slice(k).join('');
      if (suffixCompact.startsWith(shorterCompact)) {
        return 0.86;
      }
    }
  }

  // Single-word distinctive brand match: require EXACT word boundary match (never raw substring!)
  // so "Apple" matches "APPLE.COM/BILL" ("apple") while NEVER matching "Applebees" or "Pineapple"!
  if (
    shorterWords.length === 1 &&
    shorterWords[0].length >= 3 &&
    !GENERIC_MERCHANT_STOPWORDS.has(shorterWords[0]) &&
    longerWords[0] === shorterWords[0]
  ) {
    const second = longerWords[1] ?? '';
    if (
      shorterWords[0] !== 'uber' &&
      !['eats', 'fuel', 'gas', 'optical', 'pharmacy', 'travel', 'one', 'bank', 'card'].includes(second)
    ) {
      return 0.85;
    }
  }

  // Token overlap (e.g., "berkshire grey i payroll" vs "berkshire grey payroll",
  // "BJ's Wholesale Club" vs "BJ's Wholesale Quincy")
  const tokensA = new Set(wordsA.filter((w) => w.length >= 3));
  const tokensB = new Set(wordsB.filter((w) => w.length >= 3));
  if (tokensA.size === 0 || tokensB.size === 0) return 0;

  let overlap = 0;
  let distinctiveOverlap = 0;
  let longestDistinctiveShared = '';
  for (const t of tokensA) {
    if (tokensB.has(t)) {
      overlap++;
      if (!GENERIC_MERCHANT_STOPWORDS.has(t)) {
        distinctiveOverlap++;
        if (t.length > longestDistinctiveShared.length) longestDistinctiveShared = t;
      }
    }
  }

  const minTokens = Math.min(tokensA.size, tokensB.size);
  if (minTokens >= 2 && overlap >= 2 && distinctiveOverlap >= 1 && overlap / minTokens >= 0.65) {
    return 0.82;
  }

  // Single distinctive non-stopword merchant token (e.g., "starbucks", "chipotle", "walmart")
  if (
    minTokens === 1 &&
    overlap === 1 &&
    distinctiveOverlap === 1 &&
    longestDistinctiveShared.length >= 5
  ) {
    return 0.8;
  }

  return 0;
}

function survivorQualityScore(tx: TransactionLike): number {
  let score = 0;
  if (tx.bucketId && tx.bucketId !== 'other') score += 40;
  if (tx.accountId) score += 20;
  if (tx.extraBucketIds?.length) score += 15;
  if (tx.reimbursement) score += 25;
  if (tx.settlesReimbursementTxId) score += 15;
  if (!isPendingTransaction(tx)) score += 16;
  if (tx.importedHash) score += 10;
  if (tx.note && !isPendingTransaction(tx)) score += 8;
  if (/csv/i.test(tx.source)) score += 6;
  else if (/checking pdf|savings pdf|card pdf|sapphire/i.test(tx.source)) score += 5;
  else if (/pdf/i.test(tx.source)) score += 3;
  if (tx.merchant.length >= 3 && tx.merchant.length <= 36) score += 4;
  return score;
}

type AccountScope = {
  inst: string;
  type: string;
  last4: string;
};

function inferInstitution(s: string): string {
  if (s.includes('bofa') || s.includes('bank of america') || s.includes('bankofamerica')) return 'bofa';
  if (s.includes('chase')) return 'chase';
  if (s.includes('robinhood')) return 'robinhood';
  if (s.includes('sbi')) return 'sbi';
  if (s.includes('icici')) return 'icici';
  if (s.includes('hdfc')) return 'hdfc';
  if (s.includes('amex') || s.includes('american express') || s.includes('americanexpress')) return 'amex';
  if (s.includes('discover')) return 'discover';
  if (s.includes('citi')) return 'citi';
  if (s.includes('capital one') || s.includes('capitalone')) return 'capitalone';
  if (s.includes('apple')) return 'apple';
  return '';
}

function inferAccountType(s: string): string {
  if (s.includes('checking') || /\bchk\b/.test(s)) return 'checking';
  if (s.includes('savings') || /\bsav\b/.test(s)) return 'savings';
  if (
    s.includes('credit_card') ||
    s.includes('card') ||
    s.includes('sapphire') ||
    s.includes('freedom')
  ) {
    return 'credit_card';
  }
  if (s.includes('brokerage')) return 'brokerage';
  if (s.includes('wallet') || /\b(upi|gpay|phonepe|paytm)\b/.test(s)) return 'wallet';
  if (s.includes('loan')) return 'loan';
  return '';
}

function extractAccountScope(tx: Pick<Transaction, 'source' | 'account'>): AccountScope {
  const fp = (tx.account || '').trim().toLowerCase();
  if (fp && fp.includes(':')) {
    const [rawInst = '', rawType = '', rawLast4 = ''] = fp.split(':');
    return {
      inst: inferInstitution(rawInst) || rawInst,
      type: inferAccountType(rawType) || rawType,
      last4: rawLast4 && rawLast4 !== 'default' ? rawLast4 : '',
    };
  }
  const src = (tx.source || '').toLowerCase();
  return {
    inst: inferInstitution(src),
    type: inferAccountType(src),
    last4: '',
  };
}

function sameInstitutionScope(
  a: Pick<Transaction, 'source' | 'account' | 'accountId'>,
  b: Pick<Transaction, 'source' | 'account' | 'accountId'>,
): boolean {
  if (a.accountId && b.accountId && a.accountId === b.accountId) return true;

  // Enforce strict separation whenever BOTH sides carry explicit account identity
  // (either `accountId` OR `account` fingerprint). Legacy records lacking both can still
  // deduplicate cleanly against newer imports.
  const hasIdA = Boolean(a.accountId || a.account);
  const hasIdB = Boolean(b.accountId || b.account);
  if (!hasIdA || !hasIdB) return true;

  const sa = extractAccountScope(a);
  const sb = extractAccountScope(b);

  if (sa.inst && sb.inst && sa.inst !== sb.inst) return false;
  if (sa.type && sb.type && sa.type !== sb.type) return false;
  if (sa.last4 && sb.last4 && sa.last4 !== sb.last4) return false;

  return true;
}

function txStreamKey(tx: Pick<Transaction, 'source' | 'note'> & { status?: 'posted' | 'pending' }): string {
  const normSource = (tx.source || '').trim().toLowerCase();
  return `${normSource}|${isPendingTransaction(tx) ? 'pending' : 'posted'}`;
}

function maxDateWindowDays(
  a: Pick<Transaction, 'source' | 'note'> & { status?: 'posted' | 'pending' },
  b: Pick<Transaction, 'source' | 'note'> & { status?: 'posted' | 'pending' },
): number {
  const sameSource =
    (a.source || '').trim().toLowerCase() === (b.source || '').trim().toLowerCase();
  const pendingA = isPendingTransaction(a);
  const pendingB = isPendingTransaction(b);
  if (pendingA !== pendingB) return 3;
  if (!sameSource) return 3;
  return 0;
}

export type TransactionLike = Pick<
  Transaction,
  'date' | 'merchant' | 'amount' | 'currency' | 'direction' | 'source' | 'accountId' | 'account' | 'importedHash' | 'note'
> & {
  id?: string;
  bucketId?: string;
  extraBucketIds?: string[];
  isSubscription?: boolean;
  status?: 'posted' | 'pending';
  upiRef?: string;
  vpa?: string;
  reimbursement?: ReimbursementInfo;
  settlesReimbursementTxId?: string;
  createdAt?: string;
};

export function normalizedUpiRef(tx: Pick<TransactionLike, 'upiRef'>): string | null {
  const raw = tx.upiRef;
  if (!raw) return null;
  const digits = raw.replace(/\D/g, '');
  return digits.length === 12 ? digits : null;
}

const GENERIC_CAPTURE_MERCHANTS = new Set(['payment', 'unknown payee', 'upi payment', 'transfer', 'merchant']);

function isLikelyTruncatedAllCaps(name: string): boolean {
  const trimmed = name.trim();
  return trimmed.length > 0 && trimmed.length <= 12 && trimmed === trimmed.toUpperCase() && /[A-Z]/.test(trimmed);
}

function isRicherMerchantName(preferred: string, fallback: string): boolean {
  const p = preferred.trim();
  const f = fallback.trim();
  if (!p) return false;
  if (!f) return true;
  const pGeneric = GENERIC_CAPTURE_MERCHANTS.has(p.toLowerCase());
  const fGeneric = GENERIC_CAPTURE_MERCHANTS.has(f.toLowerCase());
  if (pGeneric && !fGeneric) return false;
  if (!pGeneric && fGeneric) return true;
  if (isLikelyTruncatedAllCaps(p) && !isLikelyTruncatedAllCaps(f) && f.length >= p.length) return false;
  if (!isLikelyTruncatedAllCaps(p) && isLikelyTruncatedAllCaps(f) && p.length >= f.length) return true;
  return p.length > f.length + 2;
}

function compatibleUpiReconcileScope(
  a: Pick<TransactionLike, 'source' | 'account' | 'accountId'>,
  b: Pick<TransactionLike, 'source' | 'account' | 'accountId'>,
): boolean {
  if (a.accountId && b.accountId && a.accountId === b.accountId) return true;
  const sa = extractAccountScope(a);
  const sb = extractAccountScope(b);
  const aIsBank = Boolean(sa.inst && sa.type !== 'wallet');
  const bIsBank = Boolean(sb.inst && sb.type !== 'wallet');
  if (!aIsBank || !bIsBank) return true;
  if (sa.inst !== sb.inst) return false;
  if (sa.type && sb.type && sa.type !== sb.type) return false;
  if (sa.last4 && sb.last4 && sa.last4 !== sb.last4) return false;
  return true;
}

/**
 * Reconciles two records sharing the same 12-digit UPI reference (e.g. a real-time
 * Meta Muse / GPay capture and a truncated monthly ICICI/SBI bank statement row).
 * Preserves the richer merchant name, non-`other` category, and links the bank account.
 */
export function reconcileUpiTransaction(
  existing: Transaction,
  incoming: TransactionLike,
): Transaction {
  const next: Transaction = { ...existing };

  if (isRicherMerchantName(incoming.merchant, existing.merchant)) {
    next.merchant = incoming.merchant;
  }

  const existingHasCategory = Boolean(existing.bucketId && existing.bucketId !== 'other');
  const incomingHasCategory = Boolean(incoming.bucketId && incoming.bucketId !== 'other');
  if (!existingHasCategory && incomingHasCategory && incoming.bucketId) {
    next.bucketId = incoming.bucketId;
    next.isSubscription = Boolean(incoming.isSubscription || incoming.bucketId === 'subscriptions');
  }

  if (incoming.extraBucketIds?.length) {
    const set = new Set(next.extraBucketIds ?? []);
    for (const eid of incoming.extraBucketIds) {
      if (eid !== next.bucketId) set.add(eid);
    }
    if (set.size > 0) next.extraBucketIds = Array.from(set);
  }

  const exScope = extractAccountScope(existing);
  const inScope = extractAccountScope(incoming);
  const exIsBank = Boolean(exScope.inst && exScope.type !== 'wallet');
  const inIsBank = Boolean(inScope.inst && inScope.type !== 'wallet');

  if (!next.accountId && incoming.accountId) {
    next.accountId = incoming.accountId;
  } else if (!exIsBank && inIsBank && incoming.accountId) {
    next.accountId = incoming.accountId;
  }
  if (!next.account && incoming.account) {
    next.account = incoming.account;
  } else if (!exIsBank && inIsBank && incoming.account) {
    next.account = incoming.account;
  }

  const ref = normalizedUpiRef(existing) ?? normalizedUpiRef(incoming);
  if (ref) next.upiRef = ref;
  if (!next.vpa && incoming.vpa) next.vpa = incoming.vpa;

  if (incoming.status === 'posted' || (!existing.status && /pdf|csv/i.test(incoming.source))) {
    next.status = 'posted';
  }
  if (!next.note && incoming.note) {
    next.note = incoming.note;
  }
  if (!next.reimbursement && incoming.reimbursement) {
    next.reimbursement = { ...incoming.reimbursement };
  }
  if (!next.settlesReimbursementTxId && incoming.settlesReimbursementTxId) {
    next.settlesReimbursementTxId = incoming.settlesReimbursementTxId;
  }
  if (inIsBank && !exIsBank && incoming.source) {
    next.source = incoming.source;
    next.date = incoming.date;
  }

  return next;
}

interface VirtualSplitParent extends TransactionLike {
  isVirtualSplitParent: true;
  baseHash: string;
}

function buildVirtualSplitParents(transactions: Transaction[]): VirtualSplitParent[] {
  const grouped = new Map<string, Transaction[]>();
  for (const tx of transactions) {
    if (!isSplitTransactionHash(tx.importedHash) || !tx.importedHash) continue;
    const base = stripSplitSuffix(tx.importedHash);
    const list = grouped.get(base);
    if (list) list.push(tx);
    else grouped.set(base, [tx]);
  }

  const parents: VirtualSplitParent[] = [];
  for (const [baseHash, legs] of grouped.entries()) {
    const first = legs[0];
    const totalAmount = Math.round(legs.reduce((s, l) => s + l.amount, 0) * 100) / 100;
    if (totalAmount <= 0) continue;
    parents.push({
      id: first.id,
      date: first.date,
      merchant: first.merchant,
      amount: totalAmount,
      currency: first.currency,
      direction: first.direction,
      source: first.source,
      accountId: first.accountId,
      account: first.account,
      note: first.note,
      importedHash: baseHash,
      bucketId: first.bucketId,
      status: first.status,
      isVirtualSplitParent: true,
      baseHash,
    });
  }
  return parents;
}

function mergeSurvivorWithAbsorbed(survivor: Transaction, cand: Transaction): Transaction {
  let next: Transaction = survivor;
  const clone = () => {
    if (next === survivor) next = { ...survivor };
    return next;
  };

  if (cand.extraBucketIds?.length) {
    const set = new Set(next.extraBucketIds ?? []);
    let changed = false;
    for (const eid of cand.extraBucketIds) {
      if (eid !== next.bucketId && !set.has(eid)) {
        set.add(eid);
        changed = true;
      }
    }
    if (changed) clone().extraBucketIds = Array.from(set);
  }

  if (!next.accountId && cand.accountId) {
    clone().accountId = cand.accountId;
  }
  if (!next.account && cand.account) {
    clone().account = cand.account;
  }
  if (!next.upiRef && cand.upiRef) {
    clone().upiRef = cand.upiRef;
  }
  if (!next.vpa && cand.vpa) {
    clone().vpa = cand.vpa;
  }
  if (!next.reimbursement && cand.reimbursement) {
    clone().reimbursement = { ...cand.reimbursement };
  }
  if (!next.settlesReimbursementTxId && cand.settlesReimbursementTxId) {
    clone().settlesReimbursementTxId = cand.settlesReimbursementTxId;
  }

  if ((!next.bucketId || next.bucketId === 'other') && cand.bucketId && cand.bucketId !== 'other') {
    const updated = clone();
    updated.bucketId = cand.bucketId;
    updated.isSubscription = Boolean(cand.isSubscription || cand.bucketId === 'subscriptions');
  }

  if (isPendingTransaction(next) && !isPendingTransaction(cand)) {
    const updated = clone();
    updated.date = cand.date;
    updated.status = 'posted';
    updated.note = stripPendingFromNote(cand.note) ?? stripPendingFromNote(next.note);
    if (cand.importedHash) updated.importedHash = cand.importedHash;
    if (cand.source) updated.source = cand.source;
  } else if (!next.note && cand.note) {
    clone().note = cand.note;
  }

  return next;
}

export function promotePendingTransactionWithPosted(
  pending: Transaction,
  posted: TransactionLike,
): Transaction {
  const next: Transaction = { ...pending };
  next.date = posted.date;
  next.status = 'posted';
  next.note = stripPendingFromNote(posted.note) ?? stripPendingFromNote(pending.note);
  if (posted.importedHash) next.importedHash = posted.importedHash;
  if (posted.source) next.source = posted.source;
  if (!next.accountId && posted.accountId) next.accountId = posted.accountId;
  if (!next.account && posted.account) next.account = posted.account;
  if (!next.upiRef && posted.upiRef) next.upiRef = posted.upiRef;
  if (!next.vpa && posted.vpa) next.vpa = posted.vpa;
  if (!next.reimbursement && posted.reimbursement) {
    next.reimbursement = { ...posted.reimbursement };
  }
  if (!next.settlesReimbursementTxId && posted.settlesReimbursementTxId) {
    next.settlesReimbursementTxId = posted.settlesReimbursementTxId;
  }
  if ((!next.bucketId || next.bucketId === 'other') && posted.bucketId && posted.bucketId !== 'other') {
    next.bucketId = posted.bucketId;
    next.isSubscription = Boolean(posted.isSubscription || posted.bucketId === 'subscriptions');
  }
  return next;
}

export interface DeduplicateResult {
  transactions: Transaction[];
  removedCount: number;
  absorbedHashes: string[];
}

interface CandidatePair {
  survivorIdx: number;
  candIdx: number;
  dateDiff: number;
  score: number;
  survivorPos: number;
  candPos: number;
}

/**
 * Deterministic, multiset-safe automatic transaction deduplicator.
 *
 * Hard safety invariants:
 * - Never collapses atomic split legs (`|split-N`)
 * - Never collapses opposite directions (debit purchase vs credit refund on same day)
 * - Never collapses consecutive posted days from the same source (Mon + Tue coffee/commute)
 * - Never collapses distinct accounts/institutions or distinct P2P recipients
 * - Never collapses intentional same-statement multi-occurrence pairs (`#1` vs `#2`)
 * - Re-validates live dateDiff, scope, and occurrence guards before each merge so mutating a
 *   survivor during pending->posted promotion or legacy account adoption can NEVER cascade!
 */
export function deduplicateTransactions(input: Transaction[]): DeduplicateResult {
  if (input.length <= 1) {
    return { transactions: [...input], removedCount: 0, absorbedHashes: [] };
  }

  const items: Transaction[] = [...input];
  const groups = new Map<string, number[]>();
  for (let i = 0; i < items.length; i++) {
    const tx = items[i];
    if (isSplitTransactionHash(tx.importedHash)) continue;
    const cents = Math.round(tx.amount * 100);
    if (cents <= 0) continue;
    const key = `${tx.direction}|${tx.currency}|${cents}`;
    const arr = groups.get(key);
    if (arr) arr.push(i);
    else groups.set(key, [i]);
  }

  const removedIndices = new Set<number>();
  const absorbedHashes: string[] = [];

  for (const indices of groups.values()) {
    if (indices.length < 2) continue;

    const ordered = [...indices].sort((ia, ib) => {
      const qa = survivorQualityScore(items[ia]);
      const qb = survivorQualityScore(items[ib]);
      if (qb !== qa) return qb - qa;
      const ca = items[ia].createdAt || '';
      const cb = items[ib].createdAt || '';
      if (ca !== cb) return ca.localeCompare(cb);
      return items[ia].id.localeCompare(items[ib].id);
    });

    // Pass 0: Exact 12-digit UPI reference reconciliation (within ±3 days, compatible scope)
    const upiToSurvivors = new Map<string, number[]>();
    for (const idx of ordered) {
      const ref = normalizedUpiRef(items[idx]);
      if (!ref) continue;
      const dayIdx = parseUtcDayNumber(items[idx].date);
      if (dayIdx === null) continue;
      const group = upiToSurvivors.get(ref);
      const matchIdx = group?.find((survIdx) => {
        const dayS = parseUtcDayNumber(items[survIdx].date);
        if (dayS === null || Math.abs(dayS - dayIdx) > 3) return false;
        return compatibleUpiReconcileScope(items[survIdx], items[idx]);
      });
      if (matchIdx !== undefined) {
        items[matchIdx] = reconcileUpiTransaction(items[matchIdx], items[idx]);
        removedIndices.add(idx);
        if (items[idx].importedHash) absorbedHashes.push(items[idx].importedHash!);
      } else if (group) {
        group.push(idx);
      } else {
        upiToSurvivors.set(ref, [idx]);
      }
    }

    // Pass 1: Collapse exact importedHash duplicates within the same account/institution scope
    const hashToSurvivors = new Map<string, number[]>();
    for (const idx of ordered) {
      if (removedIndices.has(idx)) continue;
      const h = items[idx].importedHash?.trim();
      if (!h) continue;
      const group = hashToSurvivors.get(h);
      const matchIdx = group?.find((survIdx) => sameInstitutionScope(items[survIdx], items[idx]));
      if (matchIdx !== undefined) {
        items[matchIdx] = mergeSurvivorWithAbsorbed(items[matchIdx], items[idx]);
        removedIndices.add(idx);
        absorbedHashes.push(h);
      } else if (group) {
        group.push(idx);
      } else {
        hashToSurvivors.set(h, [idx]);
      }
    }

    // Pass 2: Closest-date 1-to-1 fuzzy / cross-format / Pending->Posted matching
    const active = ordered.filter((idx) => !removedIndices.has(idx));
    if (active.length < 2) continue;

    const pairs: CandidatePair[] = [];
    for (let p = 0; p < active.length; p++) {
      const ia = active[p];
      const a = items[ia];
      const dayA = parseUtcDayNumber(a.date);
      if (dayA === null) continue;

      for (let q = p + 1; q < active.length; q++) {
        const ib = active[q];
        const b = items[ib];
        const dayB = parseUtcDayNumber(b.date);
        if (dayB === null) continue;

        if (isIntentionalSameBatchOccurrence(a, b)) continue;
        if (!sameInstitutionScope(a, b)) continue;

        const dateDiff = Math.abs(dayA - dayB);
        const maxDays = maxDateWindowDays(a, b);
        if (dateDiff > maxDays) continue;

        const sim = merchantEquivalenceScore(a.merchant, b.merchant);
        if (sim < 0.8) continue;

        pairs.push({
          survivorIdx: ia,
          candIdx: ib,
          dateDiff,
          score: sim,
          survivorPos: p,
          candPos: q,
        });
      }
    }

    pairs.sort((x, y) => {
      if (x.dateDiff !== y.dateDiff) return x.dateDiff - y.dateDiff;
      if (y.score !== x.score) return y.score - x.score;
      if (x.survivorPos !== y.survivorPos) return x.survivorPos - y.survivorPos;
      return x.candPos - y.candPos;
    });

    const consumedStream = new Map<number, Set<string>>();
    for (const pair of pairs) {
      const { survivorIdx, candIdx } = pair;
      if (removedIndices.has(survivorIdx) || removedIndices.has(candIdx)) continue;

      // Re-validate against CURRENT mutated survivor/candidate state to prevent cascading merges
      const survivor = items[survivorIdx];
      const cand = items[candIdx];
      if (isIntentionalSameBatchOccurrence(survivor, cand)) continue;
      if (!sameInstitutionScope(survivor, cand)) continue;

      const dayS = parseUtcDayNumber(survivor.date);
      const dayC = parseUtcDayNumber(cand.date);
      if (dayS === null || dayC === null) continue;
      if (Math.abs(dayS - dayC) > maxDateWindowDays(survivor, cand)) continue;

      const streamS = txStreamKey(survivor);
      const streamC = txStreamKey(cand);

      if (streamS !== streamC) {
        const used = consumedStream.get(survivorIdx);
        if (used?.has(streamC)) continue;
        const candUsed = consumedStream.get(candIdx);
        if (candUsed?.has(streamS)) continue;
        const set = used ?? new Set<string>();
        set.add(streamC);
        consumedStream.set(survivorIdx, set);
      } else {
        const pa = parseHashOccurrence(survivor.importedHash);
        const pb = parseHashOccurrence(cand.importedHash);
        if (pa && pb && pa.occ !== pb.occ) continue;
      }

      items[survivorIdx] = mergeSurvivorWithAbsorbed(survivor, cand);
      removedIndices.add(candIdx);
      if (cand.importedHash) absorbedHashes.push(cand.importedHash);
    }
  }

  if (removedIndices.size === 0) {
    return { transactions: [...input], removedCount: 0, absorbedHashes: [] };
  }

  const out: Transaction[] = [];
  for (let i = 0; i < items.length; i++) {
    if (!removedIndices.has(i)) out.push(items[i]);
  }
  return {
    transactions: out,
    removedCount: removedIndices.size,
    absorbedHashes,
  };
}

export interface IncomingTxDraft extends TransactionLike {
  /** Groups drafts by source file in a multi-file batch drop so same-file repeats never collide. */
  _fileIdx?: number;
}

export interface ClassifyIncomingTxResult {
  isDuplicate: boolean[];
  /** Existing vault transaction ID to promote when a posted draft replaces a pending vault row. */
  upgradeTargetIds: (string | undefined)[];
  /** Existing vault transaction ID to reconcile when an incoming draft shares the same 12-digit UPI ref. */
  reconcileTargetIds: (string | undefined)[];
  /** Earlier-batch draft index superseded when a later posted draft replaces an earlier pending draft. */
  supersededDraftIndices: number[];
}

/**
 * Multiset-safe classifier for incoming transaction drafts (single or multi-file batch)
 * against existing vault transactions.
 */
export function classifyIncomingTransactions(
  drafts: IncomingTxDraft[],
  existing: Transaction[],
): ClassifyIncomingTxResult {
  const n = drafts.length;
  const isDuplicate = new Array<boolean>(n).fill(false);
  const upgradeTargetIds = new Array<string | undefined>(n).fill(undefined);
  const reconcileTargetIds = new Array<string | undefined>(n).fill(undefined);
  const supersededSet = new Set<number>();

  if (n === 0) {
    return { isDuplicate, upgradeTargetIds, reconcileTargetIds, supersededDraftIndices: [] };
  }

  type PoolItem = {
    tx: TransactionLike;
    fromVault: boolean;
    vaultId?: string;
    batchDraftIdx?: number;
    isVirtualSplitParent?: boolean;
    baseHash?: string;
    promotedFromPending?: boolean;
  };

  const pool: PoolItem[] = [];
  // Keep split hashes SCOPED to their originating split transaction(s) so cross-account charges
  // with identical `importedHash` are NEVER dropped!
  const splitLegEntries = new Map<string, Transaction[]>();
  const splitBaseEntries = new Map<string, Transaction[]>();

  for (const ex of existing) {
    if (isSplitTransactionHash(ex.importedHash) && ex.importedHash) {
      const legList = splitLegEntries.get(ex.importedHash);
      if (legList) legList.push(ex);
      else splitLegEntries.set(ex.importedHash, [ex]);

      const base = stripSplitSuffix(ex.importedHash);
      const baseList = splitBaseEntries.get(base);
      if (baseList) baseList.push(ex);
      else splitBaseEntries.set(base, [ex]);
      continue;
    }
    pool.push({ tx: ex, fromVault: true, vaultId: ex.id });
  }

  for (const vp of buildVirtualSplitParents(existing)) {
    pool.push({
      tx: vp,
      fromVault: true,
      vaultId: vp.id,
      isVirtualSplitParent: true,
      baseHash: vp.baseHash,
    });
  }

  const fileOrder = new Map<number, number[]>();
  for (let i = 0; i < n; i++) {
    const fIdx = drafts[i]._fileIdx ?? 0;
    const list = fileOrder.get(fIdx);
    if (list) list.push(i);
    else fileOrder.set(fIdx, [i]);
  }
  const sortedFileKeys = Array.from(fileOrder.keys()).sort((a, b) => a - b);

  for (const fKey of sortedFileKeys) {
    const fileIndices = fileOrder.get(fKey)!;

    // Scoped exact hashes already accepted WITHIN this single file
    const exactHashesInFile = new Map<string, number[]>();
    const consumedPoolIndices = new Set<number>();
    const replacedIntoPool = new Set<number>();

    const poolByExactHash = new Map<string, number[]>();
    const poolByUpiRef = new Map<string, number[]>();
    const poolByBucket = new Map<string, number[]>();
    for (let p = 0; p < pool.length; p++) {
      const item = pool[p];
      const h = item.tx.importedHash?.trim();
      if (h) {
        const list = poolByExactHash.get(h);
        if (list) list.push(p);
        else poolByExactHash.set(h, [p]);
      }
      const ref = normalizedUpiRef(item.tx);
      if (ref) {
        const list = poolByUpiRef.get(ref);
        if (list) list.push(p);
        else poolByUpiRef.set(ref, [p]);
      }
      const cents = Math.round(item.tx.amount * 100);
      if (cents > 0) {
        const bKey = `${item.tx.direction}|${item.tx.currency}|${cents}`;
        const list = poolByBucket.get(bKey);
        if (list) list.push(p);
        else poolByBucket.set(bKey, [p]);
      }
    }

    const unmatchedDrafts: number[] = [];

    // Step 1: Exact 12-digit UPI ref reconciliation, then scoped exact hash / split hash checks
    for (const dIdx of fileIndices) {
      const d = drafts[dIdx];
      const cents = Math.round(d.amount * 100);
      const dayD = parseUtcDayNumber(d.date);
      if (cents <= 0 || dayD === null) continue;

      const dRef = normalizedUpiRef(d);
      if (dRef) {
        const refHits = poolByUpiRef.get(dRef);
        const matchPoolIdx = refHits?.find((pi) => {
          if (consumedPoolIndices.has(pi)) return false;
          const pTx = pool[pi].tx;
          if (pTx.direction !== d.direction || pTx.currency !== d.currency) return false;
          if (Math.round(pTx.amount * 100) !== cents) return false;
          const dayP = parseUtcDayNumber(pTx.date);
          if (dayP === null || Math.abs(dayP - dayD) > 3) return false;
          return compatibleUpiReconcileScope(pTx, d);
        });
        if (matchPoolIdx !== undefined) {
          const hit = pool[matchPoolIdx];
          consumedPoolIndices.add(matchPoolIdx);
          isDuplicate[dIdx] = true;
          if (hit.fromVault && hit.vaultId && !hit.isVirtualSplitParent) {
            reconcileTargetIds[dIdx] = hit.vaultId;
          }
          continue;
        }
      }

      const h = d.importedHash?.trim();
      if (h) {
        const matchedSplitLeg = splitLegEntries
          .get(h)
          ?.some((ex) => sameInstitutionScope(ex, d));
        const matchedSplitBase = splitBaseEntries
          .get(h)
          ?.some((ex) => sameInstitutionScope(ex, d));
        if (matchedSplitLeg || matchedSplitBase) {
          isDuplicate[dIdx] = true;
          continue;
        }

        const inFileHits = exactHashesInFile.get(h);
        if (inFileHits?.some((prevIdx) => sameInstitutionScope(drafts[prevIdx], d))) {
          isDuplicate[dIdx] = true;
          continue;
        }

        // Only match a pool entry whose scope matches `d` (prevents stopping at the wrong card!)
        const hits = poolByExactHash.get(h);
        const availPoolIdx = hits?.find(
          (pi) => !consumedPoolIndices.has(pi) && sameInstitutionScope(pool[pi].tx, d),
        );
        if (availPoolIdx !== undefined) {
          const hit = pool[availPoolIdx];
          consumedPoolIndices.add(availPoolIdx);
          const hitIsPending = isPendingTransaction(hit.tx);
          const draftIsPending = isPendingTransaction(d);
          if (hitIsPending && !draftIsPending && !hit.promotedFromPending) {
            if (hit.fromVault && hit.vaultId && !hit.isVirtualSplitParent) {
              isDuplicate[dIdx] = true;
              upgradeTargetIds[dIdx] = hit.vaultId;
              // Update pool item in-place so a later file in the same batch does not double-upgrade it
              hit.tx = { ...d, status: 'posted' };
              hit.promotedFromPending = true;
            } else if (hit.batchDraftIdx !== undefined) {
              isDuplicate[hit.batchDraftIdx] = true;
              supersededSet.add(hit.batchDraftIdx);
              hit.tx = { ...d, status: 'posted' };
              hit.batchDraftIdx = dIdx;
              replacedIntoPool.add(dIdx);
            }
          } else {
            isDuplicate[dIdx] = true;
          }
          continue;
        }

        if (inFileHits) inFileHits.push(dIdx);
        else exactHashesInFile.set(h, [dIdx]);
      }

      unmatchedDrafts.push(dIdx);
    }

    // Step 2: Global closest-date 1-to-1 multiset fuzzy matching against remaining pool items
    interface MatchEdge {
      poolIdx: number;
      draftIdx: number;
      dateDiff: number;
      score: number;
    }
    const edges: MatchEdge[] = [];

    for (const dIdx of unmatchedDrafts) {
      const d = drafts[dIdx];
      const dayD = parseUtcDayNumber(d.date);
      if (dayD === null) continue;
      const cents = Math.round(d.amount * 100);
      if (cents <= 0) continue;
      const bKey = `${d.direction}|${d.currency}|${cents}`;
      const candidates = poolByBucket.get(bKey);
      if (!candidates) continue;

      const dOcc = parseHashOccurrence(d.importedHash);
      const dSource = (d.source || '').trim().toLowerCase();

      for (const pIdx of candidates) {
        if (consumedPoolIndices.has(pIdx)) continue;
        const pTx = pool[pIdx].tx;
        const dayP = parseUtcDayNumber(pTx.date);
        if (dayP === null) continue;

        if (!sameInstitutionScope(pTx, d)) continue;

        const pOcc = parseHashOccurrence(pTx.importedHash);
        const pSource = (pTx.source || '').trim().toLowerCase();
        if (
          pTx.date === d.date &&
          pSource === dSource &&
          dOcc &&
          pOcc &&
          dOcc.base === pOcc.base &&
          dOcc.occ !== pOcc.occ
        ) {
          continue;
        }

        const dateDiff = Math.abs(dayP - dayD);
        const maxDays = maxDateWindowDays(pTx, d);
        if (dateDiff > maxDays) continue;

        const sim = merchantEquivalenceScore(pTx.merchant, d.merchant);
        if (sim < 0.8) continue;

        edges.push({ poolIdx: pIdx, draftIdx: dIdx, dateDiff, score: sim });
      }
    }

    edges.sort((x, y) => {
      if (x.dateDiff !== y.dateDiff) return x.dateDiff - y.dateDiff;
      if (y.score !== x.score) return y.score - x.score;
      return x.draftIdx - y.draftIdx;
    });

    const matchedDrafts = new Set<number>();
    for (const edge of edges) {
      if (consumedPoolIndices.has(edge.poolIdx) || matchedDrafts.has(edge.draftIdx)) continue;
      consumedPoolIndices.add(edge.poolIdx);
      matchedDrafts.add(edge.draftIdx);

      const hit = pool[edge.poolIdx];
      const d = drafts[edge.draftIdx];
      const hitIsPending = isPendingTransaction(hit.tx);
      const draftIsPending = isPendingTransaction(d);

      if (hitIsPending && !draftIsPending && !hit.promotedFromPending) {
        if (hit.fromVault && hit.vaultId && !hit.isVirtualSplitParent) {
          isDuplicate[edge.draftIdx] = true;
          upgradeTargetIds[edge.draftIdx] = hit.vaultId;
          hit.tx = { ...d, status: 'posted' };
          hit.promotedFromPending = true;
        } else if (hit.batchDraftIdx !== undefined) {
          isDuplicate[hit.batchDraftIdx] = true;
          supersededSet.add(hit.batchDraftIdx);
          hit.tx = { ...d, status: 'posted' };
          hit.batchDraftIdx = edge.draftIdx;
          replacedIntoPool.add(edge.draftIdx);
        }
      } else {
        isDuplicate[edge.draftIdx] = true;
      }
    }

    // Only push drafts that were NOT already inserted via in-place pending replacement!
    for (const dIdx of fileIndices) {
      if (!isDuplicate[dIdx] && !replacedIntoPool.has(dIdx)) {
        pool.push({ tx: drafts[dIdx], fromVault: false, batchDraftIdx: dIdx });
      }
    }
  }

  return {
    isDuplicate,
    upgradeTargetIds,
    reconcileTargetIds,
    supersededDraftIndices: Array.from(supersededSet).sort((a, b) => a - b),
  };
}

/**
 * Checks whether an incoming draft duplicates any already-saved transaction in the vault,
 * handling merchant drift, scoped virtual split parents, institution scoping, and ±1–3 day shifts.
 */
export function isDraftDuplicateOfExisting(
  draft: TransactionLike,
  existing: Transaction[],
): boolean {
  return classifyIncomingTransactions([draft], existing).isDuplicate[0] ?? false;
}

// --- Investment / Brokerage Activity Deduplication ---

function canonicalizeDecimalToken(raw: string, decimals: number, absolute = false): string {
  const num = Number(raw);
  if (!Number.isFinite(num)) return (0).toFixed(decimals);
  const signed = absolute ? Math.abs(num) : num;
  const factor = Math.pow(10, decimals);
  const rounded = Math.round(signed * factor) / factor;
  const clean = Math.abs(rounded) < 1e-9 ? 0 : rounded;
  return clean.toFixed(decimals);
}

/**
 * Canonicalizes an `inv|date|kind|ticker|qty|amt|transCode|broker(#occ)?` hash so
 * floating-point precision drift (`1` vs `1.000000`, `-1` vs `1` qty, `-500` vs `-500.00`,
 * `-0.00` vs `0.00`), whitespace/case drift, and redundant `#1` suffixes always hash identically.
 */
export function normalizeInvestmentActivityHash(hash: string): string {
  const trimmed = hash.trim();
  if (!trimmed) return '';

  const occMatch = OCCURRENCE_SUFFIX_RE.exec(trimmed);
  const occ = occMatch ? Number(occMatch[1]) : 1;
  const body = occMatch ? trimmed.slice(0, occMatch.index) : trimmed;

  const parts = body.split('|');
  if (parts.length !== 8 || parts[0].toLowerCase() !== 'inv') {
    return occ > 1 ? `${body}#${occ}` : body;
  }

  const date = parts[1].trim();
  const kind = parts[2].trim().toLowerCase();
  const ticker = parts[3].trim().replace(/\s+/g, '').toUpperCase();
  const qty = canonicalizeDecimalToken(parts[4], 6, true);
  const amt = canonicalizeDecimalToken(parts[5], 2, false);
  const code = parts[6].trim().replace(/\s+/g, ' ').toUpperCase();
  const broker = parts[7].trim().toLowerCase().replace(/[^a-z0-9]/g, '');

  const base = `inv|${date}|${kind}|${ticker}|${qty}|${amt}|${code}|${broker}`;
  return occ > 1 ? `${base}#${occ}` : base;
}

export function buildCanonicalActivityBaseHash(
  act: Pick<InvestmentActivity, 'date' | 'kind' | 'ticker' | 'quantity' | 'amount' | 'transCode' | 'broker'>,
): string {
  const date = (act.date || '').trim();
  const kind = (act.kind || 'other').trim().toLowerCase();
  const ticker = (act.ticker || '').trim().replace(/\s+/g, '').toUpperCase();
  const qty = canonicalizeDecimalToken(String(act.quantity || 0), 6, true);
  const amt = canonicalizeDecimalToken(String(act.amount || 0), 2, false);
  const code = (act.transCode || act.kind || '').trim().replace(/\s+/g, ' ').toUpperCase();
  const broker = (act.broker || 'Robinhood').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
  return `inv|${date}|${kind}|${ticker}|${qty}|${amt}|${code}|${broker}`;
}

function activityQualityScore(act: Partial<InvestmentActivity>): number {
  let score = 0;
  if (act.accountId) score += 20;
  if (act.assetClass) score += 10;
  if (typeof act.price === 'number' && act.price > 0) score += 6;
  if (act.name && act.name.trim() && act.name.trim().toUpperCase() !== (act.ticker || '').toUpperCase()) {
    score += 4;
  }
  if (act.cashback) score += 2;
  if (typeof act.fxRate === 'number' && act.fxRate > 0) score += 2;
  if (typeof act.costInr === 'number' && act.costInr > 0) score += 2;
  return score;
}

const PROTECTED_BROKERAGES = new Set([
  'robinhood',
  'fidelity',
  'charlesschwab',
  'schwab',
  'vanguard',
  'etrade',
  'interactivebrokers',
  'ibkr',
]);

function normBrokerKey(raw?: string): string {
  return (raw || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
}

/**
 * Checks whether two brokerage/portfolio names are eligible for cross-format tolerant lot matching.
 * Protected US brokerages (Robinhood, Fidelity, Schwab, etc.) ONLY match their exact selves so
 * custom sheets / manual entries can never collide with an imported US brokerage statement.
 */
function areBrokersLotCompatible(brokerA?: string, brokerB?: string): boolean {
  const a = normBrokerKey(brokerA);
  const b = normBrokerKey(brokerB);
  if (!a || !b) return false;
  if (a === b) return true;
  if (PROTECTED_BROKERAGES.has(a) || PROTECTED_BROKERAGES.has(b)) return false;
  return true;
}

function isTolerantTradeLotMatch(
  draft: Pick<InvestmentActivity, 'date' | 'kind' | 'ticker' | 'quantity' | 'amount' | 'currency' | 'broker'>,
  existing: Pick<InvestmentActivity, 'date' | 'kind' | 'ticker' | 'quantity' | 'amount' | 'currency' | 'broker'>,
): boolean {
  if (draft.kind !== 'buy' && draft.kind !== 'sell') return false;
  if (draft.kind !== existing.kind) return false;
  if (draft.date !== existing.date) return false;
  const dTick = (draft.ticker || '').trim().replace(/\s+/g, '').toUpperCase();
  const eTick = (existing.ticker || '').trim().replace(/\s+/g, '').toUpperCase();
  if (!dTick || dTick !== eTick) return false;
  if (draft.currency !== existing.currency) return false;
  if (!areBrokersLotCompatible(draft.broker, existing.broker)) return false;

  const amtDiff = Math.abs(Math.abs(draft.amount) - Math.abs(existing.amount));
  if (amtDiff > 0.05) return false;

  const qtyTol = Math.max(0.002, existing.quantity * 0.005);
  const qtyDiff = Math.abs(draft.quantity - existing.quantity);
  return qtyDiff <= qtyTol;
}

export interface DeduplicateActivitiesResult {
  activities: InvestmentActivity[];
  removedCount: number;
}

/**
 * Lossless, occurrence-aware deduplicator for investment/brokerage activities.
 */
export function deduplicateInvestmentActivities(
  input: InvestmentActivity[],
): DeduplicateActivitiesResult {
  if (input.length === 0) {
    return { activities: [], removedCount: 0 };
  }

  const unhashedOccByMinute = new Map<string, number>();
  const bestByHash = new Map<string, InvestmentActivity>();
  let removedCount = 0;

  for (const act of input) {
    let canonicalHash: string;
    if (act.importedHash && act.importedHash.trim()) {
      canonicalHash = normalizeInvestmentActivityHash(act.importedHash);
    } else {
      const base = buildCanonicalActivityBaseHash(act);
      const minBucket = (act.createdAt || '').slice(0, 16);
      const minKey = `${minBucket}::${base}`;
      const occ = (unhashedOccByMinute.get(minKey) ?? 0) + 1;
      unhashedOccByMinute.set(minKey, occ);
      canonicalHash = occ > 1 ? `${base}#${occ}` : base;
    }

    const normalizedAct: InvestmentActivity = {
      ...act,
      broker: (act.broker || 'Robinhood').trim() || 'Robinhood',
      ticker: (act.ticker || '').trim().replace(/\s+/g, '').toUpperCase(),
      importedHash: canonicalHash,
    };

    const existing = bestByHash.get(canonicalHash);
    if (existing) {
      removedCount++;
      if (activityQualityScore(normalizedAct) > activityQualityScore(existing)) {
        bestByHash.set(canonicalHash, normalizedAct);
      }
    } else {
      bestByHash.set(canonicalHash, normalizedAct);
    }
  }

  const activities = Array.from(bestByHash.values()).sort((a, b) => {
    if (a.date !== b.date) return a.date < b.date ? -1 : 1;
    if (a.ticker !== b.ticker) return a.ticker < b.ticker ? -1 : 1;
    if (a.kind !== b.kind) return a.kind < b.kind ? -1 : 1;
    if (a.amount !== b.amount) return a.amount - b.amount;
    return a.importedHash.localeCompare(b.importedHash);
  });

  return { activities, removedCount };
}

export type IncomingInvestmentActivityDraft = Omit<InvestmentActivity, 'id' | 'createdAt' | 'importedHash'> & {
  importedHash?: string;
  _fileIdx?: number;
};

/**
 * Multiset-safe classifier for incoming brokerage activity drafts (single or multi-file batch drop)
 * against existing vault investment activities.
 * - Pass 1: exact occurrence-aware canonical hash match (leaves Robinhood & CSV dedup identical).
 * - Pass 2: cross-format rounding/OCR-tolerant match for dated buy/sell lots across custom sheets,
 *   PDFs, screenshots, and manual entries (strictly isolated from protected US brokerages).
 */
export function classifyIncomingInvestmentActivities(
  drafts: IncomingInvestmentActivityDraft[],
  existing: InvestmentActivity[],
): { isDuplicate: boolean[]; canonicalHashes: string[] } {
  const n = drafts.length;
  const isDuplicate = new Array<boolean>(n).fill(false);
  const canonicalHashes = new Array<string>(n).fill('');

  if (n === 0) return { isDuplicate, canonicalHashes };

  interface ActivitySlot {
    act: Pick<InvestmentActivity, 'date' | 'kind' | 'ticker' | 'quantity' | 'amount' | 'currency' | 'broker'>;
    hash: string;
    consumed: boolean;
  }

  const existingHashes = new Set<string>();
  const availableSlots: ActivitySlot[] = [];
  const unhashedOccByMinute = new Map<string, number>();

  for (const act of existing) {
    let h: string;
    if (act.importedHash && act.importedHash.trim()) {
      h = normalizeInvestmentActivityHash(act.importedHash);
    } else {
      const base = buildCanonicalActivityBaseHash(act);
      const minBucket = (act.createdAt || '').slice(0, 16);
      const minKey = `${minBucket}::${base}`;
      const occ = (unhashedOccByMinute.get(minKey) ?? 0) + 1;
      unhashedOccByMinute.set(minKey, occ);
      h = occ > 1 ? `${base}#${occ}` : base;
    }
    existingHashes.add(h);
    availableSlots.push({ act, hash: h, consumed: false });
  }

  const fileOrder = new Map<number, number[]>();
  for (let i = 0; i < n; i++) {
    const fIdx = drafts[i]._fileIdx ?? 0;
    const list = fileOrder.get(fIdx);
    if (list) list.push(i);
    else fileOrder.set(fIdx, [i]);
  }

  for (const fKey of Array.from(fileOrder.keys()).sort((a, b) => a - b)) {
    const fileOccCounts = new Map<string, number>();
    const newlyAcceptedInFile: ActivitySlot[] = [];
    for (const dIdx of fileOrder.get(fKey)!) {
      const d = drafts[dIdx];
      let hash: string;
      if (d.importedHash && d.importedHash.trim()) {
        hash = normalizeInvestmentActivityHash(d.importedHash);
      } else {
        const base = buildCanonicalActivityBaseHash(d);
        const occ = (fileOccCounts.get(base) ?? 0) + 1;
        fileOccCounts.set(base, occ);
        hash = occ > 1 ? `${base}#${occ}` : base;
      }
      canonicalHashes[dIdx] = hash;

      // Pass 1: exact canonical hash match
      if (existingHashes.has(hash)) {
        isDuplicate[dIdx] = true;
        const slot = availableSlots.find((s) => !s.consumed && s.hash === hash);
        if (slot) slot.consumed = true;
        continue;
      }

      // Pass 2: cross-format rounding/OCR-tolerant match against prior vault / prior file slots
      let bestSlot: ActivitySlot | null = null;
      let bestQtyDiff = Infinity;
      for (const slot of availableSlots) {
        if (slot.consumed) continue;
        if (!isTolerantTradeLotMatch(d, slot.act)) continue;
        const diff = Math.abs(d.quantity - slot.act.quantity);
        if (diff < bestQtyDiff) {
          bestQtyDiff = diff;
          bestSlot = slot;
        }
      }

      if (bestSlot) {
        bestSlot.consumed = true;
        isDuplicate[dIdx] = true;
        canonicalHashes[dIdx] = bestSlot.hash;
      } else {
        existingHashes.add(hash);
        newlyAcceptedInFile.push({ act: d, hash, consumed: false });
      }
    }
    // Commit newly accepted rows from this file only AFTER the file completes, so
    // legitimate identical same-day repeat buys within one file never collapse each other.
    availableSlots.push(...newlyAcceptedInFile);
  }

  return { isDuplicate, canonicalHashes };
}

// --- Investment Holdings Deduplication ---

export function canonicalHoldingKey(broker: string, symbol: string): string {
  const normBroker = broker.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
  const normSym = symbol.trim().replace(/\s+/g, '').toUpperCase();
  return `${normBroker}::${normSym}`;
}

/**
 * Lossless deduplicator for investment holdings by normalized `(broker, symbol)`,
 * keeping the most recently updated entry (preserving user-edited marks).
 */
export function deduplicateHoldings(input: InvestmentHolding[]): {
  holdings: InvestmentHolding[];
  removedCount: number;
} {
  if (input.length <= 1) {
    return {
      holdings: input.map((h) => ({
        ...h,
        symbol: h.symbol.trim().replace(/\s+/g, '').toUpperCase(),
        broker: h.broker.trim(),
      })),
      removedCount: 0,
    };
  }

  const map = new Map<string, InvestmentHolding>();
  let removedCount = 0;

  for (const h of input) {
    const clean: InvestmentHolding = {
      ...h,
      symbol: h.symbol.trim().replace(/\s+/g, '').toUpperCase(),
      broker: h.broker.trim(),
    };
    const key = canonicalHoldingKey(clean.broker, clean.symbol);
    const prev = map.get(key);
    if (!prev) {
      map.set(key, clean);
      continue;
    }
    removedCount++;
    const prevTime = prev.updatedAt || '';
    const currTime = clean.updatedAt || '';
    if (currTime > prevTime) {
      map.set(key, clean);
    } else if (currTime === prevTime && clean.currentPrice > 0 && prev.currentPrice <= 0) {
      map.set(key, clean);
    }
  }

  return { holdings: Array.from(map.values()), removedCount };
}
