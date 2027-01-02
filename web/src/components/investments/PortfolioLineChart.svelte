<script lang="ts">
  import type { Currency } from '../../lib/types';
  import { formatMoney } from '../../lib/vault/analytics';
  import { fmtAxisMonth, fmtCompactAxis, fmtPct, fmtShortDate, fmtSignedPct } from './palette';

  export interface LineSeriesDef {
    id: string;
    label: string;
    values: (number | null)[];
    color: string;
    step?: boolean;
    area?: 'bottom' | 'top';
    strokeWidth?: number;
    dashed?: boolean;
  }

  let {
    dates = [],
    series = [],
    mode = 'currency',
    currency = 'USD',
    height = 260,
    yMaxOverride,
    showZeroLine = false,
    ariaLabel = 'Portfolio performance chart',
    onHoverIndex,
  }: {
    dates: string[];
    series: LineSeriesDef[];
    mode?: 'currency' | 'percent';
    currency?: Currency;
    height?: number;
    yMaxOverride?: number;
    showZeroLine?: boolean;
    ariaLabel?: string;
    onHoverIndex?: (index: number | null) => void;
  } = $props();

  let svgEl: SVGSVGElement | undefined = $state();
  let containerWidth = $state(0);
  let hoverIdx = $state<number | null>(null);

  const width = $derived(containerWidth > 0 ? containerWidth : 640);
  const padLeft = 52;
  const padRight = 12;
  const padTop = 14;
  const padBottom = 26;
  const innerW = $derived(Math.max(40, width - padLeft - padRight));
  const innerH = $derived(Math.max(40, height - padTop - padBottom));
  const gradUid = `pf-line-${Math.random().toString(36).slice(2, 8)}`;

  const geometry = $derived.by(() => {
    const n = dates.length;
    if (n === 0 || series.length === 0) {
      return {
        minY: 0,
        maxY: 1,
        yTicks: [] as { y: number; label: string }[],
        xTicks: [] as { x: number; label: string }[],
        zeroY: null as number | null,
        paths: [] as {
          def: LineSeriesDef;
          linePath: string;
          areaPath: string;
          points: ({ x: number; y: number; value: number } | null)[];
        }[],
      };
    }

    let rawMin = Infinity;
    let rawMax = -Infinity;
    for (const s of series) {
      for (const v of s.values) {
        if (v === null || !Number.isFinite(v)) continue;
        if (v < rawMin) rawMin = v;
        if (v > rawMax) rawMax = v;
      }
    }
    if (!Number.isFinite(rawMin) || !Number.isFinite(rawMax)) {
      rawMin = 0;
      rawMax = 1;
    }

    if (mode === 'currency') {
      rawMin = Math.min(rawMin, 0);
    }
    if (showZeroLine) {
      rawMin = Math.min(rawMin, 0);
      rawMax = Math.max(rawMax, 0);
    }
    if (yMaxOverride !== undefined) {
      rawMax = yMaxOverride;
    }
    if (Math.abs(rawMax - rawMin) < 1e-6) {
      rawMin -= 0.05;
      rawMax += 0.05;
    } else {
      const pad = (rawMax - rawMin) * 0.06;
      if (yMaxOverride === undefined) rawMax += pad;
      if (mode === 'percent' || rawMin < 0) rawMin -= pad;
    }

    const spanY = rawMax - rawMin || 1;
    const xOf = (i: number) =>
      n === 1 ? padLeft + innerW / 2 : padLeft + (i / (n - 1)) * innerW;
    const yOf = (v: number) => padTop + innerH - ((v - rawMin) / spanY) * innerH;

    // 4 evenly spaced Y ticks
    const yTicks: { y: number; label: string }[] = [];
    const tickCount = 4;
    for (let t = 0; t <= tickCount; t++) {
      const val = rawMin + (t / tickCount) * spanY;
      yTicks.push({
        y: yOf(val),
        label: mode === 'currency' ? fmtCompactAxis(val, currency) : fmtPct(val, 0),
      });
    }

    // X ticks without collisions
    const spanDays =
      n > 1
        ? (Date.parse(dates[n - 1] + 'T12:00:00Z') - Date.parse(dates[0] + 'T12:00:00Z')) /
          86_400_000
        : 0;
    const maxTicks = width < 440 ? 4 : 6;
    const xTicks: { x: number; label: string }[] = [];
    const seenIdx = new Set<number>();
    const count = Math.min(n, maxTicks);
    for (let t = 0; t < count; t++) {
      const idx = count === 1 ? 0 : Math.round((t / (count - 1)) * (n - 1));
      if (!seenIdx.has(idx)) {
        seenIdx.add(idx);
        xTicks.push({
          x: xOf(idx),
          label: fmtAxisMonth(dates[idx], spanDays),
        });
      }
    }

    const zeroY = rawMin <= 0 && rawMax >= 0 ? yOf(0) : null;

    const paths = series.map((def) => {
      const pts: ({ x: number; y: number; value: number } | null)[] = def.values.map((v, i) =>
        v !== null && Number.isFinite(v) ? { x: xOf(i), y: yOf(v), value: v } : null,
      );

      let linePath = '';
      let firstValid: { x: number; y: number } | null = null;
      let lastValid: { x: number; y: number } | null = null;
      let prevValid: { x: number; y: number } | null = null;

      for (let i = 0; i < pts.length; i++) {
        const p = pts[i];
        if (!p) continue;
        if (!firstValid) firstValid = p;
        if (!prevValid) {
          linePath += `M ${p.x.toFixed(1)} ${p.y.toFixed(1)}`;
        } else if (def.step) {
          linePath += ` L ${p.x.toFixed(1)} ${prevValid.y.toFixed(1)} L ${p.x.toFixed(1)} ${p.y.toFixed(1)}`;
        } else {
          linePath += ` L ${p.x.toFixed(1)} ${p.y.toFixed(1)}`;
        }
        prevValid = p;
        lastValid = p;
      }

      let areaPath = '';
      if (def.area && firstValid && lastValid && linePath) {
        const baseY = def.area === 'top' ? (zeroY ?? padTop) : padTop + innerH;
        areaPath = `${linePath} L ${lastValid.x.toFixed(1)} ${baseY.toFixed(1)} L ${firstValid.x.toFixed(1)} ${baseY.toFixed(1)} Z`;
      }

      return { def, linePath, areaPath, points: pts };
    });

    return { minY: rawMin, maxY: rawMax, yTicks, xTicks, zeroY, paths };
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
      clearHover();
      return;
    }
    const ratio = Math.max(0, Math.min(1, (svgX - padLeft) / innerW));
    const idx = dates.length === 1 ? 0 : Math.round(ratio * (dates.length - 1));
    if (hoverIdx !== idx) {
      hoverIdx = idx;
      onHoverIndex?.(idx);
    }
  }

  function clearHover() {
    if (hoverIdx !== null) {
      hoverIdx = null;
      onHoverIndex?.(null);
    }
  }

  const hoverX = $derived(
    hoverIdx !== null && dates.length > 0
      ? dates.length === 1
        ? padLeft + innerW / 2
        : padLeft + (hoverIdx / (dates.length - 1)) * innerW
      : null,
  );

  const hoverDots = $derived.by(() => {
    if (hoverIdx === null) return [];
    const out: { id: string; x: number; y: number; color: string }[] = [];
    for (const p of geometry.paths) {
      const pt = p.points[hoverIdx];
      if (pt) out.push({ id: p.def.id, x: pt.x, y: pt.y, color: p.def.color });
    }
    return out;
  });
  const hoverTooltip = $derived.by(() => {
    if (hoverIdx === null || !dates[hoverIdx] || hoverX === null) return null;
    const rows = series
      .map((s) => {
        const val = s.values[hoverIdx!];
        if (val === null || !Number.isFinite(val)) return null;
        return {
          id: s.id,
          label: s.label,
          color: s.color,
          formatted:
            mode === 'currency'
              ? formatMoney(val, currency, { decimals: 0 })
              : yMaxOverride === 0
                ? fmtPct(val, 1)
                : fmtSignedPct(val, 1),
        };
      })
      .filter((r): r is NonNullable<typeof r> => r !== null);
    if (rows.length === 0) return null;
    const alignRight = hoverX > width * 0.62;
    return {
      date: fmtShortDate(dates[hoverIdx]),
      rows,
      style: alignRight
        ? `right: ${Math.max(8, width - hoverX + 12).toFixed(1)}px; top: ${padTop + 4}px;`
        : `left: ${Math.max(padLeft + 4, hoverX + 12).toFixed(1)}px; top: ${padTop + 4}px;`,
    };
  });
