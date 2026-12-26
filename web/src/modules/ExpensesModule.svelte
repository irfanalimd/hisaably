<script lang="ts">
  import { Plus, Search, Trash2 } from 'lucide-svelte';
  import {
    convertCurrency,
    filterTransactionsInRange,
    formatMoney,
    resolveDateRange,
  } from '../lib/vault/analytics';
  import { vaultStore } from '../lib/vault/store.svelte';

  const prefs = $derived(vaultStore.vault.preferences);
  const currency = $derived(prefs.displayCurrency);

  let query = $state('');
  let selectedBucket = $state<string>('all');
  let scope = $state<'window' | 'all'>('window');
  let showNewBucket = $state(false);
  let newBucketName = $state('');
  let newBucketColor = $state('#10B981');

  const range = $derived(resolveDateRange(vaultStore.windowMode, prefs));
  const bucketMap = $derived(new Map(vaultStore.vault.buckets.map((b) => [b.id, b])));

  const filtered = $derived.by(() => {
    const base =
      scope === 'window'
        ? filterTransactionsInRange(vaultStore.vault.transactions, range)
        : vaultStore.vault.transactions;

    const q = query.trim().toLowerCase();
    return base.filter((t) => {
      if (selectedBucket !== 'all' && t.bucketId !== selectedBucket) return false;
      if (!q) return true;
      return (
        t.merchant.toLowerCase().includes(q) ||
        t.source.toLowerCase().includes(q) ||
        (t.note ?? '').toLowerCase().includes(q) ||
        (bucketMap.get(t.bucketId)?.name ?? '').toLowerCase().includes(q)
      );
    });
  });

  const filteredDebitTotal = $derived(
    filtered.reduce((sum, t) => {
      if (t.direction !== 'debit') return sum;
      return sum + convertCurrency(t.amount, t.currency, currency, prefs.usdToInrRate);
    }, 0),
  );

  function createBucket(e: SubmitEvent) {
    e.preventDefault();
    if (!newBucketName.trim()) return;
    vaultStore.addBucket({
      name: newBucketName.trim(),
      color: newBucketColor,
      icon: 'tag',
      kind: 'expense',
    });
    newBucketName = '';
    showNewBucket = false;
  }
</script>

