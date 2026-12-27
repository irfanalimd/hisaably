<script lang="ts">
  import type { MonthlyPortfolioPoint } from '../../lib/vault/portfolioAnalytics';
  import { fmtSignedPct } from './palette';

  let {
    monthly = [],
    benchmarkLabel = null,
  }: {
    monthly: MonthlyPortfolioPoint[];
    benchmarkLabel?: string | null;
  } = $props();

  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  interface CellInfo {
    label: string;
    ret: number;
    bench: number | null;
    isYear?: boolean;
  }

  let hovered = $state<CellInfo | null>(null);
  let pinned = $state<CellInfo | null>(null);
  const active = $derived(hovered ?? pinned);

  const matrix = $derived.by(() => {
    const valid = monthly.filter((m) => m.ret !== null);
    const years = Array.from(new Set(valid.map((m) => m.month.slice(0, 4)))).sort();
    const byYm = new Map(valid.map((m) => [m.month, m]));

    let maxAbs = 0.03;
    const rows = years.map((y) => {
      let yrAcc = 1;
      let bmAcc = 1;
      let hasBench = false;
      const cells: (CellInfo | null)[] = MONTHS.map((monName, idx) => {
        const ym = `${y}-${String(idx + 1).padStart(2, '0')}`;
        const m = byYm.get(ym);
        if (!m || m.ret === null) return null;
        yrAcc *= 1 + m.ret;
        if (m.bench !== null) {
          bmAcc *= 1 + m.bench;
          hasBench = true;
        }
        if (Math.abs(m.ret) > maxAbs) maxAbs = Math.abs(m.ret);
        return {
          label: `${monName} ${y}`,
          ret: m.ret,
          bench: m.bench,
        };
      });

      const yearRet = yrAcc - 1;
      const yearBench = hasBench ? bmAcc - 1 : null;
      if (Math.abs(yearRet) > maxAbs) maxAbs = Math.abs(yearRet);

      return {
        year: y,
        cells,
        yearCell: {
          label: y,
          ret: yearRet,
          bench: yearBench,
          isYear: true,
        } satisfies CellInfo,
      };
    });

    const lim = Math.min(0.15, maxAbs);
    return { rows, lim };
  });

  function cellStyle(ret: number, lim: number): string {
    const intensity = Math.min(1, Math.abs(ret) / Math.max(lim, 0.01));
    // Calibrated so warm forest emerald / muted terracotta maintain >= 5.5:1 AA
    // readability with var(--text) in both Light (max 0.66) and Dark (max 0.78) themes.
    const lightAlpha = (0.1 + intensity * 0.56).toFixed(2);
    const darkAlpha = (0.12 + intensity * 0.66).toFixed(2);
    if (ret > 0.0001) {
      return `--hm-light: rgba(20, 125, 85, ${lightAlpha}); --hm-dark: rgba(20, 125, 85, ${darkAlpha});`;
    }
    if (ret < -0.0001) {
      return `--hm-light: rgba(194, 65, 45, ${lightAlpha}); --hm-dark: rgba(194, 65, 45, ${darkAlpha});`;
    }
    return `--hm-light: var(--bg-subtle); --hm-dark: var(--bg-subtle);`;
  }
</script>

