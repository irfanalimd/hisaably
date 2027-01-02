<script lang="ts">
  import { Check, Pencil, Search, X } from 'lucide-svelte';
  import type { Currency } from '../../lib/types';
  import { formatMoney } from '../../lib/vault/analytics';
  import type { AnalyzedHolding } from '../../lib/vault/portfolioAnalytics';
  import { fmtPct, fmtSignedMoney, fmtSignedPct, OTHER_COLOR } from './palette';

  type SortKey =
    | 'ticker'
    | 'price'
    | 'dayPct'
    | 'shares'
    | 'avgCost'
    | 'value'
    | 'weight'
    | 'unrealized'
    | 'totalPl';

  let {
    holdings = [],
    colorMap = new Map(),
    currency = 'USD',
    onUpdatePrice,
  }: {
    holdings: AnalyzedHolding[];
    colorMap: Map<string, string>;
    currency: Currency;
    onUpdatePrice?: (ticker: string, broker: string, price: number) => void;
  } = $props();

  let statusFilter = $state<'open' | 'closed' | 'all'>('all');
  let typeFilter = $state<'all' | 'Stock' | 'ETF' | 'Crypto' | 'Other'>('all');
  let search = $state('');
  let sortKey = $state<SortKey>('value');
  let sortAsc = $state(false);
  let editingTicker = $state<string | null>(null);
  let editPriceVal = $state('');

  const filteredRows = $derived.by(() => {
    const q = search.trim().toLowerCase();
    const list = holdings.filter((h) => {
      if (statusFilter === 'open' && !h.open) return false;
      if (statusFilter === 'closed' && h.open) return false;
      if (typeFilter === 'Stock' && h.typeLabel !== 'Stock') return false;
      if (typeFilter === 'ETF' && h.typeLabel !== 'ETF') return false;
      if (typeFilter === 'Crypto' && h.typeLabel !== 'Crypto') return false;
      if (typeFilter === 'Other' && (h.typeLabel === 'Stock' || h.typeLabel === 'ETF' || h.typeLabel === 'Crypto')) {
        return false;
      }
      if (q) {
        const hit =
          h.ticker.toLowerCase().includes(q) ||
          h.name.toLowerCase().includes(q) ||
          h.broker.toLowerCase().includes(q);
        if (!hit) return false;
      }
      return true;
    });

    list.sort((a, b) => {
      if (a.open !== b.open) return a.open ? -1 : 1;
      const x = a[sortKey];
      const y = b[sortKey];
      const cmp =
        typeof x === 'string' && typeof y === 'string'
          ? x.localeCompare(y)
          : (Number(x ?? -Infinity) - Number(y ?? -Infinity));
      return sortAsc ? cmp : -cmp;
    });

    return list.map((h) => ({
      h,
      badgeColor: colorMap.get(h.ticker) ?? OTHER_COLOR,
      sp: sparkPolyline(h.spark),
    }));
  });

  const maxWeight = $derived(Math.max(...holdings.map((h) => h.weight), 0.01));

  function toggleSort(k: SortKey) {
    if (sortKey === k) {
      sortAsc = !sortAsc;
    } else {
      sortKey = k;
      sortAsc = k === 'ticker';
    }
  }

  function startEditPrice(h: AnalyzedHolding) {
    editingTicker = h.ticker;
    editPriceVal = h.price !== null ? h.price.toFixed(2) : '';
  }

  function commitEditPrice(h: AnalyzedHolding) {
    const val = Number(editPriceVal);
    if (Number.isFinite(val) && val > 0) {
      onUpdatePrice?.(h.ticker, h.broker, val);
    }
    editingTicker = null;
  }

  function sparkPolyline(vals: number[], w = 88, h = 24): { points: string; ex: number; ey: number; up: boolean } | null {
    if (!vals || vals.length < 2) return null;
    const mn = Math.min(...vals);
    const mx = Math.max(...vals);
    const span = mx - mn || 1;
    const coords = vals.map((v, i) => ({
      x: (i / (vals.length - 1)) * (w - 8) + 2,
      y: h - 4 - ((v - mn) / span) * (h - 8),
    }));
    const last = coords[coords.length - 1];
    return {
      points: coords.map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' '),
      ex: last.x,
      ey: last.y,
      up: vals[vals.length - 1] >= vals[0],
    };
  }

  const COLUMNS: { key: SortKey; label: string; align: 'left' | 'right' }[] = [
    { key: 'ticker', label: 'Holding', align: 'left' },
    { key: 'price', label: 'Price', align: 'right' },
    { key: 'dayPct', label: 'Latest', align: 'right' },
    { key: 'shares', label: 'Shares', align: 'right' },
    { key: 'avgCost', label: 'Avg cost', align: 'right' },
    { key: 'value', label: 'Value', align: 'right' },
    { key: 'weight', label: 'Weight', align: 'right' },
    { key: 'unrealized', label: 'Unrealized', align: 'right' },
    { key: 'totalPl', label: 'Total return', align: 'right' },
  ];
