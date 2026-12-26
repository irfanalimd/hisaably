<script lang="ts">
  import { Plus, Trash2 } from 'lucide-svelte';
  import type { Currency, SubscriptionItem } from '../lib/types';
  import {
    convertCurrency,
    formatMoney,
    getBucketDisplayPath,
    monthlyEquivalent,
    resolveRootBucketId,
    toISODate,
  } from '../lib/vault/analytics';
  import { vaultStore } from '../lib/vault/store.svelte';

  const prefs = $derived(vaultStore.vault.preferences);
  const currency = $derived(prefs.displayCurrency);
  const bucketMap = $derived(new Map(vaultStore.vault.buckets.map((b) => [b.id, b])));

  let showForm = $state(false);
  let name = $state('');
  let amount = $state('');
  let subCurrency = $state<Currency>('INR');
  let cadence = $state<SubscriptionItem['cadence']>('monthly');
  let nextBillDate = $state(toISODate(new Date()));

  const activeSubs = $derived(vaultStore.vault.subscriptions.filter((s) => s.active));

  const monthlyTotal = $derived(
    activeSubs.reduce(
      (sum, s) => sum + convertCurrency(monthlyEquivalent(s), s.currency, currency, prefs.usdToInrRate),
      0,
    ),
  );
  const yearlyTotal = $derived(monthlyTotal * 12);

  // Upcoming 30-day renewal timeline
  const upcoming30d = $derived.by(() => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    return activeSubs
      .map((s) => {
        const dt = new Date(s.nextBillDate + 'T00:00:00');
        const diffDays = Math.round((dt.getTime() - today.getTime()) / 86_400_000);
        return { sub: s, diffDays };
      })
      .filter((x) => x.diffDays >= 0 && x.diffDays <= 30)
      .sort((a, b) => a.diffDays - b.diffDays);
  });

  const upcoming30dTotal = $derived(
    upcoming30d.reduce(
      (sum, x) => sum + convertCurrency(x.sub.amount, x.sub.currency, currency, prefs.usdToInrRate),
      0,
    ),
  );

  interface DetectedRecurring {
    key: string;
    merchant: string;
    amount: number;
    currency: Currency;
    cadence: SubscriptionItem['cadence'];
    nextBillDate: string;
    bucketId: string;
    bucketLabel: string;
    source: string;
    count: number;
    lastDate: string;
  }

  function advanceNextBillDate(lastDateIso: string, cad: SubscriptionItem['cadence']): string {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const next = new Date(lastDateIso + 'T00:00:00');
    const step = () => {
      if (cad === 'weekly') next.setDate(next.getDate() + 7);
      else if (cad === 'quarterly') next.setMonth(next.getMonth() + 3);
      else if (cad === 'yearly') next.setFullYear(next.getFullYear() + 1);
      else next.setMonth(next.getMonth() + 1);
    };
    step();
    let guard = 0;
    while (next < today && guard < 36) {
      step();
      guard++;
    }
    return toISODate(next);
  }

  // Crisp detection of untracked recurring subscriptions & loan EMIs from imported statements
  const detectedFromStatements = $derived.by<DetectedRecurring[]>(() => {
    const trackedNames = new Set(
      vaultStore.vault.subscriptions.map((s) => s.name.trim().toLowerCase()),
    );
    const groups = new Map<
      string,
      {
        merchant: string;
        amount: number;
        currency: Currency;
        bucketId: string;
        source: string;
        note: string;
        dates: string[];
      }
    >();

    for (const tx of vaultStore.vault.transactions) {
      if (tx.direction !== 'debit' || tx.amount <= 0) continue;
      const rootId = resolveRootBucketId(tx.bucketId, bucketMap);
      const isRecurringSignal =
        Boolean(tx.isSubscription) || rootId === 'subscriptions' || rootId === 'loans';
      if (!isRecurringSignal) continue;

      const key = tx.merchant.trim().toLowerCase();
      if (!key || trackedNames.has(key)) continue;

      const prev = groups.get(key);
      if (!prev) {
        groups.set(key, {
          merchant: tx.merchant.trim(),
          amount: tx.amount,
          currency: tx.currency,
          bucketId: tx.bucketId,
          source: tx.source,
          note: tx.note ?? '',
          dates: [tx.date],
        });
      } else {
        prev.dates.push(tx.date);
        if (tx.date > prev.dates[0]) {
          prev.amount = tx.amount;
          prev.currency = tx.currency;
          prev.source = tx.source;
          prev.bucketId = tx.bucketId;
        }
      }
    }

    const items: DetectedRecurring[] = [];
    for (const [key, g] of groups.entries()) {
      const sortedDates = Array.from(new Set(g.dates)).sort();
      const lastDate = sortedDates[sortedDates.length - 1];
      let inferredCadence: SubscriptionItem['cadence'] = 'monthly';

      if (/\b(annual|yearly|year)\b/i.test(`${g.merchant} ${g.note}`)) {
        inferredCadence = 'yearly';
      } else if (sortedDates.length >= 2) {
        const firstMs = new Date(sortedDates[0] + 'T00:00:00').getTime();
        const lastMs = new Date(lastDate + 'T00:00:00').getTime();
        const avgGap = (lastMs - firstMs) / (sortedDates.length - 1) / 86_400_000;
        if (avgGap >= 300) inferredCadence = 'yearly';
        else if (avgGap >= 75) inferredCadence = 'quarterly';
        else if (avgGap <= 10) inferredCadence = 'weekly';
      }

      items.push({
        key,
        merchant: g.merchant,
        amount: g.amount,
        currency: g.currency,
        cadence: inferredCadence,
        nextBillDate: advanceNextBillDate(lastDate, inferredCadence),
        bucketId: g.bucketId,
        bucketLabel: getBucketDisplayPath(g.bucketId, bucketMap),
        source: g.source,
        count: g.dates.length,
        lastDate,
      });
    }

    return items
      .sort((a, b) => (b.count !== a.count ? b.count - a.count : b.lastDate.localeCompare(a.lastDate)))
      .slice(0, 12);
  });

  function trackDetected(item: DetectedRecurring) {
    vaultStore.upsertSubscription({
      name: item.merchant,
      amount: item.amount,
      currency: item.currency,
      cadence: item.cadence,
      nextBillDate: item.nextBillDate,
      bucketId: item.bucketId,
      active: true,
      source: item.source,
    });
  }

  function addSubscription(e: SubmitEvent) {
    e.preventDefault();
    const val = Number(amount);
    if (!name.trim() || !Number.isFinite(val) || val <= 0) return;

    vaultStore.upsertSubscription({
      name: name.trim(),
      amount: Math.round(val * 100) / 100,
      currency: subCurrency,
      cadence,
      nextBillDate,
      bucketId: 'subscriptions',
      active: true,
    });

    name = '';
    amount = '';
    showForm = false;
  }

  function toggleActive(sub: SubscriptionItem) {
    vaultStore.upsertSubscription({ ...sub, active: !sub.active });
  }
