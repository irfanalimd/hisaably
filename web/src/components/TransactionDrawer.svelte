<script lang="ts">
  import {
    Check,
    HandCoins,
    Plus,
    Repeat,
    RotateCcw,
    Scissors,
    Sparkles,
    Tag,
    Trash2,
    X,
  } from 'lucide-svelte';
  import { swipeToDismiss } from '../lib/ui/sheetSwipe';
  import type { Bucket, Currency, ReimbursementInfo } from '../lib/types';
  import { formatMoney, getBucketDisplayPath } from '../lib/vault/analytics';
  import { suggestMerchantPattern } from '../lib/vault/ledger';
  import {
    findReimbursementMatchesForCredit,
    getRemainingOwedAmount,
    summarizeReimbursements,
  } from '../lib/vault/reimbursements';
  import { vaultStore } from '../lib/vault/store.svelte';

  let {
    open = $bindable(false),
    transactionId = null,
  }: {
    open: boolean;
    transactionId: string | null;
  } = $props();

  interface SplitDraftLeg {
    uid: string;
    amount: string;
    bucketId: string;
    note: string;
  }

  let mode = $state<'details' | 'split'>('details');

  // Edit form bindings
  let merchant = $state('');
  let date = $state('');
  let amount = $state('');
  let currency = $state<Currency>('USD');
  let direction = $state<'debit' | 'credit'>('debit');
  let bucketId = $state('other');
  let accountId = $state('');
  let extraBucketIds = $state<string[]>([]);
  let isSubscription = $state(false);
  let note = $state('');
  let tagToAdd = $state('');

  // Reimbursement editor state
  let reimbEnabled = $state(false);
  let reimbCounterparty = $state('');
  let reimbMode = $state<'full' | 'partial'>('full');
  let reimbOwedAmount = $state('');
  let partialSettleOpen = $state(false);
  let partialSettleInput = $state('');
  let linkDebitTargetId = $state('');

  // Rule & status feedback
  let ruleNotice = $state('');
  let saveError = $state('');
  let confirmDelete = $state(false);

  // Split mode state
  let splitLegs = $state<SplitDraftLeg[]>([]);
  let splitError = $state('');
  let legCounter = 0;

  const tx = $derived(
    transactionId
      ? (vaultStore.vault.transactions.find((t) => t.id === transactionId) ?? null)
      : null,
  );

  const bucketMap = $derived(new Map(vaultStore.vault.buckets.map((b) => [b.id, b])));
  const knownCounterparties = $derived(
    summarizeReimbursements(vaultStore.vault.transactions, vaultStore.vault.preferences)
      .knownCounterparties.slice(0, 5),
  );
  const linkedDebitTx = $derived(
    tx?.settlesReimbursementTxId
      ? vaultStore.vault.transactions.find((t) => t.id === tx.settlesReimbursementTxId) ?? null
      : null,
  );
  const linkedPaybackCredits = $derived(
    tx?.reimbursement?.settledByTxIds?.length
      ? tx.reimbursement.settledByTxIds
          .map((id) => vaultStore.vault.transactions.find((t) => t.id === id))
          .filter((item): item is NonNullable<typeof item> => Boolean(item))
      : [],
  );
  const openDebitsSameCurrency = $derived(
    tx && tx.direction === 'credit' && direction === 'credit'
      ? vaultStore.vault.transactions.filter(
          (t) =>
            t.direction === 'debit' &&
            t.reimbursement?.status === 'pending' &&
            getRemainingOwedAmount(t) > 0 &&
            t.currency === currency,
        )
      : [],
  );
  const parsedAmountNum = $derived(Number(amount));
  const parsedOwedNum = $derived(Number(reimbOwedAmount));
  const previewYourShare = $derived.by(() => {
    if (!Number.isFinite(parsedAmountNum) || parsedAmountNum <= 0) return null;
    if (reimbMode === 'full') return 0;
    if (!Number.isFinite(parsedOwedNum) || parsedOwedNum <= 0) return parsedAmountNum;
    return Math.max(
      0,
      Math.round((parsedAmountNum - Math.min(parsedAmountNum, parsedOwedNum)) * 100) / 100,
    );
  });

  // Flat hierarchical bucket options for clean dropdowns without {@const}
  const bucketOptions = $derived.by(() => {
    const roots = vaultStore.vault.buckets.filter((b) => !b.parentId);
    const byParent = new Map<string, Bucket[]>();
    for (const b of vaultStore.vault.buckets) {
      if (!b.parentId) continue;
      const arr = byParent.get(b.parentId) ?? [];
      arr.push(b);
      byParent.set(b.parentId, arr);
    }
    const list: { id: string; label: string; color: string }[] = [];
    for (const root of roots) {
      list.push({ id: root.id, label: root.name, color: root.color });
      const subs = byParent.get(root.id) ?? [];
      for (const sub of subs) {
        list.push({ id: sub.id, label: `${root.name} › ${sub.name}`, color: sub.color });
      }
    }
    return list;
  });

  const availableAccounts = $derived(
    vaultStore.vault.accounts.filter((a) => !a.archived || a.id === accountId),
  );

  const availableCrossTags = $derived(
    bucketOptions.filter((b) => b.id !== bucketId && !extraBucketIds.includes(b.id)),
  );

  const selectedBucketLabel = $derived(getBucketDisplayPath(bucketId, bucketMap));
  const selectedBucketColor = $derived(bucketMap.get(bucketId)?.color ?? '#71717A');

  const suggestedPattern = $derived(suggestMerchantPattern(merchant || tx?.merchant || ''));

  const splitAllocated = $derived(
    splitLegs.reduce((sum, leg) => {
      const n = Number(leg.amount);
      return sum + (Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : 0);
    }, 0),
  );

  const splitOriginalAmount = $derived(tx ? Math.round(tx.amount * 100) / 100 : 0);
  const splitRemaining = $derived(Math.round((splitOriginalAmount - splitAllocated) * 100) / 100);
  const splitBalanced = $derived(
    splitLegs.length >= 2 &&
      Math.abs(splitRemaining) <= 0.01 &&
      splitLegs.every((l) => {
        const n = Number(l.amount);
        return Number.isFinite(n) && n > 0 && Boolean(l.bucketId);
      }),
  );

  function initSplitLegs(total: number, primaryBucket: string) {
    const first = Math.round((total / 2) * 100) / 100;
    const second = Math.round((total - first) * 100) / 100;
    const altBucket = primaryBucket === 'groceries' ? 'shopping' : 'other';
    splitLegs = [
      { uid: `leg-${++legCounter}`, amount: first.toFixed(2), bucketId: primaryBucket, note: '' },
      { uid: `leg-${++legCounter}`, amount: second.toFixed(2), bucketId: altBucket, note: '' },
    ];
    splitError = '';
  }

  $effect(() => {
    if (open && tx) {
      mode = 'details';
      merchant = tx.merchant;
      date = tx.date;
      amount = tx.amount.toFixed(2);
      currency = tx.currency;
      direction = tx.direction;
      bucketId = tx.bucketId;
      accountId = tx.accountId ?? '';
      extraBucketIds = [...(tx.extraBucketIds ?? [])];
      isSubscription = Boolean(tx.isSubscription);
      note = tx.note ?? '';
      tagToAdd = '';
      ruleNotice = '';
      saveError = '';
      confirmDelete = false;
      reimbEnabled = Boolean(tx.reimbursement);
      reimbCounterparty = tx.reimbursement?.counterparty ?? '';
      reimbMode =
        tx.reimbursement && tx.reimbursement.owedAmount < tx.amount - 0.005 ? 'partial' : 'full';
      reimbOwedAmount = tx.reimbursement ? tx.reimbursement.owedAmount.toFixed(2) : '';
      partialSettleOpen = false;
      partialSettleInput = tx.reimbursement ? getRemainingOwedAmount(tx).toFixed(2) : '';
      if (tx.direction === 'credit' && !tx.settlesReimbursementTxId) {
        const topMatch = findReimbursementMatchesForCredit(tx, vaultStore.vault.transactions)[0];
        linkDebitTargetId = topMatch?.tx.id ?? '';
      } else {
        linkDebitTargetId = '';
      }
      initSplitLegs(tx.amount, tx.bucketId);
    }
  });

  function closeDrawer() {
    open = false;
  }

  function handleSaveDetails(e: SubmitEvent) {
    e.preventDefault();
    if (!tx) return;
    const parsedAmount = Number(amount);
    if (!merchant.trim()) {
      saveError = 'Merchant name is required.';
      return;
    }
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      saveError = 'Enter a valid positive amount.';
      return;
    }

    let reimbursement: ReimbursementInfo | undefined;
    if (direction === 'debit' && reimbEnabled) {
      const rawOwed = reimbMode === 'full' ? parsedAmount : Number(reimbOwedAmount);
      const owedAmt =
        Number.isFinite(rawOwed) && rawOwed > 0
          ? Math.min(parsedAmount, Math.round(rawOwed * 100) / 100)
          : parsedAmount;
      if (tx.reimbursement) {
        reimbursement = {
          ...tx.reimbursement,
          owedAmount: owedAmt,
          counterparty: reimbCounterparty.trim() || 'Someone',
        };
      } else {
        reimbursement = {
          owedAmount: owedAmt,
          counterparty: reimbCounterparty.trim() || 'Someone',
          status: 'pending',
        };
      }
    }

    vaultStore.updateTransaction(tx.id, {
      merchant: merchant.trim(),
      date,
      amount: parsedAmount,
      currency,
      direction,
      bucketId,
      accountId: accountId || undefined,
      extraBucketIds,
      isSubscription,
      note,
      reimbursement,
    });
    open = false;
  }

  function applyPartialSettle() {
    if (!tx) return;
    const val = Number(partialSettleInput);
    if (!Number.isFinite(val) || val <= 0) return;
    const rem = getRemainingOwedAmount(tx);
    vaultStore.settleReimbursement(tx.id, Math.min(rem, val));
    partialSettleOpen = false;
  }

  function linkCreditAsPayback() {
    if (!tx || !linkDebitTargetId) return;
    const debit = vaultStore.vault.transactions.find((t) => t.id === linkDebitTargetId);
    if (!debit) return;
    const rem = getRemainingOwedAmount(debit);
    vaultStore.settleReimbursement(debit.id, Math.min(tx.amount, rem), tx.id);
    bucketId = 'transfers';
  }

  function addCrossTag() {
    if (!tagToAdd || tagToAdd === bucketId || extraBucketIds.includes(tagToAdd)) return;
    extraBucketIds = [...extraBucketIds, tagToAdd];
    tagToAdd = '';
  }

  function removeCrossTag(id: string) {
    extraBucketIds = extraBucketIds.filter((item) => item !== id);
  }

  function createAlwaysRule() {
    if (!suggestedPattern) return;
    vaultStore.upsertMerchantRule({
      pattern: suggestedPattern,
      bucketId,
      isSubscription: isSubscription || bucketId === 'subscriptions',
    });
    const updated = vaultStore.applyAllMerchantRules();
    ruleNotice =
      updated > 0
        ? `Rule saved ("${suggestedPattern}" → ${selectedBucketLabel}) · updated ${updated} ${updated === 1 ? 'entry' : 'entries'}.`
        : `Rule saved ("${suggestedPattern}" → ${selectedBucketLabel}).`;
  }

  function handleSplitAmountInput(index: number, rawValue: string) {
    splitLegs[index].amount = rawValue;
    splitError = '';

    // Auto-fill the last leg whenever any earlier leg is edited
    const lastIdx = splitLegs.length - 1;
    if (index < lastIdx && tx) {
      let sumBeforeLast = 0;
      for (let i = 0; i < lastIdx; i++) {
        const val = Number(splitLegs[i].amount);
        if (Number.isFinite(val) && val > 0) {
          sumBeforeLast += Math.round(val * 100) / 100;
        }
      }
      const rest = Math.round((tx.amount - sumBeforeLast) * 100) / 100;
      splitLegs[lastIdx].amount = rest > 0 ? rest.toFixed(2) : '0.00';
    }
  }

  function fillRemainderIntoLeg(index: number) {
    const current = Number(splitLegs[index].amount);
    const currentVal = Number.isFinite(current) && current > 0 ? current : 0;
    const nextVal = Math.round((currentVal + splitRemaining) * 100) / 100;
    if (nextVal > 0) {
      splitLegs[index].amount = nextVal.toFixed(2);
      splitError = '';
    }
  }

  function addSplitLeg() {
    const rest = splitRemaining > 0 ? splitRemaining : 0;
    splitLegs = [
      ...splitLegs,
      {
        uid: `leg-${++legCounter}`,
        amount: rest > 0 ? rest.toFixed(2) : '',
        bucketId: 'other',
        note: '',
      },
    ];
  }

  function removeSplitLeg(index: number) {
    if (splitLegs.length <= 2) return;
    splitLegs = splitLegs.filter((_, i) => i !== index);
  }

  function handleSaveSplit(e: SubmitEvent) {
    e.preventDefault();
    if (!tx) return;
    try {
      const payload = splitLegs.map((leg) => ({
        amount: Number(leg.amount),
        bucketId: leg.bucketId,
        note: leg.note.trim() || undefined,
      }));
      vaultStore.splitTransaction(tx.id, payload);
      open = false;
    } catch (err) {
      splitError = err instanceof Error ? err.message : 'Unable to split transaction.';
    }
  }

  function handleDelete() {
    if (!tx) return;
    if (!confirmDelete) {
      confirmDelete = true;
      return;
    }
    vaultStore.deleteTransaction(tx.id);
    open = false;
  }

  function getTagColor(id: string): string {
    return bucketMap.get(id)?.color ?? '#71717A';
  }

  function getTagLabel(id: string): string {
    return getBucketDisplayPath(id, bucketMap);
  }
