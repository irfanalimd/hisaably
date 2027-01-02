<script lang="ts">
  import type { Currency } from '../../lib/types';
  import { formatMoney } from '../../lib/vault/analytics';
  import { fmtPct } from './palette';

  export interface AllocationSlice {
    name: string;
    sub: string;
    value: number;
    color: string;
  }

  export interface AssetSplitPart {
    label: string;
    value: number;
    color: string;
  }

  let {
    items = [],
    total = 0,
    positionsCount = 0,
    currency = 'USD',
    assetSplit = [],
  }: {
    items: AllocationSlice[];
    total: number;
    positionsCount: number;
    currency: Currency;
    assetSplit: AssetSplitPart[];
  } = $props();

  let svgEl: SVGSVGElement | undefined = $state();
  let boxWidth = $state(0);
  let hoverIdx = $state<number | null>(null);

  const size = $derived(boxWidth > 0 ? Math.min(204, boxWidth) : 188);
  const cx = $derived(size / 2);
  const cy = $derived(size / 2);
  const outerR = $derived(size * 0.46);
  const innerR = $derived(size * 0.34);

  const maxItemValue = $derived(
    items.reduce((mx, it) => Math.max(mx, it.value), 0) || 1,
  );

  const arcs = $derived.by(() => {
    const sum = items.reduce((s, it) => s + Math.max(0, it.value), 0);
    if (sum <= 0) return [];
    let angle = -Math.PI / 2;
    const gap = items.length > 1 ? 0.022 : 0;

    return items.map((it, idx) => {
      const frac = Math.max(0, it.value) / sum;
      const sweep = Math.max(0.001, frac * Math.PI * 2 - gap);
      const startAngle = angle + gap / 2;
      const endAngle = startAngle + sweep;
      angle += frac * Math.PI * 2;

      const largeArc = sweep > Math.PI ? 1 : 0;
      const x1 = cx + outerR * Math.cos(startAngle);
      const y1 = cy + outerR * Math.sin(startAngle);
      const x2 = cx + outerR * Math.cos(endAngle);
      const y2 = cy + outerR * Math.sin(endAngle);
      const x3 = cx + innerR * Math.cos(endAngle);
      const y3 = cy + innerR * Math.sin(endAngle);
      const x4 = cx + innerR * Math.cos(startAngle);
      const y4 = cy + innerR * Math.sin(startAngle);

      const d =
        items.length === 1 && frac >= 0.999
          ? `M ${cx} ${cy - outerR} A ${outerR} ${outerR} 0 1 1 ${cx - 0.01} ${cy - outerR} Z M ${cx} ${cy - innerR} A ${innerR} ${innerR} 0 1 0 ${cx - 0.01} ${cy - innerR} Z`
          : `M ${x1.toFixed(2)} ${y1.toFixed(2)} A ${outerR.toFixed(2)} ${outerR.toFixed(2)} 0 ${largeArc} 1 ${x2.toFixed(2)} ${y2.toFixed(2)} L ${x3.toFixed(2)} ${y3.toFixed(2)} A ${innerR.toFixed(2)} ${innerR.toFixed(2)} 0 ${largeArc} 0 ${x4.toFixed(2)} ${y4.toFixed(2)} Z`;

      return { idx, it, d, frac, startAngle, endAngle };
    });
  });

  function updateHoverFromPointer(e: PointerEvent) {
    if (!svgEl || arcs.length === 0) return;
    const ctm = svgEl.getScreenCTM();
    let svgX: number;
    let svgY: number;
    if (ctm) {
      const pt = svgEl.createSVGPoint();
      pt.x = e.clientX;
      pt.y = e.clientY;
      const transformed = pt.matrixTransform(ctm.inverse());
      svgX = transformed.x;
      svgY = transformed.y;
    } else {
      const rect = svgEl.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      svgX = ((e.clientX - rect.left) / rect.width) * size;
      svgY = ((e.clientY - rect.top) / rect.height) * size;
    }

    const dx = svgX - cx;
    const dy = svgY - cy;
    const dist = Math.hypot(dx, dy);
    if (dist < innerR * 0.85 || dist > outerR * 1.08) {
      hoverIdx = null;
      return;
    }

    let theta = Math.atan2(dy, dx);
    if (theta < -Math.PI / 2) theta += Math.PI * 2;
    const hit = arcs.find((a) => theta >= a.startAngle - 0.02 && theta <= a.endAngle + 0.02);
    hoverIdx = hit ? hit.idx : null;
  }

  const hovered = $derived(hoverIdx !== null ? (items[hoverIdx] ?? null) : null);
</script>

