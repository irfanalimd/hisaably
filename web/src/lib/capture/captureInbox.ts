import { classifyMerchant } from '../parsers/categorizer';
import { resolveBucketIdForVault } from '../vault/categories';
import type {
  Bucket,
  CaptureCategorySummary,
  Currency,
  MerchantRule,
  ReimbursementInfo,
} from '../types';

export interface DecryptedCapturePayload {
  schema?: string;
  date: string;
  merchant: string;
  amount: number;
  currency: Currency;
  direction: 'debit' | 'credit';
  category?: string;
  upiRef?: string;
  accountLast4?: string;
  vpa?: string;
  source?: string;
  note?: string;
  owedAmount?: number;
  owedBy?: string;
  capturedAt?: string;
}

/**
 * Extracts a strict 12-digit UPI UTR / RRN if present.
 */
export function normalizeUpiRef(raw?: string): string | undefined {
  if (!raw) return undefined;
  const digits = raw.replace(/\D/g, '');
  if (digits.length === 12) return digits;
  return undefined;
}

/**
 * Safely checks whether a transaction text or VPA matches any user-configured own UPI handles.
 * Supports full VPAs (e.g. "alex@oksbi") as well as masked suffix handles (e.g. "4321@oksbi"
 * matching bank-masked "XX4321@oksbi" or "••••4321@oksbi").
 */
export function matchesOwnUpiHandle(
  text: string,
  vpa: string | undefined,
  ownUpiHandles: string[] | undefined,
): boolean {
  if (!ownUpiHandles || ownUpiHandles.length === 0) return false;
  const hay = `${vpa ?? ''} ${text}`.toLowerCase();
  const normalizedVpa = (vpa ?? '').trim().toLowerCase();

  for (const rawHandle of ownUpiHandles) {
    const h = rawHandle.trim().toLowerCase();
    if (!h || !h.includes('@')) continue;
    if (normalizedVpa) {
      if (normalizedVpa === h) return true;
      // Match bank-masked suffix like "xx4321@oksbi" or "....4321@oksbi" against configured "4321@oksbi"
      const [localPart, domainPart] = h.split('@');
      const [vLocal, vDomain] = normalizedVpa.split('@');
      if (
        localPart &&
        domainPart &&
        vLocal &&
        vDomain === domainPart &&
        (vLocal.endsWith(localPart) ||
          (localPart.length >= 4 && vLocal.endsWith(localPart.slice(-4)) && /^[x*•·.]+/.test(vLocal)))
      ) {
        return true;
      }
    }
    const escaped = h.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // Match exact handle or masked prefix immediately before it (e.g. XX4321@oksbi)
    const re = new RegExp(`(?:^|[^a-z0-9]|[x*•·.]{2,})${escaped}(?:$|[^a-z0-9])`, 'i');
    if (re.test(hay)) return true;
  }
  return false;
}

/**
 * Builds the non-sensitive category catalog shared with Quick Capture API tokens
 * so external AI assistants (like Meta Muse) know valid category names and IDs.
 */
export function buildCaptureCategoryCatalog(buckets: Bucket[]): CaptureCategorySummary[] {
  const byId = new Map(buckets.map((b) => [b.id, b]));
  return buckets.map((b) => {
    const parent = b.parentId ? byId.get(b.parentId) : undefined;
    return {
      id: b.id,
      name: b.name,
      parentName: parent?.name,
      kind: b.kind,
    };
  });
}

