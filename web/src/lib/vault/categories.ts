import type { Bucket, MerchantRule, SubscriptionItem, Transaction, VaultData } from '../types';

export const SIMPLIFIED_SPENDING_BUCKETS: Bucket[] = [
  { id: 'food', name: 'Food & Drinks', color: '#F97316', icon: 'utensils', kind: 'expense' },
  { id: 'groceries', name: 'Groceries', color: '#10B981', icon: 'shopping-bag', kind: 'expense' },
  { id: 'housing', name: 'Bills & Home', color: '#6366F1', icon: 'home', kind: 'expense' },
  { id: 'transport', name: 'Transport', color: '#3B82F6', icon: 'car', kind: 'expense' },
  { id: 'shopping', name: 'Shopping', color: '#F43F5E', icon: 'tag', kind: 'expense' },
  { id: 'health', name: 'Health', color: '#EF4444', icon: 'heart', kind: 'expense' },
  { id: 'entertainment', name: 'Entertainment', color: '#EC4899', icon: 'sparkles', kind: 'expense' },
  { id: 'subscriptions', name: 'Subscriptions', color: '#8B5CF6', icon: 'repeat', kind: 'subscription' },
  { id: 'travel', name: 'Travel', color: '#F59E0B', icon: 'plane', kind: 'expense' },
  { id: 'other', name: 'Other', color: '#71717A', icon: 'circle-dot', kind: 'expense' },
];

export const SYSTEM_FLOW_BUCKETS: Bucket[] = [
  { id: 'income', name: 'Income', color: '#00C805', icon: 'wallet', kind: 'income' },
  { id: 'investments', name: 'Investments', color: '#14B8A6', icon: 'trending-up', kind: 'investment' },
  { id: 'transfers', name: 'Transfers', color: '#64748B', icon: 'arrow-left-right', kind: 'transfer' },
];

export function createSimplifiedBuckets(): Bucket[] {
  return [...SIMPLIFIED_SPENDING_BUCKETS, ...SYSTEM_FLOW_BUCKETS].map((b) => ({ ...b }));
}

export function isFlowBucketKind(kind: Bucket['kind']): boolean {
  return kind === 'income' || kind === 'transfer' || kind === 'investment';
}

export const CORE_SPENDING_ROOT_IDS = new Set(SIMPLIFIED_SPENDING_BUCKETS.map((b) => b.id));

export const LEGACY_EXTRA_ROOT_IDS = new Set(['beverages', 'utilities', 'loans']);

export const STARTER_SUBCATEGORY_IDS = new Set([
  'income-salary',
  'income-other',
  'food-dining',
  'food-delivery',
  'beverages-coffee',
  'beverages-drinks',
  'loans-auto',
  'loans-mortgage',
  'loans-other',
]);

export interface SuggestedSubcategory {
  name: string;
  preferredId?: string;
  color?: string;
  icon?: string;
}