<div class="space-y-4">
  <div class="flex flex-col gap-5 items-center">
    <div
      class="w-full max-w-[180px] mx-auto select-none touch-pan-y"
      bind:clientWidth={boxWidth}
    >
      <svg
        bind:this={svgEl}
        viewBox={`0 0 ${size} ${size}`}
        class="block w-full cursor-default"
        style={`height: ${size}px`}
        role="img"
        aria-label="Portfolio allocation donut chart"
        onpointermove={updateHoverFromPointer}
        onpointerdown={updateHoverFromPointer}
        onpointerleave={() => (hoverIdx = null)}
        onpointercancel={() => (hoverIdx = null)}
      >
        {#each arcs as a (a.it.name)}
          <path
            d={a.d}
            fill={a.it.color}
            fill-rule="evenodd"
            opacity={hoverIdx === null || hoverIdx === a.idx ? 1 : 0.35}
            style="transition: opacity 120ms ease"
          />
        {/each}

        {#if hovered}
          <text
            x={cx}
            y={cy - 10}
            text-anchor="middle"
            fill="var(--text-muted)"
            font-size="11"
            font-weight="600"
            font-family="inherit"
          >
            {hovered.name}
          </text>
          <text
            x={cx}
            y={cy + 9}
            text-anchor="middle"
            fill="var(--text)"
            font-size="17"
            font-weight="600"
            letter-spacing="-0.02em"
            font-family="inherit"
            style="font-variant-numeric: tabular-nums"
          >
            {total > 0 ? fmtPct(hovered.value / total) : '0%'}
          </text>
          <text
            x={cx}
            y={cy + 24}
            text-anchor="middle"
            fill="var(--text-faint)"
            font-size="10.5"
            font-family="inherit"
            class="tabular privacy-val"
            style="font-variant-numeric: tabular-nums"
          >
            {formatMoney(hovered.value, currency, { decimals: 0 })}
          </text>
        {:else}
          <text
            x={cx}
            y={cy - 1}
            text-anchor="middle"
            fill="var(--text)"
            font-size="22"
            font-weight="600"
            letter-spacing="-0.03em"
            font-family="inherit"
            style="font-variant-numeric: tabular-nums"
          >
            {positionsCount}
          </text>
          <text
            x={cx}
            y={cy + 16}
            text-anchor="middle"
            fill="var(--text-faint)"
            font-size="11"
            font-family="inherit"
          >
            {positionsCount === 1 ? 'position' : 'positions'}
          </text>
        {/if}
      </svg>
    </div>

        <div class="w-full space-y-2.5 text-xs min-w-0">
          {#each items as it, idx (it.name)}
            <div
              class="space-y-1 transition-opacity duration-120 cursor-default {hoverIdx !== null && hoverIdx !== idx
                ? 'opacity-40'
                : ''}"
              role="presentation"
              onmouseenter={() => (hoverIdx = idx)}
              onmouseleave={() => (hoverIdx = null)}
            >
              <div class="flex items-center gap-2">
                <span class="w-2 h-2 rounded-full shrink-0" style={`background:${it.color}`}></span>
                <span class="font-semibold text-[var(--text)] truncate flex-1 min-w-0" title={it.sub || it.name}>
                  {it.name}
                  {#if it.sub && it.sub !== it.name}
                    <span class="text-[var(--text-faint)] font-normal ml-1.5">{it.sub}</span>
                  {/if}
                </span>
                <span class="tabular text-[var(--text-muted)] shrink-0 privacy-val">
                  {formatMoney(it.value, currency, { decimals: 0 })}
                </span>
                <span class="tabular font-semibold text-[var(--text)] w-11 text-right shrink-0">
                  {total > 0 ? fmtPct(it.value / total) : '0%'}
                </span>
              </div>
              <div class="h-[3px] w-full rounded-full bg-[var(--bg-subtle)] overflow-hidden">
                <div
                  class="h-full rounded-full"
                  style={`width:${Math.max(2, (it.value / maxItemValue) * 100).toFixed(1)}%; background:${it.color}`}
                ></div>
          </div>
        </div>
      {/each}
    </div>
  </div>

  {#if assetSplit.length > 0 && total > 0}
    <div class="space-y-2.5 pt-3 border-t border-[var(--border)]">
      <div class="flex gap-0.5 h-1.5 w-full rounded-full overflow-hidden bg-[var(--bg-subtle)]">
        {#each assetSplit as part (part.label)}
          <div
            style={`flex:${part.value}; background:${part.color}`}
            title={`${part.label}: ${formatMoney(part.value, currency)}`}
          ></div>
        {/each}
      </div>
      <div class="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-[var(--text-muted)]">
        {#each assetSplit as part (part.label)}
          <span class="inline-flex items-center gap-1.5 tabular">
            <span class="w-2 h-2 rounded-full" style={`background:${part.color}`}></span>
            <span>{part.label}</span>
            <strong class="font-semibold text-[var(--text)]">{fmtPct(part.value / total)}</strong>
          </span>
        {/each}
      </div>
    </div>
  {/if}
</div>
