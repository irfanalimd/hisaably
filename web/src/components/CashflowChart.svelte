<script lang="ts">
  import type { CashflowBucketPoint } from '../lib/vault/analytics';

  let {
    points = [],
    height = 196,
    onHover,
  }: {
    points: CashflowBucketPoint[];
    height?: number;
    onHover?: (point: CashflowBucketPoint | null) => void;
  } = $props();

  let svgEl: SVGSVGElement | undefined = $state();
  let containerWidth = $state(0);
  let hoverIdx = $state<number | null>(null);

  const width = $derived(containerWidth > 0 ? containerWidth : 640);
  const padTop = 14;
  const padBottom = 26; // space for crisp X-axis labels
  const innerH = $derived(height - padTop - padBottom);

  const hasEarnings = $derived(points.some((p) => p.earned > 0));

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
      };
    }

    const maxEarned = Math.max(...points.map((p) => p.earned), 0);
    const maxSpent = Math.max(...points.map((p) => p.spent), 0);
    const maxAbs = Math.max(maxEarned, maxSpent, 1);

    // Unified-axis diverging layout when earnings exist; clean upward Spend-only layout when earned === 0
    let zeroY: number;
    let scalePos: number;
    let scaleNeg: number;

    if (hasEarnings) {
      // Proportional split around zero with at least 26% breathing room on either side
      const earnedRatio = Math.max(0.28, Math.min(0.72, maxEarned / Math.max(maxEarned + maxSpent, 1)));
      zeroY = padTop + innerH * earnedRatio;
      const topRoom = zeroY - padTop;
      const botRoom = padTop + innerH - zeroY;
      // Use a single unified scale factor so Earned, Spent, and Net share exact visual magnitude!
      const unifiedScale = Math.min(
        maxEarned > 0 ? topRoom / maxEarned : Infinity,
        maxSpent > 0 ? botRoom / maxSpent : Infinity,
      );
      const safeScale = Number.isFinite(unifiedScale) ? unifiedScale : innerH / (2 * maxAbs);
      scalePos = safeScale;
      scaleNeg = safeScale;
    } else {
      zeroY = padTop + innerH;
      scalePos = innerH / maxAbs;
      scaleNeg = innerH / maxAbs;
    }

    const slotW = width / n;
    const barW = Math.max(4, Math.min(34, slotW * 0.56));

    const bars = points.map((p, i) => {
      const cx = i * slotW + slotW / 2;
      const x = cx - barW / 2;

      if (hasEarnings) {
        const earnedH = p.earned > 0 ? Math.max(2, p.earned * scalePos) : 0;
        const spentH = p.spent > 0 ? Math.max(2, p.spent * scaleNeg) : 0;
        const earnedY = zeroY - earnedH;
        const spentY = zeroY;
        const netY = zeroY - p.net * scalePos;
        return { x, w: barW, cx, earnedY, earnedH, spentY, spentH, netY, point: p };
      } else {
        // Spend-only mode: bars rise cleanly upward from baseline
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

    // 4-6 crisp X-axis ticks without collisions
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

    return { zeroY, bars, netPath, ticks };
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
    if (svgX < 0 || svgX > width) {
      clearHover();
      return;
    }
    const idx = Math.max(0, Math.min(points.length - 1, Math.floor((svgX / width) * points.length)));
    if (hoverIdx !== idx) {
      hoverIdx = idx;
      onHover?.(points[idx] ?? null);
    }
  }

  function clearHover() {
    hoverIdx = null;
    onHover?.(null);
  }

  const slotWidth = $derived(width / Math.max(1, points.length));

  function earnedBarOpacity(i: number): number {
    if (hoverIdx !== null && hoverIdx !== i) return 0.25;
    return hoverIdx === i ? 1 : 0.85;
  }

  function spentBarOpacity(i: number): number {
    if (hoverIdx !== null && hoverIdx !== i) return 0.22;
    if (hoverIdx === i) return 0.95;
    return hasEarnings ? 0.78 : 0.72;
  }
</script>

<div class="relative w-full select-none touch-none" bind:clientWidth={containerWidth}>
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
    <!-- Hover column highlight band -->
    {#if hoverIdx !== null && layout.bars[hoverIdx]}
      <rect
        x={hoverIdx * slotWidth}
        y={padTop - 4}
        width={slotWidth}
        height={innerH + 8}
        rx="6"
        fill="var(--bg-subtle)"
      />
    {/if}

    <!-- Subtle upper/lower reference hairlines -->
    <line
      x1="0"
      x2={width}
      y1={padTop}
      y2={padTop}
      stroke="var(--border)"
      stroke-width="1"
      stroke-dasharray="3 4"
      opacity="0.7"
      vector-effect="non-scaling-stroke"
    />
    {#if hasEarnings}
      <line
        x1="0"
        x2={width}
        y1={padTop + innerH}
        y2={padTop + innerH}
        stroke="var(--border)"
        stroke-width="1"
        stroke-dasharray="3 4"
        opacity="0.7"
        vector-effect="non-scaling-stroke"
      />
    {/if}

    <!-- Shared zero baseline -->
    <line
      x1="0"
      x2={width}
      y1={layout.zeroY}
      y2={layout.zeroY}
      stroke="var(--border-strong)"
      stroke-width="1"
      vector-effect="non-scaling-stroke"
    />

    <!-- Bars -->
    {#each layout.bars as b, i (b.point.key)}
      {#if b.earnedH > 0}
        <rect
          x={b.x}
          y={b.earnedY}
          width={b.w}
          height={b.earnedH}
          rx="3"
          fill="var(--accent)"
          opacity={earnedBarOpacity(i)}
        />
      {/if}
      {#if b.spentH > 0}
        <rect
          x={b.x}
          y={b.spentY}
          width={b.w}
          height={b.spentH}
          rx="3"
          fill={hasEarnings ? 'var(--danger)' : 'var(--text)'}
          opacity={spentBarOpacity(i)}
        />
      {/if}
    {/each}

    <!-- Unified-axis Net Cashflow line (Earned - Spent) -->
    {#if layout.netPath}
      <path
        d={layout.netPath}
        fill="none"
        stroke="var(--text)"
        stroke-width="2"
        stroke-linecap="round"
        stroke-linejoin="round"
        opacity="0.88"
        vector-effect="non-scaling-stroke"
      />
      {#each layout.bars as b, i (b.point.key)}
        {#if hoverIdx === i}
          <circle
            cx={b.cx}
            cy={b.netY}
            r="4.5"
            fill="var(--text)"
            stroke="var(--bg)"
            stroke-width="2.2"
          />
        {:else if points.length <= 14}
          <circle cx={b.cx} cy={b.netY} r="2.2" fill="var(--text)" opacity="0.7" />
        {/if}
      {/each}
    {/if}

    <!-- Crisp X-Axis labels -->
    {#each layout.ticks as tick}
      <text
        x={tick.x}
        y={height - 6}
        text-anchor={tick.x < 30 ? 'start' : tick.x > width - 30 ? 'end' : 'middle'}
        fill="var(--text-faint)"
        font-size="10.5"
        font-family="inherit"
      >
        {tick.label}
      </text>
    {/each}
  </svg>
</div>
