<script lang="ts">
  import type { Currency } from '../../lib/types';
  import { formatMoney } from '../../lib/vault/analytics';
  import type { MonthlyPortfolioPoint } from '../../lib/vault/portfolioAnalytics';
  import { fmtCompactAxis, fmtSignedMoney } from './palette';

  let {
    monthly = [],
    currency = 'USD',
    height = 240,
  }: {
    monthly: MonthlyPortfolioPoint[];
    currency: Currency;
    height?: number;
  } = $props();

  let flowKind = $state<'deposits' | 'dividends'>('deposits');
  let svgEl: SVGSVGElement | undefined = $state();
  let containerWidth = $state(0);
  let hoverIdx = $state<number | null>(null);

  const width = $derived(containerWidth > 0 ? containerWidth : 520);
  const padLeft = 48;
  const padRight = 10;
  const padTop = 14;
  const padBottom = 26;
  const innerW = $derived(Math.max(60, width - padLeft - padRight));
  const innerH = $derived(Math.max(40, height - padTop - padBottom));

  const values = $derived(monthly.map((m) => (flowKind === 'deposits' ? m.deposits : m.dividends)));
  const total = $derived(values.reduce((s, v) => s + v, 0));
  const activeMonths = $derived(values.filter((v) => Math.abs(v) > 0.005).length);
  const barColor = $derived(flowKind === 'deposits' ? 'var(--info)' : 'var(--accent)');

  const layout = $derived.by(() => {
    const n = monthly.length;
    if (n === 0) {
      return {
        zeroY: padTop + innerH,
        yTicks: [] as { y: number; label: string }[],
        xTicks: [] as { x: number; label: string }[],
        bars: [] as {
          x: number;
          slotX: number;
          slotW: number;
          y: number;
          w: number;
          h: number;
          value: number;
          month: string;
        }[],
      };
    }

    const minV = Math.min(0, ...values);
    const maxV = Math.max(0, ...values, 1);
    const span = Math.max(maxV - minV, 1) * 1.08;
    const effMax = maxV * 1.08;
    const effMin = minV < 0 ? minV * 1.08 : 0;
    const yOf = (v: number) => padTop + innerH - ((v - effMin) / (effMax - effMin || 1)) * innerH;
    const zeroY = yOf(0);
    void span;

    const yTicks: { y: number; label: string }[] = [];
    for (let t = 0; t <= 3; t++) {
      const val = effMin + (t / 3) * (effMax - effMin);
      yTicks.push({
        y: yOf(val),
        label:
          flowKind === 'deposits'
            ? fmtCompactAxis(val, currency)
            : formatMoney(val, currency, { decimals: 0 }),
      });
    }

    const slotW = innerW / n;
    const barW = Math.max(3, Math.min(24, slotW * 0.65));

    const bars = monthly.map((m, i) => {
      const v = values[i];
      const slotX = padLeft + i * slotW;
      const cx = slotX + slotW / 2;
      const x = cx - barW / 2;
      const vy = yOf(v);
      const y = v >= 0 ? vy : zeroY;
      const h = Math.abs(v) > 0.001 ? Math.max(2, Math.abs(vy - zeroY)) : 0;
      return { x, slotX, slotW, y, w: barW, h, value: v, month: m.month };
    });

    const maxTicks = width < 440 ? 4 : 6;
    const count = Math.min(n, maxTicks);
    const xTicks: { x: number; label: string }[] = [];
    const seen = new Set<number>();
    for (let t = 0; t < count; t++) {
      const idx = count === 1 ? 0 : Math.round((t / (count - 1)) * (n - 1));
      if (!seen.has(idx)) {
        seen.add(idx);
        const ym = monthly[idx].month;
        const [y, mo] = ym.split('-').map(Number);
        const mon = new Date(Date.UTC(y, (mo || 1) - 1, 15)).toLocaleDateString('en-US', {
          month: 'short',
          timeZone: 'UTC',
        });
        const label = mo === 1 || idx === 0 ? `${mon} '${String(y).slice(-2)}` : mon;
        xTicks.push({ x: padLeft + idx * slotW + slotW / 2, label });
      }
    }

    return { zeroY, yTicks, xTicks, bars };
  });

  function updateHoverFromPointer(e: PointerEvent) {
    if (!svgEl || monthly.length === 0) return;
    let svgX: number;
    const ctm = svgEl.getScreenCTM();
    if (ctm) {
      const pt = svgEl.createSVGPoint();
      pt.x = e.clientX;
      pt.y = e.clientY;
      svgX = pt.matrixTransform(ctm.inverse()).x;
    } else {
      const rect = svgEl.getBoundingClientRect();
      if (rect.width <= 0) return;
      svgX = ((e.clientX - rect.left) / rect.width) * width;
    }
    if (svgX < padLeft || svgX > padLeft + innerW) {
      hoverIdx = null;
      return;
    }
    const idx = Math.max(
      0,
      Math.min(monthly.length - 1, Math.floor(((svgX - padLeft) / innerW) * monthly.length)),
    );
    hoverIdx = idx;
  }

  const hovered = $derived.by(() => {
    if (hoverIdx === null || !monthly[hoverIdx]) return null;
    const ym = monthly[hoverIdx].month;
    const [y, mo] = ym.split('-').map(Number);
    const label = new Date(Date.UTC(y, (mo || 1) - 1, 15)).toLocaleDateString('en-US', {
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    });
    return { label, value: values[hoverIdx] };
  });
