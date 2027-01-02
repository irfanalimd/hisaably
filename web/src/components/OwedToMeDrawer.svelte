<script lang="ts">
  import { Check, HandCoins, RotateCcw, X } from 'lucide-svelte';
  import { swipeToDismiss } from '../lib/ui/sheetSwipe';
  import { formatMoney } from '../lib/vault/analytics';
  import { summarizeReimbursements, type CounterpartyOwedGroup, type ReimbursementEntry } from '../lib/vault/reimbursements';
  import { vaultStore } from '../lib/vault/store.svelte';

  let {
    open = $bindable(false),
    onInspectTransaction,
  }: {
    open: boolean;
    onInspectTransaction?: (txId: string) => void;
  } = $props();

  let tab = $state<'open' | 'history'>('open');
  let partialTxId = $state<string | null>(null);
  let partialAmount = $state('');
  let wasOpen = false;

  const prefs = $derived(vaultStore.vault.preferences);
  const currency = $derived(prefs.displayCurrency);
  const summary = $derived(summarizeReimbursements(vaultStore.vault.transactions, prefs));

  $effect(() => {
    if (open && !wasOpen) {
      partialTxId = null;
      partialAmount = '';
      if (summary.pendingCount === 0 && summary.historyItems.length > 0 && tab === 'open') {
        tab = 'history';
      }
    }
    wasOpen = open;
  });

  function closeDrawer() {
    open = false;
  }

  function handleKey(e: KeyboardEvent) {
    if (e.key === 'Escape' && open) closeDrawer();
  }

  function openPartial(entry: ReimbursementEntry) {
    partialTxId = entry.tx.id;
    partialAmount = entry.remainingOwed.toFixed(2);
  }

  function applyPartial(entry: ReimbursementEntry) {
    const val = Number(partialAmount);
    if (!Number.isFinite(val) || val <= 0) return;
    vaultStore.settleReimbursement(entry.tx.id, Math.min(entry.remainingOwed, val));
    partialTxId = null;
    partialAmount = '';
  }

  function settleAllForGroup(group: CounterpartyOwedGroup) {
    for (const item of group.items) {
      vaultStore.settleReimbursement(item.tx.id);
    }
  }

  function inspectTx(txId: string) {
    if (onInspectTransaction) {
      onInspectTransaction(txId);
    }
  }
</script>

<svelte:window onkeydown={handleKey} />