</script>

<div class="space-y-6">
  <div class="flex items-end justify-between gap-4">
    <div>
      <div class="text-xs font-medium text-[var(--text-muted)]">Subscription Bucket · Monthly Burn</div>
      <h1 class="text-4xl font-semibold hero-num mt-1">{formatMoney(monthlyTotal, currency)}</h1>
      <div class="text-xs text-[var(--text-muted)] mt-1.5 tabular">
        {formatMoney(yearlyTotal, currency)} / year · {activeSubs.length} active
      </div>
    </div>

    <button
      type="button"
      class="btn-primary px-3.5 py-2 text-xs inline-flex items-center gap-1.5"
      onclick={() => (showForm = !showForm)}
    >
      <Plus class="w-3.5 h-3.5" />
      Add Subscription
    </button>
  </div>

  {#if upcoming30d.length > 0}
    <div class="surface rounded-2xl p-4 space-y-2.5">
      <div class="flex items-center justify-between text-xs">
        <span class="font-semibold">Upcoming in 30 Days</span>
        <span class="tabular font-semibold">{formatMoney(upcoming30dTotal, currency)}</span>
      </div>
      <div class="flex items-center gap-2 overflow-x-auto no-scrollbar pb-0.5">
        {#each upcoming30d as item (item.sub.id)}
          <div class="surface-subtle rounded-xl px-3 py-2 shrink-0 min-w-[140px]">
            <div class="text-[11px] text-[var(--accent)] font-semibold tabular">
              {item.diffDays === 0 ? 'Due today' : `In ${item.diffDays}d`}
            </div>
            <div class="text-xs font-medium truncate mt-0.5">{item.sub.name}</div>
            <div class="text-xs font-semibold tabular mt-0.5">{formatMoney(item.sub.amount, item.sub.currency)}</div>
          </div>
        {/each}
      </div>
    </div>
  {/if}

  {#if showForm}
    <form onsubmit={addSubscription} class="surface rounded-2xl p-4 grid grid-cols-1 sm:grid-cols-12 gap-3">
      <input
        type="text"
        class="input-clean sm:col-span-4 text-sm"
        placeholder="ChatGPT Plus, iCloud+, Spotify..."
        bind:value={name}
        required
      />
      <div class="sm:col-span-3 flex gap-1.5">
        <select class="input-clean px-2.5 text-xs" bind:value={subCurrency}>
          <option value="INR">₹ INR</option>
          <option value="USD">$ USD</option>
        </select>
        <input
          type="number"
          step="0.01"
          min="0.01"
          class="input-clean flex-1 text-right tabular"
          placeholder="0.00"
          bind:value={amount}
          required
        />
      </div>
      <select class="input-clean sm:col-span-2 text-xs" bind:value={cadence}>
        <option value="monthly">Monthly</option>
        <option value="yearly">Yearly</option>
        <option value="quarterly">Quarterly</option>
        <option value="weekly">Weekly</option>
      </select>
      <input type="date" class="input-clean sm:col-span-2 text-xs tabular" bind:value={nextBillDate} />
      <button type="submit" class="btn-primary sm:col-span-1 py-2 text-xs">Save</button>
    </form>
  {/if}

  {#if vaultStore.vault.subscriptions.length === 0}
    <div class="surface-subtle rounded-2xl p-10 text-center">
      <p class="text-sm font-medium">No subscriptions tracked yet</p>
      <p class="text-xs text-[var(--text-muted)] mt-1">
        Add recurring charges here—or import a statement and any Netflix, Spotify, OpenAI, or iCloud charge will auto-populate this bucket.
      </p>
    </div>
  {:else}
    <div class="surface rounded-2xl divide-y divide-[var(--border)]">
      {#each vaultStore.vault.subscriptions as sub (sub.id)}
        <div class="px-4 py-3.5 flex items-center justify-between gap-3 {sub.active ? '' : 'opacity-50'}">
          <div class="min-w-0">
            <div class="flex items-center gap-2">
              <span class="w-2 h-2 rounded-full {sub.active ? 'bg-[#8B5CF6]' : 'bg-[var(--border-strong)]'}"></span>
              <span class="text-sm font-medium truncate">{sub.name}</span>
              <span class="text-[11px] px-2 py-0.5 rounded-full surface-subtle text-[var(--text-muted)] capitalize">
                {sub.cadence}
              </span>
            </div>
            <div class="text-[11px] text-[var(--text-muted)] mt-1 tabular">
              Next bill: {sub.nextBillDate}
              {#if sub.cadence !== 'monthly'}
                · {formatMoney(monthlyEquivalent(sub), sub.currency)}/mo
              {/if}
            </div>
          </div>

          <div class="flex items-center gap-3 shrink-0">
            <div class="text-right tabular">
              <div class="text-sm font-semibold">{formatMoney(sub.amount, sub.currency)}</div>
              {#if sub.currency !== currency}
                <div class="text-[10px] text-[var(--text-faint)]">
                  ≈ {formatMoney(convertCurrency(sub.amount, sub.currency, currency, prefs.usdToInrRate), currency)}
                </div>
              {/if}
            </div>

            <button
              type="button"
              class="text-[11px] font-medium px-2.5 py-1 rounded-full surface-subtle hover:text-[var(--text)]"
              onclick={() => toggleActive(sub)}
            >
              {sub.active ? 'Pause' : 'Resume'}
            </button>

            <button
              type="button"
              class="btn-ghost p-1.5 hover:text-[var(--danger)]"
              onclick={() => vaultStore.deleteSubscription(sub.id)}
              aria-label="Delete subscription"
            >
              <Trash2 class="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      {/each}
    </div>
  {/if}

  {#if detectedFromStatements.length > 0}
    <section class="space-y-2.5">
      <div class="flex items-center justify-between">
        <div>
          <h2 class="text-xs font-semibold tracking-tight">Detected Recurring from Statements</h2>
          <p class="text-[11px] text-[var(--text-faint)]">
            Subscriptions & EMIs found in your imported statements · promote in one click
          </p>
        </div>
        <span class="text-[11px] text-[var(--text-muted)] tabular">
          {detectedFromStatements.length} found
        </span>
      </div>

      <div class="surface rounded-2xl divide-y divide-[var(--border)]">
        {#each detectedFromStatements as item (item.key)}
          <div class="px-4 py-3 flex items-center justify-between gap-3">
            <div class="min-w-0">
              <div class="flex items-center gap-2">
                <span class="text-sm font-medium truncate">{item.merchant}</span>
                <span class="text-[10px] px-2 py-0.5 rounded-full surface-subtle text-[var(--text-muted)] shrink-0">
                  {item.bucketLabel}
                </span>
                {#if item.count > 1}
                  <span class="text-[10px] text-[var(--text-faint)] tabular shrink-0">{item.count}×</span>
                {/if}
              </div>
              <div class="text-[11px] text-[var(--text-muted)] mt-0.5 tabular truncate">
                {item.source} · Last {item.lastDate} · {item.cadence}
              </div>
            </div>

            <div class="flex items-center gap-3 shrink-0">
              <div class="text-right tabular">
                <div class="text-sm font-semibold">{formatMoney(item.amount, item.currency)}</div>
              </div>
              <button
                type="button"
                class="btn-accent px-3 py-1.5 text-xs shrink-0"
                onclick={() => trackDetected(item)}
              >
                Track
              </button>
            </div>
          </div>
        {/each}
      </div>
    </section>
  {/if}
</div>
