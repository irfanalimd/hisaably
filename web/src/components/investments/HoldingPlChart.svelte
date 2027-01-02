<script lang="ts">
  import type { Currency } from '../../lib/types';
  import type { AnalyzedHolding } from '../../lib/vault/portfolioAnalytics';
  import { fmtCompactAxis, fmtSignedMoney } from './palette';

  let {
    holdings = [],
    currency = 'USD',
  }: {
    holdings: AnalyzedHolding[];
    currency: Currency;
  } = $props();

  let svgEl: SVGSVGElement | undefined = $state();
  let containerWidth = $state(0);
  let hoverIdx = $state<number | null>(null);

  const sorted = $derived([...holdings].sort((a, b) => b.totalPl - a.totalPl));
  const width = $derived(containerWidth > 0 ? containerWidth : 520);
  const rowH = 28;
  const padLeft = 58;
  const padRight = 72;
  const padTop = 8;
  const padBottom = 24;
  const height = $derived(Math.max(220, sorted.length * rowH + padTop + padBottom));
  const innerW = $derived(Math.max(80, width - padLeft - padRight));

  const layout = $derived.by(() => {
    if (sorted.length === 0) {
      return {
        zeroX: padLeft,
        ticks: [] as { x: number; label: string }[],
        bars: [] as {
          h: AnalyzedHolding;
          y: number;
          barX: number;
          barW: number;
          labelX: number;
          positive: boolean;
        }[],
      };
    }

    const minV = Math.min(0, ...sorted.map((h) => h.totalPl));
    const maxV = Math.max(0, ...sorted.map((h) => h.totalPl));
    const span = Math.max(maxV - minV, 1);
    const xOf = (v: number) => padLeft + ((v - minV) / span) * innerW;
    const zeroX = xOf(0);

    const ticks: { x: number; label: string }[] = [];
    for (let t = 0; t <= 3; t++) {
      const v = minV + (t / 3) * span;
      ticks.push({ x: xOf(v), label: fmtCompactAxis(v, currency) });
    }

    const bars = sorted.map((h, i) => {
      const y = padTop + i * rowH;
      const vx = xOf(h.totalPl);
      const positive = h.totalPl >= 0;
      const barX = positive ? zeroX : vx;
      const barW = Math.max(2, Math.abs(vx - zeroX));
      const labelX = positive ? barX + barW + 6 : zeroX + 6;
      return { h, y, barX, barW, labelX, positive };
    });

    return { zeroX, ticks, bars };
  });

  function updateHoverFromPointer(e: PointerEvent) {
    if (!svgEl || sorted.length === 0) return;
    let svgY: number;
    const ctm = svgEl.getScreenCTM();
    if (ctm) {
      const pt = svgEl.createSVGPoint();
      pt.x = e.clientX;
      pt.y = e.clientY;
      svgY = pt.matrixTransform(ctm.inverse()).y;
    } else {
      const rect = svgEl.getBoundingClientRect();
      if (rect.height <= 0) return;
      svgY = ((e.clientY - rect.top) / rect.height) * height;
    }
    const idx = Math.floor((svgY - padTop) / rowH);
    if (idx >= 0 && idx < sorted.length) {
      hoverIdx = idx;
    } else {
      hoverIdx = null;
    }
  }

  const hovered = $derived(hoverIdx !== null ? (sorted[hoverIdx] ?? null) : null);
</script>

