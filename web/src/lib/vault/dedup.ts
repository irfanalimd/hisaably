import type { Transaction } from '../types';
import { cleanMerchantName } from '../parsers/categorizer';

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const OCCURRENCE_SUFFIX_RE = /#(\d+)$/;

const US_STATE_CODES = new Set([
  'al','ak','az','ar','ca','co','ct','de','fl','ga','hi','id','il','in','ia','ks','ky','la','me','md',
  'ma','mi','mn','ms','mo','mt','ne','nv','nh','nj','nm','ny','nc','nd','oh','ok','or','pa','ri','sc',
  'sd','tn','tx','ut','vt','va','wa','wv','wi','wy','dc',
]);

function parseUtcDayNumber(iso: string): number | null {
  const m = ISO_DATE_RE.exec(iso);
  if (!m) return null;
  return Math.floor(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 86_400_000);
}

export function isSplitTransactionHash(hash?: string): boolean {
  return Boolean(hash && /\|split-\d+/i.test(hash));
}

function parseHashOccurrence(hash?: string): { base: string; occ: number } | null {
  if (!hash) return null;
  const trimmed = hash.trim();
  if (!trimmed) return null;
  const match = OCCURRENCE_SUFFIX_RE.exec(trimmed);
  if (match) {
    return { base: trimmed.slice(0, match.index), occ: Number(match[1]) };
  }
  return { base: trimmed, occ: 1 };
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
 * store numbers, trailing US state codes, phone numbers, and noise words so
 * "HALAL EATZ BURLINGTON MA" and "Halal Eatz" match cleanly.
 */
export function canonicalMerchantCore(merchant: string): string {
  const cleaned = cleanMerchantName(merchant)
    .toLowerCase()
    .replace(/^refund:\s*/i, '')
    .replace(/\b\d{3}[-.\s]?\d{3}[-.\s]?\d{4}\b/g, ' ') // phone numbers
    .replace(/#\s*[a-z0-9-]+/gi, ' ') // store numbers (#0017, #9353)
    .replace(/\b(amzn\.com\/bill[a-z]{2}|www\.[a-z0-9.-]+|https?:\/\/\S+)\b/gi, ' ')
    .replace(/\b(mktpl\*?[a-z0-9]+|reta\*?\s*[a-z0-9]+)\b/gi, ' ')
    .replace(/\b(inc|llc|corp|co|store|online|order|purchase|pmts|us)\b/gi, ' ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const words = cleaned.split(' ').filter(Boolean);
  // Strip trailing 2-letter US state code + optional trailing city word if long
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

  // Prefix / containment match (e.g. "halaleatz" inside "halaleatzburlington",
  // "daveshotchicken" inside "daveshotchickenbraintree", "stopshop" vs "stopshopquincy")
  const shorter = compactA.length <= compactB.length ? compactA : compactB;
  const longer = compactA.length <= compactB.length ? compactB : compactA;
  if (shorter.length >= 5 && longer.includes(shorter)) {
    return 0.88;
  }

  // First-word / token overlap (e.g., "berkshire grey i payroll" vs "berkshire grey payroll",
  // "doordash halaleatz" vs "halal eatz")
  const tokensA = new Set(coreA.split(' ').filter((w) => w.length >= 3));
  const tokensB = new Set(coreB.split(' ').filter((w) => w.length >= 3));
  if (tokensA.size === 0 || tokensB.size === 0) return 0;

  let overlap = 0;
  for (const t of tokensA) {
    if (tokensB.has(t)) overlap++;
  }
  const minTokens = Math.min(tokensA.size, tokensB.size);
  if (minTokens >= 2 && overlap >= 2 && overlap / minTokens >= 0.65) {
    return 0.82;
  }
  // Single distinctive merchant token (e.g., "amazon", "starbucks", "chipotle", "walmart")
  if (minTokens === 1 && overlap === 1) {
    const shared = [...tokensA].find((t) => tokensB.has(t)) ?? '';
    if (shared.length >= 5) return 0.8;
  }

  return 0;
}

function survivorQualityScore(tx: Transaction): number {
  let score = 0;
  if (tx.bucketId && tx.bucketId !== 'other') score += 40;
  if (tx.accountId) score += 20;
  if (tx.extraBucketIds?.length) score += 15;
  if (tx.importedHash) score += 10;
  if (tx.note && !/\bpending\b/i.test(tx.note)) score += 8;
  if (/csv/i.test(tx.source)) score += 6;
  else if (/checking pdf|savings pdf|card pdf|sapphire/i.test(tx.source)) score += 5;
  else if (/pdf/i.test(tx.source)) score += 3;
  // Prefer cleaner, shorter canonical merchant names over verbose raw strings
  if (tx.merchant.length >= 3 && tx.merchant.length <= 36) score += 4;
  return score;
}

function sameInstitutionScope(a: Transaction, b: Transaction): boolean {
  if (a.accountId && b.accountId) {
    if (a.accountId === b.accountId) return true;
    // Allow dedup if one was an auto-generated legacy account for the same institution
    // (e.g. "BofA PDF" -> acc-bank-of-america-checking-usd vs "BofA Checking ···7825")
    const srcA = (a.source || '').toLowerCase();
    const srcB = (b.source || '').toLowerCase();
    const inst = (s: string) =>
      s.includes('bofa') || s.includes('bank of america')
        ? 'bofa'
        : s.includes('chase')
          ? 'chase'
          : s.includes('robinhood')
            ? 'robinhood'
            : s.includes('sbi')
              ? 'sbi'
              : s.includes('icici')
                ? 'icici'
                : '';
    const ia = inst(srcA);
    const ib = inst(srcB);
    if (ia && ib && ia !== ib) return false;
  }
  return true;
}

export interface DeduplicateResult {
  transactions: Transaction[];
  removedCount: number;
  absorbedHashes: string[];
}

/**
 * Deterministic, multiset-safe automatic transaction deduplicator.
 * Runs automatically on vault load (`normalizeVaultData`) and during import so the user
 * NEVER has to manually click "Review Duplicates" for re-imported PDFs, drifted merchant
 * names, or Pending -> Posted transitions.
 *
 * Hard safety invariants:
 * - Never collapses atomic split legs (`|split-N`)
 * - Never collapses opposite directions (debit purchase vs credit refund on same day)
 * - Never collapses intentional same-statement multi-occurrence pairs (`#1` vs `#2` from same source & date)
 * - Uses 1-to-1 matching so 2 same-day MBTA rides in CSV + 2 in PDF collapse 4 -> 2 (never 4 -> 1)
 */
export function deduplicateTransactions(input: Transaction[]): DeduplicateResult {
  if (input.length <= 1) {
    return { transactions: [...input], removedCount: 0, absorbedHashes: [] };
  }

  // Group candidates by exact (direction, currency, amountCents) — fast O(N) bucketing
  const groups = new Map<string, number[]>();
  for (let i = 0; i < input.length; i++) {
    const tx = input[i];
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
  const mergedExtras = new Map<number, Set<string>>();

  for (const indices of groups.values()) {
    if (indices.length < 2) continue;

    // Sort by quality descending so higher-quality / cleaner records act as survivors
    const ordered = [...indices].sort((ia, ib) => {
      const qa = survivorQualityScore(input[ia]);
      const qb = survivorQualityScore(input[ib]);
      if (qb !== qa) return qb - qa;
      const ca = input[ia].createdAt || '';
      const cb = input[ib].createdAt || '';
      if (ca !== cb) return ca.localeCompare(cb);
      return input[ia].id.localeCompare(input[ib].id);
    });

    // Track which survivor indices have already absorbed a duplicate from a given source/date
    // so legitimate multiset pairs (2x $2.40 in CSV + 2x $2.40 in PDF) pair 1-to-1!
    const consumedFromSource = new Map<number, Set<string>>();

    for (let p = 0; p < ordered.length; p++) {
      const i = ordered[p];
      if (removedIndices.has(i)) continue;
      const survivor = input[i];
      const dayA = parseUtcDayNumber(survivor.date);
      if (dayA === null) continue;

      const pa = parseHashOccurrence(survivor.importedHash);

      for (let q = p + 1; q < ordered.length; q++) {
        const j = ordered[q];
        if (removedIndices.has(j)) continue;
        const cand = input[j];
        const dayB = parseUtcDayNumber(cand.date);
        if (dayB === null) continue;

        // Hard safety: never collapse intentional multi-occurrence charges from the same statement
        if (isIntentionalSameBatchOccurrence(survivor, cand)) continue;

        // Hard safety: don't collapse across completely different institutions (e.g. Chase vs BofA)
        if (!sameInstitutionScope(survivor, cand)) continue;

        const dateDiff = Math.abs(dayA - dayB);
        const sameSource = (survivor.source || '').toLowerCase() === (cand.source || '').toLowerCase();
        const involvesPending =
          /\bpending\b/i.test(survivor.note || '') || /\bpending\b/i.test(cand.note || '');

        // Exact hash match (same date, same base & same occurrence) is always a duplicate
        const pb = parseHashOccurrence(cand.importedHash);
        const exactHashMatch = Boolean(
          survivor.importedHash &&
            cand.importedHash &&
            survivor.importedHash === cand.importedHash,
        );

        let isDuplicate = exactHashMatch;

        if (!isDuplicate) {
          const maxDays = !sameSource || involvesPending ? 2 : 1;
          if (dateDiff > maxDays) continue;

          const sim = merchantEquivalenceScore(survivor.merchant, cand.merchant);
          if (sim >= 0.8) {
            // If both have explicit occurrence numbers from the SAME statement/date with different occ,
            // isIntentionalSameBatchOccurrence already skipped them above.
            // If they come from DIFFERENT sources (or different dates), enforce 1-to-1 pairing per source!
            const candBucketKey = `${(cand.source || '').toLowerCase()}|${cand.date}|${pb?.occ ?? 1}`;
            const usedSet = consumedFromSource.get(i) ?? new Set<string>();
            if (!sameSource && usedSet.has(candBucketKey)) {
              continue;
            }
            // Also if both have same source & same date & BOTH have distinct occurrence numbers, skip
            if (sameSource && dateDiff === 0 && pa && pb && pa.occ !== pb.occ) {
              continue;
            }
            usedSet.add(candBucketKey);
            consumedFromSource.set(i, usedSet);
            isDuplicate = true;
          }
        }

        if (isDuplicate) {
          removedIndices.add(j);
          if (cand.importedHash) absorbedHashes.push(cand.importedHash);
          if (cand.extraBucketIds?.length) {
            const set = mergedExtras.get(i) ?? new Set(survivor.extraBucketIds ?? []);
            for (const eid of cand.extraBucketIds) {
              if (eid !== survivor.bucketId) set.add(eid);
            }
            mergedExtras.set(i, set);
          }
        }
      }
    }
  }

  if (removedIndices.size === 0) {
    return { transactions: [...input], removedCount: 0, absorbedHashes: [] };
  }

  const out: Transaction[] = [];
  for (let i = 0; i < input.length; i++) {
    if (removedIndices.has(i)) continue;
    const tx = input[i];
    const extras = mergedExtras.get(i);
    if (extras && extras.size > 0) {
      out.push({ ...tx, extraBucketIds: Array.from(extras) });
    } else {
      out.push(tx);
    }
  }

  return {
    transactions: out,
    removedCount: removedIndices.size,
    absorbedHashes,
  };
}

/**
 * Checks whether an incoming draft duplicates any already-saved transaction in the vault
 * (or earlier draft in the same batch), handling merchant drift and ±1–2 day post-date shifts.
 */
export function isDraftDuplicateOfExisting(
  draft: Pick<Transaction, 'date' | 'merchant' | 'amount' | 'currency' | 'direction' | 'source' | 'accountId' | 'importedHash' | 'note'>,
  existing: Transaction[],
): boolean {
  const draftDay = parseUtcDayNumber(draft.date);
  const draftCents = Math.round(draft.amount * 100);
  if (draftDay === null || draftCents <= 0) return false;

  const draftOcc = parseHashOccurrence(draft.importedHash);

  for (const ex of existing) {
    if (isSplitTransactionHash(ex.importedHash)) {
      // Check if split base matches this draft's importedHash
      if (draft.importedHash && ex.importedHash?.startsWith(`${draft.importedHash}|split-`)) {
        return true;
      }
      continue;
    }

    if (ex.direction !== draft.direction || ex.currency !== draft.currency) continue;
    if (Math.round(ex.amount * 100) !== draftCents) continue;

    if (draft.importedHash && ex.importedHash && draft.importedHash === ex.importedHash) {
      return true;
    }

    // If same date + same source + distinct explicit occurrence (#1 vs #2), allow!
    const exOcc = parseHashOccurrence(ex.importedHash);
    if (
      ex.date === draft.date &&
      (ex.source || '').toLowerCase() === (draft.source || '').toLowerCase() &&
      draftOcc &&
      exOcc &&
      draftOcc.base === exOcc.base &&
      draftOcc.occ !== exOcc.occ
    ) {
      continue;
    }

    const exDay = parseUtcDayNumber(ex.date);
    if (exDay === null) continue;

    const sameSource = (ex.source || '').toLowerCase() === (draft.source || '').toLowerCase();
    const involvesPending =
      /\bpending\b/i.test(ex.note || '') || /\bpending\b/i.test(draft.note || '');
    const maxDays = !sameSource || involvesPending ? 2 : 1;
    if (Math.abs(exDay - draftDay) > maxDays) continue;

    if (merchantEquivalenceScore(ex.merchant, draft.merchant) >= 0.8) {
      // If both have explicit occurrence # > 1, match occurrence counts carefully:
      // only consider duplicate if we aren't importing occurrence #2 when only #1 exists
      if (draftOcc && draftOcc.occ > 1 && exOcc && exOcc.occ < draftOcc.occ) {
        continue;
      }
      return true;
    }
  }

  return false;
}
