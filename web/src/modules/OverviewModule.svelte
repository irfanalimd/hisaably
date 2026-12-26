<script lang="ts">
  import { ArrowUpRight, Plus, ScanLine, SlidersHorizontal } from 'lucide-svelte';
  import InteractiveChart, { type ChartPoint } from '../components/InteractiveChart.svelte';
  import type { WindowMode } from '../lib/types';
  import {
    buildBucketBreakdown,
    buildSpendSeries,
    convertCurrency,
    filterTransactionsInRange,
    formatMoney,
    monthlyEquivalent,
    resolveDateRange,
    summarizeNetWorth,
  } from '../lib/vault/analytics';
  import { vaultStore } from '../lib/vault/store.svelte';

  const prefs = $derived(vaultStore.vault.preferences);
  const currency = $derived(prefs.displayCurrency);

  let hovered = $state<ChartPoint | null>(null);
  let showWindowTuner = $state(false);

  const range = $derived(resolveDateRange(vaultStore.windowMode, prefs));
  const rangeTxs = $derived(filterTransactionsInRange(vaultStore.vault.transactions, range));
  const series = $derived(buildSpendSeries(vaultStore.vault.transactions, range, prefs));

  const totalSpend = $derived(series.length > 0 ? series[series.length - 1].cumulativeSpend : 0);
  const dailyAverage = $derived(range.days > 0 ? totalSpend / range.days : 0);

  // YTD quick reference metric always visible regardless of selected rolling/cycle window
  const ytdTotal = $derived.by(() => {
    const ytdRange = resolveDateRange('ytd', prefs);
    const ytdTxs = filterTransactionsInRange(vaultStore.vault.transactions, ytdRange);
    return ytdTxs.reduce((sum, t) => {
      if (t.direction !== 'debit' || t.bucketId === 'transfers') return sum;
      return sum + convertCurrency(t.amount, t.currency, currency, prefs.usdToInrRate);
    }, 0);
  });

  const breakdown = $derived(
    buildBucketBreakdown(rangeTxs, vaultStore.vault.buckets, prefs),
  );

  const foodTotal = $derived(breakdown.find((b) => b.bucket.id === 'food')?.total ?? 0);
  const bevTotal = $derived(breakdown.find((b) => b.bucket.id === 'beverages')?.total ?? 0);

  const monthlySubBurn = $derived(
    vaultStore.vault.subscriptions
      .filter((s) => s.active)
      .reduce(
        (acc, s) =>
          acc + convertCurrency(monthlyEquivalent(s), s.currency, currency, prefs.usdToInrRate),
        0,
      ),
  );

  const netWorthSummary = $derived(
    summarizeNetWorth(vaultStore.vault.netWorthAccounts, vaultStore.vault.holdings, prefs),
  );

  const chartPoints = $derived<ChartPoint[]>(
    series.map((p) => ({
      label: p.label,
      value: p.cumulativeSpend,
      sublabel: p.dailySpend > 0 ? `+${formatMoney(p.dailySpend, currency)} on ${p.label}` : `No spend on ${p.label}`,
    })),
  );

  const recentTxs = $derived(vaultStore.vault.transactions.slice(0, 8));
  const bucketById = $derived(new Map(vaultStore.vault.buckets.map((b) => [b.id, b])));

  const windowPills = $derived<{ id: WindowMode; label: string }[]>([
    { id: '7d', label: '7D' },
    { id: '14d', label: '14D' },
    { id: '30d', label: '30D' },
    { id: '90d', label: '90D' },
    { id: 'custom_days', label: `${prefs.customRollingDays}D` },
    { id: 'cycle', label: 'Cycle' },
    { id: 'ytd', label: 'YTD' },
    { id: 'fy', label: 'FY' },
  ]);

  function selectWindow(mode: WindowMode) {
    vaultStore.windowMode = mode;
    hovered = null;
  }
</script>