export const SUGGESTED_SUBCATEGORIES: Record<string, SuggestedSubcategory[]> = {
  food: [
    { name: 'Dining Out', preferredId: 'food-dining', color: '#FB923C', icon: 'utensils' },
    { name: 'Delivery', preferredId: 'food-delivery', color: '#EA580C', icon: 'utensils' },
    { name: 'Coffee & Tea', preferredId: 'beverages-coffee', color: '#38BDF8', icon: 'coffee' },
    { name: 'Snacks', color: '#F59E0B', icon: 'utensils' },
    { name: 'Drinks', preferredId: 'beverages-drinks', color: '#0284C7', icon: 'coffee' },
  ],
  groceries: [
    { name: 'Supermarket', icon: 'shopping-bag' },
    { name: 'Quick Commerce', icon: 'shopping-bag' },
    { name: 'Fruits & Veg', icon: 'shopping-bag' },
    { name: 'Household', icon: 'shopping-bag' },
  ],
  housing: [
    { name: 'Rent', icon: 'home' },
    { name: 'Utilities & Wi-Fi', preferredId: 'utilities', color: '#14B8A6', icon: 'zap' },
    { name: 'Loans & EMIs', preferredId: 'loans', color: '#4F46E5', icon: 'landmark' },
    { name: 'Maintenance', icon: 'home' },
  ],
  transport: [
    { name: 'Cabs & Auto', icon: 'car' },
    { name: 'Fuel', icon: 'car' },
    { name: 'Transit & Tolls', icon: 'car' },
    { name: 'Parking', icon: 'car' },
  ],
  shopping: [
    { name: 'Clothes', icon: 'tag' },
    { name: 'Electronics', icon: 'tag' },
    { name: 'Personal Care', icon: 'tag' },
    { name: 'Gifts', icon: 'tag' },
  ],
  health: [
    { name: 'Pharmacy', icon: 'heart' },
    { name: 'Doctor & Clinic', icon: 'heart' },
    { name: 'Gym & Fitness', icon: 'heart' },
  ],
  entertainment: [
    { name: 'Movies & Events', icon: 'sparkles' },
    { name: 'Games', icon: 'sparkles' },
    { name: 'Outings', icon: 'sparkles' },
    { name: 'Hobbies', icon: 'sparkles' },
  ],
  subscriptions: [
    { name: 'Streaming', icon: 'repeat' },
    { name: 'Apps & Cloud', icon: 'repeat' },
    { name: 'Memberships', icon: 'repeat' },
  ],
  travel: [
    { name: 'Flights', icon: 'plane' },
    { name: 'Hotels', icon: 'plane' },
    { name: 'Trips', icon: 'plane' },
  ],
  income: [
    { name: 'Salary', preferredId: 'income-salary', color: '#00C805', icon: 'wallet' },
    { name: 'Freelance', color: '#22C55E', icon: 'wallet' },
    { name: 'Interest & Dividends', preferredId: 'income-other', color: '#16A34A', icon: 'wallet' },
  ],
  other: [
    { name: 'Education', icon: 'circle-dot' },
    { name: 'Family', icon: 'circle-dot' },
    { name: 'Charity', icon: 'circle-dot' },
    { name: 'Cash', icon: 'circle-dot' },
  ],
};

export function getAvailableSubcategorySuggestions(
  parentId: string,
  existingBuckets: Bucket[],
): SuggestedSubcategory[] {
  const candidates = SUGGESTED_SUBCATEGORIES[parentId];
  if (!candidates || candidates.length === 0) return [];
  const existingIds = new Set(existingBuckets.map((b) => b.id));
  const existingNames = new Set(
    existingBuckets.map((b) => b.name.trim().toLowerCase()),
  );
  const childNames = new Set(
    existingBuckets
      .filter((b) => b.parentId === parentId)
      .map((b) => b.name.trim().toLowerCase()),
  );
  return candidates.filter((s) => {
    if (s.preferredId && existingIds.has(s.preferredId)) return false;
    const norm = s.name.trim().toLowerCase();
    if (childNames.has(norm) || existingNames.has(norm)) return false;
    return true;
  });
}

export function findMatchingSuggestedSubcategories(
  query: string,
  existingBuckets: Bucket[],
): { parent: Bucket; suggestion: SuggestedSubcategory }[] {
  const q = query.trim().toLowerCase();
  if (q.length < 2) return [];
  const rootsById = new Map(existingBuckets.filter((b) => !b.parentId).map((b) => [b.id, b]));
  const matches: { parent: Bucket; suggestion: SuggestedSubcategory }[] = [];

  for (const parentId of Object.keys(SUGGESTED_SUBCATEGORIES)) {
    const parent = rootsById.get(parentId);
    if (!parent) continue;
    for (const suggestion of getAvailableSubcategorySuggestions(parentId, existingBuckets)) {
      const nameLower = suggestion.name.toLowerCase();
      if (nameLower.includes(q) || q.includes(nameLower)) {
        matches.push({ parent, suggestion });
      }
    }
  }
  return matches;
}

