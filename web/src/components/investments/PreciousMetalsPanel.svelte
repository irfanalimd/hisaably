<script lang="ts">
  import { Pencil, Plus, RefreshCw, ShieldCheck, Trash2, X } from 'lucide-svelte';
  import type {
    Currency,
    PreciousMetalKind,
    PreciousMetalLot,
    PreciousMetalUnit,
  } from '../../lib/types';
  import { formatMoney, toISODate } from '../../lib/vault/analytics';
  import {
    analyzePreciousMetals,
    gramsToOz,
    METAL_COLORS,
    METAL_LABELS,
    METAL_ORDER,
    METAL_PURITY_PRESETS,
    ozToGrams,
    resolvePurityFactor,
  } from '../../lib/vault/metalsAnalytics';
  import { getRangeStartIndex, type PortfolioRangeKey } from '../../lib/vault/portfolioAnalytics';
  import { vaultStore } from '../../lib/vault/store.svelte';
  import { fmtShortDate, fmtSignedMoney, fmtSignedPct } from './palette';
  import PortfolioLineChart, { type LineSeriesDef } from './PortfolioLineChart.svelte';

  const prefs = $derived(vaultStore.vault.preferences);
  const currency = $derived(prefs.displayCurrency);
  const lots = $derived(vaultStore.vault.preciousMetalLots ?? []);
  const refreshing = $derived(vaultStore.marketRefreshState === 'loading');

  const analysis = $derived(
    analyzePreciousMetals(lots, {
      displayCurrency: currency,
      usdToInrRate: prefs.usdToInrRate,
      marketPrices: vaultStore.marketPrices,
    }),
  );

  const RANGES: PortfolioRangeKey[] = ['1M', '3M', '6M', 'YTD', '1Y', 'ALL'];
  let range = $state<PortfolioRangeKey>('ALL');
  let hoverIdx = $state<number | null>(null);

  const rangeSlice = $derived.by(() => {
    if (analysis.series.dates.length === 0) return null;
    const asOf = analysis.asOf || analysis.series.dates[analysis.series.dates.length - 1];
    const k = getRangeStartIndex(analysis.series.dates, asOf, range);
    return {
      dates: analysis.series.dates.slice(k),
      value: analysis.series.value.slice(k),
      invested: analysis.series.invested.slice(k),
    };
  });

  const chartSeries = $derived.by<LineSeriesDef[]>(() => {
    if (!rangeSlice) return [];
    return [
      {
        id: 'cost',
        label: 'Cost paid',
        values: rangeSlice.invested,
        color: 'var(--text-faint)',
        step: true,
        strokeWidth: 1.5,
      },
      {
        id: 'value',
        label: 'Metals value',
        values: rangeSlice.value,
        color: '#D97706',
        area: 'bottom',
        strokeWidth: 2.25,
      },
    ];
  });

  const visibleRateEntries = $derived.by(() => {
    const set = new Set<PreciousMetalKind>(['gold', 'silver']);
    for (const l of lots) set.add(l.metal);
    return METAL_ORDER.filter((m) => set.has(m)).map((metal) => ({
      metal,
      quote: analysis.rates[metal],
    }));
  });

  // Add / Edit form state
  let showForm = $state(false);
  let editingId = $state<string | null>(null);
  let metal = $state<PreciousMetalKind>('gold');
  let date = $state(toISODate(new Date()));
  let name = $state('');
  let weightInput = $state('');
  let unit = $state<PreciousMetalUnit>('g');
  let purity = $state('24K');
  let costPaid = $state('');
  let lotCurrency = $state<Currency>('INR');
  let storage = $state('');
  let notes = $state('');
  let formError = $state('');

  const purityOptions = $derived(METAL_PURITY_PRESETS[metal] ?? METAL_PURITY_PRESETS.gold);

  const previewWeightGrams = $derived.by(() => {
    const raw = Number(weightInput);
    if (!Number.isFinite(raw) || raw <= 0) return 0;
    return unit === 'oz' ? ozToGrams(raw) : raw;
  });

  const previewLiveValue = $derived.by(() => {
    if (previewWeightGrams <= 0) return null;
    const quote = analysis.rates[metal];
    if (!quote) return null;
    const factor = resolvePurityFactor(metal, purity);
    return Math.round(previewWeightGrams * factor * quote.pricePerGram * 100) / 100;
  });

  function openAddForm() {
    if (showForm && !editingId) {
      showForm = false;
      return;
    }
    editingId = null;
    metal = 'gold';
    date = toISODate(new Date());
    name = '';
    weightInput = '';
    unit = currency === 'USD' ? 'oz' : 'g';
    purity = '24K';
    costPaid = '';
    lotCurrency = currency;
    storage = '';
    notes = '';
    formError = '';
    showForm = true;
  }

  function startEditLot(lot: PreciousMetalLot) {
    editingId = lot.id;
    metal = lot.metal;
    date = lot.date;
    name = lot.name;
    unit = lot.unit ?? (currency === 'USD' ? 'oz' : 'g');
    weightInput =
      unit === 'oz'
        ? (Math.round(gramsToOz(lot.weightGrams) * 10000) / 10000).toString()
        : lot.weightGrams.toString();
    purity = lot.purity;
    costPaid = String(lot.costPaid);
    lotCurrency = lot.currency;
    storage = lot.storage ?? '';
    notes = lot.notes ?? '';
    formError = '';
    showForm = true;
  }

  function closeForm() {
    showForm = false;
    editingId = null;
    formError = '';
  }

  function onMetalChange() {
    const presets = METAL_PURITY_PRESETS[metal];
    if (presets && !presets.some((p) => p.label === purity)) {
      purity = presets[0].label;
    }
  }

  function saveLot(e: SubmitEvent) {
    e.preventDefault();
    formError = '';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      formError = 'Enter a valid purchase date.';
      return;
    }
    const rawWeight = Number(weightInput);
    const paid = Number(costPaid);
    if (!Number.isFinite(rawWeight) || rawWeight <= 0) {
      formError = 'Enter a positive weight.';
      return;
    }
    if (!Number.isFinite(paid) || paid <= 0) {
      formError = 'Enter the total amount paid.';
      return;
    }

    const weightGrams = unit === 'oz' ? ozToGrams(rawWeight) : rawWeight;
    const purityFactor = resolvePurityFactor(metal, purity);
    const label = name.trim() || `${purity} ${METAL_LABELS[metal]}`;

    vaultStore.upsertPreciousMetalLot({
      id: editingId ?? undefined,
      date,
      metal,
      name: label,
      weightGrams,
      unit,
      purity,
      purityFactor,
      costPaid: paid,
      currency: lotCurrency,
      storage: storage.trim() || undefined,
      notes: notes.trim() || undefined,
    });

    vaultStore.showToast(editingId ? `Updated ${label}` : `Added ${label}`);
    closeForm();
  }

  function refreshMetalsNow() {
    void vaultStore.refreshLiveMarketPrices({ force: true, includeMetals: true });
  }

  function fmtWeight(grams: number, preferredUnit?: PreciousMetalUnit): string {
    if ((preferredUnit ?? (currency === 'USD' ? 'oz' : 'g')) === 'oz') {
      return `${gramsToOz(grams).toLocaleString('en-US', { maximumFractionDigits: 3 })} oz`;
    }
    return `${grams.toLocaleString('en-US', { maximumFractionDigits: 3 })} g`;
  }