</script>

{#if open && tx}
  <div
    class="fixed inset-0 z-50 flex items-end sm:items-stretch sm:justify-end animate-backdrop"
    role="dialog"
    aria-modal="true"
    aria-label="Transaction inspector"
  >
    <button
      type="button"
      class="fixed inset-0 bg-black/45 backdrop-blur-xs cursor-default"
      aria-label="Close transaction inspector"
      onclick={closeDrawer}
    ></button>

    <div
      {@attach swipeToDismiss(closeDrawer)}
      class="relative z-10 surface sm:hairline-l animate-sheet-drawer w-full sm:max-w-lg rounded-t-[20px] sm:rounded-none max-h-[88dvh] sm:max-h-none sm:h-dvh flex flex-col overflow-hidden"
    >
      <div class="sheet-grab sm:hidden" aria-hidden="true"></div>
      <!-- Header -->
      <div class="px-5 pt-2 pb-4 sm:py-4 hairline-b space-y-3">
        <div class="flex items-start justify-between gap-3">
          <div class="min-w-0">
            <div class="text-[11px] font-medium text-[var(--text-muted)] tabular">
              {tx.date} · {tx.source}
            </div>
            <h2 class="text-base font-semibold tracking-tight truncate mt-0.5">
              {tx.merchant}
            </h2>
          </div>

          <div class="flex items-center gap-2 shrink-0">
            <span
              class="text-base font-semibold tabular privacy-val {tx.direction === 'credit'
                ? 'text-[var(--accent)]'
                : ''}"
            >
              {tx.direction === 'credit' ? '+' : '-'}{formatMoney(tx.amount, tx.currency)}
            </span>
            <button
              type="button"
              class="btn-ghost min-w-[40px] min-h-[40px] sm:min-w-0 sm:min-h-0 p-1.5 inline-flex items-center justify-center"
              onclick={closeDrawer}
              aria-label="Close"
            >
              <X class="w-4 h-4" />
            </button>
          </div>
        </div>

        <!-- Mode Switcher: Details | Split -->
        <div class="grid grid-cols-2 p-0.5 rounded-full surface-subtle text-xs font-semibold">
          <button
            type="button"
            class="py-1.5 rounded-full transition-colors {mode === 'details'
              ? 'bg-[var(--bg)] text-[var(--text)] shadow-xs'
              : 'text-[var(--text-muted)] hover:text-[var(--text)]'}"
            onclick={() => (mode = 'details')}
          >
            Details
          </button>
          <button
            type="button"
            class="py-1.5 rounded-full transition-colors inline-flex items-center justify-center gap-1.5 {mode === 'split'
              ? 'bg-[var(--bg)] text-[var(--text)] shadow-xs'
              : 'text-[var(--text-muted)] hover:text-[var(--text)]'}"
            onclick={() => (mode = 'split')}
          >
            <Scissors class="w-3.5 h-3.5" />
            Split Transaction
          </button>
        </div>
      </div>

      {#if mode === 'details'}
        <form onsubmit={handleSaveDetails} class="flex-1 flex flex-col min-h-0">
          <div class="flex-1 overflow-y-auto overscroll-contain px-5 py-4 space-y-4 text-xs">
            <!-- Merchant -->
            <label class="block space-y-1">
              <span class="text-[11px] font-medium text-[var(--text-muted)]">Merchant</span>
              <input
                type="text"
                class="input-clean w-full text-sm"
                bind:value={merchant}
                required
              />
            </label>

            <!-- Date + Direction -->
            <div class="grid grid-cols-2 gap-3">
              <label class="block space-y-1">
                <span class="text-[11px] font-medium text-[var(--text-muted)]">Date</span>
                <input type="date" class="input-clean w-full text-xs tabular" bind:value={date} required />
              </label>

              <div class="space-y-1">
                <span class="block text-[11px] font-medium text-[var(--text-muted)]">Direction</span>
                <div class="grid grid-cols-2 p-0.5 rounded-full surface-subtle font-semibold h-[38px]">
                  <button
                    type="button"
                    class="rounded-full text-xs {direction === 'debit'
                      ? 'bg-[var(--bg)] text-[var(--text)] shadow-xs'
                      : 'text-[var(--text-muted)]'}"
                    onclick={() => (direction = 'debit')}
                  >
                    Debit
                  </button>
                  <button
                    type="button"
                    class="rounded-full text-xs {direction === 'credit'
                      ? 'bg-[var(--bg)] text-[var(--accent)] shadow-xs'
                      : 'text-[var(--text-muted)]'}"
                    onclick={() => (direction = 'credit')}
                  >
                    Credit
                  </button>
                </div>
              </div>
            </div>

            <!-- Amount + Currency -->
            <div class="grid grid-cols-12 gap-3">
              <label class="col-span-4 block space-y-1">
                <span class="text-[11px] font-medium text-[var(--text-muted)]">Currency</span>
                <select class="input-clean w-full text-xs" bind:value={currency}>
                  <option value="USD">$ USD</option>
                  <option value="INR">₹ INR</option>
                </select>
              </label>

              <label class="col-span-8 block space-y-1">
                <span class="text-[11px] font-medium text-[var(--text-muted)]">Amount</span>
                <input
                  type="number"
                  inputmode="decimal"
                  step="0.01"
                  min="0.01"
                  class="input-clean w-full text-right text-sm font-semibold tabular"
                  bind:value={amount}
                  required
                />
              </label>
            </div>

            <!-- Linked Account -->
            <label class="block space-y-1">
              <span class="text-[11px] font-medium text-[var(--text-muted)]">Account</span>
              <select class="input-clean w-full text-xs" bind:value={accountId}>
                <option value="">Unassigned</option>
                {#each availableAccounts as acc (acc.id)}
                  <option value={acc.id}>
                    {acc.name} ({acc.institution})
                  </option>
                {/each}
              </select>
            </label>

            <!-- Primary Category / Subcategory -->
            <div class="space-y-2">
              <label class="block space-y-1">
                <span class="text-[11px] font-medium text-[var(--text-muted)]">
                  Primary Category (used in charts)
                </span>
                <div class="relative flex items-center">
                  <span
                    class="w-2.5 h-2.5 rounded-full absolute left-3 pointer-events-none"
                    style={`background:${selectedBucketColor}`}
                  ></span>
                  <select class="input-clean w-full pl-8 text-xs" bind:value={bucketId}>
                    {#each bucketOptions as opt (opt.id)}
                      <option value={opt.id}>{opt.label}</option>
                    {/each}
                  </select>
                </div>
              </label>

              <!-- 1-Click Auto-Rule Creation -->
              {#if suggestedPattern}
                <button
                  type="button"
                  class="w-full px-3 py-2 rounded-xl surface-subtle hover:border-[var(--text)] flex items-center justify-between gap-2 text-left transition-colors"
                  onclick={createAlwaysRule}
                >
                  <span class="inline-flex items-center gap-2 min-w-0">
                    <Sparkles class="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                    <span class="truncate text-[11px] font-medium">
                      Always categorize <strong>{merchant.trim() || tx.merchant}</strong> as
                      <strong>{selectedBucketLabel}</strong>
                    </span>
                  </span>
                  <span class="text-[10px] font-semibold text-[var(--accent)] shrink-0">
                    Create Rule
                  </span>
                </button>
              {/if}

              {#if ruleNotice}
                <div class="px-3 py-2 rounded-xl bg-[var(--accent-soft)] text-[var(--accent)] text-[11px] font-medium flex items-center gap-1.5">
                  <Check class="w-3.5 h-3.5 shrink-0" />
                  <span>{ruleNotice}</span>
                </div>
              {/if}
            </div>

            <!-- Cross-Category Tags -->
            <div class="space-y-1.5">
              <div class="flex items-center justify-between">
                <span class="text-[11px] font-medium text-[var(--text-muted)] inline-flex items-center gap-1">
                  <Tag class="w-3 h-3" />
                  Cross-Category Tags
                </span>
                <span class="text-[10px] text-[var(--text-faint)]">Never double-counted</span>
              </div>

              {#if extraBucketIds.length > 0}
                <div class="flex flex-wrap gap-1.5">
                  {#each extraBucketIds as tagId (tagId)}
                    <span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full surface-subtle text-[11px] font-medium">
                      <span
                        class="w-1.5 h-1.5 rounded-full"
                        style={`background:${getTagColor(tagId)}`}
                      ></span>
                      <span>{getTagLabel(tagId)}</span>
                      <button
                        type="button"
                        class="text-[var(--text-faint)] hover:text-[var(--text)]"
                        onclick={() => removeCrossTag(tagId)}
                        aria-label="Remove tag"
                      >
                        <X class="w-3 h-3" />
                      </button>
                    </span>
                  {/each}
                </div>
              {/if}

              <div class="flex items-center gap-2">
                <select class="input-clean flex-1 py-1.5 text-xs" bind:value={tagToAdd}>
                  <option value="">Add cross-category tag...</option>
                  {#each availableCrossTags as opt (opt.id)}
                    <option value={opt.id}>{opt.label}</option>
                  {/each}
                </select>
                <button
                  type="button"
                  class="surface px-3 py-1.5 rounded-full text-xs font-medium hover:border-[var(--text)] disabled:opacity-40"
                  disabled={!tagToAdd}
                  onclick={addCrossTag}
                >
                  Add
                </button>
              </div>
            </div>

            <!-- Recurring Toggle -->
            <div class="surface-subtle rounded-xl px-3.5 py-2.5 flex items-center justify-between gap-3">
              <div class="flex items-center gap-2">
                <Repeat class="w-3.5 h-3.5 text-[var(--text-muted)]" />
                <div>
                  <div class="text-xs font-medium">Recurring charge</div>
                  <div class="text-[10px] text-[var(--text-faint)]">
                    Flags this merchant for recurring bill tracking
                  </div>
                </div>
              </div>
              <input
                type="checkbox"
                class="w-4 h-4 accent-[var(--accent)] cursor-pointer"
                bind:checked={isSubscription}
                aria-label="Mark as recurring"
              />
            </div>

            <!-- Reimbursement / Owed to Me -->
            {#if direction === 'debit'}
              <div class="surface-subtle rounded-xl p-3.5 space-y-3">
                <div class="flex items-center justify-between gap-3">
                  <div class="flex items-center gap-2">
                    <HandCoins class="w-3.5 h-3.5 text-[var(--warning)]" />
                    <div>
                      <div class="text-xs font-medium">Someone owes me for this</div>
                      <div class="text-[10px] text-[var(--text-faint)]">
                        Excludes the owed share from your spending right away
                      </div>
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    class="w-4 h-4 accent-[var(--accent)] cursor-pointer"
                    bind:checked={reimbEnabled}
                    aria-label="Mark as reimbursable"
                  />
                </div>

                {#if reimbEnabled}
                  {#if knownCounterparties.length > 0}
                    <div class="flex flex-wrap items-center gap-1.5">
                      {#each knownCounterparties as person (person)}
                        <button
                          type="button"
                          class="px-2.5 py-1 rounded-full text-[11px] font-medium transition-colors {reimbCounterparty.trim().toLowerCase() === person.toLowerCase()
                            ? 'bg-[var(--text)] text-[var(--bg)]'
                            : 'surface text-[var(--text-muted)] hover:text-[var(--text)]'}"
                          onclick={() => (reimbCounterparty = person)}
                        >
                          {person}
                        </button>
                      {/each}
                    </div>
                  {/if}

                  <input
                    type="text"
                    class="input-clean w-full text-xs"
                    placeholder="Who owes you? (e.g. Alex, Office, Parents)"
                    aria-label="Who owes you"
                    bind:value={reimbCounterparty}
                  />

                  <div class="grid grid-cols-2 rounded-full bg-[var(--bg-elevated)] p-0.5 text-[11px] font-semibold">
                    <button
                      type="button"
                      class="py-1 rounded-full transition-colors {reimbMode === 'full'
                        ? 'bg-[var(--text)] text-[var(--bg)]'
                        : 'text-[var(--text-muted)] hover:text-[var(--text)]'}"
                      onclick={() => (reimbMode = 'full')}
                    >
                      Full bill
                    </button>
                    <button
                      type="button"
                      class="py-1 rounded-full transition-colors {reimbMode === 'partial'
                        ? 'bg-[var(--text)] text-[var(--bg)]'
                        : 'text-[var(--text-muted)] hover:text-[var(--text)]'}"
                      onclick={() => {
                        reimbMode = 'partial';
                        if (!reimbOwedAmount && Number.isFinite(parsedAmountNum) && parsedAmountNum > 0) {
                          reimbOwedAmount = (Math.round((parsedAmountNum / 2) * 100) / 100).toFixed(2);
                        }
                      }}
                    >
                      Part of bill
                    </button>
                  </div>

                  {#if reimbMode === 'partial'}
                    <div class="flex items-center gap-2">
                      <label class="text-[11px] text-[var(--text-muted)] shrink-0" for="td-owed-amount">
                        Owed back
                      </label>
                      <input
                        id="td-owed-amount"
                        type="number"
                        inputmode="decimal"
                        step="0.01"
                        min="0.01"
                        max={Number.isFinite(parsedAmountNum) && parsedAmountNum > 0 ? parsedAmountNum : undefined}
                        class="input-clean flex-1 min-w-0 py-1.5 text-right text-xs font-semibold tabular"
                        bind:value={reimbOwedAmount}
                      />
                    </div>
                  {/if}

                  {#if previewYourShare !== null}
                    <div class="flex items-center justify-between text-[11px] text-[var(--text-muted)] tabular">
                      <span>Your spend</span>
                      <strong class="text-[var(--text)] privacy-val">{formatMoney(previewYourShare, currency)}</strong>
                    </div>
                  {/if}

                  {#if tx.reimbursement}
                    <div class="pt-2 hairline-t space-y-2">
                      <div class="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                        <span
                          class="px-2 py-0.5 rounded-full font-semibold {tx.reimbursement.status === 'settled'
                            ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                            : tx.reimbursement.status === 'written_off'
                              ? 'bg-[var(--bg-elevated)] text-[var(--text-muted)]'
                              : 'bg-[var(--warning-soft)] text-[var(--warning)]'}"
                        >
                          {#if tx.reimbursement.status === 'pending'}
                            Pending · <span class="privacy-val">{formatMoney(getRemainingOwedAmount(tx), tx.currency)}</span> left
                          {:else if tx.reimbursement.status === 'settled'}
                            Paid back{tx.reimbursement.settledAt ? ` · ${tx.reimbursement.settledAt}` : ''}
                          {:else}
                            Counted as spend
                          {/if}
                        </span>
                      </div>

                      {#if linkedPaybackCredits.length > 0}
                        <div class="space-y-1">
                          {#each linkedPaybackCredits as cred (cred.id)}
                            <div class="flex items-center justify-between text-[11px] text-[var(--text-muted)] tabular">
                              <span class="truncate">{cred.date} · {cred.merchant}</span>
                              <span class="font-medium text-[var(--accent)] shrink-0 privacy-val">
                                +{formatMoney(cred.amount, cred.currency)}
                              </span>
                            </div>
                          {/each}
                        </div>
                      {/if}

                      {#if tx.reimbursement.status === 'pending'}
                        {#if partialSettleOpen}
                          <div class="flex items-center gap-2">
                            <input
                              type="number"
                              inputmode="decimal"
                              step="0.01"
                              min="0.01"
                              max={getRemainingOwedAmount(tx)}
                              class="input-clean py-1 px-2 text-xs flex-1 min-w-0 text-right tabular"
                              placeholder="Amount received"
                              aria-label="Partial payback amount"
                              bind:value={partialSettleInput}
                            />
                            <button
                              type="button"
                              class="btn-accent px-3 py-1 text-[11px]"
                              onclick={applyPartialSettle}
                            >
                              Save
                            </button>
                            <button
                              type="button"
                              class="btn-ghost px-2 py-1 text-[11px]"
                              onclick={() => (partialSettleOpen = false)}
                            >
                              Cancel
                            </button>
                          </div>
                        {:else}
                          <div class="flex flex-wrap items-center gap-1.5">
                            <button
                              type="button"
                              class="px-2.5 py-1 rounded-full bg-[var(--accent-soft)] text-[var(--accent)] text-[11px] font-semibold inline-flex items-center gap-1"
                              onclick={() => vaultStore.settleReimbursement(tx.id)}
                            >
                              <Check class="w-3 h-3" />
                              Mark Paid
                            </button>
                            <button
                              type="button"
                              class="px-2.5 py-1 rounded-full surface text-[var(--text-muted)] hover:text-[var(--text)] text-[11px] font-medium"
                              onclick={() => {
                                partialSettleInput = getRemainingOwedAmount(tx).toFixed(2);
                                partialSettleOpen = true;
                              }}
                            >
                              Partial Payback
                            </button>
                            <button
                              type="button"
                              class="px-2.5 py-1 rounded-full btn-ghost text-[var(--text-muted)] hover:text-[var(--text)] text-[11px] font-medium"
                              onclick={() => vaultStore.writeOffReimbursement(tx.id)}
                            >
                              Count as my spend
                            </button>
                          </div>
                        {/if}
                      {:else}
                        <button
                          type="button"
                          class="px-2.5 py-1 rounded-full surface text-[var(--text-muted)] hover:text-[var(--text)] text-[11px] font-medium inline-flex items-center gap-1"
                          onclick={() => vaultStore.reopenReimbursement(tx.id)}
                        >
                          <RotateCcw class="w-3 h-3" />
                          Reopen as Pending
                        </button>
                      {/if}
                    </div>
                  {/if}
                {/if}
              </div>
            {:else if linkedDebitTx}
              <div class="surface-subtle rounded-xl p-3.5 flex items-center justify-between gap-3">
                <div class="min-w-0">
                  <div class="text-xs font-medium text-[var(--accent)]">Linked payback</div>
                  <div class="text-[11px] text-[var(--text-muted)] truncate mt-0.5 tabular">
                    {linkedDebitTx.reimbursement?.counterparty ?? 'Someone'} · {linkedDebitTx.merchant} ({linkedDebitTx.date})
                  </div>
                </div>
                <button
                  type="button"
                  class="px-2.5 py-1 rounded-full surface text-[11px] font-medium hover:border-[var(--text)] shrink-0"
                  onclick={() => vaultStore.unlinkReimbursementCredit(tx.id)}
                >
                  Unlink
                </button>
              </div>
            {:else if openDebitsSameCurrency.length > 0}
              <div class="surface-subtle rounded-xl p-3.5 space-y-2">
                <div class="flex items-center gap-1.5 text-xs font-medium">
                  <HandCoins class="w-3.5 h-3.5 text-[var(--warning)]" />
                  Received payback?
                </div>
                <div class="flex items-center gap-2">
                  <select class="input-clean flex-1 py-1.5 text-xs min-w-0" bind:value={linkDebitTargetId}>
                    <option value="">Select open expense...</option>
                    {#each openDebitsSameCurrency as openTx (openTx.id)}
                      <option value={openTx.id}>
                        {openTx.reimbursement?.counterparty ?? 'Someone'} · {openTx.merchant} ({formatMoney(getRemainingOwedAmount(openTx), openTx.currency)})
                      </option>
                    {/each}
                  </select>
                  <button
                    type="button"
                    class="btn-accent px-3 py-1.5 text-[11px] shrink-0 disabled:opacity-40"
                    disabled={!linkDebitTargetId}
                    onclick={linkCreditAsPayback}
                  >
                    Link as Payback
                  </button>
                </div>
              </div>
            {/if}

            <!-- Notes -->
            <label class="block space-y-1">
              <span class="text-[11px] font-medium text-[var(--text-muted)]">Notes</span>
              <textarea
                rows="3"
                class="input-clean w-full text-xs resize-none"
                placeholder="Receipt details, split context, reimbursement ref..."
                bind:value={note}
              ></textarea>
            </label>

            {#if saveError}
              <p class="text-xs text-[var(--danger)]">{saveError}</p>
            {/if}
          </div>

          <!-- Footer -->
          <div class="px-5 py-3.5 safe-bottom sm:pb-3.5 hairline-t bg-[var(--bg-subtle)] flex items-center justify-between gap-3">
            <button
              type="button"
              class="btn-ghost px-3 py-2 text-xs font-medium inline-flex items-center gap-1.5 {confirmDelete
                ? 'bg-[var(--danger-soft)] text-[var(--danger)]'
                : 'text-[var(--danger)]'}"
              onclick={handleDelete}
            >
              <Trash2 class="w-3.5 h-3.5" />
              {confirmDelete ? 'Confirm Delete' : 'Delete'}
            </button>

            <div class="flex items-center gap-2">
              <button
                type="button"
                class="btn-ghost px-3.5 py-2 text-xs font-medium"
                onclick={closeDrawer}
              >
                Cancel
              </button>
              <button type="submit" class="btn-primary px-5 py-2 text-xs">
                Save Changes
              </button>
            </div>
          </div>
        </form>
      {:else}
        <!-- Atomic Split Transaction Mode -->
        <form onsubmit={handleSaveSplit} class="flex-1 flex flex-col min-h-0">
          <div class="flex-1 overflow-y-auto overscroll-contain px-5 py-4 space-y-4 text-xs">
            <!-- Allocation Balance Banner -->
            <div class="surface-subtle rounded-2xl p-3.5 flex items-center justify-between gap-3">
              <div>
                <div class="text-[11px] text-[var(--text-muted)]">Original Total</div>
                <div class="text-lg font-semibold tabular mt-0.5 privacy-val">
                  {formatMoney(splitOriginalAmount, tx.currency)}
                </div>
              </div>

              <div class="text-right">
                {#if Math.abs(splitRemaining) <= 0.01}
                  <span class="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[var(--accent-soft)] text-[var(--accent)] text-[11px] font-semibold tabular">
                    <Check class="w-3 h-3" />
                    <span class="privacy-val">{formatMoney(0, tx.currency)}</span> left to allocate
                  </span>
                {:else if splitRemaining > 0}
                  <span class="inline-flex items-center gap-1 px-2.5 py-1 rounded-full surface text-[var(--text)] text-[11px] font-semibold tabular">
                    <span class="privacy-val">{formatMoney(splitRemaining, tx.currency)}</span> left to allocate
                  </span>
                {:else}
                  <span class="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[var(--danger-soft)] text-[var(--danger)] text-[11px] font-semibold tabular">
                    Over by <span class="privacy-val">{formatMoney(Math.abs(splitRemaining), tx.currency)}</span>
                  </span>
                {/if}
                <div class="text-[10px] text-[var(--text-faint)] mt-1">
                  Editing earlier legs auto-fills the final leg
                </div>
              </div>
            </div>

            <!-- Split Legs -->
            <div class="space-y-2.5">
              {#each splitLegs as leg, idx (leg.uid)}
                <div class="surface rounded-2xl p-3.5 space-y-2.5">
                  <div class="flex items-center justify-between gap-2">
                    <span class="text-[11px] font-semibold text-[var(--text-muted)] tabular">
                      Split {idx + 1}
                    </span>
                    <div class="flex items-center gap-2">
                      {#if Math.abs(splitRemaining) > 0.01}
                        <button
                          type="button"
                          class="text-[10px] font-semibold text-[var(--accent)] hover:underline"
                          onclick={() => fillRemainderIntoLeg(idx)}
                        >
                          Fill rest
                        </button>
                      {/if}
                      {#if splitLegs.length > 2}
                        <button
                          type="button"
                          class="btn-ghost p-1 hover:text-[var(--danger)]"
                          onclick={() => removeSplitLeg(idx)}
                          aria-label="Remove split leg"
                        >
                          <Trash2 class="w-3 h-3" />
                        </button>
                      {/if}
                    </div>
                  </div>

                  <div class="grid grid-cols-12 gap-2">
                    <select
                      class="input-clean col-span-7 py-2 text-xs"
                      bind:value={leg.bucketId}
                    >
                      {#each bucketOptions as opt (opt.id)}
                        <option value={opt.id}>{opt.label}</option>
                      {/each}
                    </select>

                    <input
                      type="number"
                      inputmode="decimal"
                      step="0.01"
                      min="0.01"
                      class="input-clean col-span-5 py-2 text-right font-semibold tabular text-xs"
                      placeholder="0.00"
                      value={leg.amount}
                      oninput={(e) => handleSplitAmountInput(idx, e.currentTarget.value)}
                      required
                    />
                  </div>

                  <input
                    type="text"
                    class="input-clean w-full py-1.5 text-xs"
                    placeholder="Optional note for this split (e.g., Produce, Household)..."
                    bind:value={leg.note}
                  />
                </div>
              {/each}
            </div>

            <button
              type="button"
              class="w-full py-2.5 rounded-xl border border-dashed border-[var(--border-strong)] text-xs font-medium text-[var(--text-muted)] hover:text-[var(--text)] hover:border-[var(--text)] inline-flex items-center justify-center gap-1.5 transition-colors"
              onclick={addSplitLeg}
            >
              <Plus class="w-3.5 h-3.5" />
              Add Another Split
            </button>

            <p class="text-[11px] text-[var(--text-faint)] leading-relaxed">
              Atomically replaces this transaction with {splitLegs.length} separate entries preserving date, merchant, account, and statement deduplication hashes so future re-imports never duplicate it.
            </p>

            {#if splitError}
              <p class="text-xs text-[var(--danger)]">{splitError}</p>
            {/if}
          </div>

          <div class="px-5 py-3.5 safe-bottom sm:pb-3.5 hairline-t bg-[var(--bg-subtle)] flex items-center justify-between gap-3">
            <button
              type="button"
              class="btn-ghost px-3.5 py-2 text-xs font-medium"
              onclick={() => (mode = 'details')}
            >
              Back
            </button>

            <button
              type="submit"
              class="btn-primary px-5 py-2 text-xs inline-flex items-center gap-1.5"
              disabled={!splitBalanced}
            >
              <Scissors class="w-3.5 h-3.5" />
              Save {splitLegs.length} Splits
            </button>
          </div>
        </form>
      {/if}
    </div>
  </div>
{/if}
