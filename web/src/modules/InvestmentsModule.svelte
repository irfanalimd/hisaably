<script lang="ts">
  import {
    ArrowUpRight,
    FileUp,
    Plus,
    RefreshCw,
    Search,
    ShieldCheck,
    Trash2,
    X,
  } from 'lucide-svelte';
  import AllocationDonut from '../components/investments/AllocationDonut.svelte';
  import HoldingPlChart from '../components/investments/HoldingPlChart.svelte';
  import HoldingsTable from '../components/investments/HoldingsTable.svelte';
  import MonthlyFlowsChart from '../components/investments/MonthlyFlowsChart.svelte';
  import MonthlyReturnsHeatmap from '../components/investments/MonthlyReturnsHeatmap.svelte';
  import PortfolioLineChart, {
    type LineSeriesDef,
  } from '../components/investments/PortfolioLineChart.svelte';
  import StackedHoldingsChart, {
    type StackedSeriesLayer,
  } from '../components/investments/StackedHoldingsChart.svelte';
  import {
    buildHoldingColorMap,
    CASH_COLOR,
    fmtPct,
    fmtShortDate,
    fmtSignedMoney,
    fmtSignedPct,
    OTHER_COLOR,
    SERIES_PALETTE,
  } from '../components/investments/palette';
  import type { AssetClass, Currency } from '../lib/types';
  import {
    convertCurrency,
    formatMoney,
    isInvestmentBucket,
    resolveDateRange,
    summarizePortfolio,
  } from '../lib/vault/analytics';
  import {
    analyzePortfolio,
    getRangeStartIndex,
    type PortfolioRangeKey,
  } from '../lib/vault/portfolioAnalytics';
  import { vaultStore } from '../lib/vault/store.svelte';

  const prefs = $derived(vaultStore.vault.preferences);
  const currency = $derived(prefs.displayCurrency);
  const bucketMap = $derived(new Map(vaultStore.vault.buckets.map((b) => [b.id, b])));
  const ytdRange = $derived(resolveDateRange('ytd', prefs));

  const activities = $derived(vaultStore.vault.investmentActivities);
  const hasActivities = $derived(activities.length > 0);

  // Distinct brokers present in imported activity logs
  const activityBrokers = $derived(
    Array.from(new Set(activities.map((a) => a.broker || 'Robinhood'))).sort(),
  );
  let brokerFilter = $state<string>('all');
  let activeTab = $state<'dashboard' | 'activity'>('dashboard');
  let range = $state<PortfolioRangeKey>('ALL');

  const RANGES: PortfolioRangeKey[] = ['1M', '3M', '6M', 'YTD', '1Y', 'ALL'];

  // Full client-side portfolio analytics from brokerage activity CSVs + live public market series
  const analysis = $derived(
    hasActivities
      ? analyzePortfolio(activities, {
          displayCurrency: currency,
          usdToInrRate: prefs.usdToInrRate,
          existingHoldings: vaultStore.vault.holdings,
          brokerFilter,
          marketPrices: vaultStore.marketPrices,
        })
      : null,
  );

  const hasMarketPositions = $derived(
    hasActivities || vaultStore.vault.holdings.some((h) => h.quantity > 1e-9 && h.assetClass !== 'cash'),
  );
  const marketRefreshing = $derived(vaultStore.marketRefreshState === 'loading');
  let nowTick = $state(Date.now());

  $effect(() => {
    const id = setInterval(() => {
      nowTick = Date.now();
    }, 60_000);
    return () => clearInterval(id);
  });

  const marketUpdatedLabel = $derived.by(() => {
    if (!vaultStore.lastMarketRefreshAt) return '';
    const ts = Date.parse(vaultStore.lastMarketRefreshAt);
    if (!Number.isFinite(ts)) return '';
    const diffSec = Math.max(0, Math.floor((nowTick - ts) / 1000));
    if (diffSec < 60) return 'just now';
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return `${diffMin}m ago`;
    const diffHr = Math.floor(diffMin / 60);
    if (diffHr < 24) return `${diffHr}h ago`;
    return fmtShortDate(vaultStore.lastMarketRefreshAt.slice(0, 10));
  });

  function refreshPricesNow() {
    void vaultStore.refreshLiveMarketPrices({ force: true });
  }

  // Holdings from brokers NOT managed by CSV activities (e.g. Zerodha / CAMS PDFs / Manual)
  const activityBrokerLower = $derived(new Set(activityBrokers.map((b) => b.toLowerCase())));
  const standaloneHoldings = $derived(
    vaultStore.vault.holdings.filter((h) => !activityBrokerLower.has(h.broker.toLowerCase())),
  );
  const standaloneHoldingRows = $derived(
    standaloneHoldings.map((h) => {
      const pnl = h.marketValue - h.costBasis;
      const pnlPct = h.costBasis > 0 ? (pnl / h.costBasis) * 100 : 0;
      return { h, pnl, pnlPct };
    }),
  );
  const standaloneSummary = $derived(summarizePortfolio(standaloneHoldings, prefs));
  const allHoldingsSummary = $derived(summarizePortfolio(vaultStore.vault.holdings, prefs));

  // Auto-surfaced NET brokerage contributions detected from bank statements (deposits minus withdrawals)
  const brokerageContributions = $derived.by(() => {
    const txs = vaultStore.vault.transactions.filter(
      (t) =>
        t.date >= ytdRange.start &&
        t.date <= ytdRange.end &&
        isInvestmentBucket(t.bucketId, bucketMap),
    );
    const total = Math.max(
      0,
      txs.reduce((sum, t) => {
        const val = convertCurrency(t.amount, t.currency, currency, prefs.usdToInrRate);
        return sum + (t.direction === 'debit' ? val : -val);
      }, 0),
    );
    return { txs: txs.slice(0, 6), count: txs.length, total };
  });

  // Stable holding colors ranked by open market value
  const colorMap = $derived(
    analysis ? buildHoldingColorMap(analysis.holdings) : new Map<string, string>(),
  );

  // Range-sliced series for Performance & Stacked charts
  const rangeSlice = $derived.by(() => {
    if (!analysis) return null;
    const S = analysis.series;
    const k = getRangeStartIndex(S.dates, analysis.asOf, range);
    const dates = S.dates.slice(k);
    const value = S.value.slice(k);
    const invested = S.invested.slice(k);
    const benchValue = S.benchValue.slice(k);

    const rebase = (arr: number[]) => {
      const base = 1 + (arr[k] ?? 0);
      return arr.slice(k).map((x) => (base > 1e-9 ? (1 + x) / base - 1 : 0));
    };
    const twr = rebase(S.twr);
    const benchTwr = rebase(S.benchTwr);

    const ddOf = (arr: number[]) => {
      let pk = -Infinity;
      return arr.map((x) => {
        const level = 1 + x;
        if (level > pk) pk = level;
        return pk > 1e-9 ? level / pk - 1 : 0;
      });
    };
    const dd = ddOf(twr);
    const benchDd = ddOf(benchTwr);

    const v0 = value[0] ?? 0;
    const vN = value[value.length - 1] ?? 0;
    const inv0 = invested[0] ?? 0;
    const invN = invested[invested.length - 1] ?? 0;
    const periodGain = vN - v0 - (invN - inv0);

    return {
      k,
      dates,
      value,
      invested,
      benchValue,
      twr,
      benchTwr,
      dd,
      benchDd,
      periodGain,
      maxDd: Math.min(...dd, 0),
      maxBenchDd: Math.min(...benchDd, 0),
    };
  });

  // Interactive hover indices for the 3 performance charts
  let valHoverIdx = $state<number | null>(null);
  let retHoverIdx = $state<number | null>(null);
  let ddHoverIdx = $state<number | null>(null);

  const summaryBenchDiff = $derived(
    analysis && analysis.summary.benchValue !== null
      ? analysis.summary.value - analysis.summary.benchValue
      : null,
  );
  const activeRetIdx = $derived(
    rangeSlice ? (retHoverIdx ?? Math.max(0, rangeSlice.twr.length - 1)) : 0,
  );

  const valueSeries = $derived.by<LineSeriesDef[]>(() => {
    if (!analysis || !rangeSlice) return [];
    const list: LineSeriesDef[] = [
      {
        id: 'deposits',
        label: 'Net deposits',
        values: rangeSlice.invested,
        color: 'var(--text-faint)',
        step: true,
        strokeWidth: 1.5,
      },
    ];
    if (analysis.hasBenchmark) {
      list.push({
        id: 'bench',
        label: analysis.benchmarkLabel ?? 'S&P 500',
        values: rangeSlice.benchValue,
        color: SERIES_PALETTE[1],
        strokeWidth: 1.75,
      });
    }
    list.push({
      id: 'portfolio',
      label: 'Portfolio value',
      values: rangeSlice.value,
      color: SERIES_PALETTE[0],
      area: 'bottom',
      strokeWidth: 2.25,
    });
    return list;
  });

  const returnSeries = $derived.by<LineSeriesDef[]>(() => {
    if (!analysis || !rangeSlice) return [];
    const list: LineSeriesDef[] = [];
    if (analysis.hasBenchmark) {
      list.push({
        id: 'bench-ret',
        label: analysis.benchmarkLabel ?? 'S&P 500',
        values: rangeSlice.benchTwr,
        color: SERIES_PALETTE[1],
        strokeWidth: 1.75,
      });
    }
    list.push({
      id: 'port-ret',
      label: 'Portfolio',
      values: rangeSlice.twr,
      color: SERIES_PALETTE[0],
      strokeWidth: 2.2,
    });
    return list;
  });

  const drawdownSeries = $derived.by<LineSeriesDef[]>(() => {
    if (!analysis || !rangeSlice) return [];
    const list: LineSeriesDef[] = [];
    if (analysis.hasBenchmark) {
      list.push({
        id: 'bench-dd',
        label: analysis.benchmarkLabel ?? 'S&P 500',
        values: rangeSlice.benchDd,
        color: SERIES_PALETTE[1],
        strokeWidth: 1.75,
      });
    }
    list.push({
      id: 'port-dd',
      label: 'Portfolio',
      values: rangeSlice.dd,
      color: SERIES_PALETTE[0],
      area: 'top',
      strokeWidth: 2.1,
    });
    return list;
  });

  // Allocation donut slices + asset class split
  const allocationData = $derived.by(() => {
    if (!analysis) return { items: [], split: [] };
    const open = analysis.holdings.filter((h) => h.open).sort((a, b) => b.value - a.value);
    const top = open.slice(0, SERIES_PALETTE.length);
    const rest = open.slice(SERIES_PALETTE.length);
    const items = top.map((h) => ({
      name: h.ticker,
      sub: h.name,
      value: h.value,
      color: colorMap.get(h.ticker) ?? OTHER_COLOR,
    }));
    if (rest.length > 0) {
      items.push({
        name: 'Other',
        sub: rest.map((h) => h.ticker).join(', '),
        value: rest.reduce((s, h) => s + h.value, 0),
        color: OTHER_COLOR,
      });
    }
    if (analysis.summary.cash > 0.5) {
      items.push({
        name: 'Cash',
        sub: 'Uninvested cash',
        value: analysis.summary.cash,
        color: CASH_COLOR,
      });
    }

    const stocks = open.filter((h) => h.typeLabel === 'Stock').reduce((s, h) => s + h.value, 0);
    const etfs = open.filter((h) => h.typeLabel === 'ETF').reduce((s, h) => s + h.value, 0);
    const crypto = open.filter((h) => h.typeLabel === 'Crypto').reduce((s, h) => s + h.value, 0);
    const otherAssets = open
      .filter((h) => h.typeLabel === 'Fund' || h.typeLabel === 'Bond')
      .reduce((s, h) => s + h.value, 0);
    const cashVal = Math.max(0, analysis.summary.cash);

    const split = [
      { label: 'Individual stocks', value: stocks, color: SERIES_PALETTE[0] },
      { label: 'ETFs', value: etfs, color: SERIES_PALETTE[2] },
      { label: 'Crypto', value: crypto, color: SERIES_PALETTE[3] },
      { label: 'Funds & Bonds', value: otherAssets, color: SERIES_PALETTE[6] },
      { label: 'Cash', value: cashVal, color: CASH_COLOR },
    ].filter((p) => p.value > 0.5);

    return { items, split };
  });

  // Stacked value-by-holding layers
  const stackedLayers = $derived.by<StackedSeriesLayer[]>(() => {
    if (!analysis || !rangeSlice) return [];
    const open = analysis.holdings.filter((h) => h.open).sort((a, b) => b.value - a.value);
    const topTickers = open.slice(0, SERIES_PALETTE.length).map((h) => h.ticker);
    const topSet = new Set(topTickers);
    const otherTickers = analysis.holdings.map((h) => h.ticker).filter((t) => !topSet.has(t));

    const layers: StackedSeriesLayer[] = topTickers.map((t) => ({
      name: t,
      color: colorMap.get(t) ?? OTHER_COLOR,
      values: (analysis.series.byHolding[t] ?? []).slice(rangeSlice.k),
    }));

    if (otherTickers.length > 0) {
      const otherVals = rangeSlice.dates.map((_, idx) =>
        otherTickers.reduce(
          (sum, t) => sum + ((analysis.series.byHolding[t]?.[idx + rangeSlice.k]) ?? 0),
          0,
        ),
      );
      if (otherVals.some((v) => v > 0.5)) {
        layers.push({ name: 'Other', color: OTHER_COLOR, values: otherVals });
      }
    }
    return layers;
  });

  // Activity Log filters
  let actSearch = $state('');
  let actKindFilter = $state<string>('all');
  let actLimit = $state(80);
  let confirmClearBroker = $state(false);

  const filteredActivityLog = $derived.by(() => {
    const q = actSearch.trim().toLowerCase();
    return [...activities]
      .reverse()
      .filter((a) => {
        if (brokerFilter !== 'all' && a.broker.toLowerCase() !== brokerFilter.toLowerCase()) {
          return false;
        }
        if (actKindFilter !== 'all') {
          if (actKindFilter === 'dividend') {
            if (a.kind !== 'dividend' && a.kind !== 'divtax') return false;
          } else if (a.kind !== actKindFilter) {
            return false;
          }
        }
        if (q) {
          const hit =
            a.ticker.toLowerCase().includes(q) ||
            a.name.toLowerCase().includes(q) ||
            a.transCode.toLowerCase().includes(q) ||
            a.date.includes(q);
          if (!hit) return false;
        }
        return true;
      });
  });

  // Manual holding form (preserved for Zerodha / PDF / manual entries)
  const CLASS_COLORS: Record<string, string> = {
    equity: '#00C805',
    mutual_fund: '#3B82F6',
    etf: '#8B5CF6',
    bond: '#14B8A6',
    crypto: '#F59E0B',
    cash: '#64748B',
    other: '#71717A',
  };

  const CLASS_LABELS: Record<string, string> = {
    equity: 'Equities',
    mutual_fund: 'Mutual Funds',
    etf: 'ETFs',
    bond: 'Bonds',
    crypto: 'Crypto',
    cash: 'Cash',
    other: 'Other',
  };

  let showForm = $state(false);
  let symbol = $state('');
  let name = $state('');
  let assetClass = $state<AssetClass>('equity');
  let quantity = $state('');
  let avgCost = $state('');
  let currentPrice = $state('');
  let holdCurrency = $state<Currency>('USD');
  let broker = $state('Robinhood');

  function addHolding(e: SubmitEvent) {
    e.preventDefault();
    const qty = Number(quantity);
    const avg = Number(avgCost);
    const ltp = Number(currentPrice) || avg;
    if (!symbol.trim() || !Number.isFinite(qty) || qty <= 0 || !Number.isFinite(ltp) || ltp <= 0) {
      return;
    }

    vaultStore.upsertHoldings([
      {
        symbol: symbol.trim().toUpperCase(),
        name: name.trim() || symbol.trim().toUpperCase(),
        assetClass,
        quantity: qty,
        avgCost: avg || ltp,
        currentPrice: ltp,
        costBasis: Math.round(qty * (avg || ltp) * 100) / 100,
        marketValue: Math.round(qty * ltp * 100) / 100,
        currency: holdCurrency,
        broker: broker.trim() || 'Manual',
      },
    ]);

    symbol = '';
    name = '';
    quantity = '';
    avgCost = '';
    currentPrice = '';
    showForm = false;
  }

  function formatRatio(v: number | null | undefined): string {
    return v === null || v === undefined || !Number.isFinite(v) ? '—' : v.toFixed(2);
  }