const CATEGORY_ALIAS_MAP: Record<string, string[]> = {
  // Food & Dining
  snacks: ['food-dining', 'food', 'groceries'],
  snack: ['food-dining', 'food', 'groceries'],
  breakfast: ['food-dining', 'food'],
  lunch: ['food-dining', 'food'],
  dinner: ['food-dining', 'food'],
  meal: ['food-dining', 'food'],
  dining: ['food-dining', 'food'],
  'dining out': ['food-dining', 'food'],
  restaurant: ['food-dining', 'food'],
  food: ['food-dining', 'food'],
  tiffin: ['food-dining', 'food'],
  dhaba: ['food-dining', 'food'],
  streetfood: ['food-dining', 'food'],
  'street food': ['food-dining', 'food'],
  fastfood: ['food-dining', 'food'],
  'fast food': ['food-dining', 'food'],
  dessert: ['food-dining', 'food'],
  sweets: ['food-dining', 'food'],
  bakery: ['food-dining', 'food'],
  delivery: ['food-delivery', 'food-dining', 'food'],
  takeout: ['food-delivery', 'food-dining', 'food'],
  swiggy: ['food-delivery', 'food-dining', 'food'],
  zomato: ['food-delivery', 'food-dining', 'food'],

  // Beverages
  chai: ['beverages-coffee', 'food-dining', 'food'],
  tea: ['beverages-coffee', 'food-dining', 'food'],
  coffee: ['beverages-coffee', 'food-dining', 'food'],
  cafe: ['beverages-coffee', 'food-dining', 'food'],
  juice: ['beverages-coffee', 'food-dining', 'food'],
  drinks: ['beverages-drinks', 'beverages-coffee', 'food-dining'],
  bar: ['beverages-drinks', 'entertainment'],

  // Groceries
  grocery: ['groceries', 'food'],
  groceries: ['groceries', 'food'],
  kirana: ['groceries', 'shopping'],
  veggies: ['groceries', 'food'],
  vegetables: ['groceries', 'food'],
  fruits: ['groceries', 'food'],
  milk: ['groceries', 'food'],
  dairy: ['groceries', 'food'],
  provisions: ['groceries', 'shopping'],
  supermarket: ['groceries', 'shopping'],
  blinkit: ['groceries', 'food-delivery'],
  zepto: ['groceries', 'food-delivery'],
  instamart: ['groceries', 'food-delivery'],

  // Health & Medical
  medical: ['health'],
  medicine: ['health'],
  medicines: ['health'],
  pharmacy: ['health'],
  chemist: ['health'],
  doctor: ['health'],
  hospital: ['health'],
  clinic: ['health'],
  health: ['health'],
  healthcare: ['health'],
  dental: ['health'],
  lab: ['health'],
  diagnostics: ['health'],
  gym: ['health'],
  fitness: ['health'],

  // Transport & Travel
  auto: ['transport'],
  rickshaw: ['transport'],
  cab: ['transport'],
  taxi: ['transport'],
  uber: ['transport'],
  ola: ['transport'],
  rapido: ['transport'],
  commute: ['transport'],
  metro: ['transport'],
  bus: ['transport'],
  train: ['transport', 'travel'],
  petrol: ['transport'],
  diesel: ['transport'],
  fuel: ['transport'],
  parking: ['transport'],
  toll: ['transport'],
  flight: ['travel', 'transport'],
  hotel: ['travel'],
  travel: ['travel', 'transport'],

  // Housing & Utilities
  rent: ['housing'],
  flat: ['housing'],
  maintenance: ['housing', 'utilities'],
  maid: ['housing'],
  cook: ['housing'],
  electricity: ['utilities'],
  water: ['utilities'],
  wifi: ['utilities'],
  broadband: ['utilities'],
  internet: ['utilities'],
  recharge: ['utilities'],
  mobile: ['utilities'],
  phone: ['utilities'],
  bill: ['utilities'],
  gas: ['utilities'],
  utilities: ['utilities'],

  // Shopping & Entertainment
  shopping: ['shopping'],
  clothes: ['shopping'],
  electronics: ['shopping'],
  amazon: ['shopping'],
  flipkart: ['shopping'],
  movie: ['entertainment'],
  movies: ['entertainment'],
  cinema: ['entertainment'],
  entertainment: ['entertainment'],
  subscription: ['subscriptions'],
  subscriptions: ['subscriptions'],

  // Transfers, Loans, Income
  transfer: ['transfers'],
  transfers: ['transfers'],
  self: ['transfers'],
  'self transfer': ['transfers'],
  family: ['transfers'],
  friend: ['transfers'],
  'sent home': ['transfers'],
  emi: ['loans-other', 'loans'],
  loan: ['loans-other', 'loans'],
  salary: ['income-salary', 'income'],
  income: ['income-other', 'income-salary', 'income'],
  freelance: ['income-other', 'income'],
  refund: ['other'],
};

