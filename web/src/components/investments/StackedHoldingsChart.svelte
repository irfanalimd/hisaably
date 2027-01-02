<script lang="ts">
  import type { Currency } from '../../lib/types';
  import { formatMoney } from '../../lib/vault/analytics';
  import { fmtAxisMonth, fmtCompactAxis, fmtShortDate } from './palette';

  export interface StackedSeriesLayer {
    name: string;
    color: string;
    values: number[];
  }

  let {
    dates = [],
    layers = [],
    currency = 'USD',
    height = 280,
  }: {
    dates: string[];
    layers: StackedSeriesLayer[];
    currency: Currency;
    height?: number;
  } = $props();

  let svgEl: SVGSVGElement | undefined = $state();
  let containerWidth = $state(0);
  let hoverIdx = $state<number | null>(null);
  let hoverLayer = $state<string | null>(null);

  const width = $derived(containerWidth > 0 ? containerWidth : 640);
  const padLeft = 52;
  const padRight = 12;
  const padTop = 14;
  const padBottom = 26;
  const innerW = $derived(Math.max(40, width - padLeft - padRight));
  const innerH = $derived(Math.max(40, height - padTop - padBottom));

  const geometry = $derived.by(() => {
    const n = dates.length;
    if (n === 0 || layers.length === 0) {
      return {
        yTicks: [] as { y: number; label: string }[],
        xTicks: [] as { x: number; label: string }[],
        areas: [] as { name: string; color: string; path: string }[],
        totals: [] as number[],
        yOf: null as ((v: number) => number) | null,
      };
    }

    const totals = new Array<number>(n).fill(0);
    const stackedTop: number[][] = [];
    const stackedBottom: number[][] = [];

    for (const layer of layers) {
      const bot = [...totals];
      const top = new Array<number>(n);
      for (let i = 0; i < n; i++) {
        const v = Math.max(0, layer.values[i] ?? 0);
        totals[i] += v;
        top[i] = totals[i];
      }
      stackedBottom.push(bot);
      stackedTop.push(top);
    }

    const maxY = Math.max(...totals, 1) * 1.06;
    const xOf = (i: number) =>
      n === 1 ? padLeft + innerW / 2 : padLeft + (i / (n - 1)) * innerW;
    const yOf = (v: number) => padTop + innerH - (v / maxY) * innerH;

    const yTicks: { y: number; label: string }[] = [];
    for (let t = 0; t <= 4; t++) {
      const val = (t / 4) * maxY;
      yTicks.push({ y: yOf(val), label: fmtCompactAxis(val, currency) });
    }

    const spanDays =
      n > 1
        ? (Date.parse(dates[n - 1] + 'T12:00:00Z') - Date.parse(dates[0] + 'T12:00:00Z')) /
          86_400_000
        : 0;
    const maxTicks = width < 440 ? 4 : 6;
    const xTicks: { x: number; label: string }[] = [];
    const seen = new Set<number>();
    const count = Math.min(n, maxTicks);
    for (let t = 0; t < count; t++) {
      const idx = count === 1 ? 0 : Math.round((t / (count - 1)) * (n - 1));
      if (!seen.has(idx)) {
        seen.add(idx);
        xTicks.push({ x: xOf(idx), label: fmtAxisMonth(dates[idx], spanDays) });
      }
    }

    const areas = layers.map((layer, li) => {
      const top = stackedTop[li];
      const bot = stackedBottom[li];
      let d = '';
      for (let i = 0; i < n; i++) {
        d += `${i === 0 ? 'M' : 'L'} ${xOf(i).toFixed(1)} ${yOf(top[i]).toFixed(1)} `;
      }
      for (let i = n - 1; i >= 0; i--) {
        d += `L ${xOf(i).toFixed(1)} ${yOf(bot[i]).toFixed(1)} `;
      }
      d += 'Z';
      return { name: layer.name, color: layer.color, path: d, top };
    });

    return { yTicks, xTicks, areas, totals, yOf };
  });

  function updateHoverFromPointer(e: PointerEvent) {
    if (!svgEl || dates.length === 0) return;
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
    if (svgX < padLeft - 8 || svgX > padLeft + innerW + 8) {
      hoverIdx = null;
      return;
    }
    const ratio = Math.max(0, Math.min(1, (svgX - padLeft) / innerW));
    hoverIdx = dates.length === 1 ? 0 : Math.round(ratio * (dates.length - 1));
  }

  const hoverX = $derived(
    hoverIdx !== null && dates.length > 0
      ? dates.length === 1
        ? padLeft + innerW / 2
        : padLeft + (hoverIdx / (dates.length - 1)) * innerW
      : null,
  );

  const hoverBreakdown = $derived.by(() => {
    if (hoverIdx === null) return null;
    const items = layers
      .map((l) => ({ name: l.name, color: l.color, value: l.values[hoverIdx!] ?? 0 }))
      .filter((x) => x.value > 0.5)
      .reverse();
    return {
      date: fmtShortDate(dates[hoverIdx]),
      total: geometry.totals[hoverIdx] ?? 0,
      items,
    };
  });
