<script lang="ts">
  export interface ChartPoint {
    label: string;
    value: number;
    sublabel?: string;
  }

  let {
    points = [],
    color = 'var(--accent)',
    height = 176,
    onHover,
  }: {
    points: ChartPoint[];
    color?: string;
    height?: number;
    onHover?: (point: ChartPoint | null, index: number | null) => void;
  } = $props();

  let svgEl: SVGSVGElement | undefined = $state();
  let containerWidth = $state(0);
  let hoverIdx = $state<number | null>(null);

  const width = $derived(containerWidth > 0 ? containerWidth : 640);
  const padTop = 12;
  const padBottom = 10;

  const geometry = $derived.by(() => {
    if (points.length === 0) {
      return { linePath: '', areaPath: '', coords: [] as { x: number; y: number }[] };
    }
    const vals = points.map((p) => p.value);
    const min = Math.min(...vals, 0);
    const max = Math.max(...vals, 1);
    const span = max - min || 1;
    const innerH = height - padTop - padBottom;

    const coords = points.map((p, i) => {
      const x = points.length === 1 ? width / 2 : (i / (points.length - 1)) * width;
      const y = padTop + innerH - ((p.value - min) / span) * innerH;
      return { x, y };
    });

    const linePath = coords
      .map((c, i) => `${i === 0 ? 'M' : 'L'} ${c.x.toFixed(2)} ${c.y.toFixed(2)}`)
      .join(' ');
    const areaPath =
      coords.length > 1
        ? `${linePath} L ${coords[coords.length - 1].x.toFixed(2)} ${height} L ${coords[0].x.toFixed(2)} ${height} Z`
        : '';

    return { linePath, areaPath, coords };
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
    const ratio = Math.max(0, Math.min(1, svgX / width));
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

<div class="relative w-full select-none touch-none" bind:clientWidth={containerWidth}>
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
        <stop offset="0%" stop-color={color} stop-opacity="0.18" />
        <stop offset="100%" stop-color={color} stop-opacity="0" />
      </linearGradient>
    </defs>

    <!-- Baseline subtle dotted reference -->
    <line
      x1="0"
      x2={width}
      y1={height - padBottom}
      y2={height - padBottom}
      stroke="var(--border)"
      stroke-dasharray="3 4"
      stroke-width="1"
      vector-effect="non-scaling-stroke"
    />

    {#if geometry.areaPath}
      <path d={geometry.areaPath} fill={`url(#${gradId})`} />
    {/if}

    {#if geometry.linePath}
      <path
        d={geometry.linePath}
        fill="none"
        stroke={color}
        stroke-width="2.25"
        stroke-linecap="round"
        stroke-linejoin="round"
        vector-effect="non-scaling-stroke"
      />
    {/if}

    {#if hoveredPoint}
      <line
        x1={hoveredPoint.x}
        x2={hoveredPoint.x}
        y1="0"
        y2={height}
        stroke="var(--border-strong)"
        stroke-width="1"
        vector-effect="non-scaling-stroke"
      />
      <circle
        cx={hoveredPoint.x}
        cy={hoveredPoint.y}
        r="5"
        fill={color}
        stroke="var(--bg)"
        stroke-width="2.5"
        vector-effect="non-scaling-stroke"
      />
    {/if}
  </svg>
</div>