function pickAvailableBucket(candidates: string[], byId: Map<string, Bucket>): Bucket | undefined {
  for (const id of candidates) {
    const hit = byId.get(id);
    if (hit) return hit;
  }
  return undefined;
}

/**
 * Resolves a captured payment's authoritative bucketId using:
 * 1. Own-UPI self-transfer guard
 * 2. Explicit category/caption from the chatbot/user (exact ID, exact name, everyday alias, or unique substring)
 * 3. Fallback to standard merchant classification + custom rules
 */
export function resolveCapturedCategory(
  rawCategory: string | undefined,
  merchant: string,
  note: string,
  direction: 'debit' | 'credit',
  buckets: Bucket[],
  customRules: MerchantRule[],
  ownUpiHandles?: string[],
  vpa?: string,
): { bucketId: string; isSubscription: boolean } {
  const byId = new Map(buckets.map((b) => [b.id, b]));

  if (matchesOwnUpiHandle(`${merchant} ${note}`, vpa, ownUpiHandles)) {
    const transferBucket = byId.get('transfers');
    return {
      bucketId: transferBucket ? transferBucket.id : 'transfers',
      isSubscription: false,
    };
  }

  const trimmed = (rawCategory ?? '').trim().toLowerCase();
  if (trimmed) {
    // 1. Exact ID match
    const exactId = buckets.find((b) => b.id.toLowerCase() === trimmed);
    if (exactId) {
      return { bucketId: exactId.id, isSubscription: exactId.kind === 'subscription' || exactId.id === 'subscriptions' };
    }

    // 2. Exact display name match
    const exactName = buckets.find((b) => b.name.toLowerCase() === trimmed);
    if (exactName) {
      return { bucketId: exactName.id, isSubscription: exactName.kind === 'subscription' || exactName.id === 'subscriptions' };
    }

    // 3. Friendly alias lookup (e.g. "snacks", "chai", "kirana", "medical", "auto")
    const aliasTargets = CATEGORY_ALIAS_MAP[trimmed];
    if (aliasTargets) {
      const hit = pickAvailableBucket(aliasTargets, byId);
      if (hit) {
        return { bucketId: hit.id, isSubscription: hit.kind === 'subscription' || hit.id === 'subscriptions' };
      }
      const fallbackId = resolveBucketIdForVault(aliasTargets[0], buckets);
      const fallbackBucket = byId.get(fallbackId);
      if (fallbackBucket) {
        return {
          bucketId: fallbackBucket.id,
          isSubscription: fallbackBucket.kind === 'subscription' || fallbackBucket.id === 'subscriptions',
        };
      }
    }

    // 4. Unique substring match on bucket name (min 3 chars)
    if (trimmed.length >= 3) {
      const partials = buckets.filter(
        (b) => b.name.toLowerCase().includes(trimmed) || trimmed.includes(b.name.toLowerCase()),
      );
      if (partials.length === 1) {
        const hit = partials[0];
        return { bucketId: hit.id, isSubscription: hit.kind === 'subscription' || hit.id === 'subscriptions' };
      }
    }
  }

  const classified = classifyMerchant(merchant, note, customRules, direction);
  const resolvedId = resolveBucketIdForVault(classified.bucketId, buckets);
  return {
    bucketId: resolvedId,
    isSubscription: classified.isSubscription || resolvedId === 'subscriptions',
  };
}