</script>

<div class="space-y-6">
  <!-- Top Header + Actions -->
  <div class="flex flex-wrap items-end justify-between gap-4">
    <div>
      <div class="inline-flex flex-wrap items-center gap-1.5 text-xs font-medium text-[var(--text-muted)]">
        <span>Investments Portfolio</span>
        {#if analysis}
          <span>·</span>
          {#if analysis.hasLivePrices}
            <span>Market prices through <strong class="text-[var(--text)] font-medium">{fmtShortDate(analysis.asOf)}</strong></span>
          {:else}
            <span>Activity through <strong class="text-[var(--text)] font-medium">{fmtShortDate(analysis.dataThrough)}</strong></span>
          {/if}
        {/if}
        {#if hasMarketPositions}
          {#if marketRefreshing}
            <span class="inline-flex items-center gap-1 rounded-full surface-subtle px-2 py-0.5 text-[11px] text-[var(--text-muted)]">
              <span class="w-1.5 h-1.5 rounded-full bg-[var(--accent)] animate-pulse"></span>
              Refreshing prices…
            </span>
          {:else if marketUpdatedLabel && vaultStore.marketRefreshState !== 'error'}
            <span
              class="inline-flex items-center gap-1 rounded-full surface-subtle px-2 py-0.5 text-[11px] text-[var(--text-muted)]"
              title={`Public ticker quotes updated ${vaultStore.lastMarketRefreshAt} — share counts & balances stay 100% E2EE`}
            >
              <span class="w-1.5 h-1.5 rounded-full bg-[var(--accent)]"></span>
              Live prices · updated {marketUpdatedLabel}
            </span>
          {:else if vaultStore.marketRefreshState === 'error'}
            <span
              class="inline-flex items-center gap-1 rounded-full surface-subtle px-2 py-0.5 text-[11px] text-[var(--text-faint)]"
              title={vaultStore.lastMarketError || 'Market quotes temporarily unreachable — using cached/local marks'}
            >
              <span class="w-1.5 h-1.5 rounded-full bg-[var(--text-faint)]"></span>
              Cached prices
            </span>
          {/if}
        {/if}
      </div>

      {#if !analysis}
        <h1 class="text-4xl font-semibold hero-num mt-1">
          {formatMoney(allHoldingsSummary.marketValue, currency)}
        </h1>
        <div class="mt-1.5 flex items-center gap-2 text-xs font-medium tabular">
          <span class={allHoldingsSummary.gain >= 0 ? 'text-[var(--accent)]' : 'text-[var(--danger)]'}>
            {allHoldingsSummary.gain >= 0 ? '+' : ''}{formatMoney(allHoldingsSummary.gain, currency)}
            ({allHoldingsSummary.gain >= 0 ? '+' : ''}{allHoldingsSummary.gainPct.toFixed(2)}%)
          </span>
          <span class="text-[var(--text-faint)]">
            total return · cost {formatMoney(allHoldingsSummary.costBasis, currency)}
          </span>
        </div>
      {/if}
    </div>

    <div class="flex flex-wrap items-center gap-2">
      {#if hasActivities}
        <div class="inline-flex rounded-full surface-subtle p-0.5 text-xs font-medium">
          <button
            type="button"
            class="px-3 py-1 rounded-full transition-colors {activeTab === 'dashboard'
              ? 'bg-[var(--bg)] text-[var(--text)] shadow-xs'
              : 'text-[var(--text-muted)]'}"
            onclick={() => (activeTab = 'dashboard')}
          >
            Analytics
          </button>
          <button
            type="button"
            class="px-3 py-1 rounded-full transition-colors {activeTab === 'activity'
              ? 'bg-[var(--bg)] text-[var(--text)] shadow-xs'
              : 'text-[var(--text-muted)]'}"
            onclick={() => (activeTab = 'activity')}
          >
            Activity ({activities.length})
          </button>
        </div>
      {/if}

      {#if hasMarketPositions}
        <button
          type="button"
          class="btn-ghost surface px-3 py-2 text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-60"
          onclick={refreshPricesNow}
          disabled={marketRefreshing}
          title={vaultStore.marketRefreshState === 'error'
            ? vaultStore.lastMarketError || 'Retry fetching live market prices'
            : 'Refresh live market prices (auto-updates once daily)'}
        >
          <RefreshCw class="w-3.5 h-3.5 text-[var(--accent)] {marketRefreshing ? 'animate-spin' : ''}" />
          Refresh Prices
        </button>
      {/if}

      <button
        type="button"
        class="btn-ghost surface px-3.5 py-2 text-xs font-medium inline-flex items-center gap-1.5"
        onclick={() => (vaultStore.activeModule = 'ingest')}
      >
        <FileUp class="w-3.5 h-3.5 text-[var(--accent)]" />
        Import CSV / PDF
      </button>

      <button
        type="button"
        class="btn-primary px-3.5 py-2 text-xs inline-flex items-center gap-1.5"
        onclick={() => (showForm = !showForm)}
      >
        <Plus class="w-3.5 h-3.5" />
        Add
      </button>
    </div>
  </div>

  <!-- Optional Broker Filter Bar (when multiple brokerage CSVs exist) -->
  {#if activityBrokers.length > 1}
    <div class="flex flex-wrap items-center gap-1.5 text-xs">
      <button
        type="button"
        class="px-3 py-1 rounded-full font-medium transition-colors {brokerFilter === 'all'
          ? 'bg-[var(--text)] text-[var(--bg)]'
          : 'surface-subtle text-[var(--text-muted)] hover:text-[var(--text)]'}"
        onclick={() => (brokerFilter = 'all')}
      >
        All Brokerages
      </button>
      {#each activityBrokers as b (b)}
        <button
          type="button"
          class="px-3 py-1 rounded-full font-medium transition-colors {brokerFilter === b
            ? 'bg-[var(--text)] text-[var(--bg)]'
            : 'surface-subtle text-[var(--text-muted)] hover:text-[var(--text)]'}"
          onclick={() => (brokerFilter = b)}
        >
          {b}
        </button>
      {/each}
    </div>
  {/if}

  <!-- Manual Add Holding Form -->
  {#if showForm}
    <form onsubmit={addHolding} class="surface rounded-2xl p-4 grid grid-cols-2 sm:grid-cols-6 gap-3">
      <input type="text" class="input-clean text-xs uppercase" placeholder="Symbol (VOO, TCS)" bind:value={symbol} required />
      <input type="text" class="input-clean text-xs sm:col-span-2" placeholder="Name" bind:value={name} />
      <select class="input-clean text-xs" bind:value={assetClass}>
        <option value="equity">Equity</option>
        <option value="mutual_fund">Mutual Fund</option>
        <option value="etf">ETF</option>
        <option value="bond">Bond</option>
        <option value="crypto">Crypto</option>
        <option value="cash">Cash</option>
      </select>
      <select class="input-clean text-xs" bind:value={holdCurrency}>
        <option value="USD">$ USD</option>
        <option value="INR">₹ INR</option>
      </select>
      <input type="text" class="input-clean text-xs" placeholder="Broker" bind:value={broker} />
      <input type="number" step="0.0001" class="input-clean text-xs tabular" placeholder="Qty / Units" bind:value={quantity} required />
      <input type="number" step="0.01" class="input-clean text-xs tabular" placeholder="Avg Cost" bind:value={avgCost} />
      <input type="number" step="0.01" class="input-clean text-xs tabular" placeholder="Current Price" bind:value={currentPrice} required />
      <button type="submit" class="btn-primary text-xs py-2 col-span-2 sm:col-span-3">Save Holding</button>
    </form>
  {/if}

  <!-- ====================================================================== -->
  <!-- ROBINHOOD / BROKERAGE CSV PORTFOLIO ANALYTICS DASHBOARD                -->
  <!-- ====================================================================== -->
  {#if analysis && activeTab === 'dashboard'}
    <!-- Hero Value + 6 KPI Tiles -->
    <section class="surface rounded-2xl overflow-hidden grid grid-cols-1 lg:grid-cols-[minmax(270px,1fr)_2fr]">
      <div class="p-5 sm:p-6 flex flex-col gap-3 border-b lg:border-b-0 lg:border-r border-[var(--border)]">
        <div class="text-xs font-medium text-[var(--text-muted)]">Total portfolio value</div>
        <div class="text-4xl sm:text-[44px] font-semibold hero-num leading-none">
          {formatMoney(analysis.summary.value, currency)}
        </div>
        <div class="space-y-1 text-xs tabular">
          <div class="flex items-baseline gap-2">
            <span class="text-[var(--text-faint)] w-14">{analysis.hasLivePrices ? 'Today' : 'Latest'}</span>
            <span class={analysis.summary.dayChange >= 0 ? 'font-semibold text-[var(--accent)]' : 'font-semibold text-[var(--danger)]'}>
              {fmtSignedMoney(analysis.summary.dayChange, currency)} ({fmtSignedPct(analysis.summary.dayPct, 2)})
            </span>
          </div>
          <div class="flex items-baseline gap-2">
            <span class="text-[var(--text-faint)] w-14">All time</span>
            <span class={analysis.summary.totalGain >= 0 ? 'font-semibold text-[var(--accent)]' : 'font-semibold text-[var(--danger)]'}>
              {fmtSignedMoney(analysis.summary.totalGain, currency)} ({fmtSignedPct(analysis.summary.totalGainPct)})
            </span>
          </div>
        </div>

        <div class="mt-auto rounded-xl bg-[var(--accent-soft)] px-3.5 py-2.5 text-xs text-[var(--text-muted)] leading-relaxed">
          {#if analysis.summary.benchValue !== null && summaryBenchDiff !== null && analysis.benchmarkLabel}
            If every deposit had gone into {analysis.benchmarkLabel}, you'd have
            <strong class="text-[var(--text)] font-semibold tabular">{formatMoney(analysis.summary.benchValue, currency)}</strong>.
            You're
            <strong class={summaryBenchDiff >= 0 ? 'text-[var(--accent)] font-semibold tabular' : 'text-[var(--danger)] font-semibold tabular'}>
              {summaryBenchDiff >= 0 ? 'ahead by ' : 'behind by '}{formatMoney(Math.abs(summaryBenchDiff), currency)}
            </strong>.
          {:else}
            <span class="inline-flex items-center gap-1.5 font-medium text-[var(--text)]">
              <ShieldCheck class="w-3.5 h-3.5 text-[var(--accent)]" />
              100% client-side E2EE valuation
            </span>
            — only public ticker symbols are ever fetched; share counts and P&amp;L stay encrypted in your vault.
          {/if}
        </div>
      </div>

      <!-- 6 KPI Tiles -->
      <div class="grid grid-cols-2 sm:grid-cols-3 gap-px bg-[var(--border)]">
        <div class="bg-[var(--bg-elevated)] p-4 sm:p-5">
          <div class="text-xs text-[var(--text-muted)]">Net deposits</div>
          <div class="text-xl font-semibold tabular mt-1">{formatMoney(analysis.summary.netInvested, currency, { decimals: 0 })}</div>
          <div class="text-[11px] text-[var(--text-faint)] mt-0.5 tabular">
            Cash {formatMoney(analysis.summary.cash, currency)} uninvested
          </div>
        </div>

        <div class="bg-[var(--bg-elevated)] p-4 sm:p-5">
          <div class="text-xs text-[var(--text-muted)]">Unrealized gain</div>
          <div class="text-xl font-semibold tabular mt-1 {analysis.summary.unrealized >= 0 ? 'text-[var(--accent)]' : 'text-[var(--danger)]'}">
            {fmtSignedMoney(analysis.summary.unrealized, currency)}
          </div>
          <div class="text-[11px] text-[var(--text-faint)] mt-0.5 tabular">
            {analysis.summary.positions} open position{analysis.summary.positions === 1 ? '' : 's'}
          </div>
        </div>

        <div class="bg-[var(--bg-elevated)] p-4 sm:p-5">
          <div class="text-xs text-[var(--text-muted)]">Realized gain</div>
          <div class="text-xl font-semibold tabular mt-1 {analysis.summary.realized >= 0 ? 'text-[var(--accent)]' : 'text-[var(--danger)]'}">
            {fmtSignedMoney(analysis.summary.realized, currency)}
          </div>
          <div class="text-[11px] text-[var(--text-faint)] mt-0.5">From shares sold</div>
        </div>

        <div class="bg-[var(--bg-elevated)] p-4 sm:p-5">
          <div class="text-xs text-[var(--text-muted)]">Time-weighted return</div>
          <div class="text-xl font-semibold tabular mt-1 {analysis.summary.twr >= 0 ? 'text-[var(--accent)]' : 'text-[var(--danger)]'}">
            {fmtSignedPct(analysis.summary.twr)}
          </div>
          <div class="text-[11px] text-[var(--text-faint)] mt-0.5 tabular">
            {#if analysis.summary.benchTwr !== null && analysis.benchmarkLabel}
              {analysis.benchmarkLabel} {fmtSignedPct(analysis.summary.benchTwr)}
            {:else}
              Deposits excluded
            {/if}
          </div>
        </div>

        <div class="bg-[var(--bg-elevated)] p-4 sm:p-5">
          <div class="text-xs text-[var(--text-muted)]">Annualized return</div>
          <div class="text-xl font-semibold tabular mt-1 {(analysis.summary.xirr ?? 0) >= 0 ? 'text-[var(--accent)]' : 'text-[var(--danger)]'}">
            {fmtSignedPct(analysis.summary.xirr)}
          </div>
          <div class="text-[11px] text-[var(--text-faint)] mt-0.5">Money-weighted (XIRR)</div>
        </div>

        <div class="bg-[var(--bg-elevated)] p-4 sm:p-5">
          <div class="text-xs text-[var(--text-muted)]">Dividends</div>
          <div class="text-xl font-semibold tabular mt-1">
            {formatMoney(analysis.summary.dividends + analysis.summary.divtax, currency)}
          </div>
          <div class="text-[11px] text-[var(--text-faint)] mt-0.5 tabular">
            {formatMoney(analysis.summary.dividends, currency)} gross · {formatMoney(Math.abs(analysis.summary.divtax), currency)} withheld
          </div>
        </div>
      </div>
    </section>

    <!-- PERFORMANCE SECTION -->
    {#if rangeSlice}
      <div class="flex flex-wrap items-center justify-between gap-3 pt-1">
        <h2 class="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
          Performance
        </h2>
        <div class="inline-flex rounded-full surface-subtle p-0.5 text-[11px] font-medium" role="group" aria-label="Time range">
          {#each RANGES as r (r)}
            <button
              type="button"
              aria-pressed={range === r}
              class="px-2.5 py-1 rounded-full transition-colors {range === r
                ? 'bg-[var(--bg)] text-[var(--text)] shadow-xs'
                : 'text-[var(--text-muted)] hover:text-[var(--text)]'}"
              onclick={() => (range = r)}
            >
              {r}
            </button>
          {/each}
        </div>
      </div>

      <!-- Portfolio Value Chart -->
      <section class="surface rounded-2xl p-5 space-y-3">
        <div class="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h3 class="text-sm font-semibold tracking-tight">Portfolio value</h3>
            <p class="text-xs text-[var(--text-muted)] mt-0.5 tabular">
              {#if valHoverIdx !== null && rangeSlice.dates[valHoverIdx]}
                <strong class="text-[var(--text)]">{fmtShortDate(rangeSlice.dates[valHoverIdx])}</strong>
                · Value <strong class="text-[var(--text)]">{formatMoney(rangeSlice.value[valHoverIdx], currency)}</strong>
                · Deposits {formatMoney(rangeSlice.invested[valHoverIdx], currency)}
                {#if rangeSlice.benchValue[valHoverIdx] !== null}
                  · {analysis.benchmarkLabel} {formatMoney(rangeSlice.benchValue[valHoverIdx]!, currency)}
                {/if}
                · Gain
                <strong class={rangeSlice.value[valHoverIdx] - rangeSlice.invested[valHoverIdx] >= 0 ? 'text-[var(--accent)]' : 'text-[var(--danger)]'}>
                  {fmtSignedMoney(rangeSlice.value[valHoverIdx] - rangeSlice.invested[valHoverIdx], currency)}
                </strong>
              {:else if range === 'ALL'}
                Since {fmtShortDate(analysis.firstDate)}
              {:else}
                <span class={rangeSlice.periodGain >= 0 ? 'text-[var(--accent)] font-medium' : 'text-[var(--danger)] font-medium'}>
                  {fmtSignedMoney(rangeSlice.periodGain, currency)}
                </span>
                market gain over this period, excluding deposits
              {/if}
            </p>
          </div>

          <div class="flex flex-wrap items-center gap-3 text-[11.5px] text-[var(--text-muted)]">
            <span class="inline-flex items-center gap-1.5">
              <span class="w-3 h-0.5 rounded-full" style={`background:${SERIES_PALETTE[0]}`}></span>
              Portfolio value
            </span>
            <span class="inline-flex items-center gap-1.5">
              <span class="w-3 h-0.5 rounded-full bg-[var(--text-faint)]"></span>
              Net deposits
            </span>
            {#if analysis.hasBenchmark}
              <span class="inline-flex items-center gap-1.5">
                <span class="w-3 h-0.5 rounded-full" style={`background:${SERIES_PALETTE[1]}`}></span>
                Same deposits in {analysis.benchmarkLabel}
              </span>
            {/if}
          </div>
        </div>

        <PortfolioLineChart
          dates={rangeSlice.dates}
          series={valueSeries}
          mode="currency"
          {currency}
          height={290}
          ariaLabel="Portfolio value vs net deposits over time"
          onHoverIndex={(idx) => (valHoverIdx = idx)}
        />
      </section>

      <!-- Return vs Benchmark & Drawdown -->
      <div class="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <section class="surface rounded-2xl p-5 space-y-3">
          <div class="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h3 class="text-sm font-semibold tracking-tight">
                {analysis.hasBenchmark ? `Return vs ${analysis.benchmarkLabel}` : 'Time-weighted return'}
              </h3>
              <p class="text-xs text-[var(--text-muted)] mt-0.5">Time-weighted, deposits excluded</p>
            </div>
            <div class="flex items-center gap-3 text-xs tabular">
              <span class="inline-flex items-center gap-1.5">
                <span class="w-2.5 h-0.5 rounded-full" style={`background:${SERIES_PALETTE[0]}`}></span>
                <strong class="font-semibold">{fmtSignedPct(rangeSlice.twr[activeRetIdx])}</strong>
              </span>
              {#if analysis.hasBenchmark}
                <span class="inline-flex items-center gap-1.5 text-[var(--text-muted)]">
                  <span class="w-2.5 h-0.5 rounded-full" style={`background:${SERIES_PALETTE[1]}`}></span>
                  <strong class="font-semibold text-[var(--text)]">{fmtSignedPct(rangeSlice.benchTwr[activeRetIdx])}</strong>
                </span>
              {/if}
            </div>
          </div>

          <PortfolioLineChart
            dates={rangeSlice.dates}
            series={returnSeries}
            mode="percent"
            {currency}
            height={230}
            showZeroLine={true}
            ariaLabel="Time-weighted return curve"
            onHoverIndex={(idx) => (retHoverIdx = idx)}
          />
        </section>

        <section class="surface rounded-2xl p-5 space-y-3">
          <div class="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h3 class="text-sm font-semibold tracking-tight">Drawdown</h3>
              <p class="text-xs text-[var(--text-muted)] mt-0.5">Distance below previous high</p>
            </div>
            <div class="flex items-center gap-3 text-xs tabular">
              <span class="inline-flex items-center gap-1.5">
                <span class="w-2.5 h-0.5 rounded-full" style={`background:${SERIES_PALETTE[0]}`}></span>
                <strong class="font-semibold">
                  {ddHoverIdx !== null ? fmtPct(rangeSlice.dd[ddHoverIdx]) : `max ${fmtPct(rangeSlice.maxDd)}`}
                </strong>
              </span>
              {#if analysis.hasBenchmark}
                <span class="inline-flex items-center gap-1.5 text-[var(--text-muted)]">
                  <span class="w-2.5 h-0.5 rounded-full" style={`background:${SERIES_PALETTE[1]}`}></span>
                  <strong class="font-semibold text-[var(--text)]">
                    {ddHoverIdx !== null ? fmtPct(rangeSlice.benchDd[ddHoverIdx]) : `max ${fmtPct(rangeSlice.maxBenchDd)}`}
                  </strong>
                </span>
              {/if}
            </div>
          </div>

          <PortfolioLineChart
            dates={rangeSlice.dates}
            series={drawdownSeries}
            mode="percent"
            {currency}
            height={230}
            yMaxOverride={0}
            showZeroLine={true}
            ariaLabel="Portfolio drawdown curve"
            onHoverIndex={(idx) => (ddHoverIdx = idx)}
          />
        </section>
      </div>

      <!-- COMPOSITION SECTION -->
      <div class="pt-1">
        <h2 class="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
          Composition &amp; Flows
        </h2>
      </div>

      <div class="grid grid-cols-1 lg:grid-cols-[2fr_3fr] gap-4">
        <section class="surface rounded-2xl p-5 space-y-3">
          <div>
            <h3 class="text-sm font-semibold tracking-tight">Allocation</h3>
            <p class="text-xs text-[var(--text-muted)] mt-0.5">
              {analysis.summary.positions} open position{analysis.summary.positions === 1 ? '' : 's'}{analysis.summary.cash > 0.5 ? ' plus cash' : ''}
            </p>
          </div>
          <AllocationDonut
            items={allocationData.items}
            total={analysis.summary.value}
            positionsCount={analysis.summary.positions}
            {currency}
            assetSplit={allocationData.split}
          />
        </section>

        <section class="surface rounded-2xl p-5 space-y-3">
          <div>
            <h3 class="text-sm font-semibold tracking-tight">Value by holding</h3>
            <p class="text-xs text-[var(--text-muted)] mt-0.5">Market value of each position over time</p>
          </div>
          <StackedHoldingsChart
            dates={rangeSlice.dates}
            layers={stackedLayers}
            {currency}
            height={260}
          />
        </section>
      </div>

      <div class="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <section class="surface rounded-2xl p-5 space-y-3">
          <div>
            <h3 class="text-sm font-semibold tracking-tight">Gain / loss by holding</h3>
            <p class="text-xs text-[var(--text-muted)] mt-0.5">Unrealized + realized + dividends</p>
          </div>
          <HoldingPlChart holdings={analysis.holdings} {currency} />
        </section>

        <section class="surface rounded-2xl p-5">
          <MonthlyFlowsChart monthly={analysis.monthly} {currency} height={240} />
        </section>
      </div>

      <!-- Monthly Returns Heatmap -->
      {#if analysis.monthly.some((m) => m.ret !== null)}
        <section class="surface rounded-2xl p-5 space-y-2">
          <h3 class="text-sm font-semibold tracking-tight">Monthly returns</h3>
          <MonthlyReturnsHeatmap
            monthly={analysis.monthly}
            benchmarkLabel={analysis.benchmarkLabel}
          />
        </section>
      {/if}

      <!-- HOLDINGS SECTION -->
      <div class="pt-1 flex items-center justify-between gap-2">
        <h2 class="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
          Holdings ({analysis.summary.positions} open{analysis.summary.closedPositions > 0 ? ` · ${analysis.summary.closedPositions} closed` : ''})
        </h2>
        <span class="text-[11px] text-[var(--text-faint)]">
          Hover any price to update local mark
        </span>
      </div>

      <HoldingsTable
        holdings={analysis.holdings}
        {colorMap}
        {currency}
        onUpdatePrice={(ticker, brk, newPrice) => vaultStore.updateHoldingPrice(ticker, brk, newPrice)}
      />

      <!-- RISK & RETURN + INCOME & COSTS -->
      <div class="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <section class="surface rounded-2xl overflow-hidden">
          <div class="px-5 py-4 hairline-b">
            <h3 class="text-sm font-semibold tracking-tight">Risk &amp; return</h3>
            <p class="text-xs text-[var(--text-muted)] mt-0.5">
              Daily, time-weighted. Sharpe assumes a 0% risk-free rate.
            </p>
          </div>
          {#if analysis.stats.portfolio}
            <table class="w-full text-xs tabular">
              <thead>
                <tr class="hairline-b text-[11px] text-[var(--text-muted)]">
                  <th class="text-left font-medium py-2.5 px-5">Metric</th>
                  <th class="text-right font-medium py-2.5 px-4">Portfolio</th>
                  {#if analysis.stats.benchmark}
                    <th class="text-right font-medium py-2.5 px-5">{analysis.benchmarkLabel}</th>
                  {/if}
                </tr>
              </thead>
              <tbody class="divide-y divide-[var(--border)]">
                <tr>
                  <td class="py-2.5 px-5 text-[var(--text-muted)]">Total return</td>
                  <td class="py-2.5 px-4 text-right font-semibold">{fmtSignedPct(analysis.stats.portfolio.total)}</td>
                  {#if analysis.stats.benchmark}<td class="py-2.5 px-5 text-right text-[var(--text-muted)]">{fmtSignedPct(analysis.stats.benchmark.total)}</td>{/if}
                </tr>
                {#if analysis.stats.portfolio.cagr !== null}
                  <tr>
                    <td class="py-2.5 px-5 text-[var(--text-muted)]">Annualized (CAGR)</td>
                    <td class="py-2.5 px-4 text-right font-semibold">{fmtSignedPct(analysis.stats.portfolio.cagr)}</td>
                    {#if analysis.stats.benchmark}<td class="py-2.5 px-5 text-right text-[var(--text-muted)]">{fmtSignedPct(analysis.stats.benchmark.cagr)}</td>{/if}
                  </tr>
                {/if}
                <tr>
                  <td class="py-2.5 px-5 text-[var(--text-muted)]">Volatility (annual)</td>
                  <td class="py-2.5 px-4 text-right font-semibold">{fmtPct(analysis.stats.portfolio.vol)}</td>
                  {#if analysis.stats.benchmark}<td class="py-2.5 px-5 text-right text-[var(--text-muted)]">{fmtPct(analysis.stats.benchmark.vol)}</td>{/if}
                </tr>
                <tr>
                  <td class="py-2.5 px-5 text-[var(--text-muted)]">Sharpe ratio</td>
                  <td class="py-2.5 px-4 text-right font-semibold">{formatRatio(analysis.stats.portfolio.sharpe)}</td>
                  {#if analysis.stats.benchmark}<td class="py-2.5 px-5 text-right text-[var(--text-muted)]">{formatRatio(analysis.stats.benchmark.sharpe)}</td>{/if}
                </tr>
                <tr>
                  <td class="py-2.5 px-5 text-[var(--text-muted)]">Sortino ratio</td>
                  <td class="py-2.5 px-4 text-right font-semibold">{formatRatio(analysis.stats.portfolio.sortino)}</td>
                  {#if analysis.stats.benchmark}<td class="py-2.5 px-5 text-right text-[var(--text-muted)]">{formatRatio(analysis.stats.benchmark.sortino)}</td>{/if}
                </tr>
                <tr>
                  <td class="py-2.5 px-5 text-[var(--text-muted)]">Max drawdown</td>
                  <td class="py-2.5 px-4 text-right font-semibold">{fmtPct(analysis.stats.portfolio.maxdd)}</td>
                  {#if analysis.stats.benchmark}<td class="py-2.5 px-5 text-right text-[var(--text-muted)]">{fmtPct(analysis.stats.benchmark.maxdd)}</td>{/if}
                </tr>
                {#if analysis.stats.benchmark}
                  <tr>
                    <td class="py-2.5 px-5 text-[var(--text-muted)]">Beta</td>
                    <td class="py-2.5 px-4 text-right font-semibold">{formatRatio(analysis.stats.portfolio.beta)}</td>
                    <td class="py-2.5 px-5 text-right text-[var(--text-muted)]">{formatRatio(analysis.stats.benchmark.beta)}</td>
                  </tr>
                  <tr>
                    <td class="py-2.5 px-5 text-[var(--text-muted)]">Correlation</td>
                    <td class="py-2.5 px-4 text-right font-semibold">{formatRatio(analysis.stats.portfolio.correlation)}</td>
                    <td class="py-2.5 px-5 text-right text-[var(--text-muted)]">{formatRatio(analysis.stats.benchmark.correlation)}</td>
                  </tr>
                {/if}
                <tr>
                  <td class="py-2.5 px-5 text-[var(--text-muted)]">Best day</td>
                  <td class="py-2.5 px-4 text-right font-semibold text-[var(--accent)]">{fmtSignedPct(analysis.stats.portfolio.best)}</td>
                  {#if analysis.stats.benchmark}<td class="py-2.5 px-5 text-right text-[var(--text-muted)]">{fmtSignedPct(analysis.stats.benchmark.best)}</td>{/if}
                </tr>
                <tr>
                  <td class="py-2.5 px-5 text-[var(--text-muted)]">Worst day</td>
                  <td class="py-2.5 px-4 text-right font-semibold text-[var(--danger)]">{fmtSignedPct(analysis.stats.portfolio.worst)}</td>
                  {#if analysis.stats.benchmark}<td class="py-2.5 px-5 text-right text-[var(--text-muted)]">{fmtSignedPct(analysis.stats.benchmark.worst)}</td>{/if}
                </tr>
                <tr>
                  <td class="py-2.5 px-5 text-[var(--text-muted)]">Up days</td>
                  <td class="py-2.5 px-4 text-right font-semibold">{fmtPct(analysis.stats.portfolio.winrate, 0)}</td>
                  {#if analysis.stats.benchmark}<td class="py-2.5 px-5 text-right text-[var(--text-muted)]">{fmtPct(analysis.stats.benchmark.winrate, 0)}</td>{/if}
                </tr>
              </tbody>
            </table>
          {:else}
            <div class="p-6 text-xs text-[var(--text-muted)] text-center">
              Import at least two days of activity to compute return statistics.
            </div>
          {/if}
        </section>

        <section class="surface rounded-2xl overflow-hidden">
          <div class="px-5 py-4 hairline-b">
            <h3 class="text-sm font-semibold tracking-tight">Income &amp; costs</h3>
            <p class="text-xs text-[var(--text-muted)] mt-0.5">
              Everything that moved brokerage cash besides trades
            </p>
          </div>
          <table class="w-full text-xs tabular">
            <thead>
              <tr class="hairline-b text-[11px] text-[var(--text-muted)]">
                <th class="text-left font-medium py-2.5 px-5">Item</th>
                <th class="text-right font-medium py-2.5 px-5">Amount</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-[var(--border)]">
              <tr>
                <td class="py-2.5 px-5 text-[var(--text-muted)]">
                  Deposits (net){analysis.impliedDeposits ? ' · implied' : ''}
                </td>
                <td class="py-2.5 px-5 text-right">{formatMoney(analysis.summary.netInvested, currency)}</td>
              </tr>
              {#if analysis.summary.cashback > 0.005}
                <tr>
                  <td class="py-2.5 px-5 text-[var(--text-muted)]">of which credit card cash back</td>
                  <td class="py-2.5 px-5 text-right">{formatMoney(analysis.summary.cashback, currency)}</td>
                </tr>
              {/if}
              <tr>
                <td class="py-2.5 px-5 text-[var(--text-muted)]">Dividends received</td>
                <td class="py-2.5 px-5 text-right text-[var(--accent)]">{fmtSignedMoney(analysis.summary.dividends, currency)}</td>
              </tr>
              <tr>
                <td class="py-2.5 px-5 text-[var(--text-muted)]">Dividend tax withheld</td>
                <td class="py-2.5 px-5 text-right">{fmtSignedMoney(analysis.summary.divtax, currency)}</td>
              </tr>
              {#if Math.abs(analysis.summary.interest) > 0.005}
                <tr>
                  <td class="py-2.5 px-5 text-[var(--text-muted)]">Interest</td>
                  <td class="py-2.5 px-5 text-right">{fmtSignedMoney(analysis.summary.interest, currency)}</td>
                </tr>
              {/if}
              <tr>
                <td class="py-2.5 px-5 text-[var(--text-muted)]">Fees &amp; subscriptions</td>
                <td class="py-2.5 px-5 text-right">{fmtSignedMoney(analysis.summary.fees, currency)}</td>
              </tr>
              <tr>
                <td class="py-2.5 px-5 text-[var(--text-muted)]">Realized gains</td>
                <td class="py-2.5 px-5 text-right {analysis.summary.realized >= 0 ? 'text-[var(--accent)]' : 'text-[var(--danger)]'}">
                  {fmtSignedMoney(analysis.summary.realized, currency)}
                </td>
              </tr>
              <tr>
                <td class="py-2.5 px-5 text-[var(--text-muted)]">Unrealized gains</td>
                <td class="py-2.5 px-5 text-right {analysis.summary.unrealized >= 0 ? 'text-[var(--accent)]' : 'text-[var(--danger)]'}">
                  {fmtSignedMoney(analysis.summary.unrealized, currency)}
                </td>
              </tr>
              <tr>
                <td class="py-2.5 px-5 text-[var(--text-muted)]">Cash balance</td>
                <td class="py-2.5 px-5 text-right">{formatMoney(analysis.summary.cash, currency)}</td>
              </tr>
              <tr class="bg-[var(--bg-subtle)]/40">
                <td class="py-3 px-5 font-semibold">Total value</td>
                <td class="py-3 px-5 text-right font-semibold">{formatMoney(analysis.summary.value, currency)}</td>
              </tr>
            </tbody>
          </table>
        </section>
      </div>

      <p class="text-[11px] text-center text-[var(--text-faint)] pt-1">
        100% client-side zero-knowledge E2EE · Started {fmtShortDate(analysis.firstDate)} · Average-cost basis ·
        Fees paid {formatMoney(Math.abs(analysis.summary.fees), currency)}
      </p>
    {/if}
  {/if}

  <!-- ====================================================================== -->
  <!-- IMPORTED BROKERAGE ACTIVITY LOG TAB                                    -->
  <!-- ====================================================================== -->
  {#if hasActivities && activeTab === 'activity'}
    <section class="surface rounded-2xl overflow-hidden">
      <div class="px-4 py-3 hairline-b bg-[var(--bg-subtle)]/50 flex flex-wrap items-center justify-between gap-2.5">
        <div class="flex flex-wrap items-center gap-2 flex-1 min-w-[200px]">
          <div class="relative flex-1 max-w-xs">
            <Search class="w-3.5 h-3.5 text-[var(--text-faint)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              placeholder="Search ticker, description, date..."
              bind:value={actSearch}
              class="input-clean w-full py-1.5 pl-8 pr-7 text-xs"
            />
            {#if actSearch}
              <button
                type="button"
                aria-label="Clear activity search"
                class="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--text-faint)] hover:text-[var(--text)]"
                onclick={() => (actSearch = '')}
              >
                <X class="w-3.5 h-3.5" />
              </button>
            {/if}
          </div>

          <div class="flex flex-wrap items-center gap-1 text-[11px] font-medium">
            {#each [
              ['all', 'All'],
              ['buy', 'Buys'],
              ['sell', 'Sells'],
              ['deposit', 'Deposits'],
              ['dividend', 'Dividends'],
              ['fee', 'Fees'],
            ] as [k, lbl] (k)}
              <button
                type="button"
                class="px-2.5 py-1 rounded-full transition-colors {actKindFilter === k
                  ? 'bg-[var(--text)] text-[var(--bg)]'
                  : 'surface-subtle text-[var(--text-muted)]'}"
                onclick={() => {
                  actKindFilter = k;
                  actLimit = 80;
                }}
              >
                {lbl}
              </button>
            {/each}
          </div>
        </div>

        {#if confirmClearBroker}
          <div class="inline-flex items-center gap-2 text-xs">
            <span class="text-[var(--danger)] font-medium">
              Clear {brokerFilter === 'all' ? 'all' : brokerFilter} activity?
            </span>
            <button
              type="button"
              class="px-2.5 py-1 rounded-full bg-[var(--danger)] text-white text-[11px] font-semibold"
              onclick={() => {
                vaultStore.clearInvestmentActivities(brokerFilter);
                confirmClearBroker = false;
                activeTab = 'dashboard';
              }}
            >
              Confirm
            </button>
            <button
              type="button"
              class="btn-ghost px-2 py-1 text-[11px]"
              onclick={() => (confirmClearBroker = false)}
            >
              Cancel
            </button>
          </div>
        {:else}
          <button
            type="button"
            class="btn-ghost px-2.5 py-1 text-xs text-[var(--danger)]"
            onclick={() => (confirmClearBroker = true)}
          >
            Clear {brokerFilter === 'all' ? 'All Activity' : brokerFilter}
          </button>
        {/if}
      </div>

      <div class="divide-y divide-[var(--border)]">
        {#each filteredActivityLog.slice(0, actLimit) as act (act.id)}
          <div class="px-4 py-2.5 flex items-center justify-between gap-3 text-xs">
            <div class="flex items-center gap-2.5 min-w-0">
              <span class="tabular text-[var(--text-muted)] w-[82px] shrink-0">{act.date}</span>
              <span class="text-[10px] font-semibold uppercase px-2 py-0.5 rounded-full surface-subtle text-[var(--text-muted)] shrink-0">
                {act.transCode}
              </span>
              <span class="font-semibold w-[56px] shrink-0">{act.ticker || '—'}</span>
              <span class="text-[var(--text-muted)] truncate">{act.name}</span>
            </div>
            <div class="flex items-center gap-3 shrink-0 tabular">
              {#if act.quantity > 0}
                <span class="text-[var(--text-faint)] hidden sm:inline">
                  {act.quantity.toLocaleString('en-US', { maximumFractionDigits: 4 })}
                  {#if act.price}
                    @ {formatMoney(act.price, act.currency)}
                  {/if}
                </span>
              {/if}
              <span class="font-semibold w-24 text-right {act.amount >= 0 ? 'text-[var(--accent)]' : ''}">
                {fmtSignedMoney(act.amount, act.currency)}
              </span>
              <button
                type="button"
                class="btn-ghost p-1 hover:text-[var(--danger)]"
                aria-label="Delete activity row"
                onclick={() => vaultStore.deleteInvestmentActivity(act.id)}
              >
                <Trash2 class="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        {:else}
          <div class="p-8 text-center text-xs text-[var(--text-muted)]">
            No brokerage activity matches this filter.
          </div>
        {/each}
      </div>

      {#if filteredActivityLog.length > actLimit}
        <div class="px-4 py-3 hairline-t bg-[var(--bg-subtle)]/50 flex items-center justify-between text-xs">
          <span class="text-[var(--text-muted)] tabular">
            Showing {actLimit} of {filteredActivityLog.length} events
          </span>
          <button
            type="button"
            class="surface px-3 py-1 rounded-full text-xs font-medium"
            onclick={() => (actLimit += 80)}
          >
            Show more
          </button>
        </div>
      {/if}
    </section>
  {/if}

  <!-- ====================================================================== -->
  <!-- MANUAL / INVESTMENT PDF HOLDINGS (ZERODHA, MF CAS, FIDELITY, MANUAL)   -->
  <!-- ====================================================================== -->
  {#if standaloneHoldings.length > 0}
    <section class="space-y-3">
      {#if hasActivities}
        <div class="flex items-center justify-between">
          <h2 class="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            Manual &amp; Statement PDF Holdings ({standaloneHoldings.length})
          </h2>
          <span class="text-xs font-semibold tabular">
            {formatMoney(standaloneSummary.marketValue, currency)}
          </span>
        </div>
      {:else if standaloneSummary.allocation.length > 0}
        <div class="surface rounded-2xl p-4 space-y-3">
          <div class="h-2.5 w-full rounded-full overflow-hidden flex gap-0.5 bg-[var(--bg-subtle)]">
            {#each standaloneSummary.allocation as seg}
              <div
                style={`width:${Math.max(2, seg.share)}%; background:${CLASS_COLORS[seg.assetClass] ?? '#71717A'}`}
                title={`${CLASS_LABELS[seg.assetClass] ?? seg.assetClass}: ${seg.share.toFixed(1)}%`}
              ></div>
            {/each}
          </div>
          <div class="flex flex-wrap gap-x-5 gap-y-1.5 text-xs">
            {#each standaloneSummary.allocation as seg}
              <div class="inline-flex items-center gap-1.5 tabular">
                <span class="w-2 h-2 rounded-full" style={`background:${CLASS_COLORS[seg.assetClass] ?? '#71717A'}`}></span>
                <span class="font-medium">{CLASS_LABELS[seg.assetClass] ?? seg.assetClass}</span>
                <span class="text-[var(--text-muted)]">{seg.share.toFixed(1)}%</span>
              </div>
            {/each}
          </div>
        </div>
      {/if}

      <div class="surface rounded-2xl divide-y divide-[var(--border)]">
        {#each standaloneHoldingRows as { h, pnl, pnlPct } (h.id)}
          <div class="px-4 py-3.5 flex items-center justify-between gap-3">
            <div class="min-w-0">
              <div class="flex items-center gap-2">
                <span class="text-sm font-semibold tracking-tight">{h.symbol}</span>
                <span class="text-[11px] px-2 py-0.5 rounded-full surface-subtle text-[var(--text-muted)]">
                  {CLASS_LABELS[h.assetClass] ?? h.assetClass}
                </span>
                <span class="text-[11px] text-[var(--text-faint)] hidden sm:inline">{h.broker}</span>
              </div>
              <div class="text-xs text-[var(--text-muted)] truncate mt-0.5">
                {h.name} · <span class="tabular">{h.quantity} units @ {formatMoney(h.currentPrice, h.currency)}</span>
              </div>
            </div>

            <div class="flex items-center gap-3 shrink-0">
              <div class="text-right tabular">
                <div class="text-sm font-semibold">{formatMoney(h.marketValue, h.currency)}</div>
                <div class="text-[11px] font-medium {pnl >= 0 ? 'text-[var(--accent)]' : 'text-[var(--danger)]'}">
                  {pnl >= 0 ? '+' : ''}{formatMoney(pnl, h.currency)} ({pnl >= 0 ? '+' : ''}{pnlPct.toFixed(1)}%)
                </div>
                {#if h.currency !== currency}
                  <div class="text-[10px] text-[var(--text-faint)]">
                    ≈ {formatMoney(convertCurrency(h.marketValue, h.currency, currency, prefs.usdToInrRate), currency)}
                  </div>
                {/if}
              </div>
              <button
                type="button"
                class="btn-ghost p-1.5 hover:text-[var(--danger)]"
                onclick={() => vaultStore.deleteHolding(h.id)}
                aria-label="Remove holding"
              >
                <Trash2 class="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        {/each}
      </div>
    </section>
  {:else if !hasActivities}
    <div class="surface-subtle rounded-2xl p-10 text-center">
      <p class="text-sm font-medium">Drop a Robinhood activity CSV or investment PDF to analyze your portfolio</p>
      <p class="text-xs text-[var(--text-muted)] mt-1 max-w-lg mx-auto">
        Import a Robinhood Account Activity CSV for full TWR, XIRR, drawdown, allocation, monthly returns, dividends &amp; P&amp;L analytics — or drop Indian MF CAS (CAMS/KFintech), Zerodha, Groww, Fidelity, Schwab, or Vanguard PDFs.
      </p>
      <button
        type="button"
        class="btn-primary mt-4 px-4 py-2 text-xs"
        onclick={() => (vaultStore.activeModule = 'ingest')}
      >
        Import Brokerage CSV / PDF
      </button>
    </div>
  {/if}

  <!-- ====================================================================== -->
  <!-- DETECTED BROKERAGE CONTRIBUTIONS (YTD) FROM BANK STATEMENTS            -->
  <!-- ====================================================================== -->
  {#if brokerageContributions.count > 0}
    <section class="surface rounded-2xl overflow-hidden">
      <div class="px-4 py-3 hairline-b bg-[var(--bg-subtle)] flex items-center justify-between gap-3">
        <div>
          <div class="text-xs font-semibold tracking-tight">
            Detected Brokerage Contributions ({ytdRange.label})
          </div>
          <p class="text-[11px] text-[var(--text-faint)] mt-0.5">
            Cash transferred from checking into brokerage accounts (tracked separately from spending)
          </p>
        </div>
        <div class="flex items-center gap-3 shrink-0">
          <div class="text-right tabular">
            <div class="text-sm font-semibold text-[#14B8A6]">
              {formatMoney(brokerageContributions.total, currency)}
            </div>
            <div class="text-[10px] text-[var(--text-faint)]">
              {brokerageContributions.count} deposits
            </div>
          </div>
          <button
            type="button"
            class="btn-ghost p-1.5"
            title="View all investment deposits in ledger"
            onclick={() => vaultStore.navigateToExpenses({ bucketId: 'investments', query: '' })}
          >
            <ArrowUpRight class="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      <div class="divide-y divide-[var(--border)]">
        {#each brokerageContributions.txs as tx (tx.id)}
          <div class="px-4 py-2.5 flex items-center justify-between gap-3 text-xs">
            <div class="min-w-0">
              <div class="font-medium truncate">{tx.merchant}</div>
              <div class="text-[11px] text-[var(--text-muted)] tabular">{tx.date} · {tx.source}</div>
            </div>
            <div class="font-semibold tabular text-[#14B8A6] shrink-0">
              {formatMoney(tx.amount, tx.currency)}
            </div>
          </div>
        {/each}
      </div>
    </section>
  {/if}
</div>
