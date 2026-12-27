<script lang="ts">
  import { CheckCircle2, RotateCcw, SkipForward, Sparkles, X } from 'lucide-svelte';
  import { swipeToDismiss } from '../lib/ui/sheetSwipe';
  import { matchesRulePattern } from '../lib/parsers/categorizer';
  import type { Bucket, Transaction } from '../lib/types';
  import { formatMoney, getBucketDisplayPath } from '../lib/vault/analytics';
  import { suggestMerchantPattern } from '../lib/vault/ledger';
  import { vaultStore } from '../lib/vault/store.svelte';

  let {
    open = $bindable(false),
    transactionIds = [],
  }: {
    open: boolean;
    transactionIds?: string[];
  } = $props();

  let queueIds = $state<string[]>([]);
  let skippedIds = $state<string[]>([]);
  let sessionTotal = $state(0);
  let resolvedCount = $state(0);
  let alwaysApply = $state(true);
  let feedback = $state<string | null>(null);
  let initializedForOpen = false;
  let feedbackTimer: ReturnType<typeof setTimeout> | null = null;

  const txMap = $derived(new Map(vaultStore.vault.transactions.map((t) => [t.id, t])));
  const accountMap = $derived(new Map(vaultStore.vault.accounts.map((a) => [a.id, a])));
  const bucketMap = $derived(new Map(vaultStore.vault.buckets.map((b) => [b.id, b])));

  // Seed session queue cleanly each time the drawer opens
  $effect(() => {
    if (open && !initializedForOpen) {
      initializedForOpen = true;
      const sourceIds =
        transactionIds.length > 0
          ? transactionIds.filter((id) => txMap.get(id)?.bucketId === 'other')
          : vaultStore.vault.transactions
              .filter((t) => t.bucketId === 'other')
              .map((t) => t.id);
      queueIds = [...sourceIds];
      skippedIds = [];
      sessionTotal = sourceIds.length;
      resolvedCount = 0;
      alwaysApply = true;
      feedback = null;
    } else if (!open && initializedForOpen) {
      initializedForOpen = false;
      if (feedbackTimer) {
        clearTimeout(feedbackTimer);
        feedbackTimer = null;
      }
    }
  });

  // Live uncategorized queue items (drops any externally deleted or recategorized item)
  const activeQueue = $derived(
    queueIds
      .map((id) => txMap.get(id))
      .filter((t): t is Transaction => Boolean(t && t.bucketId === 'other')),
  );

  const currentTx = $derived<Transaction | null>(activeQueue[0] ?? null);

  const currentAccountLabel = $derived.by(() => {
    if (!currentTx) return '';
    const linked = currentTx.accountId ? accountMap.get(currentTx.accountId) : undefined;
    return linked?.name ?? currentTx.source;
  });

  const matchingSiblingIds = $derived.by(() => {
    if (!currentTx) return [];
    const normCurrent = currentTx.merchant.trim().toLowerCase();
    const pattern = suggestMerchantPattern(currentTx.merchant);
    const out: string[] = [];
    for (let i = 1; i < activeQueue.length; i++) {
      const other = activeQueue[i];
      const normOther = other.merchant.trim().toLowerCase();
      if (normOther === normCurrent) {
        out.push(other.id);
      } else if (
        pattern.length >= 3 &&
        matchesRulePattern(`${other.merchant} ${other.note ?? ''}`.toLowerCase(), pattern)
      ) {
        out.push(other.id);
      }
    }
    return out;
  });

  const orderedRootBuckets = $derived.by(() => {
    const roots = vaultStore.vault.buckets.filter((b) => !b.parentId && b.id !== 'other');
    const isCredit = currentTx?.direction === 'credit';
    const rank = (b: Bucket): number => {
      if (isCredit) {
        if (b.kind === 'income') return 0;
        if (b.kind === 'transfer') return 1;
        if (b.kind === 'investment') return 2;
        return 3;
      }
      if (b.kind === 'expense' || b.kind === 'subscription') return 0;
      if (b.kind === 'investment') return 1;
      if (b.kind === 'transfer') return 2;
      return 3;
    };
    return [...roots].sort((a, b) => rank(a) - rank(b));
  });

  const subcategoryChoices = $derived.by(() => {
    return vaultStore.vault.buckets
      .filter((b) => Boolean(b.parentId))
      .map((b) => ({
        bucket: b,
        parentName: b.parentId ? bucketMap.get(b.parentId)?.name ?? '' : '',
      }));
  });

  const stepDisplay = $derived.by(() => {
    const total = Math.max(sessionTotal, activeQueue.length + resolvedCount + skippedIds.length);
    const done = Math.min(total, resolvedCount + skippedIds.length);
    const currentIndex = activeQueue.length > 0 ? Math.min(total, done + 1) : total;
    const pct = total > 0 ? Math.round((done / total) * 100) : 100;
    return { currentIndex, total, done, pct };
  });

  function showFeedback(msg: string) {
    feedback = msg;
    if (feedbackTimer) clearTimeout(feedbackTimer);
    feedbackTimer = setTimeout(() => {
      feedback = null;
    }, 2400);
  }

  function assignBucket(bucketId: string) {
    if (!currentTx) return;
    const tx = currentTx;
    const siblingIds = alwaysApply ? [...matchingSiblingIds] : [];

    vaultStore.updateTransactionBucket(tx.id, bucketId, alwaysApply);

    if (alwaysApply) {
      const pattern = suggestMerchantPattern(tx.merchant);
      if (pattern.length >= 2) {
        vaultStore.upsertMerchantRule({
          pattern,
          bucketId,
          isSubscription: bucketId === 'subscriptions',
        });
      }
      if (siblingIds.length > 0) {
        vaultStore.bulkMoveTransactions(siblingIds, bucketId);
      }
    }

    const removedSet = new Set([tx.id, ...siblingIds]);
    queueIds = queueIds.filter((id) => !removedSet.has(id));
    resolvedCount += 1 + siblingIds.length;

    const bucketPath = getBucketDisplayPath(bucketId, bucketMap);
    if (siblingIds.length > 0) {
      showFeedback(`Moved ${1 + siblingIds.length} matching rows to ${bucketPath}`);
    } else {
      showFeedback(`Moved to ${bucketPath}`);
    }
  }

  function skipCurrent() {
    if (!currentTx) return;
    const id = currentTx.id;
    queueIds = queueIds.filter((qId) => qId !== id);
    if (!skippedIds.includes(id)) {
      skippedIds = [...skippedIds, id];
    }
  }

  function reviewSkipped() {
    const stillUncat = skippedIds.filter((id) => txMap.get(id)?.bucketId === 'other');
    if (stillUncat.length === 0) return;
    queueIds = [...stillUncat];
    skippedIds = [];
  }

  function isTextEntryTarget(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false;
    if (target.tagName === 'TEXTAREA' || target.tagName === 'SELECT') return true;
    if (target.tagName === 'INPUT') {
      const type = (target as HTMLInputElement).type;
      return type !== 'checkbox' && type !== 'radio' && type !== 'button';
    }
    return target.isContentEditable;
  }

  function handleKeydown(e: KeyboardEvent) {
    if (!open) return;

    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      open = false;
      return;
    }

    if (e.metaKey || e.ctrlKey || e.altKey || isTextEntryTarget(e.target)) {
      return;
    }

    if (!currentTx) return;

    if (e.key >= '1' && e.key <= '9') {
      const idx = Number(e.key) - 1;
      const targetBucket = orderedRootBuckets[idx];
      if (targetBucket) {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        assignBucket(targetBucket.id);
      }
      return;
    }

    if (e.key.toLowerCase() === 's') {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      skipCurrent();
    }
  }

  $effect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => handleKeydown(e);
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });
</script>