</script>

<div class="space-y-3">
  <div class="flex flex-wrap items-start justify-between gap-2">
    <div>
      <h3 class="text-sm font-semibold tracking-tight">
        {flowKind === 'deposits' ? 'Monthly deposits' : 'Monthly dividends'}
      </h3>
      <p class="text-xs text-[var(--text-muted)] mt-0.5 tabular">
        {#if hovered}
          <span class="font-medium text-[var(--text)]">{hovered.label}:</span>
          {flowKind === 'deposits'
            ? fmtSignedMoney(hovered.value, currency)
            : formatMoney(hovered.value, currency)}
        {:else if flowKind === 'deposits'}
          {formatMoney(total, currency, { decimals: 0 })} net over {activeMonths} months
        {:else}
          {formatMoney(total, currency)} received after withholding
        {/if}
      </p>
    </div>

    <div class="inline-flex rounded-full bg-[var(--bg-subtle)] p-0.5 text-[11px] font-medium">
      <button
        type="button"
        class="px-2.5 py-1 rounded-full transition-colors {flowKind === 'deposits'
          ? 'bg-[var(--bg-elevated)] text-[var(--text)] shadow-[var(--shadow-surface)]'
          : 'text-[var(--text-muted)] hover:text-[var(--text)]'}"
        onclick={() => (flowKind = 'deposits')}
      >
        Deposits
      </button>
      <button
        type="button"
        class="px-2.5 py-1 rounded-full transition-colors {flowKind === 'dividends'
          ? 'bg-[var(--bg-elevated)] text-[var(--text)] shadow-[var(--shadow-surface)]'
          : 'text-[var(--text-muted)] hover:text-[var(--text)]'}"
        onclick={() => (flowKind = 'dividends')}
      >
        Dividends
      </button>
    </div>
  </div>

  <div class="relative w-full select-none touch-pan-y" bind:clientWidth={containerWidth}>
    <svg
      bind:this={svgEl}
      viewBox={`0 0 ${width} ${height}`}
      class="block w-full overflow-visible cursor-default"
      style={`height: ${height}px`}
      role="img"
      aria-label={flowKind === 'deposits' ? 'Monthly deposits bar chart' : 'Monthly dividends bar chart'}
      onpointermove={updateHoverFromPointer}
      onpointerdown={updateHoverFromPointer}
      onpointerleave={() => (hoverIdx = null)}
      onpointercancel={() => (hoverIdx = null)}
    >
      {#each layout.yTicks as tick}
        <line
          x1={padLeft}
          x2={padLeft + innerW}
          y1={tick.y}
          y2={tick.y}
          stroke="var(--border)"
          stroke-width="1"
          stroke-dasharray="2 4"
          vector-effect="non-scaling-stroke"
        />
        <text
          x={padLeft - 8}
          y={tick.y + 3.5}
          text-anchor="end"
          fill="var(--text-faint)"
          font-size="10.5"
          font-family="inherit"
          style="font-variant-numeric: tabular-nums"
        >
          {tick.label}
        </text>
      {/each}

      {#each layout.bars as b, i (b.month)}
        {#if hoverIdx === i}
          <rect
            x={b.slotX + 1}
            y={padTop}
            width={Math.max(4, b.slotW - 2)}
            height={innerH}
            rx="4"
            fill="var(--bg-subtle)"
            fill-opacity="0.7"
          />
        {/if}
      {/each}

      <line
        x1={padLeft}
        x2={padLeft + innerW}
        y1={layout.zeroY}
        y2={layout.zeroY}
        stroke="var(--border-strong)"
        stroke-width="1"
        vector-effect="non-scaling-stroke"
      />

      {#each layout.bars as b, i (b.month)}
        {#if b.h > 0}
          <rect
            x={b.x}
            y={b.y}
            width={b.w}
            height={b.h}
            rx="3.5"
            fill={b.value < 0 ? 'var(--danger)' : barColor}
            opacity={hoverIdx === null || hoverIdx === i ? 0.9 : 0.28}
            style="transition: opacity 120ms ease"
          />
        {/if}
      {/each}

      {#each layout.xTicks as tick}
        <text
          x={tick.x}
          y={height - 6}
          text-anchor={tick.x < padLeft + 24 ? 'start' : tick.x > padLeft + innerW - 24 ? 'end' : 'middle'}
          fill="var(--text-faint)"
          font-size="10.5"
          font-family="inherit"
          style="font-variant-numeric: tabular-nums"
        >
          {tick.label}
        </text>
      {/each}
    </svg>
  </div>
</div>
