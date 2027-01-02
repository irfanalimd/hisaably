<script lang="ts">
  import type { Currency } from '../lib/types';
  import { formatMoney } from '../lib/vault/analytics';

  export interface ChartPoint {
    label: string;
    value: number;
    sublabel?: string;
  }

  let {
    points = [],
    color = 'var(--accent)',
    height = 176,
    currency = 'USD',
    onHover,
  }: {
    points: ChartPoint[];
    color?: string;
    height?: number;
    currency?: Currency;
    onHover?: (point: ChartPoint | null, index: number | null) => void;
  } = $props();

  let svgEl: SVGSVGElement | undefined = $state();
  let containerWidth = $state(0);
  let hoverIdx = $state<number | null>(null);

  const width = $derived(containerWidth > 0 ? containerWidth : 640);
  const padLeft = 48;
  const padRight = 8;
  const padTop = 14;
  const padBottom = 14;
  const plotW = $derived(Math.max(40, width - padLeft - padRight));
  const innerH = $derived(Math.max(40, height - padTop - padBottom));

  function formatAxisTick(value: number): string {
    const clean = Math.abs(value) < 0.5 ? 0 : value;
    return formatMoney(clean, currency, { compact: true });
  }

  const geometry = $derived.by(() => {
    if (points.length === 0) {
      return {
        linePath: '',
        areaPath: '',
        coords: [] as { x: number; y: number }[],
        yTicks: [] as { y: number; label: string; isBase: boolean }[],
      };
    }
    const vals = points.map((p) => p.value);
    const isAllZero = vals.every((v) => Math.abs(v) < 1e-9);
    const min = Math.min(...vals, 0);
    const max = Math.max(...vals, min === 0 ? 1 : 0);
    const span = max - min || 1;
    const mid = min + span / 2;

    const coords = points.map((p, i) => {
      const x =
        points.length === 1 ? padLeft + plotW / 2 : padLeft + (i / (points.length - 1)) * plotW;
      const y = isAllZero ? padTop + innerH : padTop + innerH - ((p.value - min) / span) * innerH;
      return { x, y };
    });

    const linePath = coords
      .map((c, i) => `${i === 0 ? 'M' : 'L'} ${c.x.toFixed(2)} ${c.y.toFixed(2)}`)
      .join(' ');
    const areaPath =
      coords.length > 1
        ? `${linePath} L ${coords[coords.length - 1].x.toFixed(2)} ${padTop + innerH} L ${coords[0].x.toFixed(2)} ${padTop + innerH} Z`
        : '';

    const yTicks = isAllZero
      ? [
          { y: padTop, label: '', isBase: false },
          { y: padTop + innerH / 2, label: '', isBase: false },
          { y: padTop + innerH, label: formatAxisTick(0), isBase: true },
        ]
      : [
          { y: padTop, label: formatAxisTick(max), isBase: false },
          { y: padTop + innerH / 2, label: formatAxisTick(mid), isBase: false },
          { y: padTop + innerH, label: formatAxisTick(min), isBase: true },
        ];

    return { linePath, areaPath, coords, yTicks };
  });

  function updateHoverFromPointer(e: PointerEvent) {
    if (!svgEl || points.length === 0) return;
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
    if (svgX < padLeft - 6 || svgX > padLeft + plotW + 6) {
      clearHover();
      return;
    }
    const ratio = Math.max(0, Math.min(1, (svgX - padLeft) / plotW));
    const idx = points.length === 1 ? 0 : Math.round(ratio * (points.length - 1));
    if (hoverIdx !== idx) {
      hoverIdx = idx;
      onHover?.(points[idx] ?? null, idx);
    }
  }

  function clearHover() {
    hoverIdx = null;
    onHover?.(null, null);
  }

  const gradId = `hisaably-grad-${Math.random().toString(36).slice(2, 8)}`;
  const hoveredPoint = $derived(
    hoverIdx !== null ? (geometry.coords[hoverIdx] ?? null) : null,
  );
</script>

<div class="relative w-full select-none touch-pan-y" bind:clientWidth={containerWidth}>
  <svg
    bind:this={svgEl}
    viewBox={`0 0 ${width} ${height}`}
    class="block w-full overflow-visible cursor-default"
    style={`height: ${height}px`}
    role="img"
    aria-label="Interactive financial curve"
    onpointermove={updateHoverFromPointer}
    onpointerdown={updateHoverFromPointer}
    onpointerleave={clearHover}
    onpointercancel={clearHover}
  >
    <defs>
      <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color={color} stop-opacity="0.14" />
        <stop offset="100%" stop-color={color} stop-opacity="0" />
      </linearGradient>
    </defs>

    <!-- Subtle horizontal reference hairlines & quiet left Y-axis ticks -->
    {#each geometry.yTicks as yt}
      <line
        x1={padLeft}
        x2={width - padRight}
        y1={yt.y}
        y2={yt.y}
        stroke={yt.isBase ? 'var(--border-strong)' : 'var(--border)'}
        stroke-dasharray={yt.isBase ? undefined : '2 4'}
        stroke-width="1"
        vector-effect="non-scaling-stroke"
      />
      {#if yt.label}
        <text
          x={padLeft - 8}
          y={yt.y}
          text-anchor="end"
          dominant-baseline="middle"
          fill="var(--text-faint)"
          font-size="10"
          font-family="inherit"
          class="tabular privacy-val"
        >
          {yt.label}
        </text>
      {/if}
    {/each}

    {#if geometry.areaPath}
      <path d={geometry.areaPath} fill={`url(#${gradId})`} />
    {/if}

    {#if geometry.linePath}
      <path
        d={geometry.linePath}
        fill="none"
        stroke={color}
        stroke-width="2"
        stroke-linecap="round"
        stroke-linejoin="round"
        vector-effect="non-scaling-stroke"
      />
    {/if}

    {#if hoveredPoint}
      <line
        x1={hoveredPoint.x}
        x2={hoveredPoint.x}
        y1={padTop - 4}
        y2={padTop + innerH}
        stroke="var(--border-strong)"
        stroke-dasharray="2 3"
        stroke-width="1"
        vector-effect="non-scaling-stroke"
      />
      <circle
        cx={hoveredPoint.x}
        cy={hoveredPoint.y}
        r="4.5"
        fill="var(--bg-elevated)"
        stroke={color}
        stroke-width="2.2"
        vector-effect="non-scaling-stroke"
      />
    {/if}
  </svg>
</div>