const FALLBACK_CHAIN: Record<string, string[]> = {
  'food-dining': ['food', 'other'],
  'food-delivery': ['food', 'other'],
  beverages: ['food', 'other'],
  'beverages-coffee': ['beverages', 'food', 'other'],
  'beverages-drinks': ['beverages', 'food', 'other'],
  utilities: ['housing', 'other'],
  loans: ['housing', 'other'],
  'loans-auto': ['loans', 'housing', 'transport', 'other'],
  'loans-mortgage': ['loans', 'housing', 'other'],
  'loans-other': ['loans', 'housing', 'other'],
  travel: ['transport', 'other'],
  'income-salary': ['income', 'other'],
  'income-other': ['income', 'other'],
};

export function resolveBucketIdForVault(candidateId: string, buckets: Bucket[]): string {
  if (buckets.length === 0) return candidateId || 'other';
  const ids = new Set(buckets.map((b) => b.id));
  if (ids.has(candidateId)) return candidateId;

  const chain = FALLBACK_CHAIN[candidateId];
  if (chain) {
    for (const alt of chain) {
      if (ids.has(alt)) return alt;
    }
  }

  if (candidateId.includes('-')) {
    const prefix = candidateId.split('-')[0];
    if (prefix && ids.has(prefix)) return prefix;
  }

  if (ids.has('other')) return 'other';
  return buckets[0].id;
}

function buildBucketTxCounts(transactions: Transaction[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const tx of transactions) {
    counts.set(tx.bucketId, (counts.get(tx.bucketId) ?? 0) + 1);
    if (tx.extraBucketIds?.length) {
      for (const extraId of tx.extraBucketIds) {
        counts.set(extraId, (counts.get(extraId) ?? 0) + 1);
      }
    }
  }
  return counts;
}

export function canSimplifyCategories(buckets: Bucket[], transactions: Transaction[]): boolean {
  const counts = buildBucketTxCounts(transactions);
  for (const b of buckets) {
    if (!b.parentId && LEGACY_EXTRA_ROOT_IDS.has(b.id)) {
      return true;
    }
    if (STARTER_SUBCATEGORY_IDS.has(b.id) && (counts.get(b.id) ?? 0) === 0) {
      return true;
    }
  }
  return false;
}

const LEGACY_ROOT_TARGET: Record<string, string> = {
  beverages: 'food',
  utilities: 'housing',
  loans: 'housing',
};

const DEFAULT_ROOT_RENAMES: Record<string, { from: string; to: string }> = {
  food: { from: 'food', to: 'Food & Drinks' },
  housing: { from: 'housing', to: 'Bills & Home' },
};

export interface SimplifyCategoriesResult {
  buckets: Bucket[];
  transactions: Transaction[];
  subscriptions: SubscriptionItem[];
  merchantRules: MerchantRule[];
  removedBucketsCount: number;
  remappedTxCount: number;
}