{#if open}
  <div
    class="fixed inset-0 z-50 bg-black/40 dark:bg-black/60 backdrop-blur-[2px] flex items-end sm:items-stretch justify-end"
    role="dialog"
    aria-modal="true"
    aria-label="Owed to Me"
  >
    <button
      type="button"
      class="fixed inset-0 cursor-default"
      aria-label="Close Owed to Me"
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
            <div class="inline-flex items-center gap-1.5 text-[11px] font-medium text-[var(--text-muted)]">
              <HandCoins class="w-3.5 h-3.5 text-[var(--warning)]" />
              Owed to Me
            </div>
            <h2 class="text-2xl font-semibold tracking-tight tabular mt-0.5 privacy-val">
              {formatMoney(summary.totalPendingDisplay, currency)}
            </h2>
          </div>

          <button
            type="button"
            class="btn-ghost min-w-[40px] min-h-[40px] sm:min-w-0 sm:min-h-0 p-1.5 inline-flex items-center justify-center"
            onclick={closeDrawer}
            aria-label="Close"
          >
            <X class="w-4 h-4" />
          </button>
        </div>

        <div class="grid grid-cols-2 p-0.5 rounded-full surface-subtle text-xs font-semibold">
          <button
            type="button"
            class="py-1.5 rounded-full transition-colors {tab === 'open'
              ? 'bg-[var(--bg)] text-[var(--text)] shadow-xs'
              : 'text-[var(--text-muted)] hover:text-[var(--text)]'}"
            onclick={() => (tab = 'open')}
          >
            Open ({summary.pendingCount})
          </button>
          <button
            type="button"
            class="py-1.5 rounded-full transition-colors {tab === 'history'
              ? 'bg-[var(--bg)] text-[var(--text)] shadow-xs'
              : 'text-[var(--text-muted)] hover:text-[var(--text)]'}"
            onclick={() => (tab = 'history')}
          >
            History ({summary.historyItems.length})
          </button>
        </div>
      </div>

      <!-- Body -->
      <div class="flex-1 overflow-y-auto overscroll-contain px-5 py-4 space-y-4 safe-bottom">
        {#if tab === 'open'}
          {#if summary.byCounterparty.length === 0}
            <div class="surface-subtle rounded-2xl p-8 text-center">
              <p class="text-sm font-medium">All settled up</p>
              <p class="text-xs text-[var(--text-muted)] mt-1">
                Expenses you mark as owed to you will show up here.
              </p>
            </div>
          {:else}
            {#each summary.byCounterparty as group (group.key)}
              <section class="surface-subtle rounded-2xl overflow-hidden">
                <div class="px-4 py-3 hairline-b flex items-center justify-between gap-3">
                  <div class="min-w-0">
                    <div class="text-sm font-semibold truncate">{group.counterparty}</div>
                    <div class="text-[11px] text-[var(--text-muted)] tabular">
                      {group.items.length} {group.items.length === 1 ? 'expense' : 'expenses'}
                    </div>
                  </div>

                  <div class="flex items-center gap-2 shrink-0">
                    <span class="text-sm font-semibold tabular privacy-val">
                      {formatMoney(group.totalRemainingDisplay, currency)}
                    </span>
                    {#if group.items.length > 1}
                      <button
                        type="button"
                        class="surface px-2.5 py-1 rounded-full text-[11px] font-semibold text-[var(--accent)] hover:border-[var(--accent)] transition-colors"
                        onclick={() => settleAllForGroup(group)}
                      >
                        Settle All
                      </button>
                    {/if}
                  </div>
                </div>

                <div class="divide-y divide-[var(--border)]">
                  {#each group.items as item (item.tx.id)}
                    <div class="px-4 py-3 space-y-2">
                      <div class="flex items-start justify-between gap-3">
                        <div class="min-w-0 flex-1">
                          {#if onInspectTransaction}
                            <button
                              type="button"
                              class="text-left text-xs font-medium hover:underline truncate max-w-full cursor-pointer"
                              onclick={() => inspectTx(item.tx.id)}
                            >
                              {item.tx.merchant}
                            </button>
                          {:else}
                            <div class="text-xs font-medium truncate">{item.tx.merchant}</div>
                          {/if}
                          <div class="text-[11px] text-[var(--text-muted)] tabular mt-0.5">
                            {item.tx.date} · Paid <span class="privacy-val">{formatMoney(item.tx.amount, item.tx.currency)}</span>
                            {#if item.settledAmount > 0}
                              · Received <span class="privacy-val">{formatMoney(item.settledAmount, item.tx.currency)}</span>
                            {/if}
                          </div>
                        </div>

                        <div class="text-right shrink-0">
                          <div class="text-xs font-semibold tabular text-[var(--warning)] privacy-val">
                            {formatMoney(item.remainingOwed, item.tx.currency)}
                          </div>
                          {#if item.effectiveSpend > 0}
                            <div class="text-[10px] text-[var(--text-faint)] tabular">
                              Yours <span class="privacy-val">{formatMoney(item.effectiveSpend, item.tx.currency)}</span>
                            </div>
                          {/if}
                        </div>
                      </div>

                      {#if partialTxId === item.tx.id}
                        <form
                          class="flex items-center gap-2 pt-0.5"
                          onsubmit={(e) => {
                            e.preventDefault();
                            applyPartial(item);
                          }}
                        >
                          <input
                            type="number"
                            inputmode="decimal"
                            step="0.01"
                            min="0.01"
                            max={item.remainingOwed}
                            class="input-clean py-1 px-2.5 text-xs flex-1 min-w-0 text-right tabular"
                            placeholder="Amount received"
                            aria-label="Partial payback amount"
                            bind:value={partialAmount}
                            required
                          />
                          <button type="submit" class="btn-accent px-3 py-1 text-[11px] min-h-[30px]">
                            Apply
                          </button>
                          <button
                            type="button"
                            class="btn-ghost px-2 py-1 text-[11px] min-h-[30px]"
                            onclick={() => (partialTxId = null)}
                          >
                            Cancel
                          </button>
                        </form>
                      {:else}
                        <div class="flex flex-wrap items-center gap-1.5 pt-0.5">
                          <button
                            type="button"
                            class="min-h-[28px] px-2.5 py-1 rounded-full bg-[var(--accent-soft)] text-[var(--accent)] text-[11px] font-semibold inline-flex items-center gap-1 hover:opacity-90 transition-opacity"
                            onclick={() => vaultStore.settleReimbursement(item.tx.id)}
                          >
                            <Check class="w-3 h-3" />
                            Mark Paid
                          </button>
                          <button
                            type="button"
                            class="min-h-[28px] px-2.5 py-1 rounded-full surface text-[var(--text-muted)] hover:text-[var(--text)] text-[11px] font-medium transition-colors"
                            onclick={() => openPartial(item)}
                          >
                            Partial
                          </button>
                          <button
                            type="button"
                            class="min-h-[28px] px-2.5 py-1 rounded-full btn-ghost text-[var(--text-muted)] hover:text-[var(--text)] text-[11px] font-medium"
                            onclick={() => vaultStore.writeOffReimbursement(item.tx.id)}
                          >
                            My spend
                          </button>
                        </div>
                      {/if}
                    </div>
                  {/each}
                </div>
              </section>
            {/each}
          {/if}
        {:else}
          {#if summary.historyItems.length === 0}
            <div class="surface-subtle rounded-2xl p-8 text-center">
              <p class="text-sm font-medium">No history yet</p>
              <p class="text-xs text-[var(--text-muted)] mt-1">
                Settled paybacks and written-off items appear here.
              </p>
            </div>
          {:else}
            <div class="surface-subtle rounded-2xl divide-y divide-[var(--border)] overflow-hidden">
              {#each summary.historyItems as item (item.tx.id)}
                <div class="px-4 py-3 flex items-center justify-between gap-3">
                  <div class="min-w-0 flex-1">
                    <div class="flex items-center gap-2 min-w-0">
                      {#if onInspectTransaction}
                        <button
                          type="button"
                          class="text-xs font-medium hover:underline truncate cursor-pointer"
                          onclick={() => inspectTx(item.tx.id)}
                        >
                          {item.tx.merchant}
                        </button>
                      {:else}
                        <span class="text-xs font-medium truncate">{item.tx.merchant}</span>
                      {/if}
                      <span
                        class="text-[10px] font-semibold px-1.5 py-0.5 rounded shrink-0 {item.reimbursement.status === 'settled'
                          ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                          : 'bg-[var(--bg-elevated)] text-[var(--text-muted)]'}"
                      >
                        {item.reimbursement.status === 'settled' ? 'Paid back' : 'Counted as spend'}
                      </span>
                    </div>
                    <div class="text-[11px] text-[var(--text-muted)] tabular mt-0.5">
                      {item.reimbursement.counterparty} · {item.reimbursement.settledAt ?? item.tx.date}
                    </div>
                  </div>

                  <div class="flex items-center gap-2 shrink-0">
                    <span class="text-xs font-semibold tabular privacy-val">
                      {formatMoney(item.owedAmount, item.tx.currency)}
                    </span>
                    <button
                      type="button"
                      class="btn-ghost p-1.5 text-[var(--text-muted)] hover:text-[var(--text)]"
                      onclick={() => vaultStore.reopenReimbursement(item.tx.id)}
                      title="Reopen as owed to you"
                      aria-label={`Reopen ${item.tx.merchant}`}
                    >
                      <RotateCcw class="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              {/each}
            </div>
          {/if}
        {/if}
      </div>
    </div>
  </div>
{/if}