{#if open}
  <div
    class="fixed inset-0 z-50 bg-black/45 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4 animate-backdrop"
    role="dialog"
    aria-modal="true"
    aria-label="Triage uncategorized transactions"
  >
    <button
      type="button"
      class="fixed inset-0 cursor-default"
      aria-label="Close triage"
      onclick={() => (open = false)}
    ></button>

    <div
      {@attach swipeToDismiss(() => (open = false))}
      class="relative z-10 surface animate-sheet w-full sm:max-w-xl rounded-t-[20px] sm:rounded-2xl overflow-hidden flex flex-col max-h-[88dvh]"
    >
      <div class="sheet-grab sm:hidden" aria-hidden="true"></div>
      <!-- Header + Progress Bar -->
      <div class="px-5 pt-2 sm:pt-4 pb-3 hairline-b space-y-2.5">
        <div class="flex items-center justify-between gap-3">
          <div class="flex items-center gap-2 min-w-0">
            <Sparkles class="w-4 h-4 text-[var(--accent)] shrink-0" />
            <h2 class="text-sm font-semibold tracking-tight truncate">Triage Uncategorized</h2>
            {#if currentTx}
              <span
                class="text-[11px] font-semibold px-2 py-0.5 rounded-full surface-subtle text-[var(--text-muted)] tabular shrink-0"
              >
                {stepDisplay.currentIndex} of {stepDisplay.total}
              </span>
            {/if}
          </div>

          <button
            type="button"
            class="btn-ghost min-w-[40px] min-h-[40px] sm:min-w-0 sm:min-h-0 p-1.5 inline-flex items-center justify-center"
            onclick={() => (open = false)}
            aria-label="Close triage drawer"
          >
            <X class="w-4 h-4" />
          </button>
        </div>

        <div class="h-1 w-full rounded-full bg-[var(--bg-subtle)] overflow-hidden">
          <div
            class="h-full rounded-full bg-[var(--accent)] transition-[width] duration-200 ease-[var(--ease-out)]"
            style={`width:${stepDisplay.pct}%`}
          ></div>
        </div>
      </div>

      <!-- Body -->
      <div class="flex-1 overflow-y-auto overscroll-contain p-5 space-y-4">
        {#if currentTx}
          <!-- Active Transaction Card -->
          <div class="surface-subtle rounded-2xl p-4 space-y-2.5">
            <div class="flex items-start justify-between gap-4">
              <div class="min-w-0">
                <div class="text-base font-semibold tracking-tight leading-snug break-words">
                  {currentTx.merchant}
                </div>
                <div class="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[var(--text-muted)] mt-1 tabular">
                  <span>{currentTx.date}</span>
                  <span>·</span>
                  <span class="truncate">{currentAccountLabel}</span>
                </div>
              </div>

              <div class="text-right shrink-0 tabular">
                <div
                  class="text-xl font-semibold hero-num {currentTx.direction === 'credit'
                    ? 'text-[var(--accent)]'
                    : ''}"
                >
                  {currentTx.direction === 'credit' ? '+' : '-'}{formatMoney(
                    currentTx.amount,
                    currentTx.currency,
                  )}
                </div>
              </div>
            </div>

            {#if currentTx.note}
              <div class="text-xs text-[var(--text-muted)] pt-2 hairline-t break-words">
                {currentTx.note}
              </div>
            {/if}

            <!-- Live Always-Apply Rule Toggle -->
            <div class="pt-2.5 hairline-t flex items-center justify-between gap-3">
              <label class="inline-flex items-start gap-2.5 cursor-pointer select-none min-w-0">
                <input
                  type="checkbox"
                  bind:checked={alwaysApply}
                  class="accent-[var(--accent)] mt-0.5 rounded shrink-0"
                />
                <span class="text-xs leading-snug min-w-0">
                  <span class="font-medium text-[var(--text)]">
                    Always apply to <strong class="font-semibold">{currentTx.merchant}</strong>
                  </span>
                  {#if matchingSiblingIds.length > 0 && alwaysApply}
                    <span class="block text-[11px] text-[var(--accent)] mt-0.5 tabular">
                      Also categorizes {matchingSiblingIds.length} other matching
                      {matchingSiblingIds.length === 1 ? 'row' : 'rows'} in queue
                    </span>
                  {/if}
                </span>
              </label>
            </div>
          </div>

          <!-- Top-Level Category Grid (1–9 keyboard shortcuts) -->
          <div class="space-y-2">
            <div class="flex items-center justify-between text-[11px] text-[var(--text-muted)]">
              <span class="font-semibold uppercase tracking-wider text-[10px]">Categories</span>
              {#if feedback}
                <span class="text-[var(--accent)] font-medium">{feedback}</span>
              {/if}
            </div>

            <div class="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
              {#each orderedRootBuckets as bucket, idx (bucket.id)}
                <button
                  type="button"
                  class="surface-subtle hover:border-[var(--text)] hover:bg-[var(--bg)] rounded-xl px-3 py-2 text-left flex items-center justify-between gap-2 transition-colors group"
                  onclick={() => assignBucket(bucket.id)}
                >
                  <span class="flex items-center gap-2 min-w-0">
                    <span
                      class="w-2.5 h-2.5 rounded-full shrink-0"
                      style={`background:${bucket.color}`}
                    ></span>
                    <span class="text-xs font-medium truncate">{bucket.name}</span>
                  </span>
                  {#if idx < 9}
                    <kbd
                      class="text-[10px] font-semibold tabular px-1.5 py-0.5 rounded bg-[var(--bg)] border border-[var(--border)] text-[var(--text-faint)] group-hover:text-[var(--text)] shrink-0"
                    >
                      {idx + 1}
                    </kbd>
                  {/if}
                </button>
              {/each}
            </div>
          </div>

          <!-- Subcategory Quick Chips -->
          {#if subcategoryChoices.length > 0}
            <div class="space-y-2">
              <div class="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                Subcategories
              </div>
              <div class="flex flex-wrap gap-1.5">
                {#each subcategoryChoices as item (item.bucket.id)}
                  <button
                    type="button"
                    class="surface-subtle hover:border-[var(--text)] hover:bg-[var(--bg)] rounded-full px-2.5 py-1 text-[11px] font-medium inline-flex items-center gap-1.5 transition-colors"
                    onclick={() => assignBucket(item.bucket.id)}
                  >
                    <span
                      class="w-2 h-2 rounded-full shrink-0"
                      style={`background:${item.bucket.color}`}
                    ></span>
                    <span>{item.bucket.name}</span>
                    {#if item.parentName}
                      <span class="text-[10px] text-[var(--text-faint)]">{item.parentName}</span>
                    {/if}
                  </button>
                {/each}
              </div>
            </div>
          {/if}
        {:else}
          <!-- All Caught Up State -->
          <div class="py-10 text-center space-y-3">
            <div
              class="w-12 h-12 rounded-full bg-[var(--accent-soft)] text-[var(--accent)] mx-auto flex items-center justify-center"
            >
              <CheckCircle2 class="w-6 h-6" />
            </div>
            <div>
              <h3 class="text-base font-semibold tracking-tight">All caught up!</h3>
              <p class="text-xs text-[var(--text-muted)] mt-1 tabular">
                {#if resolvedCount > 0}
                  Categorized {resolvedCount} {resolvedCount === 1 ? 'transaction' : 'transactions'} in this pass.
                {:else}
                  No uncategorized transactions left in this view.
                {/if}
              </p>
            </div>
            <div class="flex items-center justify-center gap-2 pt-2">
              {#if skippedIds.length > 0}
                <button
                  type="button"
                  class="btn-ghost surface px-3.5 py-2 text-xs font-medium inline-flex items-center gap-1.5"
                  onclick={reviewSkipped}
                >
                  <RotateCcw class="w-3.5 h-3.5" />
                  Review {skippedIds.length} skipped
                </button>
              {/if}
              <button
                type="button"
                class="btn-primary px-5 py-2 text-xs"
                onclick={() => (open = false)}
              >
                Done
              </button>
            </div>
          </div>
        {/if}
      </div>

      <!-- Footer -->
      {#if currentTx}
        <div
          class="px-5 py-3 safe-bottom sm:pb-3 hairline-t bg-[var(--bg-subtle)] flex items-center justify-between gap-3 text-[11px] text-[var(--text-muted)]"
        >
          <div class="hidden sm:flex items-center gap-3">
            <span class="inline-flex items-center gap-1">
              <kbd class="px-1.5 py-0.5 rounded bg-[var(--bg)] border border-[var(--border)] text-[10px] font-semibold">1–9</kbd>
              <span>Categorize</span>
            </span>
            <span class="inline-flex items-center gap-1">
              <kbd class="px-1.5 py-0.5 rounded bg-[var(--bg)] border border-[var(--border)] text-[10px] font-semibold">S</kbd>
              <span>Skip</span>
            </span>
            <span class="inline-flex items-center gap-1">
              <kbd class="px-1.5 py-0.5 rounded bg-[var(--bg)] border border-[var(--border)] text-[10px] font-semibold">Esc</kbd>
              <span>Close</span>
            </span>
          </div>

          <div class="flex items-center gap-2 ml-auto">
            {#if resolvedCount > 0}
              <span class="text-[11px] text-[var(--accent)] font-medium tabular">
                {resolvedCount} done
              </span>
            {/if}
            <button
              type="button"
              class="btn-ghost surface px-3 py-1.5 text-xs font-medium inline-flex items-center gap-1.5"
              onclick={skipCurrent}
            >
              <SkipForward class="w-3.5 h-3.5" />
              Skip
            </button>
          </div>
        </div>
      {/if}
    </div>
  </div>
{/if}