</script>

<div class="relative w-full select-none touch-pan-y" bind:clientWidth={containerWidth}>
  <svg
    bind:this={svgEl}
    viewBox={`0 0 ${width} ${height}`}
    class="block w-full overflow-visible cursor-default"
    style={`height: ${height}px`}
    role="img"
    aria-label={ariaLabel}
    onpointermove={updateHoverFromPointer}
    onpointerdown={updateHoverFromPointer}
    onpointerleave={clearHover}
    onpointercancel={clearHover}
  >
    <defs>
      {#each geometry.paths as p (p.def.id)}
        {#if p.def.area}
          <linearGradient id={`${gradUid}-${p.def.id}`} x1="0" y1="0" x2="0" y2="1">
            {#if p.def.area === 'top'}
              <stop offset="0%" stop-color={p.def.color} stop-opacity="0.02" />
              <stop offset="100%" stop-color={p.def.color} stop-opacity="0.15" />
            {:else}
              <stop offset="0%" stop-color={p.def.color} stop-opacity="0.13" />
              <stop offset="100%" stop-color={p.def.color} stop-opacity="0" />
            {/if}
          </linearGradient>
        {/if}
      {/each}
    </defs>

    <!-- Horizontal gridlines & Y ticks -->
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
        class={mode === 'currency' ? 'tabular privacy-val' : 'tabular'}
        style="font-variant-numeric: tabular-nums"
      >
        {tick.label}
      </text>
    {/each}

    <!-- Zero reference line -->
    {#if showZeroLine && geometry.zeroY !== null}
      <line
        x1={padLeft}
        x2={padLeft + innerW}
        y1={geometry.zeroY}
        y2={geometry.zeroY}
        stroke="var(--border-strong)"
        stroke-width="1"
        vector-effect="non-scaling-stroke"
      />
    {/if}

    <!-- Areas first -->
    {#each geometry.paths as p (p.def.id)}
      {#if p.areaPath}
        <path d={p.areaPath} fill={`url(#${gradUid}-${p.def.id})`} />
      {/if}
    {/each}

    <!-- Lines -->
    {#each geometry.paths as p (p.def.id)}
      {#if p.linePath}
        <path
          d={p.linePath}
          fill="none"
          stroke={p.def.color}
          stroke-width={p.def.strokeWidth ?? 2}
          stroke-dasharray={p.def.dashed ? '4 4' : undefined}
          stroke-linecap="round"
          stroke-linejoin="round"
          vector-effect="non-scaling-stroke"
        />
      {/if}
    {/each}

    <!-- Hover hairline & ringed dots -->
    {#if hoverX !== null && hoverIdx !== null}
      <line
        x1={hoverX}
        x2={hoverX}
        y1={padTop}
        y2={padTop + innerH}
        stroke="var(--text-faint)"
        stroke-opacity="0.55"
        stroke-width="1"
        stroke-dasharray="2 2"
        vector-effect="non-scaling-stroke"
      />
      {#each hoverDots as dot (dot.id)}
        <circle cx={dot.x} cy={dot.y} r="7" fill={dot.color} fill-opacity="0.16" />
        <circle
          cx={dot.x}
          cy={dot.y}
          r="4"
          fill={dot.color}
          stroke="var(--bg-elevated)"
          stroke-width="2"
        />
      {/each}
    {/if}

    <!-- X-Axis labels -->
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

  {#if hoverTooltip}
    <div
      class="pointer-events-none absolute z-10 surface shadow-[var(--shadow-modal)] rounded-xl px-3 py-2 text-[11px] tabular min-w-[148px] space-y-1"
      style={hoverTooltip.style}
    >
      <div class="font-semibold text-[var(--text-muted)] text-[10.5px] pb-0.5">
        {hoverTooltip.date}
      </div>
      {#each hoverTooltip.rows as row (row.id)}
        <div class="flex items-center justify-between gap-4">
          <span class="inline-flex items-center gap-1.5 text-[var(--text-muted)] whitespace-nowrap">
            <span class="w-2 h-2 rounded-full shrink-0" style={`background:${row.color}`}></span>
            {row.label}
          </span>
          <span class="font-semibold text-[var(--text)] whitespace-nowrap {mode === 'currency' ? 'privacy-val' : ''}">{row.formatted}</span>
        </div>
      {/each}
    </div>
  {/if}
</div>