<div class="space-y-2.5">
  <div class="min-h-[20px] flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] tabular">
    {#if hovered}
      <span class="font-semibold text-[var(--text)]">{hovered.ticker}</span>
      <span class="text-[var(--text-muted)] truncate max-w-[160px]">{hovered.name}</span>
      <span class="text-[var(--text-muted)]">
        Unreal <strong class="text-[var(--text)] privacy-val">{fmtSignedMoney(hovered.unrealized, currency)}</strong>
      </span>
      {#if Math.abs(hovered.realized) > 0.005}
        <span class="text-[var(--text-muted)]">
          Real <strong class="text-[var(--text)] privacy-val">{fmtSignedMoney(hovered.realized, currency)}</strong>
        </span>
      {/if}
      {#if Math.abs(hovered.dividends) > 0.005}
        <span class="text-[var(--text-muted)]">
          Div <strong class="text-[var(--text)] privacy-val">{fmtSignedMoney(hovered.dividends, currency)}</strong>
        </span>
      {/if}
      <span class={hovered.totalPl >= 0 ? 'font-semibold text-[var(--accent)]' : 'font-semibold text-[var(--danger)]'}>
        Total <span class="privacy-val">{fmtSignedMoney(hovered.totalPl, currency)}</span>
      </span>
    {:else}
      <span class="text-[var(--text-faint)]">Hover any bar to inspect unrealized, realized &amp; dividend P&amp;L</span>
    {/if}
  </div>

  <div class="relative w-full select-none touch-pan-y" bind:clientWidth={containerWidth}>
    <svg
      bind:this={svgEl}
      viewBox={`0 0 ${width} ${height}`}
      class="block w-full overflow-visible cursor-default"
      style={`height: ${height}px`}
      role="img"
      aria-label="Total gain or loss by holding"
      onpointermove={updateHoverFromPointer}
      onpointerdown={updateHoverFromPointer}
      onpointerleave={() => (hoverIdx = null)}
      onpointercancel={() => (hoverIdx = null)}
    >
      <!-- Vertical gridlines -->
      {#each layout.ticks as tick}
        <line
          x1={tick.x}
          x2={tick.x}
          y1={padTop}
          y2={height - padBottom}
          stroke="var(--border)"
          stroke-width="1"
          stroke-dasharray="2 4"
          vector-effect="non-scaling-stroke"
        />
        <text
          x={tick.x}
          y={height - 6}
          text-anchor="middle"
          fill="var(--text-faint)"
          font-size="10.5"
          font-family="inherit"
          class="tabular privacy-val"
          style="font-variant-numeric: tabular-nums"
        >
          {tick.label}
        </text>
      {/each}

      <!-- Zero axis -->
      <line
        x1={layout.zeroX}
        x2={layout.zeroX}
        y1={padTop}
        y2={height - padBottom}
        stroke="var(--border-strong)"
        stroke-width="1"
        vector-effect="non-scaling-stroke"
      />

      {#each layout.bars as b, i (b.h.ticker)}
        {#if hoverIdx === i}
          <rect
            x="0"
            y={b.y + 1}
            width={width}
            height={rowH - 2}
            rx="6"
            fill="var(--bg-subtle)"
            fill-opacity="0.8"
          />
        {/if}

        <text
          x={padLeft - 8}
          y={b.y + rowH / 2 + 4}
          text-anchor="end"
          fill={hoverIdx === i ? 'var(--text)' : 'var(--text-muted)'}
          font-size="11"
          font-weight={hoverIdx === i ? '600' : '500'}
          font-family="inherit"
          style="transition: opacity 120ms ease"
          opacity={hoverIdx === null || hoverIdx === i ? 1 : 0.45}
        >
          {b.h.ticker}
        </text>

        <rect
          x={b.barX}
          y={b.y + 7}
          width={b.barW}
          height={rowH - 14}
          rx="3.5"
          fill={b.positive ? 'var(--accent)' : 'var(--danger)'}
          opacity={hoverIdx === null || hoverIdx === i ? 0.9 : 0.28}
          style="transition: opacity 120ms ease"
        />

        <text
          x={Math.min(width - 4, b.labelX)}
          y={b.y + rowH / 2 + 4}
          text-anchor="start"
          fill={hoverIdx === i ? 'var(--text)' : 'var(--text-muted)'}
          font-size="10.5"
          font-weight={hoverIdx === i ? '600' : '400'}
          font-family="inherit"
          class="tabular privacy-val"
          style="font-variant-numeric: tabular-nums; transition: opacity 120ms ease"
          opacity={hoverIdx === null || hoverIdx === i ? 1 : 0.4}
        >
          {fmtSignedMoney(b.h.totalPl, currency, 0)}
        </text>
      {/each}
    </svg>
  </div>
</div>