export function simplifyVaultCategories(
  vault: Pick<VaultData, 'buckets' | 'transactions' | 'subscriptions' | 'merchantRules'>,
): SimplifyCategoriesResult {
  const counts = buildBucketTxCounts(vault.transactions);
  const remap = new Map<string, string>();
  let removedBucketsCount = 0;

  const canonicalRootDefs = [...SIMPLIFIED_SPENDING_BUCKETS, ...SYSTEM_FLOW_BUCKETS];
  const canonicalRootOrder = new Map(canonicalRootDefs.map((b, i) => [b.id, i]));
  const existingById = new Map(vault.buckets.map((b) => [b.id, b]));

  const keptRoots: Bucket[] = [];
  const seenRootIds = new Set<string>();

  // 1. Ensure all 10 spending + 3 flow roots exist (preserving budgets/custom names/colors)
  for (const def of canonicalRootDefs) {
    const existing = existingById.get(def.id);
    if (existing && !existing.parentId) {
      const rename = DEFAULT_ROOT_RENAMES[def.id];
      const nextName =
        rename && existing.name.trim().toLowerCase() === rename.from ? rename.to : existing.name;
      keptRoots.push({ ...existing, name: nextName });
    } else {
      keptRoots.push({ ...def });
    }
    seenRootIds.add(def.id);
  }

  // 2. Process remaining existing roots: remove legacy extra roots, preserve custom user roots
  for (const b of vault.buckets) {
    if (b.parentId || seenRootIds.has(b.id)) continue;
    const legacyTarget = LEGACY_ROOT_TARGET[b.id];
    if (legacyTarget) {
      remap.set(b.id, legacyTarget);
      removedBucketsCount++;
      continue;
    }
    keptRoots.push({ ...b });
    seenRootIds.add(b.id);
  }

  // 3. Process subcategories: drop empty starter subcategories; keep non-empty or custom ones
  const keptSubs: Bucket[] = [];
  for (const b of vault.buckets) {
    if (!b.parentId) continue;
    const origParent = b.parentId;
    const targetParent = LEGACY_ROOT_TARGET[origParent] ?? origParent;
    const resolvedParent = seenRootIds.has(targetParent) ? targetParent : 'other';

    if (STARTER_SUBCATEGORY_IDS.has(b.id) && (counts.get(b.id) ?? 0) === 0) {
      remap.set(b.id, resolvedParent);
      removedBucketsCount++;
      continue;
    }

    keptSubs.push({
      ...b,
      parentId: resolvedParent,
    });
  }

  // Sort roots: 10 spending roots, then custom spending roots, then 3 system flow roots
  const spendingRoots = keptRoots
    .filter((b) => !isFlowBucketKind(b.kind))
    .sort((a, b) => {
      const ia = canonicalRootOrder.get(a.id) ?? 999;
      const ib = canonicalRootOrder.get(b.id) ?? 999;
      return ia - ib;
    });
  const flowRoots = keptRoots
    .filter((b) => isFlowBucketKind(b.kind))
    .sort((a, b) => {
      const ia = canonicalRootOrder.get(a.id) ?? 999;
      const ib = canonicalRootOrder.get(b.id) ?? 999;
      return ia - ib;
    });

  const nextBuckets: Bucket[] = [...spendingRoots, ...flowRoots, ...keptSubs];

  const resolveMapped = (id: string): string => {
    const mapped = remap.get(id) ?? id;
    return resolveBucketIdForVault(mapped, nextBuckets);
  };

  let remappedTxCount = 0;
  const nextTransactions = vault.transactions.map((tx) => {
    const nextPrimary = resolveMapped(tx.bucketId);
    let extraChanged = false;
    let nextExtras: string[] | undefined;
    if (tx.extraBucketIds?.length) {
      const deduped: string[] = [];
      for (const eId of tx.extraBucketIds) {
        const resolvedExtra = resolveMapped(eId);
        if (resolvedExtra === nextPrimary) {
          extraChanged = true;
          continue;
        }
        if (!deduped.includes(resolvedExtra)) {
          if (resolvedExtra !== eId) extraChanged = true;
          deduped.push(resolvedExtra);
        } else {
          extraChanged = true;
        }
      }
      nextExtras = deduped.length > 0 ? deduped : undefined;
    }

    if (nextPrimary !== tx.bucketId || extraChanged) {
      remappedTxCount++;
      return {
        ...tx,
        bucketId: nextPrimary,
        extraBucketIds: nextExtras,
        isSubscription: nextPrimary === 'subscriptions' ? true : tx.isSubscription,
      };
    }
    return tx;
  });

  const nextSubscriptions = vault.subscriptions.map((sub) => {
    const nextBucketId = resolveMapped(sub.bucketId);
    return nextBucketId !== sub.bucketId ? { ...sub, bucketId: nextBucketId } : sub;
  });

  const nextMerchantRules = vault.merchantRules.map((rule) => {
    const nextBucketId = resolveMapped(rule.bucketId);
    return nextBucketId !== rule.bucketId ? { ...rule, bucketId: nextBucketId } : rule;
  });

  return {
    buckets: nextBuckets,
    transactions: nextTransactions,
    subscriptions: nextSubscriptions,
    merchantRules: nextMerchantRules,
    removedBucketsCount,
    remappedTxCount,
  };
}
