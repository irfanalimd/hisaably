<script lang="ts">
  import type { Currency } from '../lib/types';
  import { formatMoney, type CashflowBucketPoint } from '../lib/vault/analytics';

  let {
    points = [],
    height = 212,
    currency = 'USD',
    onHover,
  }: {
    points: CashflowBucketPoint[];
    height?: number;
    currency?: Currency;
    onHover?: (point: CashflowBucketPoint | null) => void;
  } = $props();

  let svgEl: SVGSVGElement | undefined = $state();
  let containerWidth = $state(0);
  let hoverIdx = $state<number | null>(null);

  const width = $derived(containerWidth > 0 ? containerWidth : 640);
  const padLeft = 48;
  const padRight = 8;
  const padTop = 14;
  const padBottom = 26; // space for crisp X-axis labels
  const plotW = $derived(Math.max(40, width - padLeft - padRight));
  const innerH = $derived(Math.max(40, height - padTop - padBottom));

  const hasEarnings = $derived(points.some((p) => p.earned > 0));

  function formatAxisTick(value: number): string {
    const clean = Math.abs(value) < 0.5 ? 0 : value;
    return formatMoney(clean, currency, { compact: true });
  }

  const layout = $derived.by(() => {
    const n = points.length;
    if (n === 0) {
      return {
        zeroY: padTop + innerH,
        bars: [] as {
          x: number;
          w: number;
          cx: number;
          earnedY: number;
          earnedH: number;
          spentY: number;
          spentH: number;
          netY: number;
          point: CashflowBucketPoint;
        }[],
        netPath: '',
        ticks: [] as { x: number; label: string }[],
        yTicks: [] as { y: number; label: string; isZero: boolean }[],
      };
    }

    const maxEarned = Math.max(...points.map((p) => p.earned), 0);
    const maxSpent = Math.max(...points.map((p) => p.spent), 0);
    const isEmptySeries = maxEarned === 0 && maxSpent === 0;
    const maxAbs = Math.max(maxEarned, maxSpent, 1);

    const gap = hasEarnings ? 2 : 0;
    let zeroY: number;
    let scalePos: number;
    let scaleNeg: number;
    let yTicks: { y: number; label: string; isZero: boolean }[] = [];

    if (isEmptySeries) {
      zeroY = padTop + innerH;
      scalePos = 0;
      scaleNeg = 0;
      yTicks = [
        { y: padTop, label: '', isZero: false },
        { y: padTop + innerH / 2, label: '', isZero: false },
        { y: zeroY, label: formatAxisTick(0), isZero: true },
      ];
    } else if (hasEarnings) {
      // Proportional split around zero with at least 28% breathing room on either side
      const earnedRatio = Math.max(
        0.28,
        Math.min(0.72, maxEarned / Math.max(maxEarned + maxSpent, 1)),
      );
      zeroY = padTop + innerH * earnedRatio;
      const topRoom = Math.max(10, zeroY - padTop - gap);
      const botRoom = Math.max(10, padTop + innerH - zeroY - gap);
      // Single unified scale factor so Earned, Spent, and Net share exact visual magnitude
      const unifiedScale = Math.min(
        maxEarned > 0 ? topRoom / maxEarned : Infinity,
        maxSpent > 0 ? botRoom / maxSpent : Infinity,
      );
      const safeScale = Number.isFinite(unifiedScale) ? unifiedScale : innerH / (2 * maxAbs);
      scalePos = safeScale;
      scaleNeg = safeScale;

      const topVal = topRoom / safeScale;
      const botVal = botRoom / safeScale;
      if (zeroY - padTop >= 20) {
        yTicks.push({ y: padTop, label: formatAxisTick(topVal), isZero: false });
      }
      yTicks.push({ y: zeroY, label: formatAxisTick(0), isZero: true });
      if (padTop + innerH - zeroY >= 20) {
        yTicks.push({ y: padTop + innerH, label: formatAxisTick(-botVal), isZero: false });
      }
    } else {
      zeroY = padTop + innerH;
      scalePos = innerH / maxAbs;
      scaleNeg = innerH / maxAbs;
      yTicks = [
        { y: padTop, label: formatAxisTick(maxAbs), isZero: false },
        { y: padTop + innerH / 2, label: formatAxisTick(maxAbs / 2), isZero: false },
        { y: zeroY, label: formatAxisTick(0), isZero: true },
      ];
    }

    const slotW = plotW / n;
    const barW = Math.max(4, Math.min(22, slotW * 0.44));

    const bars = points.map((p, i) => {
      const cx = padLeft + i * slotW + slotW / 2;
      const x = cx - barW / 2;

      if (hasEarnings) {
        const earnedH = p.earned > 0 ? Math.max(2, p.earned * scalePos) : 0;
        const spentH = p.spent > 0 ? Math.max(2, p.spent * scaleNeg) : 0;
        const earnedY = zeroY - gap - earnedH;
        const spentY = zeroY + gap;
        const netY = zeroY - p.net * scalePos;
        return { x, w: barW, cx, earnedY, earnedH, spentY, spentH, netY, point: p };
      } else {
        const spentH = p.spent > 0 ? Math.max(2, p.spent * scalePos) : 0;
        const spentY = zeroY - spentH;
        return {
          x,
          w: barW,
          cx,
          earnedY: zeroY,
          earnedH: 0,
          spentY,
          spentH,
          netY: spentY,
          point: p,
        };
      }
    });

    const netPath =
      hasEarnings && bars.length > 1
        ? bars
            .map((b, i) => `${i === 0 ? 'M' : 'L'} ${b.cx.toFixed(1)} ${b.netY.toFixed(1)}`)
            .join(' ')
        : '';

    const targetTicks = Math.min(n, n <= 7 ? n : 5);
    const ticks: { x: number; label: string }[] = [];
    if (targetTicks === 1) {
      ticks.push({ x: bars[0].cx, label: bars[0].point.label });
    } else {
      const seen = new Set<number>();
      for (let t = 0; t < targetTicks; t++) {
        const idx = Math.round((t / (targetTicks - 1)) * (n - 1));
        if (!seen.has(idx)) {
          seen.add(idx);
          ticks.push({ x: bars[idx].cx, label: bars[idx].point.label });
        }
      }
    }

    return { zeroY, bars, netPath, ticks, yTicks };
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
    if (svgX < padLeft || svgX > padLeft + plotW) {
      clearHover();
      return;
    }
    const idx = Math.max(
      0,
      Math.min(points.length - 1, Math.floor(((svgX - padLeft) / plotW) * points.length)),
    );
    if (hoverIdx !== idx) {
      hoverIdx = idx;
      onHover?.(points[idx] ?? null);
    }
  }

  function clearHover() {
    hoverIdx = null;
    onHover?.(null);
  }

  const slotWidth = $derived(plotW / Math.max(1, points.length));

  function earnedBarOpacity(i: number): number {
    if (hoverIdx !== null && hoverIdx !== i) return 0.24;
    return hoverIdx === i ? 1 : 0.88;
  }

  function spentBarOpacity(i: number): number {
    if (hoverIdx !== null && hoverIdx !== i) return 0.22;
    if (hoverIdx === i) return 0.96;
    return hasEarnings ? 0.82 : 0.76;
  }
</script>

<div class="relative w-full select-none touch-pan-y" bind:clientWidth={containerWidth}>
  <svg
    bind:this={svgEl}
    viewBox={`0 0 ${width} ${height}`}
    class="block w-full overflow-visible cursor-default"
    style={`height: ${height}px`}
    role="img"
    aria-label="Cashflow chart comparing earnings and spending over time"
    onpointermove={updateHoverFromPointer}
    onpointerdown={updateHoverFromPointer}
    onpointerleave={clearHover}
    onpointercancel={clearHover}
  >
    <!-- Subtle horizontal dashed gridlines & quiet left Y-axis labels -->
    {#each layout.yTicks as yt}
      {#if !yt.isZero}
        <line
          x1={padLeft}
          x2={width - padRight}
          y1={yt.y}
          y2={yt.y}
          stroke="var(--border)"
          stroke-width="1"
          stroke-dasharray="2 4"
          vector-effect="non-scaling-stroke"
        />
      {/if}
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

    <!-- Hover column highlight band -->
    {#if hoverIdx !== null && layout.bars[hoverIdx]}
      <rect
        x={padLeft + hoverIdx * slotWidth}
        y={padTop - 4}
        width={slotWidth}
        height={innerH + 8}
        rx="6"
        fill="var(--bg-subtle)"
      />
    {/if}

    <!-- Shared zero baseline -->
    <line
      x1={padLeft}
      x2={width - padRight}
      y1={layout.zeroY}
      y2={layout.zeroY}
      stroke="var(--border-strong)"
      stroke-width="1"
      vector-effect="non-scaling-stroke"
    />

    <!-- Bars with crisp 2px breathing gap off zero hairline -->
    {#each layout.bars as b, i (b.point.key)}
      {#if b.earnedH > 0}
        <rect
          x={b.x}
          y={b.earnedY}
          width={b.w}
          height={b.earnedH}
          rx="3.5"
          fill="var(--accent)"
          opacity={earnedBarOpacity(i)}
          style="transition: opacity 120ms ease"
        />
      {/if}
      {#if b.spentH > 0}
        <rect
          x={b.x}
          y={b.spentY}
          width={b.w}
          height={b.spentH}
          rx="3.5"
          fill={hasEarnings ? 'var(--danger)' : 'var(--text)'}
          opacity={spentBarOpacity(i)}
          style="transition: opacity 120ms ease"
        />
      {/if}
    {/each}

    <!-- Unified-axis Net Cashflow line (Earned - Spent) -->
    {#if layout.netPath}
      <path
        d={layout.netPath}
        fill="none"
        stroke="var(--text)"
        stroke-width="1.85"
        stroke-linecap="round"
        stroke-linejoin="round"
        opacity="0.9"
        vector-effect="non-scaling-stroke"
      />
      {#each layout.bars as b, i (b.point.key)}
        {#if hoverIdx === i}
          <circle
            cx={b.cx}
            cy={b.netY}
            r="4"
            fill="var(--bg-elevated)"
            stroke="var(--text)"
            stroke-width="2"
          />
        {:else if points.length <= 14}
          <circle cx={b.cx} cy={b.netY} r="2" fill="var(--text)" opacity="0.65" />
        {/if}
      {/each}
    {/if}

    <!-- Crisp X-Axis labels -->
    {#each layout.ticks as tick}
      <text
        x={tick.x}
        y={height - 6}
        text-anchor={tick.x < padLeft + 24 ? 'start' : tick.x > width - padRight - 24 ? 'end' : 'middle'}
        fill="var(--text-faint)"
        font-size="10.5"
        font-family="inherit"
      >
        {tick.label}
      </text>
    {/each}
  </svg>
</div>