<div class="space-y-8">
  <!-- Hero Spend + Robinhood-style Scrubbable Curve -->
  <section>
    <div class="flex items-start justify-between gap-4">
      <div>
        <div class="text-xs font-medium text-[var(--text-muted)] tracking-tight">
          {hovered ? hovered.label : range.label}
        </div>
        <div class="text-4xl sm:text-[44px] font-semibold leading-none mt-1.5 hero-num">
          {formatMoney(hovered ? hovered.value : totalSpend, currency)}
        </div>
        <div class="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[var(--text-muted)] tabular">
          {#if hovered}
            <span class="text-[var(--text)] font-medium">{hovered.sublabel}</span>
          {:else}
            <span>{formatMoney(dailyAverage, currency)} / day avg</span>
            <span class="text-[var(--border-strong)]">•</span>
            <span>YTD {formatMoney(ytdTotal, currency)}</span>
            <span class="text-[var(--border-strong)]">•</span>
            <span>{rangeTxs.filter((t) => t.direction === 'debit').length} expenses</span>
          {/if}
        </div>
      </div>

      <div class="flex items-center gap-2 shrink-0">
        <button
          type="button"
          class="btn-ghost px-3 py-2 text-xs font-medium inline-flex items-center gap-1.5 surface"
          onclick={() => (vaultStore.activeModule = 'ingest')}
        >
          <ScanLine class="w-3.5 h-3.5 text-[var(--accent)]" />
          <span class="hidden sm:inline">Scan / PDF</span>
        </button>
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

    <!-- Interactive Curve -->
    <div class="mt-5">
      <InteractiveChart
        points={chartPoints}
        color={totalSpend > 0 ? 'var(--accent)' : 'var(--border-strong)'}
        height={168}
        onHover={(pt) => (hovered = pt)}
      />
    </div>

    <!-- Robinhood-style Window Selector Bar -->
    <div class="mt-3 pt-2 hairline-t flex items-center justify-between gap-2">
      <div class="flex items-center gap-1 overflow-x-auto no-scrollbar">
        {#each windowPills as pill}
          <button
            type="button"
            class="px-2.5 py-1.5 text-xs font-semibold tracking-tight transition-colors relative shrink-0 {vaultStore.windowMode === pill.id
              ? 'text-[var(--accent)]'
              : 'text-[var(--text-muted)] hover:text-[var(--text)]'}"
            onclick={() => selectWindow(pill.id)}
          >
            {pill.label}
            {#if vaultStore.windowMode === pill.id}
              <span class="absolute left-2 right-2 bottom-0 h-[2px] rounded-full bg-[var(--accent)]"></span>
            {/if}
          </button>
        {/each}
      </div>

      <button
        type="button"
        class="btn-ghost p-1.5 shrink-0"
        title="Customize rolling days & billing cycle"
        onclick={() => (showWindowTuner = !showWindowTuner)}
      >
        <SlidersHorizontal class="w-3.5 h-3.5" />
      </button>
    </div>

    {#if showWindowTuner}
      <div class="mt-3 p-3.5 rounded-xl surface-subtle grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
        <label class="flex items-center justify-between gap-3">
          <span class="text-[var(--text-muted)]">Custom rolling window (days)</span>
          <input
            type="number"
            min="2"
            max="365"
            class="input-clean w-20 py-1 text-right tabular"
            value={prefs.customRollingDays}
            onchange={(e) =>
              vaultStore.updatePreferences({
                customRollingDays: Math.max(2, Math.min(365, Number(e.currentTarget.value) || 30)),
              })}
          />
        </label>
        <label class="flex items-center justify-between gap-3">
          <span class="text-[var(--text-muted)]">Monthly billing cycle start day</span>
          <input
            type="number"
            min="1"
            max="28"
            class="input-clean w-20 py-1 text-right tabular"
            value={prefs.billingCycleStartDay}
            onchange={(e) =>
              vaultStore.updatePreferences({
                billingCycleStartDay: Math.max(1, Math.min(28, Number(e.currentTarget.value) || 1)),
              })}
          />
        </label>
      </div>
    {/if}
  </section>

  <!-- Key Buckets & Wealth Pulse Strip -->
  <section class="grid grid-cols-2 lg:grid-cols-4 gap-3">
    <button
      type="button"
      class="surface rounded-2xl p-4 text-left hover:border-[var(--border-strong)] transition-colors"
      onclick={() => (vaultStore.activeModule = 'expenses')}
    >
      <div class="flex items-center justify-between text-xs text-[var(--text-muted)]">
        <span>Food Bucket</span>
        <span class="w-2 h-2 rounded-full bg-[#F97316]"></span>
      </div>
      <div class="text-xl font-semibold mt-2 tabular">{formatMoney(foodTotal, currency)}</div>
      <div class="text-[11px] text-[var(--text-faint)] mt-0.5">{range.label}</div>
    </button>

    <button
      type="button"
      class="surface rounded-2xl p-4 text-left hover:border-[var(--border-strong)] transition-colors"
      onclick={() => (vaultStore.activeModule = 'expenses')}
    >
      <div class="flex items-center justify-between text-xs text-[var(--text-muted)]">
        <span>Beverages</span>
        <span class="w-2 h-2 rounded-full bg-[#0EA5E9]"></span>
      </div>
      <div class="text-xl font-semibold mt-2 tabular">{formatMoney(bevTotal, currency)}</div>
      <div class="text-[11px] text-[var(--text-faint)] mt-0.5">{range.label}</div>
    </button>

    <button
      type="button"
      class="surface rounded-2xl p-4 text-left hover:border-[var(--border-strong)] transition-colors"
      onclick={() => (vaultStore.activeModule = 'subscriptions')}
    >
      <div class="flex items-center justify-between text-xs text-[var(--text-muted)]">
        <span>Subscriptions</span>
        <span class="w-2 h-2 rounded-full bg-[#8B5CF6]"></span>
      </div>
      <div class="text-xl font-semibold mt-2 tabular">{formatMoney(monthlySubBurn, currency)}</div>
      <div class="text-[11px] text-[var(--text-faint)] mt-0.5">
        / mo · {vaultStore.vault.subscriptions.filter((s) => s.active).length} active
      </div>
    </button>

    <button
      type="button"
      class="surface rounded-2xl p-4 text-left hover:border-[var(--border-strong)] transition-colors"
      onclick={() => (vaultStore.activeModule = 'net-worth')}
    >
      <div class="flex items-center justify-between text-xs text-[var(--text-muted)]">
        <span>Net Worth</span>
        <ArrowUpRight class="w-3.5 h-3.5 text-[var(--accent)]" />
      </div>
      <div class="text-xl font-semibold mt-2 tabular">{formatMoney(netWorthSummary.netWorth, currency)}</div>
      <div class="text-[11px] text-[var(--text-faint)] mt-0.5">
        Invested {formatMoney(netWorthSummary.investmentsValue, currency, { compact: true })}
      </div>
    </button>
  </section>

  <!-- Two-Column Detail: Bucket Breakdown + Recent Activity -->
  <section class="grid grid-cols-1 lg:grid-cols-12 gap-6">
    <!-- Buckets -->
    <div class="lg:col-span-5 space-y-3">
      <div class="flex items-center justify-between">
        <h2 class="text-sm font-semibold tracking-tight">Buckets</h2>
        <button
          type="button"
          class="text-xs text-[var(--text-muted)] hover:text-[var(--text)]"
          onclick={() => (vaultStore.activeModule = 'expenses')}
        >
          Manage
        </button>
      </div>

      {#if breakdown.length === 0}
        <div class="surface-subtle rounded-2xl p-6 text-center">
          <p class="text-sm font-medium">No expenses in {range.label.toLowerCase()}</p>
          <p class="text-xs text-[var(--text-muted)] mt-1">
            Drop a bank PDF (SBI, ICICI, BofA, Chase) or paste an Apple Pay / UPI screenshot.
          </p>
          <button
            type="button"
            class="btn-primary mt-4 px-4 py-2 text-xs"
            onclick={() => (vaultStore.activeModule = 'ingest')}
          >
            Open Import Studio
          </button>
        </div>
      {:else}
        <div class="surface rounded-2xl divide-y divide-[var(--border)]">
          {#each breakdown.slice(0, 7) as item}
            <div class="p-3.5">
              <div class="flex items-center justify-between text-sm">
                <div class="flex items-center gap-2.5 min-w-0">
                  <span class="w-2.5 h-2.5 rounded-full shrink-0" style={`background:${item.bucket.color}`}></span>
                  <span class="font-medium truncate">{item.bucket.name}</span>
                  <span class="text-[11px] text-[var(--text-faint)] tabular">{item.count}</span>
                </div>
                <div class="text-right tabular">
                  <span class="font-semibold">{formatMoney(item.total, currency)}</span>
                  <span class="text-[11px] text-[var(--text-faint)] ml-1.5">{item.share.toFixed(0)}%</span>
                </div>
              </div>
              <div class="mt-2 h-1 w-full rounded-full bg-[var(--bg-subtle)] overflow-hidden">
                <div
                  class="h-full rounded-full transition-all duration-300"
                  style={`width:${Math.max(3, item.share)}%; background:${item.bucket.color}`}
                ></div>
              </div>
            </div>
          {/each}
        </div>
      {/if}
    </div>

    <!-- Recent Activity -->
    <div class="lg:col-span-7 space-y-3">
      <div class="flex items-center justify-between">
        <h2 class="text-sm font-semibold tracking-tight">Recent Activity</h2>
        <button
          type="button"
          class="text-xs text-[var(--text-muted)] hover:text-[var(--text)]"
          onclick={() => (vaultStore.activeModule = 'expenses')}
        >
          View all ({vaultStore.vault.transactions.length})
        </button>
      </div>

      {#if recentTxs.length === 0}
        <div class="surface-subtle rounded-2xl p-6 text-center">
          <p class="text-sm font-medium">Your encrypted ledger is empty</p>
          <p class="text-xs text-[var(--text-muted)] mt-1">
            Tip: Press <kbd class="px-1.5 py-0.5 rounded surface text-[11px]">Cmd/Ctrl+V</kbd> on Import Studio to OCR a payment screenshot directly from your clipboard.
          </p>
        </div>
      {:else}
        <div class="surface rounded-2xl divide-y divide-[var(--border)]">
          {#each recentTxs as tx}
            {@const bucket = bucketById.get(tx.bucketId)}
            <div class="px-4 py-3 flex items-center justify-between gap-3">
              <div class="min-w-0">
                <div class="text-sm font-medium truncate">{tx.merchant}</div>
                <div class="flex items-center gap-2 text-[11px] text-[var(--text-muted)] mt-0.5 tabular">
                  <span>{tx.date}</span>
                  <span>·</span>
                  <span class="inline-flex items-center gap-1">
                    <span
                      class="w-1.5 h-1.5 rounded-full"
                      style={`background:${bucket?.color ?? '#71717A'}`}
                    ></span>
                    {bucket?.name ?? tx.bucketId}
                  </span>
                  <span class="hidden sm:inline">· {tx.source}</span>
                </div>
              </div>
              <div class="text-right shrink-0 tabular">
                <div
                  class="text-sm font-semibold {tx.direction === 'credit'
                    ? 'text-[var(--accent)]'
                    : ''}"
                >
                  {tx.direction === 'credit' ? '+' : '-'}{formatMoney(tx.amount, tx.currency)}
                </div>
                {#if tx.currency !== currency}
                  <div class="text-[10px] text-[var(--text-faint)]">
                    ≈ {formatMoney(convertCurrency(tx.amount, tx.currency, currency, prefs.usdToInrRate), currency)}
                  </div>
                {/if}
              </div>
            </div>
          {/each}
        </div>
      {/if}
    </div>
  </section>
</div>