<div class="space-y-6">
  <div class="flex flex-wrap items-end justify-between gap-4">
    <div>
      <div class="text-xs font-medium text-[var(--text-muted)]">
        {scope === 'window' ? range.label : 'All time'} · {filtered.length} entries
      </div>
      <h1 class="text-3xl font-semibold tracking-tight hero-num mt-1">
        {formatMoney(filteredDebitTotal, currency)}
      </h1>
    </div>

    <div class="flex items-center gap-2">
      <div class="flex rounded-full surface-subtle p-0.5 text-xs font-medium">
        <button
          type="button"
          class="px-3 py-1.5 rounded-full {scope === 'window' ? 'bg-[var(--bg)] text-[var(--text)] shadow-xs' : 'text-[var(--text-muted)]'}"
          onclick={() => (scope = 'window')}
        >
          {range.label.split(' ')[0]}
        </button>
        <button
          type="button"
          class="px-3 py-1.5 rounded-full {scope === 'all' ? 'bg-[var(--bg)] text-[var(--text)] shadow-xs' : 'text-[var(--text-muted)]'}"
          onclick={() => (scope = 'all')}
        >
          All Time
        </button>
      </div>
      <button
        type="button"
        class="btn-primary px-3.5 py-2 text-xs inline-flex items-center gap-1.5"
        onclick={() => (vaultStore.quickAddOpen = true)}
      >
        <Plus class="w-3.5 h-3.5" />
        Add
      </button>
    </div>
  </div>

  <!-- Search + Bucket Pills -->
  <div class="space-y-3">
    <div class="relative">
      <Search class="w-4 h-4 text-[var(--text-faint)] absolute left-3.5 top-1/2 -translate-y-1/2" />
      <input
        type="search"
        class="input-clean w-full pl-10 text-sm"
        placeholder="Search merchant, UPI app, bank, or bucket..."
        bind:value={query}
      />
    </div>

    <div class="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-1">
      <button
        type="button"
        class="px-3 py-1.5 rounded-full text-xs font-medium shrink-0 transition-colors {selectedBucket === 'all'
          ? 'bg-[var(--text)] text-[var(--bg)]'
          : 'surface-subtle text-[var(--text-muted)] hover:text-[var(--text)]'}"
        onclick={() => (selectedBucket = 'all')}
      >
        All Buckets
      </button>
      {#each vaultStore.vault.buckets as b}
        <button
          type="button"
          class="px-3 py-1.5 rounded-full text-xs font-medium shrink-0 inline-flex items-center gap-1.5 transition-colors {selectedBucket === b.id
            ? 'bg-[var(--text)] text-[var(--bg)]'
            : 'surface-subtle text-[var(--text-muted)] hover:text-[var(--text)]'}"
          onclick={() => (selectedBucket = b.id)}
        >
          <span class="w-2 h-2 rounded-full" style={`background:${b.color}`}></span>
          {b.name}
        </button>
      {/each}
      <button
        type="button"
        class="px-3 py-1.5 rounded-full text-xs font-medium shrink-0 border border-dashed border-[var(--border-strong)] text-[var(--text-muted)] hover:text-[var(--text)]"
        onclick={() => (showNewBucket = !showNewBucket)}
      >
        + Bucket
      </button>
    </div>

    {#if showNewBucket}
      <form onsubmit={createBucket} class="surface-subtle rounded-xl p-3 flex items-center gap-2">
        <input type="color" bind:value={newBucketColor} class="w-8 h-8 rounded-lg border-0 bg-transparent cursor-pointer" />
        <input
          type="text"
          class="input-clean flex-1 py-1.5 text-xs"
          placeholder="New bucket name (e.g., Fitness, Pets, Work)"
          bind:value={newBucketName}
          required
        />
        <button type="submit" class="btn-primary px-3.5 py-1.5 text-xs">Create</button>
      </form>
    {/if}
  </div>

  <!-- Ledger List -->
  {#if filtered.length === 0}
    <div class="surface-subtle rounded-2xl p-10 text-center">
      <p class="text-sm font-medium">No matching transactions</p>
      <p class="text-xs text-[var(--text-muted)] mt-1">
        Adjust your filters or import a bank statement PDF / payment screenshot.
      </p>
    </div>
  {:else}
    <div class="surface rounded-2xl divide-y divide-[var(--border)]">
      {#each filtered as tx (tx.id)}
        <div class="px-4 py-3 flex items-center justify-between gap-3 group">
          <div class="min-w-0 flex-1">
            <div class="text-sm font-medium truncate">{tx.merchant}</div>
            <div class="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-[var(--text-muted)] mt-1 tabular">
              <span>{tx.date}</span>
              <span>·</span>
              <span>{tx.source}</span>
              {#if tx.note}
                <span class="hidden md:inline text-[var(--text-faint)] truncate max-w-[240px]">· {tx.note}</span>
              {/if}
            </div>
          </div>

          <div class="flex items-center gap-2.5 shrink-0">
            <!-- Inline bucket reassignment (automatically learns merchant rule!) -->
            <select
              aria-label="Bucket"
              class="text-[11px] font-medium rounded-full px-2.5 py-1 surface-subtle cursor-pointer focus:outline-none"
              value={tx.bucketId}
              onchange={(e) => vaultStore.updateTransactionBucket(tx.id, e.currentTarget.value, true)}
            >
              {#each vaultStore.vault.buckets as b}
                <option value={b.id}>{b.name}</option>
              {/each}
            </select>

            <div class="text-right min-w-[84px] tabular">
              <div class="text-sm font-semibold {tx.direction === 'credit' ? 'text-[var(--accent)]' : ''}">
                {tx.direction === 'credit' ? '+' : '-'}{formatMoney(tx.amount, tx.currency)}
              </div>
            </div>

            <button
              type="button"
              class="btn-ghost p-1.5 opacity-60 sm:opacity-0 group-hover:opacity-100 hover:text-[var(--danger)]"
              onclick={() => vaultStore.deleteTransaction(tx.id)}
              aria-label="Delete transaction"
            >
              <Trash2 class="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      {/each}
    </div>
  {/if}
</div>
