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
    const alpha = (0.1 + intensity * 0.72).toFixed(2);
    const bg =
      ret > 0.0001
        ? `rgba(0, 185, 45, ${alpha})`
        : ret < -0.0001
          ? `rgba(235, 68, 44, ${alpha})`
          : 'var(--bg-subtle)';
    const textColor = intensity > 0.58 ? '#ffffff' : 'var(--text)';
    return `background:${bg}; color:${textColor}`;
  }
</script>

<div class="space-y-3">
  <div class="flex flex-wrap items-center justify-between gap-2 text-xs">
    <p class="text-[var(--text-muted)]">
      Time-weighted return per month{benchmarkLabel ? ` · hover any cell to compare with ${benchmarkLabel}` : ''}
    </p>
    {#if hovered}
      <div class="inline-flex items-center gap-3 tabular surface-subtle px-3 py-1 rounded-full">
        <span class="font-semibold text-[var(--text)]">{hovered.label}</span>
        <span>
          Portfolio
          <strong class={hovered.ret >= 0 ? 'text-[var(--accent)]' : 'text-[var(--danger)]'}>
            {fmtSignedPct(hovered.ret, 1)}
          </strong>
        </span>
        {#if hovered.bench !== null && benchmarkLabel}
          <span class="text-[var(--text-muted)]">
            {benchmarkLabel}
            <strong class="text-[var(--text)]">{fmtSignedPct(hovered.bench, 1)}</strong>
          </span>
        {/if}
      </div>
    {/if}
  </div>

  <div class="overflow-x-auto">
    <table class="w-full min-w-[680px] border-separate border-spacing-1 text-[11.5px] tabular">
      <thead>
        <tr>
          <th class="text-left text-[var(--text-muted)] font-medium px-1.5 py-1 w-12">Year</th>
          {#each MONTHS as mon}
            <th class="text-center text-[var(--text-muted)] font-medium py-1">{mon}</th>
          {/each}
          <th class="text-center text-[var(--text)] font-semibold py-1">Year</th>
        </tr>
      </thead>
      <tbody>
        {#each matrix.rows as row (row.year)}
          <tr>
            <td class="font-semibold text-[var(--text-muted)] px-1.5 py-1">{row.year}</td>
            {#each row.cells as cell, ci (ci)}
              <td class="p-0">
                {#if cell}
                  <div
                    role="presentation"
                    class="rounded-lg py-2 px-1 text-center font-medium transition-transform hover:scale-[1.03]"
                    style={cellStyle(cell.ret, matrix.lim)}
                    onmouseenter={() => (hovered = cell)}
                    onmouseleave={() => (hovered = null)}
                  >
                    {fmtSignedPct(cell.ret, 1)}
                  </div>
                {:else}
                  <div class="rounded-lg py-2 px-1 text-center text-[var(--text-faint)] bg-[var(--bg-subtle)]/40">
                    —
                  </div>
                {/if}
              </td>
            {/each}
            <td class="p-0">
              <div
                role="presentation"
                class="rounded-lg py-2 px-1.5 text-center font-bold transition-transform hover:scale-[1.03]"
                style={cellStyle(row.yearCell.ret, matrix.lim)}
                onmouseenter={() => (hovered = row.yearCell)}
                onmouseleave={() => (hovered = null)}
              >
                {fmtSignedPct(row.yearCell.ret, 1)}
              </div>
            </td>
          </tr>
        {/each}
      </tbody>
    </table>
  </div>
</div>