</script>

<div class="space-y-6">
  <!-- Live Market Spot Strip + Actions -->
  <div class="flex flex-wrap items-center justify-between gap-3">
    <div class="flex flex-wrap items-center gap-2">
      {#each visibleRateEntries as { metal: m, quote } (m)}
        <div
          class="surface rounded-xl px-3 py-2 flex items-center gap-2.5 text-xs tabular"
          title={quote
            ? `${METAL_LABELS[m]} (${quote.symbol}) live spot: ${formatMoney(quote.pricePerOz, currency)}/oz · ${formatMoney(quote.pricePerGram, currency)}/g`
            : `${METAL_LABELS[m]} live quote loading or unavailable`}
        >
          <span class="w-2 h-2 rounded-full shrink-0" style={`background:${METAL_COLORS[m]}`}></span>
          <span class="font-medium text-[var(--text)]">{METAL_LABELS[m]}</span>
          {#if quote}
            <span class="font-semibold text-[var(--text)]">
              {#if currency === 'USD'}
                {formatMoney(quote.pricePerOz, currency)}/oz
              {:else}
                {formatMoney(quote.pricePerGram, currency)}/g
              {/if}
            </span>
            <span class="text-[11px] font-medium {quote.dayPct >= 0 ? 'text-[var(--accent)]' : 'text-[var(--danger)]'}">
              {fmtSignedPct(quote.dayPct, 2)}
            </span>
          {:else}
            <span class="text-[var(--text-faint)]">—</span>
          {/if}
        </div>
      {/each}
    </div>

    <div class="flex items-center gap-2">
      <button
        type="button"
        class="btn-ghost h-8 px-3 border border-[var(--border)] bg-[var(--bg-elevated)] text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-60"
        onclick={refreshMetalsNow}
        disabled={refreshing}
        title="Refresh live metal & FX market prices"
      >
        <RefreshCw class="w-3.5 h-3.5 text-[var(--accent)] {refreshing ? 'animate-spin' : ''}" />
        Refresh
      </button>
      <button
        type="button"
        class="btn-primary h-8 px-3.5 text-xs inline-flex items-center gap-1.5"
        onclick={openAddForm}
      >
        <Plus class="w-3.5 h-3.5" />
        Add Metal
      </button>
    </div>
  </div>

  <!-- Add / Edit Lot Form -->
  {#if showForm}
    <form onsubmit={saveLot} class="surface rounded-2xl p-4 space-y-3">
      <div class="flex items-center justify-between gap-2">
        <div class="text-xs font-semibold text-[var(--text)]">
          {editingId ? 'Edit Metal Purchase' : 'Log Metal Purchase'}
        </div>
        <button
          type="button"
          class="btn-ghost p-1 text-[var(--text-muted)] hover:text-[var(--text)]"
          aria-label="Close metal form"
          onclick={closeForm}
        >
          <X class="w-4 h-4" />
        </button>
      </div>

      <div class="grid grid-cols-2 sm:grid-cols-6 gap-2.5">
        <select
          class="input-clean text-xs"
          aria-label="Metal type"
          bind:value={metal}
          onchange={onMetalChange}
        >
          {#each METAL_ORDER as m (m)}
            <option value={m}>{METAL_LABELS[m]}</option>
          {/each}
        </select>
        <input
          type="date"
          class="input-clean text-xs tabular"
          aria-label="Purchase date"
          bind:value={date}
          required
        />
        <input
          type="text"
          class="input-clean text-xs sm:col-span-2"
          placeholder="Label (e.g. 24K Coin, Silver Bar)"
          aria-label="Metal lot label"
          bind:value={name}
        />
        <select class="input-clean text-xs" aria-label="Purity" bind:value={purity}>
          {#each purityOptions as p (p.label)}
            <option value={p.label}>{p.label} ({(p.factor * 100).toFixed(1)}%)</option>
          {/each}
        </select>
        <select class="input-clean text-xs" aria-label="Purchase currency" bind:value={lotCurrency}>
          <option value="INR">₹ INR</option>
          <option value="USD">$ USD</option>
        </select>
      </div>

      <div class="grid grid-cols-2 sm:grid-cols-6 gap-2.5 items-center">
        <div class="flex items-center gap-1.5 sm:col-span-2">
          <input
            type="number"
            inputmode="decimal"
            step="0.0001"
            min="0.0001"
            class="input-clean text-xs tabular text-right flex-1 min-w-0"
            placeholder="Weight"
            aria-label="Weight"
            bind:value={weightInput}
            required
          />
          <select class="input-clean text-xs w-16 shrink-0" aria-label="Weight unit" bind:value={unit}>
            <option value="g">g</option>
            <option value="oz">oz</option>
          </select>
        </div>
        <input
          type="number"
          inputmode="decimal"
          step="0.01"
          min="0.01"
          class="input-clean text-xs tabular text-right font-semibold"
          placeholder="Total Paid"
          aria-label="Total paid"
          bind:value={costPaid}
          required
        />
        <input
          type="text"
          class="input-clean text-xs sm:col-span-2"
          placeholder="Storage / vault / notes (opt)"
          aria-label="Storage or notes"
          bind:value={storage}
        />
        <button type="submit" class="btn-primary text-xs py-2 col-span-2 sm:col-span-1">
          {editingId ? 'Save' : 'Add Lot'}
        </button>
      </div>

      <div class="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--text-muted)]">
        {#if previewLiveValue !== null}
          <span class="tabular">
            Live market value for {weightInput} {unit} {purity} {METAL_LABELS[metal]}:
            <strong class="text-[var(--text)]">{formatMoney(previewLiveValue, currency)}</strong>
          </span>
        {:else}
          <span>Uses live market spot price ({METAL_LABELS[metal]}) automatically synced to Net Worth.</span>
        {/if}
        {#if formError}
          <span class="text-[var(--danger)]">{formError}</span>
        {/if}
      </div>
    </form>
  {/if}

  {#if lots.length === 0}
    <div class="surface-subtle rounded-2xl p-10 text-center space-y-2">
      <p class="text-sm font-medium text-[var(--text)]">No precious metals tracked yet</p>
      <p class="text-xs text-[var(--text-muted)] max-w-md mx-auto">
        Log Gold, Silver, Platinum, or Palladium purchases by weight and purity. Live market rates update automatically and sync straight into Net Worth.
      </p>
      <button
        type="button"
        class="btn-primary mt-3 px-4 py-2 text-xs inline-flex items-center gap-1.5"
        onclick={openAddForm}
      >
        <Plus class="w-3.5 h-3.5" />
        Add Metal
      </button>
    </div>
  {:else}
    <!-- Hero + KPI Grid -->
    <section class="surface rounded-2xl overflow-hidden grid grid-cols-1 lg:grid-cols-[minmax(285px,1fr)_2fr]">
      <div class="p-6 flex flex-col gap-3.5 border-b lg:border-b-0 lg:border-r border-[var(--border)]">
        <div class="text-xs font-medium text-[var(--text-muted)]">Total metals value</div>
        <div class="text-4xl sm:text-[46px] font-semibold hero-num leading-none tracking-[-0.035em]">
          {formatMoney(analysis.summary.value, currency)}
        </div>
        <div class="space-y-1.5 text-xs tabular pt-0.5">
          <div class="flex items-baseline gap-2.5">
            <span class="text-[var(--text-faint)] w-14">Today</span>
            <span class={analysis.summary.dayChange >= 0 ? 'font-semibold text-[var(--accent)]' : 'font-semibold text-[var(--danger)]'}>
              {fmtSignedMoney(analysis.summary.dayChange, currency)} ({fmtSignedPct(analysis.summary.dayPct, 2)})
            </span>
          </div>
          <div class="flex items-baseline gap-2.5">
            <span class="text-[var(--text-faint)] w-14">All time</span>
            <span class={analysis.summary.gain >= 0 ? 'font-semibold text-[var(--accent)]' : 'font-semibold text-[var(--danger)]'}>
              {fmtSignedMoney(analysis.summary.gain, currency)} ({fmtSignedPct(analysis.summary.gainPct)})
            </span>
          </div>
        </div>
        <div
          class="mt-auto rounded-xl bg-[var(--accent-soft)] px-3.5 py-2.5 text-xs leading-relaxed"
          style="color: color-mix(in srgb, var(--accent) 58%, var(--text))"
        >
          <span class="inline-flex items-center gap-1.5 font-semibold text-[var(--text)]">
            <ShieldCheck class="w-3.5 h-3.5 text-[var(--accent)]" />
            Synced to Net Worth
          </span>
          {#if currency === 'INR'}
            · USD/INR ₹{analysis.spotFxRate.toFixed(2)}
          {/if}
        </div>
      </div>

      <div class="grid grid-cols-2 sm:grid-cols-2 gap-px bg-[var(--border)]">
        <div class="bg-[var(--bg-elevated)] p-4 sm:p-6 min-w-0">
          <div class="text-[11.5px] font-medium text-[var(--text-muted)]">Total paid</div>
          <div class="text-[20px] sm:text-[24px] font-semibold tabular tracking-[-0.02em] leading-tight mt-1.5 truncate">
            {formatMoney(analysis.summary.cost, currency, { decimals: 0 })}
          </div>
          <div class="text-[11px] text-[var(--text-faint)] mt-1 tabular">
            {analysis.summary.lotCount} purchase lot{analysis.summary.lotCount === 1 ? '' : 's'}
          </div>
        </div>

        <div class="bg-[var(--bg-elevated)] p-4 sm:p-6 min-w-0">
          <div class="text-[11.5px] font-medium text-[var(--text-muted)]">Unrealized gain</div>
          <div class="text-[20px] sm:text-[24px] font-semibold tabular tracking-[-0.02em] leading-tight mt-1.5 truncate {analysis.summary.gain >= 0 ? 'text-[var(--accent)]' : 'text-[var(--danger)]'}">
            {fmtSignedMoney(analysis.summary.gain, currency)}
          </div>
          <div class="text-[11px] text-[var(--text-faint)] mt-1 tabular">
            {fmtSignedPct(analysis.summary.gainPct)} on cost
          </div>
        </div>

        <div class="bg-[var(--bg-elevated)] p-4 sm:p-6 min-w-0 col-span-2">
          <div class="text-[11.5px] font-medium text-[var(--text-muted)]">Holdings weight (pure metal)</div>
          <div class="flex flex-wrap items-center gap-x-5 gap-y-1.5 mt-2 tabular">
            {#each analysis.byMetal as m (m.metal)}
              <div class="inline-flex items-center gap-2 text-sm">
                <span class="w-2.5 h-2.5 rounded-full shrink-0" style={`background:${m.color}`}></span>
                <span class="font-medium text-[var(--text)]">{m.label}</span>
                <span class="font-semibold text-[var(--text)]">{fmtWeight(m.pureGrams)}</span>
                <span class="text-xs text-[var(--text-faint)]">({(m.weightShare * 100).toFixed(0)}%)</span>
              </div>
            {/each}
          </div>
        </div>
      </div>
    </section>

    <!-- Value Over Time Chart -->
    {#if rangeSlice && rangeSlice.dates.length > 0}
      <section class="surface rounded-2xl p-5 space-y-3">
        <div class="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h3 class="text-sm font-semibold tracking-tight">Metals value over time</h3>
            <p class="text-xs text-[var(--text-muted)] mt-0.5 tabular">
              {#if hoverIdx !== null && rangeSlice.dates[hoverIdx]}
                <strong class="text-[var(--text)]">{fmtShortDate(rangeSlice.dates[hoverIdx])}</strong>
                · Value <strong class="text-[var(--text)]">{formatMoney(rangeSlice.value[hoverIdx], currency)}</strong>
                · Paid {formatMoney(rangeSlice.invested[hoverIdx], currency)}
              {:else}
                Since {fmtShortDate(analysis.firstDate)}
              {/if}
            </p>
          </div>
          <div class="inline-flex rounded-full bg-[var(--bg-subtle)] border border-[var(--border)] p-0.5 text-[11px] font-medium" role="group" aria-label="Metals time range">
            {#each RANGES as r (r)}
              <button
                type="button"
                aria-pressed={range === r}
                class="px-2.5 py-1 rounded-full transition-colors duration-120 {range === r
                  ? 'bg-[var(--bg-elevated)] text-[var(--text)] shadow-[var(--shadow-surface)]'
                  : 'text-[var(--text-muted)] hover:text-[var(--text)]'}"
                onclick={() => (range = r)}
              >
                {r}
              </button>
            {/each}
          </div>
        </div>

        <PortfolioLineChart
          dates={rangeSlice.dates}
          series={chartSeries}
          mode="currency"
          {currency}
          height={250}
          ariaLabel="Precious metals value versus cost chart"
          onHoverIndex={(idx) => (hoverIdx = idx)}
        />
      </section>
    {/if}

    <!-- Breakdown by Metal -->
    <section class="space-y-3">
      <h2 class="text-[15px] font-semibold tracking-[-0.015em] text-[var(--text)]">
        Summary by metal
      </h2>
      <div class="surface rounded-2xl overflow-x-auto">
        <table class="w-full text-xs">
          <thead>
            <tr class="text-[11px] text-[var(--text-muted)] hairline-b bg-[var(--bg-subtle)]/55">
              <th class="text-left font-medium px-4 py-2.5">Metal</th>
              <th class="text-right font-medium px-4 py-2.5">Live Rate</th>
              <th class="text-right font-medium px-4 py-2.5">Pure Weight</th>
              <th class="text-right font-medium px-4 py-2.5">Avg Cost</th>
              <th class="text-right font-medium px-4 py-2.5">Value</th>
              <th class="text-right font-medium px-4 py-2.5">Return</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-[var(--border)] tabular">
            {#each analysis.byMetal as m (m.metal)}
              <tr>
                <td class="px-4 py-3 font-medium text-[var(--text)]">
                  <div class="flex items-center gap-2">
                    <span class="w-2.5 h-2.5 rounded-full shrink-0" style={`background:${m.color}`}></span>
                    <span>{m.label}</span>
                    <span class="text-[11px] text-[var(--text-faint)]">({m.lotCount})</span>
                  </div>
                </td>
                <td class="px-4 py-3 text-right">
                  {m.livePricePerGram !== null ? `${formatMoney(m.livePricePerGram, currency)}/g` : '—'}
                </td>
                <td class="px-4 py-3 text-right">{fmtWeight(m.pureGrams)}</td>
                <td class="px-4 py-3 text-right text-[var(--text-muted)]">
                  {formatMoney(m.avgCostPerPureGram, currency)}/g
                </td>
                <td class="px-4 py-3 text-right font-semibold">{formatMoney(m.value, currency)}</td>
                <td class="px-4 py-3 text-right font-medium {m.gain >= 0 ? 'text-[var(--accent)]' : 'text-[var(--danger)]'}">
                  {fmtSignedMoney(m.gain, currency)}
                  <span class="text-[11px] opacity-80 block">{fmtSignedPct(m.gainPct)}</span>
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    </section>

    <!-- Purchase Lots List -->
    <section class="space-y-3">
      <div class="flex items-center justify-between">
        <h2 class="text-[15px] font-semibold tracking-[-0.015em] text-[var(--text)]">
          Purchase lots
        </h2>
        <span class="text-xs text-[var(--text-muted)] tabular">{analysis.lots.length}</span>
      </div>
      <div class="surface rounded-2xl divide-y divide-[var(--border)]">
        {#each analysis.lots as row (row.lot.id)}
          <div class="px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 hover:bg-[var(--bg-subtle)]/45 transition-colors duration-120 text-xs">
            <div class="min-w-0 flex-1">
              <div class="flex flex-wrap items-center gap-2">
                <span class="w-2 h-2 rounded-full shrink-0" style={`background:${METAL_COLORS[row.lot.metal]}`}></span>
                <span class="font-semibold text-[var(--text)] truncate">{row.lot.name}</span>
                <span class="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-[var(--bg-subtle)] text-[var(--text-muted)]">
                  {row.lot.purity}
                </span>
                <span class="text-[var(--text-faint)] tabular">{row.lot.date}</span>
              </div>
              <div class="text-[11px] text-[var(--text-muted)] mt-0.5 tabular">
                {fmtWeight(row.lot.weightGrams, row.lot.unit)}
                · Paid {formatMoney(row.lot.costPaid, row.lot.currency)}
                {#if row.lot.storage}
                  · {row.lot.storage}
                {/if}
              </div>
            </div>

            <div class="flex items-center justify-between sm:justify-end gap-3 shrink-0 tabular">
              <div class="text-right">
                <div class="font-semibold text-[var(--text)]">
                  {formatMoney(row.currentValue, currency)}
                </div>
                <div class="text-[11px] font-medium {row.gain >= 0 ? 'text-[var(--accent)]' : 'text-[var(--danger)]'}">
                  {fmtSignedMoney(row.gain, currency)} ({fmtSignedPct(row.gainPct)})
                </div>
              </div>
              <div class="flex items-center gap-0.5">
                <button
                  type="button"
                  class="btn-ghost p-1.5 sm:p-1 hover:text-[var(--text)]"
                  aria-label="Edit metal lot"
                  onclick={() => startEditLot(row.lot)}
                >
                  <Pencil class="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  class="btn-ghost p-1.5 sm:p-1 hover:text-[var(--danger)]"
                  aria-label="Delete metal lot"
                  onclick={() => {
                    if (editingId === row.lot.id) closeForm();
                    vaultStore.deletePreciousMetalLot(row.lot.id);
                  }}
                >
                  <Trash2 class="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </div>
        {/each}
      </div>
    </section>
  {/if}
</div>