<div class="space-y-3">
  <div class="flex flex-wrap items-center justify-between gap-2 text-xs min-h-[26px]">
    <p class="text-[var(--text-muted)]">
      Time-weighted return per month{benchmarkLabel ? ` · tap or hover to compare with ${benchmarkLabel}` : ''}
    </p>
    {#if active}
      <div class="inline-flex items-center gap-3 tabular bg-[var(--bg-subtle)] px-3 py-1 rounded-full">
        <span class="font-semibold text-[var(--text)]">{active.label}</span>
        <span>
          Portfolio
          <strong class={active.ret >= 0 ? 'text-[var(--accent)]' : 'text-[var(--danger)]'}>
            {fmtSignedPct(active.ret, 1)}
          </strong>
        </span>
        {#if active.bench !== null && benchmarkLabel}
          <span class="text-[var(--text-muted)]">
            {benchmarkLabel}
            <strong class="text-[var(--text)]">{fmtSignedPct(active.bench, 1)}</strong>
          </span>
        {/if}
      </div>
    {:else}
      <div class="inline-flex items-center gap-1.5 text-[10.5px] text-[var(--text-faint)]">
        <span>Loss</span>
        <span class="flex gap-0.5">
          <span class="w-2.5 h-2.5 rounded-[3px]" style="background: rgba(194, 65, 45, 0.58)"></span>
          <span class="w-2.5 h-2.5 rounded-[3px]" style="background: rgba(194, 65, 45, 0.24)"></span>
          <span class="w-2.5 h-2.5 rounded-[3px] bg-[var(--bg-subtle)]"></span>
          <span class="w-2.5 h-2.5 rounded-[3px]" style="background: rgba(20, 125, 85, 0.24)"></span>
          <span class="w-2.5 h-2.5 rounded-[3px]" style="background: rgba(20, 125, 85, 0.58)"></span>
        </span>
        <span>Gain</span>
      </div>
    {/if}
  </div>

  <div class="relative">
    <div class="overflow-x-auto no-scrollbar pr-5 sm:pr-0">
      <table class="w-full min-w-[680px] border-separate border-spacing-1 text-[11.5px] tabular">
        <thead>
          <tr>
            <th class="sticky left-0 z-10 bg-[var(--bg-elevated)] text-left text-[var(--text-faint)] font-medium px-1.5 py-1 w-12">Year</th>
            {#each MONTHS as mon}
              <th class="text-center text-[var(--text-faint)] font-medium py-1">{mon}</th>
            {/each}
            <th class="text-center text-[var(--text)] font-semibold py-1">Year</th>
          </tr>
        </thead>
        <tbody>
          {#each matrix.rows as row (row.year)}
            <tr>
              <td class="sticky left-0 z-10 bg-[var(--bg-elevated)] font-semibold text-[var(--text-muted)] px-1.5 py-1">{row.year}</td>
              {#each row.cells as cell, ci (ci)}
                <td class="p-0">
                  {#if cell}
                    <button
                      type="button"
                      class="hm-cell w-full rounded-md py-2 px-1 text-center font-medium text-[var(--text)] transition-shadow duration-120 hover:ring-1 hover:ring-[var(--text)]/50 cursor-pointer {pinned?.label === cell.label ? 'ring-1 ring-[var(--text)]/75' : ''}"
                      style={cellStyle(cell.ret, matrix.lim)}
                      aria-pressed={pinned?.label === cell.label}
                      onpointerenter={(e) => {
                        if (e.pointerType === 'mouse') hovered = cell;
                      }}
                      onpointerleave={(e) => {
                        if (e.pointerType === 'mouse') hovered = null;
                      }}
                      onclick={() => {
                        pinned = pinned?.label === cell.label ? null : cell;
                      }}
                    >
                      {fmtSignedPct(cell.ret, 1)}
                    </button>
                  {:else}
                    <div class="rounded-md py-2 px-1 text-center text-[var(--text-faint)] bg-[var(--bg-subtle)]/40">
                      —
                    </div>
                  {/if}
                </td>
              {/each}
              <td class="p-0">
                <button
                  type="button"
                  class="hm-cell w-full rounded-md py-2 px-1.5 text-center font-semibold text-[var(--text)] transition-shadow duration-120 hover:ring-1 hover:ring-[var(--text)]/50 cursor-pointer {pinned?.label === row.yearCell.label ? 'ring-1 ring-[var(--text)]/75' : ''}"
                  style={cellStyle(row.yearCell.ret, matrix.lim)}
                  aria-pressed={pinned?.label === row.yearCell.label}
                  onpointerenter={(e) => {
                    if (e.pointerType === 'mouse') hovered = row.yearCell;
                  }}
                  onpointerleave={(e) => {
                    if (e.pointerType === 'mouse') hovered = null;
                  }}
                  onclick={() => {
                    pinned = pinned?.label === row.yearCell.label ? null : row.yearCell;
                  }}
                >
                  {fmtSignedPct(row.yearCell.ret, 1)}
                </button>
              </td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
    <div
      class="sm:hidden pointer-events-none absolute inset-y-0 right-0 w-7 bg-gradient-to-l from-[var(--bg-elevated)] to-transparent"
      aria-hidden="true"
    ></div>
  </div>
</div>

<style>
  .hm-cell {
    background-color: var(--hm-light);
  }
  :global(.dark) .hm-cell {
    background-color: var(--hm-dark);
  }
</style>