</script>

<div class="surface rounded-xl overflow-hidden">
  <!-- Filter toolbar -->
  <div class="px-4 py-3 hairline-b bg-[var(--bg-subtle)]/55 flex flex-wrap items-center justify-between gap-2.5">
    <div class="relative flex-1 min-w-[180px] max-w-xs">
      <Search class="w-3.5 h-3.5 text-[var(--text-faint)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
      <input
        type="text"
        aria-label="Filter holdings"
        placeholder="Search ticker or security..."
        bind:value={search}
        class="input-clean w-full py-1.5 pl-8 pr-7 text-xs"
      />
      {#if search}
        <button
          type="button"
          aria-label="Clear search"
          class="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--text-faint)] hover:text-[var(--text)]"
          onclick={() => (search = '')}
        >
          <X class="w-3.5 h-3.5" />
        </button>
      {/if}
    </div>

    <div class="flex flex-wrap items-center gap-2 text-[11px] font-medium">
      <div class="inline-flex rounded-lg bg-[var(--bg-subtle)] p-0.5">
        {#each [
          ['all', 'All'],
          ['open', 'Open'],
          ['closed', 'Closed'],
        ] as [k, lbl] (k)}
          <button
            type="button"
            class="px-2.5 py-1 rounded-md transition-colors duration-120 {statusFilter === k
              ? 'bg-[var(--bg-elevated)] text-[var(--text)] shadow-[var(--shadow-surface)]'
              : 'text-[var(--text-muted)] hover:text-[var(--text)]'}"
            onclick={() => (statusFilter = k as typeof statusFilter)}
          >
            {lbl}
          </button>
        {/each}
      </div>

      <div class="inline-flex rounded-lg bg-[var(--bg-subtle)] p-0.5 overflow-x-auto no-scrollbar max-w-full">
        {#each ['all', 'Stock', 'ETF', 'Crypto'] as t (t)}
          <button
            type="button"
            class="px-2.5 py-1 rounded-md shrink-0 transition-colors duration-120 {typeFilter === t
              ? 'bg-[var(--bg-elevated)] text-[var(--text)] shadow-[var(--shadow-surface)]'
              : 'text-[var(--text-muted)] hover:text-[var(--text)]'}"
            onclick={() => (typeFilter = t as typeof typeFilter)}
          >
            {t === 'all' ? 'All types' : t + 's'}
          </button>
        {/each}
      </div>

      <!-- Mobile sort selector -->
      <div class="md:hidden inline-flex items-center gap-1 rounded-lg bg-[var(--bg-subtle)] pl-2.5 pr-1 py-0.5">
        <select
          aria-label="Sort holdings"
          bind:value={sortKey}
          class="bg-transparent text-xs font-medium text-[var(--text)] focus:outline-none py-0.5 cursor-pointer"
        >
          <option value="value">Value</option>
          <option value="totalPl">Total return</option>
          <option value="unrealized">Unrealized</option>
          <option value="weight">Weight</option>
          <option value="dayPct">Latest</option>
          <option value="ticker">Ticker</option>
        </select>
        <button
          type="button"
          class="min-w-[28px] min-h-[28px] rounded-md inline-flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text)]"
          aria-label={sortAsc ? 'Sort descending' : 'Sort ascending'}
          onclick={() => (sortAsc = !sortAsc)}
        >
          {sortAsc ? '↑' : '↓'}
        </button>
      </div>
    </div>
  </div>

  <!-- Mobile card list -->
  <div class="md:hidden divide-y divide-[var(--border)]">
    {#each filteredRows as { h, badgeColor } (h.ticker)}
      <div class="px-4 py-3.5 space-y-1.5 {h.open ? '' : 'opacity-60'}">
        <!-- Row 1: Dot + Ticker + Type pill | Market Value -->
        <div class="flex items-center justify-between gap-3">
          <div class="flex items-center gap-2 min-w-0">
            <span
              class="w-2.5 h-2.5 rounded-full shrink-0"
              style={`background:${badgeColor}`}
            ></span>
            <span class="text-sm font-semibold text-[var(--text)] tracking-[-0.01em]">{h.ticker}</span>
            {#if h.typeLabel !== 'Stock'}
              <span class="text-[10px] font-medium px-1.5 py-px rounded bg-[var(--bg-subtle)] text-[var(--text-muted)] shrink-0">
                {h.typeLabel}
              </span>
            {/if}
            {#if !h.open}
              <span class="text-[10px] px-1.5 py-px rounded bg-[var(--bg-subtle)] text-[var(--text-faint)] shrink-0">
                Closed
              </span>
            {/if}
          </div>
          <span class="text-sm font-semibold text-[var(--text)] tabular shrink-0 privacy-val">
            {formatMoney(h.value, currency)}
          </span>
        </div>

        <!-- Row 2: Company name | Total Return -->
        <div class="flex items-center justify-between gap-3 text-xs">
          <span class="text-[var(--text-muted)] truncate min-w-0">{h.name}</span>
          <span
            class="tabular font-medium shrink-0 {h.totalPl > 0.005
              ? 'text-[var(--accent)]'
              : h.totalPl < -0.005
                ? 'text-[var(--danger)]'
                : 'text-[var(--text-muted)]'}"
          >
            <span class="privacy-val">{fmtSignedMoney(h.totalPl, currency)}</span>{h.totalReturnOnCost !== null
              ? ` (${fmtSignedPct(h.totalReturnOnCost)})`
              : ''}
          </span>
        </div>

        <!-- Row 3: Shares · Avg · Mark | Weight % + Edit pencil -->
        {#if editingTicker === h.ticker}
          <div class="flex items-center justify-between gap-2 pt-1">
            <span class="text-[11px] text-[var(--text-muted)] shrink-0">Mark price</span>
            <div class="flex items-center gap-1">
              <input
                type="number"
                inputmode="decimal"
                step="0.01"
                bind:value={editPriceVal}
                aria-label={`Mark price for ${h.ticker}`}
                class="input-clean py-1 px-2 text-xs w-24 text-right tabular"
                onkeydown={(e) => {
                  if (e.key === 'Enter') commitEditPrice(h);
                  if (e.key === 'Escape') editingTicker = null;
                }}
              />
              <button
                type="button"
                class="btn-ghost w-10 h-10 inline-flex items-center justify-center text-[var(--accent)]"
                aria-label="Save price"
                onclick={() => commitEditPrice(h)}
              >
                <Check class="w-4 h-4" />
              </button>
              <button
                type="button"
                class="btn-ghost w-10 h-10 inline-flex items-center justify-center"
                aria-label="Cancel price edit"
                onclick={() => (editingTicker = null)}
              >
                <X class="w-4 h-4" />
              </button>
            </div>
          </div>
        {:else}
          <div class="flex items-center justify-between gap-2 text-[11px] text-[var(--text-muted)] tabular">
            <div class="min-w-0 truncate">
              {h.shares > 1e-9 ? h.shares.toLocaleString('en-US', { maximumFractionDigits: 4 }) : '0'} sh
              · Avg <span class="privacy-val">{h.avgCost !== null ? formatMoney(h.avgCost, currency) : '—'}</span>
              ·
              {#if h.open && onUpdatePrice}
                <button
                  type="button"
                  class="underline decoration-[var(--border-strong)] underline-offset-2 text-[var(--text)]"
                  onclick={() => startEditPrice(h)}
                >
                  Mark <span class="privacy-val">{h.price !== null ? formatMoney(h.price, currency) : '—'}</span>
                </button>
              {:else}
                Mark <span class="privacy-val">{h.price !== null ? formatMoney(h.price, currency) : '—'}</span>
              {/if}
            </div>
            <div class="flex items-center gap-1 shrink-0">
              <span class="font-medium text-[var(--text)]">{fmtPct(h.weight)}</span>
              {#if h.open && onUpdatePrice}
                <button
                  type="button"
                  class="btn-ghost w-10 h-10 -my-2 -mr-2 inline-flex items-center justify-center text-[var(--text-faint)]"
                  aria-label={`Update price for ${h.ticker}`}
                  onclick={() => startEditPrice(h)}
                >
                  <Pencil class="w-3.5 h-3.5" />
                </button>
              {/if}
            </div>
          </div>
        {/if}
      </div>
    {:else}
      <div class="py-8 text-center text-xs text-[var(--text-muted)]">
        No holdings match your filter.
      </div>
    {/each}
  </div>

  <!-- Desktop sortable table -->
  <div class="hidden md:block overflow-x-auto">
    <table class="w-full border-collapse text-xs">
      <thead>
        <tr class="bg-[var(--bg-subtle)] hairline-b text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
          {#each COLUMNS as col (col.key)}
            <th
              class="py-2.5 px-3 whitespace-nowrap select-none cursor-pointer transition-colors duration-120 hover:text-[var(--text)] {col.align === 'left'
                ? 'text-left pl-4'
                : 'text-right'}"
              onclick={() => toggleSort(col.key)}
            >
              <span class={sortKey === col.key ? 'text-[var(--text)]' : ''}>
                {col.label}
                {#if sortKey === col.key}
                  {sortAsc ? ' ↑' : ' ↓'}
                {/if}
              </span>
            </th>
          {/each}
          <th class="py-2.5 px-3 pr-4 text-right whitespace-nowrap">Trend</th>
        </tr>
      </thead>
      <tbody class="divide-y divide-[var(--border)] tabular">
        {#each filteredRows as { h, badgeColor, sp } (h.ticker)}
          <tr class="hover:bg-[var(--bg-subtle)]/50 transition-colors duration-120 {h.open ? '' : 'opacity-60'}">
            <td class="py-3 px-3 pl-4 whitespace-nowrap">
              <div class="flex items-center gap-2.5">
                <span
                  class="w-2.5 h-2.5 rounded-full shrink-0"
                  style={`background:${badgeColor}`}
                ></span>
                <div class="min-w-0">
                  <div class="flex items-center gap-1.5">
                    <span class="font-semibold text-[var(--text)] tracking-[-0.01em]">{h.ticker}</span>
                    {#if h.typeLabel !== 'Stock'}
                      <span class="text-[10px] font-medium px-1.5 py-px rounded bg-[var(--bg-subtle)] text-[var(--text-muted)]">
                        {h.typeLabel}
                      </span>
                    {/if}
                    {#if !h.open}
                      <span class="text-[10px] px-1.5 py-px rounded bg-[var(--bg-subtle)] text-[var(--text-faint)]">
                        Closed
                      </span>
                    {/if}
                  </div>
                  <div class="text-[11px] text-[var(--text-muted)] truncate max-w-[190px]" title={h.name}>
                    {h.name}
                  </div>
                </div>
              </div>
            </td>

            <td class="py-3 px-3 text-right whitespace-nowrap">
              {#if editingTicker === h.ticker}
                <div class="inline-flex items-center gap-1">
                  <input
                    type="number"
                    inputmode="decimal"
                    step="0.01"
                    bind:value={editPriceVal}
                    class="input-clean py-0.5 px-1.5 text-xs w-20 text-right tabular"
                    onkeydown={(e) => {
                      if (e.key === 'Enter') commitEditPrice(h);
                      if (e.key === 'Escape') editingTicker = null;
                    }}
                  />
                  <button
                    type="button"
                    class="btn-ghost p-1 text-[var(--accent)]"
                    aria-label="Save price"
                    onclick={() => commitEditPrice(h)}
                  >
                    <Check class="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    class="btn-ghost p-1"
                    aria-label="Cancel price edit"
                    onclick={() => (editingTicker = null)}
                  >
                    <X class="w-3.5 h-3.5" />
                  </button>
                </div>
              {:else}
                <div class="inline-flex items-center gap-1 group">
                  <span class="privacy-val {h.open && onUpdatePrice ? 'group-hover:underline decoration-[var(--border-strong)] underline-offset-2' : ''}">
                    {h.price !== null ? formatMoney(h.price, currency) : '—'}
                  </span>
                  {#if h.open && onUpdatePrice}
                    <button
                      type="button"
                      class="opacity-35 sm:opacity-0 sm:group-hover:opacity-100 focus-visible:opacity-100 btn-ghost p-0.5 text-[var(--text-faint)] hover:text-[var(--text)] transition-opacity duration-120"
                      title="Update local mark price"
                      aria-label={`Update price for ${h.ticker}`}
                      onclick={() => startEditPrice(h)}
                    >
                      <Pencil class="w-3 h-3" />
                    </button>
                  {/if}
                </div>
              {/if}
            </td>

            <td class="py-3 px-3 text-right whitespace-nowrap">
              <span class={h.dayPct > 0.0001 ? 'text-[var(--accent)]' : h.dayPct < -0.0001 ? 'text-[var(--danger)]' : 'text-[var(--text-muted)]'}>
                {fmtSignedPct(h.dayPct, 2)}
              </span>
            </td>

            <td class="py-3 px-3 text-right whitespace-nowrap text-[var(--text-muted)]">
              {h.shares > 1e-9 ? h.shares.toLocaleString('en-US', { maximumFractionDigits: 4 }) : '0'}
            </td>

            <td class="py-3 px-3 text-right whitespace-nowrap text-[var(--text-muted)] privacy-val">
              {h.avgCost !== null ? formatMoney(h.avgCost, currency) : '—'}
            </td>

            <td class="py-3 px-3 text-right whitespace-nowrap font-semibold text-[var(--text)] privacy-val">
              {formatMoney(h.value, currency)}
            </td>

            <td class="py-3 px-3 text-right whitespace-nowrap">
              <div class="inline-flex items-center gap-2">
                <span class="w-12 h-1 rounded-full bg-[var(--bg-subtle)] overflow-hidden hidden sm:inline-block">
                  <span
                    class="block h-full rounded-full"
                    style={`width:${Math.min(100, (h.weight / maxWeight) * 100).toFixed(1)}%; background:${badgeColor}`}
                  ></span>
                </span>
                <span class="w-10 text-right">{fmtPct(h.weight)}</span>
              </div>
            </td>

            <td class="py-3 px-3 text-right whitespace-nowrap">
              <div class="leading-tight">
                <div class="privacy-val {h.unrealized > 0.005 ? 'text-[var(--accent)] font-medium' : h.unrealized < -0.005 ? 'text-[var(--danger)] font-medium' : 'text-[var(--text-muted)]'}">
                  {fmtSignedMoney(h.unrealized, currency)}
                </div>
                <div class="text-[10.5px] text-[var(--text-faint)]">
                  {fmtSignedPct(h.unrealizedPct)}
                </div>
              </div>
            </td>

            <td class="py-3 px-3 text-right whitespace-nowrap">
              <div class="leading-tight">
                <div class="privacy-val {h.totalPl > 0.005 ? 'text-[var(--accent)] font-semibold' : h.totalPl < -0.005 ? 'text-[var(--danger)] font-semibold' : 'text-[var(--text-muted)]'}">
                  {fmtSignedMoney(h.totalPl, currency)}
                </div>
                <div class="text-[10.5px] text-[var(--text-faint)]">
                  {h.totalReturnOnCost !== null ? `${fmtSignedPct(h.totalReturnOnCost)} on cost` : 'closed'}
                </div>
              </div>
            </td>

            <td class="py-3 px-3 pr-4 text-right whitespace-nowrap">
              {#if sp}
                <svg width="88" height="24" viewBox="0 0 88 24" class="inline-block" aria-hidden="true">
                  <polyline
                    points={sp.points}
                    fill="none"
                    stroke={sp.up ? 'var(--accent)' : 'var(--danger)'}
                    stroke-opacity="0.82"
                    stroke-width="1.5"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                  />
                  <circle
                    cx={sp.ex}
                    cy={sp.ey}
                    r="2.4"
                    fill={sp.up ? 'var(--accent)' : 'var(--danger)'}
                  />
                </svg>
              {:else}
                <span class="text-[var(--text-faint)]">—</span>
              {/if}
            </td>
          </tr>
        {:else}
          <tr>
            <td colspan="10" class="py-8 text-center text-[var(--text-muted)]">
              No holdings match your filter.
            </td>
          </tr>
        {/each}
      </tbody>
    </table>
  </div>
</div>