</script>

<div class="space-y-2.5">
  <!-- Interactive legend / hover readout strip -->
  <div class="min-h-[22px] flex flex-wrap items-center gap-x-3.5 gap-y-1 text-[11.5px]">
    {#if hoverBreakdown}
      <span class="font-semibold text-[var(--text)]">{hoverBreakdown.date}</span>
      <span class="tabular font-semibold text-[var(--text)] privacy-val">
        {formatMoney(hoverBreakdown.total, currency, { decimals: 0 })}
      </span>
      {#each hoverBreakdown.items as item (item.name)}
        <span class="inline-flex items-center gap-1 text-[var(--text-muted)] tabular">
          <span class="w-2 h-2 rounded-full" style={`background:${item.color}`}></span>
          <span>{item.name}</span>
          <span class="text-[var(--text)] font-medium privacy-val">{formatMoney(item.value, currency, { decimals: 0 })}</span>
        </span>
      {/each}
    {:else}
      {#each layers as layer (layer.name)}
        <span
          role="presentation"
          class="inline-flex items-center gap-1.5 text-[var(--text-muted)] cursor-default transition-opacity duration-120 {hoverLayer !== null && hoverLayer !== layer.name
            ? 'opacity-35'
            : ''}"
          onmouseenter={() => (hoverLayer = layer.name)}
          onmouseleave={() => (hoverLayer = null)}
        >
          <span class="w-2 h-2 rounded-full" style={`background:${layer.color}`}></span>
          <span>{layer.name}</span>
        </span>
      {/each}
    {/if}
  </div>

  <div class="relative w-full select-none touch-pan-y" bind:clientWidth={containerWidth}>
    <svg
      bind:this={svgEl}
      viewBox={`0 0 ${width} ${height}`}
      class="block w-full overflow-visible cursor-default"
      style={`height: ${height}px`}
      role="img"
      aria-label="Stacked market value by holding over time"
      onpointermove={updateHoverFromPointer}
      onpointerdown={updateHoverFromPointer}
      onpointerleave={() => (hoverIdx = null)}
      onpointercancel={() => (hoverIdx = null)}
    >
      {#each geometry.yTicks as tick}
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
          class="tabular privacy-val"
          style="font-variant-numeric: tabular-nums"
        >
          {tick.label}
        </text>
      {/each}

      {#each geometry.areas as area (area.name)}
        <path
          d={area.path}
          fill={area.color}
          fill-opacity={hoverLayer === null || hoverLayer === area.name ? 0.84 : 0.2}
          stroke="var(--bg-elevated)"
          stroke-width="1.2"
          vector-effect="non-scaling-stroke"
          style="transition: fill-opacity 120ms ease"
        />
      {/each}

      <!-- Zero baseline -->
      <line
        x1={padLeft}
        x2={padLeft + innerW}
        y1={padTop + innerH}
        y2={padTop + innerH}
        stroke="var(--border-strong)"
        stroke-width="1"
        vector-effect="non-scaling-stroke"
      />

      {#if hoverX !== null && hoverIdx !== null}
        <rect
          x={hoverX - 6}
          y={padTop}
          width="12"
          height={innerH}
          rx="3"
          fill="var(--text)"
          fill-opacity="0.045"
        />
        <line
          x1={hoverX}
          x2={hoverX}
          y1={padTop}
          y2={padTop + innerH}
          stroke="var(--text-faint)"
          stroke-opacity="0.6"
          stroke-width="1"
          stroke-dasharray="2 2"
          vector-effect="non-scaling-stroke"
        />
        {#if geometry.totals[hoverIdx] > 0.5 && geometry.yOf}
          <circle
            cx={hoverX}
            cy={geometry.yOf(geometry.totals[hoverIdx])}
            r="3.75"
            fill="var(--text)"
            stroke="var(--bg-elevated)"
            stroke-width="2"
          />
        {/if}
      {/if}

      {#each geometry.xTicks as tick}
        <text
          x={tick.x}
          y={height - 6}
          text-anchor={tick.x < padLeft + 26 ? 'start' : tick.x > padLeft + innerW - 26 ? 'end' : 'middle'}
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