/**
 * Converts optional reimbursement fields from a decrypted Quick Capture payload
 * into a pending ReimbursementInfo object (debit-only, clamped to amount).
 */
export function buildCaptureReimbursement(
  payload: Pick<DecryptedCapturePayload, 'owedAmount' | 'owedBy'>,
  amount: number,
  direction: 'debit' | 'credit',
): ReimbursementInfo | undefined {
  if (direction !== 'debit' || !Number.isFinite(amount) || amount <= 0) return undefined;
  const rawBy = payload.owedBy?.trim() ?? '';
  const hasRawAmt = typeof payload.owedAmount === 'number' && Number.isFinite(payload.owedAmount);
  const rawAmt = hasRawAmt ? Math.round((payload.owedAmount as number) * 100) / 100 : 0;

  if (!rawBy && rawAmt <= 0) return undefined;

  const owedAmount =
    rawAmt > 0 ? Math.min(amount, rawAmt) : amount;
  if (owedAmount <= 0) return undefined;

  return {
    owedAmount,
    counterparty: rawBy || 'Someone',
    status: 'pending',
  };
}

/**
 * Generates a concise copy-paste setup prompt for Meta Muse (WhatsApp / app),
 * ChatGPT, Claude, or any custom AI assistant supporting HTTP calls.
 */
export function buildAiSetupPrompt(opts: {
  baseUrl: string;
  rawToken: string;
  categories: CaptureCategorySummary[];
  defaultCurrency: Currency;
}): string {
  const origin = opts.baseUrl.replace(/\/+$/, '');
  const catLines = opts.categories
    .filter((c) => c.id !== 'other')
    .slice(0, 35)
    .map((c) => `- ${c.id}: ${c.parentName ? `${c.parentName} › ${c.name}` : c.name} (${c.kind})`)
    .join('\n');

  return [
    'Save these instructions for logging my expenses into Hisaably (write-only capture API; you cannot read my balances or history).',
    '',
    `POST Endpoint: ${origin}/api/v1/capture`,
    `Categories Endpoint: GET ${origin}/api/v1/capture/categories`,
    `Authorization Header: Bearer ${opts.rawToken}`,
    'Content-Type: application/json',
    '',
    'JSON body fields:',
    `  amount (required, positive number)`,
    `  merchant (required, clean readable shop/payee name)`,
    `  date (optional, YYYY-MM-DD, defaults to today)`,
    `  currency (optional, "INR" or "USD", default "${opts.defaultCurrency}")`,
    `  direction (optional, "debit" or "credit", default "debit")`,
    `  category (optional, category id from list below, or short hint like "snacks" / "groceries")`,
    `  upiRef (optional, 12-digit UPI reference / UTR number if visible in screenshot)`,
    `  accountLast4 (optional, 4 digits of bank account/card if visible)`,
    `  vpa (optional, payee UPI ID if visible)`,
    `  source (optional, e.g. "Meta Muse" or "GPay")`,
    `  note (optional, short memo)`,
    `  owedBy (optional, name of friend/group/office if someone owes you back for this payment)`,
    `  owedAmount (optional, positive number <= amount if only part of the bill is owed back; omit when they owe the full amount)`,
    '',
    'Available categories:',
    catLines,
    '',
    'Workflow:',
    '1. Whenever I send a GPay/PhonePe/Paytm/UPI screenshot or tell you about a payment (e.g. "40 chai"), extract all visible details — especially the full shop name and the 12-digit UPI reference number.',
    '2. If I wrote a caption or clearly named what it was for (like "groceries", "snacks", or "medical"), pick the matching category and POST it right away.',
    '3. If I mention paying for someone or splitting a bill (e.g. "food, Alex owes me" or "split 1200 dinner, Alex owes 800"), include owedBy and optional owedAmount.',
    '4. If the category is unclear, suggest the best guess and ask me once before calling POST.',
    '5. Reply concisely with the logged amount, merchant, category, and whether the UPI ref was attached.',
  ].join('\n');
}
