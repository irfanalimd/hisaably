<script lang="ts">
  import {
    ArrowUpRight,
    Check,
    FileUp,
    Pencil,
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
  import PreciousMetalsPanel from '../components/investments/PreciousMetalsPanel.svelte';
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
  import type { AssetClass, Currency, InvestmentActivity } from '../lib/types';
  import { inferPortfolioAssetClass } from '../lib/parsers/portfolioSheetParser';
  import {
    convertCurrency,
    formatMoney,
    isInvestmentBucket,
    resolveDateRange,
    summarizePortfolio,
    toISODate,
  } from '../lib/vault/analytics';
  import { lookupHistoricalUsdInrRate } from '../lib/vault/marketPrices';
  import {
    analyzePortfolio,
    deriveHoldingsFromActivities,
    getRangeStartIndex,
    type PortfolioRangeKey,
  } from '../lib/vault/portfolioAnalytics';
  import { vaultStore } from '../lib/vault/store.svelte';

  vaultStore.registerHoldingsDeriver(deriveHoldingsFromActivities);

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
  const summaryBenchAhead = $derived((summaryBenchDiff ?? 0) >= 0);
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
      color: 'var(--info)',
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
      color: 'var(--info)',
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
      color: 'var(--info)',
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
    equity: SERIES_PALETTE[0],
    mutual_fund: SERIES_PALETTE[2],
    etf: SERIES_PALETTE[6],
    bond: SERIES_PALETTE[5],
    crypto: SERIES_PALETTE[3],
    cash: CASH_COLOR,
    other: OTHER_COLOR,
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

  const filteredInrMeta = $derived.by(() => {
    let totalInr = 0;
    let inrCount = 0;
    let totalBuys = 0;
    for (const a of activities) {
      if (brokerFilter !== 'all' && a.broker.toLowerCase() !== brokerFilter.toLowerCase()) continue;
      if (a.kind !== 'buy') continue;
      totalBuys++;
      if (typeof a.costInr === 'number' && a.costInr > 0) {
        totalInr += a.costInr;
        inrCount++;
      }
    }
    return {
      totalInr: Math.round(totalInr * 100) / 100,
      inrCount,
      totalBuys,
    };
  });

  const autoFxByActivityId = $derived.by(() => {
    const map = new Map<string, number>();
    if (currency !== 'INR') return map;
    for (const a of filteredActivityLog) {
      if (!a.costInr && a.kind === 'buy' && a.currency === 'USD') {
        const rate = lookupHistoricalUsdInrRate(vaultStore.marketPrices, a.date);
        if (rate !== null) map.set(a.id, rate);
      }
    }
    return map;
  });

  const showInrFxUi = $derived(
    currency === 'INR' ||
      filteredInrMeta.inrCount > 0 ||
      vaultStore.vault.holdings.some((h) => h.currency === 'INR') ||
      activities.some((a) => a.currency === 'INR'),
  );

  const existingTickerMeta = $derived.by(() => {
    const map = new Map<string, string>();
    for (const h of vaultStore.vault.holdings) {
      const sym = h.symbol.trim().toUpperCase();
      if (sym && h.name && h.name.toUpperCase() !== sym) map.set(sym, h.name);
    }
    for (const a of activities) {
      const sym = a.ticker.trim().toUpperCase();
      if (sym && a.name && a.name.toUpperCase() !== sym && !map.has(sym)) map.set(sym, a.name);
    }
    return map;
  });

  const defaultCustomPortfolio = $derived.by(() => {
    const custom = activityBrokers.filter((b) => b.toLowerCase() !== 'robinhood');
    return custom.length === 1 ? custom[0] : 'Personal Portfolio';
  });

  let showForm = $state(false);
  let addFormMode = $state<'trade' | 'holding'>('trade');

  // Log Trade (dated buy/sell lot) form state
  let tradeKind = $state<'buy' | 'sell'>('buy');
  let tradeDate = $state(toISODate(new Date()));
  let tradeSymbol = $state('');
  let tradeName = $state('');
  let tradeCurrency = $state<Currency>('USD');
  let tradePortfolio = $state('Personal Portfolio');
  let tradePaid = $state('');
  let tradePrice = $state('');
  let tradeShares = $state('');
  let tradeFxExpanded = $state(false);
  let tradeFxRate = $state('');
  let tradeCostInr = $state('');
  let tradeFxManual = $state(false);
  let tradeFxLoading = $state(false);
  let tradeFxAutoDate = $state('');
  let tradeFxReqId = 0;
  let tradeFormError = $state('');
  let wasFormOpen = false;

  // Inline Activity-tab editor state
  let editingActId = $state<string | null>(null);
  let editKind = $state<InvestmentActivity['kind']>('buy');
  let editDate = $state('');
  let editSymbol = $state('');
  let editName = $state('');
  let editCurrency = $state<Currency>('USD');
  let editPaid = $state('');
  let editPrice = $state('');
  let editShares = $state('');
  let editAmount = $state('');
  let editBroker = $state('');
  let editFxRate = $state('');
  let editCostInr = $state('');
  let editFxLoading = $state(false);
  let editFxSuggestedRate = $state<number | null>(null);
  let editError = $state('');
  let editFxReqId = 0;
  const isEditTrade = $derived(editKind === 'buy' || editKind === 'sell');

  $effect(() => {
    if (brokerFilter !== 'all' && !activityBrokers.includes(brokerFilter)) {
      brokerFilter = 'all';
    }
  });

  async function applyDayFxToNewTrade(dateIso: string, force = false) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateIso)) return;
    if (!force && tradeFxManual) return;
    const req = ++tradeFxReqId;
    tradeFxLoading = true;
    const rate = await vaultStore.lookupUsdInrRateForDate(dateIso);
    if (req !== tradeFxReqId) return;
    tradeFxLoading = false;
    if (rate !== null && (force || !tradeFxManual)) {
      tradeFxRate = rate.toFixed(2);
      tradeFxAutoDate = dateIso;
      if (force) tradeFxManual = false;
      const paid = Number(tradePaid);
      if (Number.isFinite(paid) && paid > 0) {
        tradeCostInr = (Math.round(paid * rate * 100) / 100).toFixed(2);
      }
    }
  }

  $effect(() => {
    if (showForm && !wasFormOpen) {
      tradePortfolio =
        brokerFilter !== 'all' && brokerFilter.toLowerCase() !== 'robinhood'
          ? brokerFilter
          : defaultCustomPortfolio;
      tradeFormError = '';
      tradeFxExpanded = currency === 'INR';
      tradeFxManual = false;
      tradeFxAutoDate = '';
      if (tradeCurrency === 'USD' && currency === 'INR') {
        void applyDayFxToNewTrade(tradeDate);
      }
    }
    wasFormOpen = showForm;
  });

  function onTradeSymbolInput() {
    tradeFormError = '';
    const sym = tradeSymbol.trim().toUpperCase();
    if (!tradeName.trim() && existingTickerMeta.has(sym)) {
      tradeName = existingTickerMeta.get(sym) ?? '';
    }
  }

  function onTradePaidInput(val: string) {
    tradeFormError = '';
    tradePaid = val;
    const paid = Number(val);
    const price = Number(tradePrice);
    const shares = Number(tradeShares);
    const fx = Number(tradeFxRate);
    if (Number.isFinite(paid) && paid > 0) {
      if (Number.isFinite(price) && price > 0) {
        tradeShares = (Math.round((paid / price) * 1_000_000) / 1_000_000).toString();
      } else if (Number.isFinite(shares) && shares > 0) {
        tradePrice = (Math.round((paid / shares) * 10000) / 10000).toString();
      }
      if (Number.isFinite(fx) && fx > 0) {
        tradeCostInr = (Math.round(paid * fx * 100) / 100).toFixed(2);
      }
    }
  }

  function onTradePriceInput(val: string) {
    tradeFormError = '';
    tradePrice = val;
    const paid = Number(tradePaid);
    const price = Number(val);
    const shares = Number(tradeShares);
    if (Number.isFinite(price) && price > 0) {
      if (Number.isFinite(paid) && paid > 0) {
        tradeShares = (Math.round((paid / price) * 1_000_000) / 1_000_000).toString();
      } else if (Number.isFinite(shares) && shares > 0) {
        tradePaid = (Math.round(price * shares * 100) / 100).toFixed(2);
        const fx = Number(tradeFxRate);
        if (Number.isFinite(fx) && fx > 0) {
          tradeCostInr = (Math.round(price * shares * fx * 100) / 100).toFixed(2);
        }
      }
    }
  }

  function onTradeSharesInput(val: string) {
    tradeFormError = '';
    tradeShares = val;
    const paid = Number(tradePaid);
    const price = Number(tradePrice);
    const shares = Number(val);
    if (Number.isFinite(shares) && shares > 0) {
      if (Number.isFinite(paid) && paid > 0) {
        tradePrice = (Math.round((paid / shares) * 10000) / 10000).toString();
      } else if (Number.isFinite(price) && price > 0) {
        tradePaid = (Math.round(price * shares * 100) / 100).toFixed(2);
        const fx = Number(tradeFxRate);
        if (Number.isFinite(fx) && fx > 0) {
          tradeCostInr = (Math.round(price * shares * fx * 100) / 100).toFixed(2);
        }
      }
    }
  }

  function onTradeFxInput(val: string) {
    tradeFxManual = true;
    tradeFxAutoDate = '';
    tradeFxRate = val;
    const fx = Number(val);
    const paid = Number(tradePaid);
    if (Number.isFinite(fx) && fx > 0 && Number.isFinite(paid) && paid > 0) {
      tradeCostInr = (Math.round(paid * fx * 100) / 100).toFixed(2);
    }
  }

  function onTradeCostInrInput(val: string) {
    tradeFxManual = true;
    tradeFxAutoDate = '';
    tradeCostInr = val;
    const inr = Number(val);
    const paid = Number(tradePaid);
    if (Number.isFinite(inr) && inr > 0 && Number.isFinite(paid) && paid > 0) {
      tradeFxRate = (Math.round((inr / paid) * 10000) / 10000).toString();
    }
  }

  function addTradeLot(e: SubmitEvent) {
    e.preventDefault();
    tradeFormError = '';
    const sym = tradeSymbol.trim().replace(/\s+/g, '').toUpperCase();
    if (!sym || !/^\d{4}-\d{2}-\d{2}$/.test(tradeDate)) return;

    let paid = Number(tradePaid);
    let price = Number(tradePrice);
    let shares = Number(tradeShares);
    if ((!Number.isFinite(shares) || shares <= 0) && paid > 0 && price > 0) {
      shares = paid / price;
    } else if ((!Number.isFinite(paid) || paid <= 0) && shares > 0 && price > 0) {
      paid = shares * price;
    } else if ((!Number.isFinite(price) || price <= 0) && paid > 0 && shares > 0) {
      price = paid / shares;
    }
    if (!Number.isFinite(paid) || paid <= 0 || !Number.isFinite(shares) || shares <= 0) {
      tradeFormError = 'Enter at least 2 of Total Paid, Price, and Shares.';
      return;
    }
    if (!Number.isFinite(price) || price <= 0) price = paid / shares;

    const cleanName = tradeName.trim() || existingTickerMeta.get(sym) || sym;
    const portfolioLabel = tradePortfolio.trim() || 'Personal Portfolio';
    const roundedPaid = Math.round(paid * 100) / 100;
    const roundedShares = Math.round(shares * 1_000_000) / 1_000_000;
    const roundedPrice = Math.round(price * 10000) / 10000;
    const rawFx = tradeCurrency === 'USD' ? Number(tradeFxRate) : NaN;
    const rawInr = tradeCurrency === 'USD' ? Number(tradeCostInr) : NaN;
    const fxRate = Number.isFinite(rawFx) && rawFx > 0 ? Math.round(rawFx * 10000) / 10000 : undefined;
    const costInr =
      Number.isFinite(rawInr) && rawInr > 0
        ? Math.round(rawInr * 100) / 100
        : fxRate
          ? Math.round(roundedPaid * fxRate * 100) / 100
          : undefined;

    const res = vaultStore.addInvestmentActivities([
      {
        date: tradeDate,
        kind: tradeKind,
        ticker: sym,
        name: cleanName,
        transCode: tradeKind.toUpperCase(),
        quantity: roundedShares,
        price: roundedPrice,
        amount: tradeKind === 'buy' ? -roundedPaid : roundedPaid,
        currency: tradeCurrency,
        broker: portfolioLabel,
        assetClass: inferPortfolioAssetClass(sym, cleanName),
        fxRate,
        costInr,
      },
    ]);

    if (res.added > 0) {
      vaultStore.showToast(
        `Logged ${tradeKind === 'buy' ? 'Buy' : 'Sell'} ${roundedShares.toLocaleString('en-US', { maximumFractionDigits: 4 })} ${sym} · ${formatMoney(roundedPaid, tradeCurrency)}`,
      );
    } else {
      vaultStore.showToast(`Already logged — skipped duplicate ${sym}`);
    }

    tradeSymbol = '';
    tradeName = '';
    tradePaid = '';
    tradePrice = '';
    tradeShares = '';
    tradeFxRate = '';
    tradeCostInr = '';
    tradeFxManual = false;
    tradeFxAutoDate = '';
    tradeFxLoading = false;
    tradeFxExpanded = false;
    tradeFormError = '';
    showForm = false;
  }

  async function refreshEditSuggestedFx(dateIso: string) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateIso)) {
      editFxSuggestedRate = null;
      return;
    }
    const req = ++editFxReqId;
    const rate = await vaultStore.lookupUsdInrRateForDate(dateIso);
    if (req !== editFxReqId) return;
    editFxSuggestedRate = rate;
  }

  async function applyDayFxToEdit() {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(editDate)) return;
    const req = ++editFxReqId;
    editFxLoading = true;
    editError = '';
    const rate = await vaultStore.lookupUsdInrRateForDate(editDate);
    if (req !== editFxReqId) return;
    editFxLoading = false;
    if (rate === null) {
      editError = 'Could not fetch USD/INR rate for that date. Enter it manually.';
      return;
    }
    editFxSuggestedRate = rate;
    editFxRate = rate.toFixed(2);
    const paid = Number(editPaid);
    if (Number.isFinite(paid) && paid > 0) {
      editCostInr = (Math.round(paid * rate * 100) / 100).toFixed(2);
    }
  }

  function startEditActivity(act: InvestmentActivity) {
    editingActId = act.id;
    editKind = act.kind;
    editDate = act.date;
    editSymbol = act.ticker || '';
    editName = act.name || '';
    editCurrency = act.currency;
    editPaid = Math.abs(act.amount) > 0 ? Math.abs(act.amount).toFixed(2) : '';
    editPrice = act.price !== undefined && act.price > 0 ? String(act.price) : '';
    editShares = act.quantity > 0 ? String(act.quantity) : '';
    editAmount = String(act.amount);
    editBroker = act.broker || 'Personal Portfolio';
    editFxRate = act.fxRate !== undefined && act.fxRate > 0 ? String(act.fxRate) : '';
    editCostInr = act.costInr !== undefined && act.costInr > 0 ? act.costInr.toFixed(2) : '';
    editFxSuggestedRate = null;
    editFxLoading = false;
    editError = '';
    if (
      act.currency === 'USD' &&
      (act.kind === 'buy' || act.kind === 'sell') &&
      (showInrFxUi || Boolean(act.fxRate) || Boolean(act.costInr))
    ) {
      void refreshEditSuggestedFx(act.date);
    }
  }

  function cancelEditActivity() {
    editingActId = null;
    editError = '';
    editFxReqId++;
    editFxLoading = false;
  }

  function onEditSymbolInput() {
    editError = '';
    const sym = editSymbol.trim().toUpperCase();
    if (!editName.trim() && existingTickerMeta.has(sym)) {
      editName = existingTickerMeta.get(sym) ?? '';
    }
  }

  function onEditPaidInput(val: string) {
    editError = '';
    editPaid = val;
    const paid = Number(val);
    const price = Number(editPrice);
    const shares = Number(editShares);
    const fx = Number(editFxRate);
    if (Number.isFinite(paid) && paid > 0) {
      if (Number.isFinite(price) && price > 0) {
        editShares = (Math.round((paid / price) * 1_000_000) / 1_000_000).toString();
      } else if (Number.isFinite(shares) && shares > 0) {
        editPrice = (Math.round((paid / shares) * 10000) / 10000).toString();
      }
      if (Number.isFinite(fx) && fx > 0) {
        editCostInr = (Math.round(paid * fx * 100) / 100).toFixed(2);
      }
    }
  }

  function onEditPriceInput(val: string) {
    editError = '';
    editPrice = val;
    const paid = Number(editPaid);
    const price = Number(val);
    const shares = Number(editShares);
    if (Number.isFinite(price) && price > 0) {
      if (Number.isFinite(paid) && paid > 0) {
        editShares = (Math.round((paid / price) * 1_000_000) / 1_000_000).toString();
      } else if (Number.isFinite(shares) && shares > 0) {
        editPaid = (Math.round(price * shares * 100) / 100).toFixed(2);
        const fx = Number(editFxRate);
        if (Number.isFinite(fx) && fx > 0) {
          editCostInr = (Math.round(price * shares * fx * 100) / 100).toFixed(2);
        }
      }
    }
  }

  function onEditSharesInput(val: string) {
    editError = '';
    editShares = val;
    const paid = Number(editPaid);
    const price = Number(editPrice);
    const shares = Number(val);
    if (Number.isFinite(shares) && shares > 0) {
      if (Number.isFinite(paid) && paid > 0) {
        editPrice = (Math.round((paid / shares) * 10000) / 10000).toString();
      } else if (Number.isFinite(price) && price > 0) {
        editPaid = (Math.round(price * shares * 100) / 100).toFixed(2);
        const fx = Number(editFxRate);
        if (Number.isFinite(fx) && fx > 0) {
          editCostInr = (Math.round(price * shares * fx * 100) / 100).toFixed(2);
        }
      }
    }
  }

  function onEditFxInput(val: string) {
    editFxRate = val;
    const fx = Number(val);
    const paid = Number(editPaid);
    if (Number.isFinite(fx) && fx > 0 && Number.isFinite(paid) && paid > 0) {
      editCostInr = (Math.round(paid * fx * 100) / 100).toFixed(2);
    }
  }

  function onEditCostInrInput(val: string) {
    editCostInr = val;
    const inr = Number(val);
    const paid = Number(editPaid);
    if (Number.isFinite(inr) && inr > 0 && Number.isFinite(paid) && paid > 0) {
      editFxRate = (Math.round((inr / paid) * 10000) / 10000).toString();
    }
  }

  function saveEditActivity(e: SubmitEvent) {
    e.preventDefault();
    if (!editingActId) return;
    editError = '';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(editDate)) {
      editError = 'Enter a valid date.';
      return;
    }

    const sym = editSymbol.trim().replace(/\s+/g, '').toUpperCase();
    const brokerLabel = editBroker.trim() || 'Personal Portfolio';

    if (editKind === 'buy' || editKind === 'sell') {
      if (!sym) {
        editError = 'Enter a ticker symbol.';
        return;
      }
      let paid = Number(editPaid);
      let price = Number(editPrice);
      let shares = Number(editShares);
      if ((!Number.isFinite(shares) || shares <= 0) && paid > 0 && price > 0) {
        shares = paid / price;
      } else if ((!Number.isFinite(paid) || paid <= 0) && shares > 0 && price > 0) {
        paid = shares * price;
      } else if ((!Number.isFinite(price) || price <= 0) && paid > 0 && shares > 0) {
        price = paid / shares;
      }
      if (!Number.isFinite(paid) || paid <= 0 || !Number.isFinite(shares) || shares <= 0) {
        editError = 'Enter at least 2 of Total Paid, Price, and Shares.';
        return;
      }
      if (!Number.isFinite(price) || price <= 0) price = paid / shares;

      const rawFx = editCurrency === 'USD' ? Number(editFxRate) : NaN;
      const rawInr = editCurrency === 'USD' ? Number(editCostInr) : NaN;
      const fxRate = editCurrency === 'USD' && Number.isFinite(rawFx) && rawFx > 0 ? rawFx : undefined;
      const costInr = editCurrency === 'USD' && Number.isFinite(rawInr) && rawInr > 0 ? rawInr : undefined;

      const ok = vaultStore.updateInvestmentActivity(editingActId, {
        date: editDate,
        kind: editKind,
        ticker: sym,
        name: editName.trim() || sym,
        currency: editCurrency,
        broker: brokerLabel,
        quantity: shares,
        price,
        amount: editKind === 'buy' ? -Math.abs(paid) : Math.abs(paid),
        fxRate,
        costInr,
      });
      if (ok) {
        vaultStore.showToast(`Updated ${sym}`);
      }
    } else {
      const amt = Number(editAmount);
      if (!Number.isFinite(amt)) {
        editError = 'Enter a valid amount.';
        return;
      }
      const rawShares = Number(editShares);
      const ok = vaultStore.updateInvestmentActivity(editingActId, {
        date: editDate,
        ticker: sym,
        name: editName.trim() || sym || editKind,
        currency: editCurrency,
        broker: brokerLabel,
        amount: amt,
        quantity:
          (editKind === 'split' || editKind === 'shares_in') && Number.isFinite(rawShares)
            ? rawShares
            : undefined,
      });
      if (ok) {
        vaultStore.showToast(`Updated ${sym || editKind}`);
      }
    }

    cancelEditActivity();
  }

  // Holding snapshot form state (preserved intact)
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

  const metalLotCount = $derived((vaultStore.vault.preciousMetalLots ?? []).length);

  function switchInvestmentsSection(section: 'market' | 'metals') {
    vaultStore.investmentsSection = section;
    if (section === 'metals') {
      void vaultStore.refreshLiveMarketPrices({ force: false, includeMetals: true });
    }
  }

  function formatRatio(v: number | null | undefined): string {
    return v === null || v === undefined || !Number.isFinite(v) ? '—' : v.toFixed(2);
  }
</script>

<div class="space-y-6">
  <!-- Always-visible Investments sub-tabs: Stocks & Market | Precious Metals -->
  <div class="flex flex-wrap items-center justify-between gap-3">
    <div
      class="inline-flex h-9 items-center rounded-lg seg-track p-0.5 text-xs font-medium"
      role="tablist"
      aria-label="Investments sections"
    >
      <button
        type="button"
        role="tab"
        aria-selected={vaultStore.investmentsSection === 'market'}
        class="h-full px-3.5 rounded-md seg-tab {vaultStore.investmentsSection === 'market'
          ? 'seg-tab-active'
          : ''}"
        onclick={() => switchInvestmentsSection('market')}
      >
        Stocks &amp; Market
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={vaultStore.investmentsSection === 'metals'}
        class="h-full px-3.5 rounded-md seg-tab inline-flex items-center gap-1.5 {vaultStore.investmentsSection === 'metals'
          ? 'seg-tab-active'
          : ''}"
        onclick={() => switchInvestmentsSection('metals')}
      >
        <span>Precious Metals</span>
        {#if metalLotCount > 0}
          <span
            class="text-[10px] tabular px-1.5 py-0.5 rounded {vaultStore.investmentsSection === 'metals'
              ? 'bg-[var(--bg)]/70 dark:bg-[#1b1e24] text-[var(--text)]'
              : 'bg-[var(--bg-subtle)] text-[var(--text-muted)]'}"
          >
            {metalLotCount}
          </span>
        {/if}
      </button>
    </div>
  </div>

  {#if vaultStore.investmentsSection === 'metals'}
    <PreciousMetalsPanel />
  {:else}
  <!-- Top Header + Actions -->
  <div class="flex flex-wrap items-center justify-between gap-4">
    <div>
      <div class="inline-flex flex-wrap items-center gap-2 text-xs text-[var(--text-muted)]">
        <span class="font-medium text-[var(--text)]">Investments</span>
        {#if analysis}
          <span class="text-[var(--text-faint)]">·</span>
          {#if analysis.hasLivePrices}
            <span>Prices as of <strong class="text-[var(--text)] font-medium">{fmtShortDate(analysis.asOf)}</strong></span>
          {:else}
            <span>Through <strong class="text-[var(--text)] font-medium">{fmtShortDate(analysis.dataThrough)}</strong></span>
          {/if}
        {/if}
        {#if hasMarketPositions}
          {#if marketRefreshing}
            <span class="inline-flex items-center gap-1.5 rounded-md bg-[var(--bg-subtle)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--text-muted)]">
              <span class="w-1.5 h-1.5 rounded-full bg-[var(--accent)] animate-pulse"></span>
              Updating…
            </span>
          {:else if marketUpdatedLabel && vaultStore.marketRefreshState !== 'error'}
            <span
              class="inline-flex items-center gap-1.5 rounded-md bg-[var(--accent-soft)] px-2.5 py-0.5 text-[11px] font-medium"
              style="color: color-mix(in srgb, var(--accent) 72%, var(--text))"
              title={`Public ticker quotes updated ${vaultStore.lastMarketRefreshAt} — share counts & balances stay 100% E2EE`}
            >
              <span class="w-1.5 h-1.5 rounded-full bg-[var(--accent)]"></span>
              Live · {marketUpdatedLabel}
            </span>
          {:else if vaultStore.marketRefreshState === 'error'}
            <span
              class="inline-flex items-center gap-1.5 rounded-md bg-[var(--bg-subtle)] px-2.5 py-0.5 text-[11px] text-[var(--text-faint)]"
              title={vaultStore.lastMarketError || 'Market quotes temporarily unreachable — using cached/local marks'}
            >
              <span class="w-1.5 h-1.5 rounded-full bg-[var(--text-faint)]"></span>
              Cached
            </span>
          {/if}
        {/if}
        {#if analysis?.fxSummary && currency === 'INR'}
          <span class="text-[var(--text-faint)]">·</span>
          <span
            class="tabular"
            title={analysis.fxSummary.spotIsLive
              ? `Current valuation uses live USD/INR (INR=X)${analysis.fxSummary.spotAsOf ? ` as of ${fmtShortDate(analysis.fxSummary.spotAsOf)}` : ''}; purchase cost uses each buy date's actual INR paid or historical USD/INR.`
              : "Using Settings USD/INR rate (live INR=X unavailable); purchase cost uses each buy date's saved INR paid."}
          >
            USD/INR ₹{analysis.fxSummary.spotRate.toFixed(2)}
          </span>
        {/if}
      </div>
      <datalist id="hisaably-trade-tickers">
        {#each Array.from(existingTickerMeta.keys()) as sym (sym)}
          <option value={sym}>{existingTickerMeta.get(sym)}</option>
        {/each}
      </datalist>

      {#if !analysis}
        <h1 class="text-4xl hero-num mt-1.5">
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
        <div class="inline-flex h-8 items-center rounded-lg bg-[var(--bg-subtle)] border border-[var(--border)] p-0.5 text-xs font-medium">
          <button
            type="button"
            class="h-full px-3 rounded-md transition-colors duration-120 {activeTab === 'dashboard'
              ? 'bg-[var(--bg-elevated)] text-[var(--text)] shadow-[var(--shadow-surface)]'
              : 'text-[var(--text-muted)] hover:text-[var(--text)]'}"
            onclick={() => (activeTab = 'dashboard')}
          >
            Analytics
          </button>
          <button
            type="button"
            class="h-full px-3 rounded-md transition-colors duration-120 {activeTab === 'activity'
              ? 'bg-[var(--bg-elevated)] text-[var(--text)] shadow-[var(--shadow-surface)]'
              : 'text-[var(--text-muted)] hover:text-[var(--text)]'}"
            onclick={() => (activeTab = 'activity')}
          >
            Activity ({activities.length})
          </button>
        </div>
      {/if}

      {#if hasMarketPositions}
        <button
          type="button"
          class="btn-ghost h-8 px-3 rounded-lg border border-[var(--border)] bg-[var(--bg-elevated)] text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-60"
          onclick={refreshPricesNow}
          disabled={marketRefreshing}
          title={vaultStore.marketRefreshState === 'error'
            ? vaultStore.lastMarketError || 'Retry fetching live market prices'
            : 'Refresh live market prices (auto-updates once daily)'}
        >
          <RefreshCw class="w-3.5 h-3.5 text-[var(--accent)] {marketRefreshing ? 'animate-spin' : ''}" />
          Refresh
        </button>
      {/if}

      <button
        type="button"
        class="btn-ghost h-8 px-3.5 rounded-lg border border-[var(--border)] bg-[var(--bg-elevated)] text-xs font-medium inline-flex items-center gap-1.5"
        onclick={() => (vaultStore.activeModule = 'ingest')}
      >
        <FileUp class="w-3.5 h-3.5 text-[var(--accent)]" />
        Import
      </button>

      <button
        type="button"
        class="btn-primary h-8 px-3.5 text-xs inline-flex items-center gap-1.5"
        onclick={() => (showForm = !showForm)}
      >
        <Plus class="w-3.5 h-3.5" />
        Add
      </button>
    </div>
  </div>

  <!-- Optional Broker Filter Bar (when multiple brokerage CSVs exist) -->
  {#if activityBrokers.length > 1}
    <div class="flex flex-wrap items-center gap-1.5 text-xs -mt-2">
      <button
        type="button"
        class="px-3 py-1 rounded-lg font-medium transition-colors duration-120 {brokerFilter === 'all'
          ? 'bg-[var(--btn-primary-bg)] text-[var(--btn-primary-text)]'
          : 'bg-[var(--bg-subtle)] text-[var(--text-muted)] hover:text-[var(--text)]'}"
        onclick={() => (brokerFilter = 'all')}
      >
        All Brokerages
      </button>
      {#each activityBrokers as b (b)}
        <button
          type="button"
          class="px-3 py-1 rounded-lg font-medium transition-colors duration-120 {brokerFilter === b
            ? 'bg-[var(--btn-primary-bg)] text-[var(--btn-primary-text)]'
            : 'bg-[var(--bg-subtle)] text-[var(--text-muted)] hover:text-[var(--text)]'}"
          onclick={() => (brokerFilter = b)}
        >
          {b}
        </button>
      {/each}
    </div>
  {/if}

  <!-- Manual Add Form (Log Trade | Holding Snapshot) -->
  {#if showForm}
    <div class="surface rounded-xl p-4 space-y-3.5">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="inline-flex rounded-full surface-subtle p-0.5 text-xs font-semibold">
          <button
            type="button"
            class="px-3 py-1 rounded-full transition-colors {addFormMode === 'trade'
              ? 'bg-[var(--bg-elevated)] text-[var(--text)] shadow-xs'
              : 'text-[var(--text-muted)] hover:text-[var(--text)]'}"
            onclick={() => (addFormMode = 'trade')}
          >
            Log Trade
          </button>
          <button
            type="button"
            class="px-3 py-1 rounded-full transition-colors {addFormMode === 'holding'
              ? 'bg-[var(--bg-elevated)] text-[var(--text)] shadow-xs'
              : 'text-[var(--text-muted)] hover:text-[var(--text)]'}"
            onclick={() => (addFormMode = 'holding')}
          >
            Holding Snapshot
          </button>
        </div>

        <button
          type="button"
          class="btn-ghost p-1 text-[var(--text-muted)] hover:text-[var(--text)]"
          onclick={() => (showForm = false)}
          aria-label="Close add form"
        >
          <X class="w-4 h-4" />
        </button>
      </div>

      {#if addFormMode === 'trade'}
        <form onsubmit={addTradeLot} class="space-y-3">
          <div class="grid grid-cols-2 sm:grid-cols-6 gap-2.5">
            <div class="inline-flex rounded-full surface-subtle p-0.5 text-xs font-semibold h-[36px]">
              <button
                type="button"
                class="flex-1 rounded-full transition-colors {tradeKind === 'buy'
                  ? 'bg-[var(--bg-elevated)] text-[var(--info)] shadow-xs'
                  : 'text-[var(--text-muted)]'}"
                onclick={() => (tradeKind = 'buy')}
              >
                Buy
              </button>
              <button
                type="button"
                class="flex-1 rounded-full transition-colors {tradeKind === 'sell'
                  ? 'bg-[var(--bg-elevated)] text-[var(--warning)] shadow-xs'
                  : 'text-[var(--text-muted)]'}"
                onclick={() => (tradeKind = 'sell')}
              >
                Sell
              </button>
            </div>
            <input
              type="date"
              class="input-clean text-xs tabular"
              aria-label="Trade date"
              bind:value={tradeDate}
              onchange={() => {
                if (tradeCurrency === 'USD' && currency === 'INR' && !tradeFxManual) {
                  void applyDayFxToNewTrade(tradeDate);
                }
              }}
              required
            />
            <input
              type="text"
              list="hisaably-trade-tickers"
              class="input-clean text-xs uppercase"
              placeholder="Symbol (AAPL, VGT)"
              aria-label="Ticker symbol"
              bind:value={tradeSymbol}
              oninput={onTradeSymbolInput}
              required
            />
            <input
              type="text"
              class="input-clean text-xs sm:col-span-2"
              placeholder="Company / ETF name (optional)"
              aria-label="Security name"
              bind:value={tradeName}
            />
            <select
              class="input-clean text-xs"
              aria-label="Trade currency"
              bind:value={tradeCurrency}
              onchange={() => {
                if (tradeCurrency === 'USD' && currency === 'INR' && !tradeFxManual) {
                  void applyDayFxToNewTrade(tradeDate);
                }
              }}
            >
              <option value="USD">$ USD</option>
              <option value="INR">₹ INR</option>
            </select>
          </div>

          <div class="grid grid-cols-2 sm:grid-cols-6 gap-2.5 items-center">
            <input
              type="number"
              inputmode="decimal"
              step="0.01"
              min="0.01"
              class="input-clean text-xs text-right tabular font-semibold"
              placeholder={tradeKind === 'buy' ? 'Total Paid' : 'Total Received'}
              aria-label="Total paid"
              value={tradePaid}
              oninput={(e) => onTradePaidInput(e.currentTarget.value)}
            />
            <input
              type="number"
              inputmode="decimal"
              step="0.0001"
              min="0.0001"
              class="input-clean text-xs text-right tabular"
              placeholder={tradeKind === 'buy' ? 'Buy Price' : 'Sell Price'}
              aria-label="Unit price"
              value={tradePrice}
              oninput={(e) => onTradePriceInput(e.currentTarget.value)}
            />
            <input
              type="number"
              inputmode="decimal"
              step="0.000001"
              min="0.000001"
              class="input-clean text-xs text-right tabular"
              placeholder="Shares"
              aria-label="Shares"
              value={tradeShares}
              oninput={(e) => onTradeSharesInput(e.currentTarget.value)}
            />
            <input
              type="text"
              class="input-clean text-xs sm:col-span-2"
              placeholder="Portfolio (Personal Portfolio)"
              aria-label="Portfolio name"
              bind:value={tradePortfolio}
            />
            <button type="submit" class="btn-primary text-xs py-2 col-span-2 sm:col-span-1">
              Save {tradeKind === 'buy' ? 'Buy' : 'Sell'}
            </button>
          </div>

          <div class="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--text-muted)]">
            <span>Enter any 2 of Total Paid, Price, and Shares — the 3rd fills in automatically.</span>
            {#if tradeCurrency === 'USD' && showInrFxUi}
              <button
                type="button"
                class="font-medium hover:text-[var(--text)] transition-colors"
                onclick={() => (tradeFxExpanded = !tradeFxExpanded)}
              >
                {tradeFxExpanded ? 'Hide INR FX cost' : '+ INR FX Cost'}
              </button>
            {/if}
          </div>

          {#if tradeFormError}
            <p class="text-xs text-[var(--danger)]">{tradeFormError}</p>
          {/if}

          {#if tradeCurrency === 'USD' && showInrFxUi && tradeFxExpanded}
            <div class="flex flex-wrap items-center gap-2.5 pt-1">
              <input
                type="number"
                inputmode="decimal"
                step="0.0001"
                min="1"
                class="input-clean text-xs text-right tabular w-36"
                placeholder="USD-INR rate (opt)"
                aria-label="USD-INR rate"
                value={tradeFxRate}
                oninput={(e) => onTradeFxInput(e.currentTarget.value)}
              />
              <input
                type="number"
                inputmode="decimal"
                step="0.01"
                min="1"
                class="input-clean text-xs text-right tabular w-40"
                placeholder="Paid in INR (opt)"
                aria-label="Paid in INR"
                value={tradeCostInr}
                oninput={(e) => onTradeCostInrInput(e.currentTarget.value)}
              />
              <button
                type="button"
                class="btn-ghost px-2.5 py-1.5 border border-[var(--border)] text-[11px] font-medium disabled:opacity-60"
                disabled={tradeFxLoading || !tradeDate}
                onclick={() => void applyDayFxToNewTrade(tradeDate, true)}
              >
                {tradeFxLoading ? 'Fetching rate…' : `Use ${fmtShortDate(tradeDate)} rate`}
              </button>
              {#if tradeFxAutoDate === tradeDate && !tradeFxManual && tradeFxRate}
                <span class="text-[11px] text-[var(--text-faint)]">
                  Auto-filled from INR=X for {fmtShortDate(tradeDate)}
                </span>
              {/if}
            </div>
          {/if}
        </form>
      {:else}
        <form onsubmit={addHolding} class="grid grid-cols-2 sm:grid-cols-6 gap-3">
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
          <input type="number" inputmode="decimal" step="0.0001" class="input-clean text-xs tabular" placeholder="Qty / Units" bind:value={quantity} required />
          <input type="number" inputmode="decimal" step="0.01" class="input-clean text-xs tabular" placeholder="Avg Cost" bind:value={avgCost} />
          <input type="number" inputmode="decimal" step="0.01" class="input-clean text-xs tabular" placeholder="Current Price" bind:value={currentPrice} required />
          <button type="submit" class="btn-primary text-xs py-2 col-span-2 sm:col-span-3">Save Holding</button>
        </form>
      {/if}
    </div>
  {/if}

  <!-- ====================================================================== -->
  <!-- ROBINHOOD / BROKERAGE CSV PORTFOLIO ANALYTICS DASHBOARD                -->
  <!-- ====================================================================== -->
  {#if analysis && activeTab === 'dashboard'}
    <!-- Hero Value + 6 KPI Tiles -->
    <section class="surface rounded-xl overflow-hidden grid grid-cols-1 lg:grid-cols-[minmax(285px,1fr)_2fr]">
      <div class="p-6 flex flex-col gap-3.5 border-b lg:border-b-0 lg:border-r border-[var(--border)]">
        <div class="text-xs font-medium text-[var(--text-muted)]">Total portfolio value</div>
        <div class="text-4xl sm:text-[46px] hero-num leading-none">
          {formatMoney(analysis.summary.value, currency)}
        </div>
        <div class="space-y-1.5 text-xs tabular pt-0.5">
          <div class="flex items-baseline gap-2.5">
            <span class="text-[var(--text-faint)] w-14">{analysis.hasLivePrices ? 'Today' : 'Latest'}</span>
            <span class={analysis.summary.dayChange >= 0 ? 'font-semibold text-[var(--accent)]' : 'font-semibold text-[var(--danger)]'}>
              <span class="privacy-val">{fmtSignedMoney(analysis.summary.dayChange, currency)}</span> ({fmtSignedPct(analysis.summary.dayPct, 2)})
            </span>
          </div>
          <div class="flex items-baseline gap-2.5">
            <span class="text-[var(--text-faint)] w-14">All time</span>
            <span class={analysis.summary.totalGain >= 0 ? 'font-semibold text-[var(--accent)]' : 'font-semibold text-[var(--danger)]'}>
              <span class="privacy-val">{fmtSignedMoney(analysis.summary.totalGain, currency)}</span> ({fmtSignedPct(analysis.summary.totalGainPct)})
            </span>
          </div>
        </div>

        {#if analysis.summary.benchValue !== null && summaryBenchDiff !== null && analysis.benchmarkLabel}
          <div
            class="mt-auto rounded-xl px-3.5 py-2.5 text-xs leading-relaxed {summaryBenchAhead ? 'bg-[var(--accent-soft)]' : 'bg-[var(--danger-soft)]'}"
            style={`color: color-mix(in srgb, ${summaryBenchAhead ? 'var(--accent)' : 'var(--danger)'} 58%, var(--text))`}
          >
            Same deposits in {analysis.benchmarkLabel}:
            <strong class="font-semibold tabular text-[var(--text)] privacy-val">{formatMoney(analysis.summary.benchValue, currency)}</strong>
            ·
            <strong class="font-semibold tabular {summaryBenchAhead ? 'text-[var(--accent)]' : 'text-[var(--danger)]'}">
              {summaryBenchAhead ? 'ahead ' : 'behind '}<span class="privacy-val">{formatMoney(Math.abs(summaryBenchDiff), currency)}</span>
            </strong>
          </div>
        {:else}
          <div
            class="mt-auto rounded-xl bg-[var(--accent-soft)] px-3.5 py-2.5 text-xs leading-relaxed"
            style="color: color-mix(in srgb, var(--accent) 58%, var(--text))"
          >
            <span class="inline-flex items-center gap-1.5 font-semibold text-[var(--text)]">
              <ShieldCheck class="w-3.5 h-3.5 text-[var(--accent)]" />
              Client-side E2EE valuation
            </span>
            · only ticker symbols are fetched.
          </div>
        {/if}
      </div>

      <!-- 6 KPI Tiles -->
      <div class="grid grid-cols-2 sm:grid-cols-3 gap-px bg-[var(--border)]">
        <div class="bg-[var(--bg-elevated)] p-3.5 sm:p-6 min-w-0">
          <div class="text-[11.5px] font-medium text-[var(--text-muted)]">Net deposits</div>
          <div class="text-[18px] sm:text-[22px] font-semibold tabular tracking-[-0.02em] leading-tight mt-1.5 truncate privacy-val">{formatMoney(analysis.summary.netInvested, currency, { decimals: 0 })}</div>
          <div
            class="text-[11px] text-[var(--text-faint)] mt-1 tabular truncate"
            title={currency === 'INR' && analysis.fxSummary?.usedHistoricalCost
              ? `Cost basis uses purchase-day INR (${analysis.fxSummary.explicitInrCount} saved${analysis.fxSummary.marketFxCount > 0 ? `, ${analysis.fxSummary.marketFxCount} historical market FX` : ''}${analysis.fxSummary.fallbackFxCount > 0 ? `, ${analysis.fxSummary.fallbackFxCount} Settings rate` : ''}). Current value uses ₹${analysis.fxSummary.spotRate.toFixed(2)}/$.`
              : undefined}
          >
            {#if currency === 'INR' && analysis.fxSummary?.usedHistoricalCost}
              <span class="privacy-val">{formatMoney(analysis.fxSummary.totalUsdNetInvested, 'USD', { decimals: 0 })}</span>{#if analysis.fxSummary.weightedAvgBuyFx} · avg ₹{analysis.fxSummary.weightedAvgBuyFx.toFixed(2)}/${/if}{#if analysis.summary.cash > 0.01} · <span class="privacy-val">{formatMoney(analysis.summary.cash, currency)}</span> cash{/if}
            {:else if filteredInrMeta.totalInr > 0}
              Actual INR paid: <span class="privacy-val">{formatMoney(filteredInrMeta.totalInr, 'INR', { decimals: 0 })}</span>{#if filteredInrMeta.inrCount < filteredInrMeta.totalBuys} ({filteredInrMeta.inrCount}/{filteredInrMeta.totalBuys} buys){/if}{#if analysis.summary.cash > 0.01} · <span class="privacy-val">{formatMoney(analysis.summary.cash, currency)}</span> cash{/if}
            {:else}
              <span class="privacy-val">{formatMoney(analysis.summary.cash, currency)}</span> cash
            {/if}
          </div>
        </div>

        <div class="bg-[var(--bg-elevated)] p-3.5 sm:p-6 min-w-0">
          <div class="text-[11.5px] font-medium text-[var(--text-muted)]">Unrealized gain</div>
          <div class="text-[18px] sm:text-[22px] font-semibold tabular tracking-[-0.02em] leading-tight mt-1.5 truncate privacy-val {analysis.summary.unrealized >= 0 ? 'text-[var(--accent)]' : 'text-[var(--danger)]'}">
            {fmtSignedMoney(analysis.summary.unrealized, currency)}
          </div>
          <div class="text-[11px] text-[var(--text-faint)] mt-1 tabular">
            {analysis.summary.positions} open
          </div>
        </div>

        <div class="bg-[var(--bg-elevated)] p-3.5 sm:p-6 min-w-0">
          <div class="text-[11.5px] font-medium text-[var(--text-muted)]">Realized gain</div>
          <div class="text-[18px] sm:text-[22px] font-semibold tabular tracking-[-0.02em] leading-tight mt-1.5 truncate privacy-val {analysis.summary.realized >= 0 ? 'text-[var(--accent)]' : 'text-[var(--danger)]'}">
            {fmtSignedMoney(analysis.summary.realized, currency)}
          </div>
          <div class="text-[11px] text-[var(--text-faint)] mt-1">Closed trades</div>
        </div>

        <div class="bg-[var(--bg-elevated)] p-3.5 sm:p-6 min-w-0">
          <div class="text-[11.5px] font-medium text-[var(--text-muted)]">Time-weighted return</div>
          <div class="text-[18px] sm:text-[22px] font-semibold tabular tracking-[-0.02em] leading-tight mt-1.5 truncate {analysis.summary.twr >= 0 ? 'text-[var(--accent)]' : 'text-[var(--danger)]'}">
            {fmtSignedPct(analysis.summary.twr)}
          </div>
          <div class="text-[11px] text-[var(--text-faint)] mt-1 tabular truncate">
            {#if analysis.summary.benchTwr !== null && analysis.benchmarkLabel}
              {analysis.benchmarkLabel} {fmtSignedPct(analysis.summary.benchTwr)}
            {:else}
              Excludes deposits
            {/if}
          </div>
        </div>

        <div class="bg-[var(--bg-elevated)] p-3.5 sm:p-6 min-w-0">
          <div class="text-[11.5px] font-medium text-[var(--text-muted)]">Annualized return</div>
          <div class="text-[18px] sm:text-[22px] font-semibold tabular tracking-[-0.02em] leading-tight mt-1.5 truncate {(analysis.summary.xirr ?? 0) >= 0 ? 'text-[var(--accent)]' : 'text-[var(--danger)]'}">
            {fmtSignedPct(analysis.summary.xirr)}
          </div>
          <div class="text-[11px] text-[var(--text-faint)] mt-1">XIRR</div>
        </div>

        <div class="bg-[var(--bg-elevated)] p-3.5 sm:p-6 min-w-0">
          <div class="text-[11.5px] font-medium text-[var(--text-muted)]">Dividends</div>
          <div class="text-[18px] sm:text-[22px] font-semibold tabular tracking-[-0.02em] leading-tight mt-1.5 truncate privacy-val">
            {formatMoney(analysis.summary.dividends + analysis.summary.divtax, currency)}
          </div>
          <div class="text-[11px] text-[var(--text-faint)] mt-1 tabular truncate">
            <span class="privacy-val">{formatMoney(analysis.summary.dividends, currency)}</span> gross · −<span class="privacy-val">{formatMoney(Math.abs(analysis.summary.divtax), currency)}</span> tax
          </div>
        </div>
      </div>
    </section>

    <!-- PERFORMANCE SECTION -->
    {#if rangeSlice}
      <div class="space-y-4">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <h2 class="text-[15px] font-semibold tracking-[-0.015em] text-[var(--text)]">
          Performance
        </h2>
        <div class="inline-flex rounded-full seg-track p-0.5 text-[11px] font-medium" role="group" aria-label="Time range">
          {#each RANGES as r (r)}
            <button
              type="button"
              aria-pressed={range === r}
              class="px-2.5 py-1 rounded-full seg-tab {range === r ? 'seg-tab-active' : ''}"
              onclick={() => (range = r)}
            >
              {r}
            </button>
          {/each}
        </div>
      </div>

      <!-- Portfolio Value Chart -->
      <section class="surface rounded-xl p-5 space-y-3">
        <div class="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h3 class="text-sm font-semibold tracking-tight">Portfolio value</h3>
            <p class="text-xs text-[var(--text-muted)] mt-0.5 tabular">
              {#if valHoverIdx !== null && rangeSlice.dates[valHoverIdx]}
                <strong class="text-[var(--text)]">{fmtShortDate(rangeSlice.dates[valHoverIdx])}</strong>
                · Value <strong class="text-[var(--text)] privacy-val">{formatMoney(rangeSlice.value[valHoverIdx], currency)}</strong>
                · Deposits <span class="privacy-val">{formatMoney(rangeSlice.invested[valHoverIdx], currency)}</span>
                {#if rangeSlice.benchValue[valHoverIdx] !== null}
                  · {analysis.benchmarkLabel} <span class="privacy-val">{formatMoney(rangeSlice.benchValue[valHoverIdx]!, currency)}</span>
                {/if}
                · Gain
                <strong class="privacy-val {rangeSlice.value[valHoverIdx] - rangeSlice.invested[valHoverIdx] >= 0 ? 'text-[var(--accent)]' : 'text-[var(--danger)]'}">
                  {fmtSignedMoney(rangeSlice.value[valHoverIdx] - rangeSlice.invested[valHoverIdx], currency)}
                </strong>
              {:else if range === 'ALL'}
                Since {fmtShortDate(analysis.firstDate)}
              {:else}
                <span class="privacy-val {rangeSlice.periodGain >= 0 ? 'text-[var(--accent)] font-medium' : 'text-[var(--danger)] font-medium'}">
                  {fmtSignedMoney(rangeSlice.periodGain, currency)}
                </span>
                market gain
              {/if}
            </p>
          </div>

          <div class="flex flex-wrap items-center gap-3 text-[11.5px] text-[var(--text-muted)]">
            <span class="inline-flex items-center gap-1.5">
              <span class="w-3 h-0.5 rounded-full bg-[var(--info)]"></span>
              Portfolio
            </span>
            <span class="inline-flex items-center gap-1.5">
              <span class="w-3 h-0.5 rounded-full bg-[var(--text-faint)]"></span>
              Deposits
            </span>
            {#if analysis.hasBenchmark}
              <span class="inline-flex items-center gap-1.5">
                <span class="w-3 h-0.5 rounded-full" style={`background:${SERIES_PALETTE[1]}`}></span>
                {analysis.benchmarkLabel}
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
        <section class="surface rounded-xl p-5 space-y-3">
          <div class="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h3 class="text-sm font-semibold tracking-tight">
                {analysis.hasBenchmark ? `Return vs ${analysis.benchmarkLabel}` : 'Time-weighted return'}
              </h3>
              <p class="text-xs text-[var(--text-muted)] mt-0.5">Time-weighted</p>
            </div>
            <div class="flex items-center gap-3 text-xs tabular">
              <span class="inline-flex items-center gap-1.5">
                <span class="w-2.5 h-0.5 rounded-full bg-[var(--info)]"></span>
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

        <section class="surface rounded-xl p-5 space-y-3">
          <div class="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h3 class="text-sm font-semibold tracking-tight">Drawdown</h3>
              <p class="text-xs text-[var(--text-muted)] mt-0.5">Below peak</p>
            </div>
            <div class="flex items-center gap-3 text-xs tabular">
              <span class="inline-flex items-center gap-1.5">
                <span class="w-2.5 h-0.5 rounded-full bg-[var(--info)]"></span>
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

      </div>

      <!-- COMPOSITION SECTION -->
      <div class="space-y-4">
        <h2 class="text-[15px] font-semibold tracking-[-0.015em] text-[var(--text)]">
          Composition &amp; flows
        </h2>

      <div class="grid grid-cols-1 lg:grid-cols-[2fr_3fr] gap-4">
        <section class="surface rounded-xl p-5 space-y-3">
          <div>
            <h3 class="text-sm font-semibold tracking-tight">Allocation</h3>
            <p class="text-xs text-[var(--text-muted)] mt-0.5">
              {analysis.summary.positions} open{analysis.summary.cash > 0.5 ? ' + cash' : ''}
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

        <section class="surface rounded-xl p-5 space-y-3">
          <h3 class="text-sm font-semibold tracking-tight">Value by holding</h3>
          <StackedHoldingsChart
            dates={rangeSlice.dates}
            layers={stackedLayers}
            {currency}
            height={260}
          />
        </section>
      </div>

      <div class="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <section class="surface rounded-xl p-5 space-y-3">
          <div>
            <h3 class="text-sm font-semibold tracking-tight">Gain / loss by holding</h3>
            <p class="text-xs text-[var(--text-muted)] mt-0.5">Total P&amp;L incl. dividends</p>
          </div>
          <HoldingPlChart holdings={analysis.holdings} {currency} />
        </section>

        <section class="surface rounded-xl p-5">
          <MonthlyFlowsChart monthly={analysis.monthly} {currency} height={240} />
        </section>
      </div>

      <!-- Monthly Returns Heatmap -->
      {#if analysis.monthly.some((m) => m.ret !== null)}
        <section class="surface rounded-xl p-5 space-y-2">
          <h3 class="text-sm font-semibold tracking-tight">Monthly returns</h3>
          <MonthlyReturnsHeatmap
            monthly={analysis.monthly}
            benchmarkLabel={analysis.benchmarkLabel}
          />
        </section>
      {/if}

      </div>

      <!-- HOLDINGS SECTION -->
      <div class="space-y-4">
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-baseline gap-2">
            <h2 class="text-[15px] font-semibold tracking-[-0.015em] text-[var(--text)]">
              Holdings
            </h2>
            <span class="text-xs text-[var(--text-muted)] tabular">
              {analysis.summary.positions} open{analysis.summary.closedPositions > 0 ? ` · ${analysis.summary.closedPositions} closed` : ''}
            </span>
          </div>
          <span class="text-[11px] text-[var(--text-faint)]">
            <span class="sm:hidden">Tap price to edit</span>
            <span class="hidden sm:inline">Hover price to edit</span>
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
        <section class="surface rounded-xl overflow-hidden">
          <div class="px-3.5 sm:px-5 py-4 hairline-b">
            <h3 class="text-sm font-semibold tracking-tight">Risk &amp; return</h3>
            <p class="text-xs text-[var(--text-muted)] mt-0.5">
              Daily TWR · 0% risk-free Sharpe
            </p>
          </div>
          {#if analysis.stats.portfolio}
            <table class="w-full text-xs tabular">
              <thead>
                <tr class="bg-[var(--bg-subtle)]/55 hairline-b text-[11px] text-[var(--text-muted)]">
                  <th class="text-left font-medium py-2.5 px-3.5 sm:px-5">Metric</th>
                  <th class="text-right font-medium py-2.5 px-2.5 sm:px-4">Portfolio</th>
                  {#if analysis.stats.benchmark}
                    <th class="text-right font-medium py-2.5 px-3.5 sm:px-5">{analysis.benchmarkLabel}</th>
                  {/if}
                </tr>
              </thead>
              <tbody class="divide-y divide-[var(--border)]">
                <tr>
                  <td class="py-2.5 px-3.5 sm:px-5 text-[var(--text-muted)]">Total return</td>
                  <td class="py-2.5 px-2.5 sm:px-4 text-right font-semibold">{fmtSignedPct(analysis.stats.portfolio.total)}</td>
                  {#if analysis.stats.benchmark}<td class="py-2.5 px-3.5 sm:px-5 text-right text-[var(--text-muted)]">{fmtSignedPct(analysis.stats.benchmark.total)}</td>{/if}
                </tr>
                {#if analysis.stats.portfolio.cagr !== null}
                  <tr>
                    <td class="py-2.5 px-3.5 sm:px-5 text-[var(--text-muted)]">Annualized (CAGR)</td>
                    <td class="py-2.5 px-2.5 sm:px-4 text-right font-semibold">{fmtSignedPct(analysis.stats.portfolio.cagr)}</td>
                    {#if analysis.stats.benchmark}<td class="py-2.5 px-3.5 sm:px-5 text-right text-[var(--text-muted)]">{fmtSignedPct(analysis.stats.benchmark.cagr)}</td>{/if}
                  </tr>
                {/if}
                <tr>
                  <td class="py-2.5 px-3.5 sm:px-5 text-[var(--text-muted)]">Volatility (annual)</td>
                  <td class="py-2.5 px-2.5 sm:px-4 text-right font-semibold">{fmtPct(analysis.stats.portfolio.vol)}</td>
                  {#if analysis.stats.benchmark}<td class="py-2.5 px-3.5 sm:px-5 text-right text-[var(--text-muted)]">{fmtPct(analysis.stats.benchmark.vol)}</td>{/if}
                </tr>
                <tr>
                  <td class="py-2.5 px-3.5 sm:px-5 text-[var(--text-muted)]">Sharpe ratio</td>
                  <td class="py-2.5 px-2.5 sm:px-4 text-right font-semibold">{formatRatio(analysis.stats.portfolio.sharpe)}</td>
                  {#if analysis.stats.benchmark}<td class="py-2.5 px-3.5 sm:px-5 text-right text-[var(--text-muted)]">{formatRatio(analysis.stats.benchmark.sharpe)}</td>{/if}
                </tr>
                <tr>
                  <td class="py-2.5 px-3.5 sm:px-5 text-[var(--text-muted)]">Sortino ratio</td>
                  <td class="py-2.5 px-2.5 sm:px-4 text-right font-semibold">{formatRatio(analysis.stats.portfolio.sortino)}</td>
                  {#if analysis.stats.benchmark}<td class="py-2.5 px-3.5 sm:px-5 text-right text-[var(--text-muted)]">{formatRatio(analysis.stats.benchmark.sortino)}</td>{/if}
                </tr>
                <tr>
                  <td class="py-2.5 px-3.5 sm:px-5 text-[var(--text-muted)]">Max drawdown</td>
                  <td class="py-2.5 px-2.5 sm:px-4 text-right font-semibold">{fmtPct(analysis.stats.portfolio.maxdd)}</td>
                  {#if analysis.stats.benchmark}<td class="py-2.5 px-3.5 sm:px-5 text-right text-[var(--text-muted)]">{fmtPct(analysis.stats.benchmark.maxdd)}</td>{/if}
                </tr>
                {#if analysis.stats.benchmark}
                  <tr>
                    <td class="py-2.5 px-3.5 sm:px-5 text-[var(--text-muted)]">Beta</td>
                    <td class="py-2.5 px-2.5 sm:px-4 text-right font-semibold">{formatRatio(analysis.stats.portfolio.beta)}</td>
                    <td class="py-2.5 px-3.5 sm:px-5 text-right text-[var(--text-muted)]">{formatRatio(analysis.stats.benchmark.beta)}</td>
                  </tr>
                  <tr>
                    <td class="py-2.5 px-3.5 sm:px-5 text-[var(--text-muted)]">Correlation</td>
                    <td class="py-2.5 px-2.5 sm:px-4 text-right font-semibold">{formatRatio(analysis.stats.portfolio.correlation)}</td>
                    <td class="py-2.5 px-3.5 sm:px-5 text-right text-[var(--text-muted)]">{formatRatio(analysis.stats.benchmark.correlation)}</td>
                  </tr>
                {/if}
                <tr>
                  <td class="py-2.5 px-3.5 sm:px-5 text-[var(--text-muted)]">Best day</td>
                  <td class="py-2.5 px-2.5 sm:px-4 text-right font-semibold text-[var(--accent)]">{fmtSignedPct(analysis.stats.portfolio.best)}</td>
                  {#if analysis.stats.benchmark}<td class="py-2.5 px-3.5 sm:px-5 text-right text-[var(--text-muted)]">{fmtSignedPct(analysis.stats.benchmark.best)}</td>{/if}
                </tr>
                <tr>
                  <td class="py-2.5 px-3.5 sm:px-5 text-[var(--text-muted)]">Worst day</td>
                  <td class="py-2.5 px-2.5 sm:px-4 text-right font-semibold text-[var(--danger)]">{fmtSignedPct(analysis.stats.portfolio.worst)}</td>
                  {#if analysis.stats.benchmark}<td class="py-2.5 px-3.5 sm:px-5 text-right text-[var(--text-muted)]">{fmtSignedPct(analysis.stats.benchmark.worst)}</td>{/if}
                </tr>
                <tr>
                  <td class="py-2.5 px-3.5 sm:px-5 text-[var(--text-muted)]">Up days</td>
                  <td class="py-2.5 px-2.5 sm:px-4 text-right font-semibold">{fmtPct(analysis.stats.portfolio.winrate, 0)}</td>
                  {#if analysis.stats.benchmark}<td class="py-2.5 px-3.5 sm:px-5 text-right text-[var(--text-muted)]">{fmtPct(analysis.stats.benchmark.winrate, 0)}</td>{/if}
                </tr>
              </tbody>
            </table>
          {:else}
            <div class="p-6 text-xs text-[var(--text-muted)] text-center">
              Import at least two days of activity to compute return statistics.
            </div>
          {/if}
        </section>

        <section class="surface rounded-xl overflow-hidden">
          <div class="px-3.5 sm:px-5 py-4 hairline-b">
            <h3 class="text-sm font-semibold tracking-tight">Income &amp; costs</h3>
          </div>
          <table class="w-full text-xs tabular">
            <thead>
              <tr class="bg-[var(--bg-subtle)]/55 hairline-b text-[11px] text-[var(--text-muted)]">
                <th class="text-left font-medium py-2.5 px-3.5 sm:px-5">Item</th>
                <th class="text-right font-medium py-2.5 px-3.5 sm:px-5">Amount</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-[var(--border)]">
              <tr>
                <td class="py-2.5 px-3.5 sm:px-5 text-[var(--text-muted)]">
                  Deposits (net){analysis.impliedDeposits ? ' · implied' : ''}
                </td>
                <td class="py-2.5 px-3.5 sm:px-5 text-right privacy-val">{formatMoney(analysis.summary.netInvested, currency)}</td>
              </tr>
              {#if analysis.summary.cashback > 0.005}
                <tr>
                  <td class="py-2.5 px-3.5 sm:px-5 text-[var(--text-muted)]">of which credit card cash back</td>
                  <td class="py-2.5 px-3.5 sm:px-5 text-right privacy-val">{formatMoney(analysis.summary.cashback, currency)}</td>
                </tr>
              {/if}
              <tr>
                <td class="py-2.5 px-3.5 sm:px-5 text-[var(--text-muted)]">Dividends received</td>
                <td class="py-2.5 px-3.5 sm:px-5 text-right text-[var(--accent)] privacy-val">{fmtSignedMoney(analysis.summary.dividends, currency)}</td>
              </tr>
              <tr>
                <td class="py-2.5 px-3.5 sm:px-5 text-[var(--text-muted)]">Dividend tax withheld</td>
                <td class="py-2.5 px-3.5 sm:px-5 text-right privacy-val">{fmtSignedMoney(analysis.summary.divtax, currency)}</td>
              </tr>
              {#if Math.abs(analysis.summary.interest) > 0.005}
                <tr>
                  <td class="py-2.5 px-3.5 sm:px-5 text-[var(--text-muted)]">Interest</td>
                  <td class="py-2.5 px-3.5 sm:px-5 text-right privacy-val">{fmtSignedMoney(analysis.summary.interest, currency)}</td>
                </tr>
              {/if}
              <tr>
                <td class="py-2.5 px-3.5 sm:px-5 text-[var(--text-muted)]">Fees &amp; subscriptions</td>
                <td class="py-2.5 px-3.5 sm:px-5 text-right privacy-val">{fmtSignedMoney(analysis.summary.fees, currency)}</td>
              </tr>
              <tr>
                <td class="py-2.5 px-3.5 sm:px-5 text-[var(--text-muted)]">Realized gains</td>
                <td class="py-2.5 px-3.5 sm:px-5 text-right privacy-val {analysis.summary.realized >= 0 ? 'text-[var(--accent)]' : 'text-[var(--danger)]'}">
                  {fmtSignedMoney(analysis.summary.realized, currency)}
                </td>
              </tr>
              <tr>
                <td class="py-2.5 px-3.5 sm:px-5 text-[var(--text-muted)]">Unrealized gains</td>
                <td class="py-2.5 px-3.5 sm:px-5 text-right privacy-val {analysis.summary.unrealized >= 0 ? 'text-[var(--accent)]' : 'text-[var(--danger)]'}">
                  {fmtSignedMoney(analysis.summary.unrealized, currency)}
                </td>
              </tr>
              <tr>
                <td class="py-2.5 px-3.5 sm:px-5 text-[var(--text-muted)]">Cash balance</td>
                <td class="py-2.5 px-3.5 sm:px-5 text-right privacy-val">{formatMoney(analysis.summary.cash, currency)}</td>
              </tr>
              <tr class="bg-[var(--bg-subtle)]/40">
                <td class="py-3 px-3.5 sm:px-5 font-semibold">Total value</td>
                <td class="py-3 px-3.5 sm:px-5 text-right font-semibold privacy-val">{formatMoney(analysis.summary.value, currency)}</td>
              </tr>
            </tbody>
          </table>
        </section>
      </div>

      <p class="text-[11px] text-center text-[var(--text-faint)] pt-1">
        E2EE · Since {fmtShortDate(analysis.firstDate)} · Avg-cost basis
      </p>
      </div>
    {/if}
  {/if}

  <!-- ====================================================================== -->
  <!-- IMPORTED BROKERAGE ACTIVITY LOG TAB                                    -->
  <!-- ====================================================================== -->
  {#if hasActivities && activeTab === 'activity'}
    <section class="surface rounded-xl overflow-hidden">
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
                class="px-2.5 py-1 rounded-full transition-colors duration-120 {actKindFilter === k
                  ? 'bg-[var(--text)] text-[var(--bg)]'
                  : 'bg-[var(--bg-subtle)] text-[var(--text-muted)] hover:text-[var(--text)]'}"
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
                brokerFilter = 'all';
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
          {#if editingActId === act.id}
            <form
              onsubmit={saveEditActivity}
              class="px-4 py-3 bg-[var(--bg-subtle)]/55 space-y-2.5 text-xs"
            >
              {#if isEditTrade}
                <div class="grid grid-cols-2 sm:grid-cols-6 gap-2">
                  <div class="inline-flex rounded-full bg-[var(--bg-subtle)] border border-[var(--border)] p-0.5 text-xs font-semibold h-[34px]">
                    <button
                      type="button"
                      class="flex-1 rounded-full transition-colors {editKind === 'buy'
                        ? 'bg-[var(--bg-elevated)] text-[var(--info)] shadow-xs'
                        : 'text-[var(--text-muted)]'}"
                      onclick={() => (editKind = 'buy')}
                    >
                      Buy
                    </button>
                    <button
                      type="button"
                      class="flex-1 rounded-full transition-colors {editKind === 'sell'
                        ? 'bg-[var(--bg-elevated)] text-[var(--warning)] shadow-xs'
                        : 'text-[var(--text-muted)]'}"
                      onclick={() => (editKind = 'sell')}
                    >
                      Sell
                    </button>
                  </div>
                  <input
                    type="date"
                    class="input-clean text-xs tabular"
                    aria-label="Edit trade date"
                    bind:value={editDate}
                    onchange={() => {
                      if (editCurrency === 'USD' && (showInrFxUi || Boolean(editFxRate) || Boolean(editCostInr))) {
                        void refreshEditSuggestedFx(editDate);
                      }
                    }}
                    required
                  />
                  <input
                    type="text"
                    list="hisaably-trade-tickers"
                    class="input-clean text-xs uppercase"
                    placeholder="Symbol"
                    aria-label="Edit ticker symbol"
                    bind:value={editSymbol}
                    oninput={onEditSymbolInput}
                    required
                  />
                  <input
                    type="text"
                    class="input-clean text-xs sm:col-span-2"
                    placeholder="Name"
                    aria-label="Edit security name"
                    bind:value={editName}
                  />
                  <select
                    class="input-clean text-xs"
                    aria-label="Edit trade currency"
                    bind:value={editCurrency}
                    onchange={() => {
                      if (editCurrency === 'USD' && (showInrFxUi || Boolean(editFxRate) || Boolean(editCostInr))) {
                        void refreshEditSuggestedFx(editDate);
                      }
                    }}
                  >
                    <option value="USD">$ USD</option>
                    <option value="INR">₹ INR</option>
                  </select>
                </div>

                <div class="grid grid-cols-2 sm:grid-cols-6 gap-2 items-center">
                  <input
                    type="number"
                    inputmode="decimal"
                    step="0.01"
                    min="0.01"
                    class="input-clean text-xs text-right tabular font-semibold"
                    placeholder={editKind === 'buy' ? 'Total Paid' : 'Total Received'}
                    aria-label="Edit total paid"
                    value={editPaid}
                    oninput={(e) => onEditPaidInput(e.currentTarget.value)}
                  />
                  <input
                    type="number"
                    inputmode="decimal"
                    step="0.0001"
                    min="0.0001"
                    class="input-clean text-xs text-right tabular"
                    placeholder={editKind === 'buy' ? 'Buy Price' : 'Sell Price'}
                    aria-label="Edit unit price"
                    value={editPrice}
                    oninput={(e) => onEditPriceInput(e.currentTarget.value)}
                  />
                  <input
                    type="number"
                    inputmode="decimal"
                    step="0.000001"
                    min="0.000001"
                    class="input-clean text-xs text-right tabular"
                    placeholder="Shares"
                    aria-label="Edit shares"
                    value={editShares}
                    oninput={(e) => onEditSharesInput(e.currentTarget.value)}
                  />
                  <input
                    type="text"
                    class="input-clean text-xs sm:col-span-3"
                    placeholder="Portfolio / Broker"
                    aria-label="Edit portfolio name"
                    bind:value={editBroker}
                  />
                </div>

                {#if editCurrency === 'USD' && (showInrFxUi || Boolean(editFxRate) || Boolean(editCostInr))}
                  <div class="flex flex-wrap items-center gap-2">
                    <input
                      type="number"
                      inputmode="decimal"
                      step="0.0001"
                      min="1"
                      class="input-clean text-xs text-right tabular w-32"
                      placeholder="USD-INR rate"
                      aria-label="Edit USD-INR rate"
                      value={editFxRate}
                      oninput={(e) => onEditFxInput(e.currentTarget.value)}
                    />
                    <input
                      type="number"
                      inputmode="decimal"
                      step="0.01"
                      min="1"
                      class="input-clean text-xs text-right tabular w-36"
                      placeholder="Actual INR paid"
                      aria-label="Edit actual INR paid"
                      value={editCostInr}
                      oninput={(e) => onEditCostInrInput(e.currentTarget.value)}
                    />
                    <button
                      type="button"
                      class="btn-ghost px-2.5 py-1.5 border border-[var(--border)] bg-[var(--bg-elevated)] text-[11px] font-medium disabled:opacity-60"
                      disabled={editFxLoading || !editDate}
                      onclick={() => void applyDayFxToEdit()}
                    >
                      {#if editFxLoading}
                        Fetching rate…
                      {:else}
                        Use {fmtShortDate(editDate)} rate{editFxSuggestedRate ? ` (₹${editFxSuggestedRate.toFixed(2)})` : ''}
                      {/if}
                    </button>
                  </div>
                {/if}
              {:else}
                <div class="grid grid-cols-2 sm:grid-cols-6 gap-2">
                  <input
                    type="date"
                    class="input-clean text-xs tabular"
                    aria-label="Edit activity date"
                    bind:value={editDate}
                    required
                  />
                  <input
                    type="text"
                    list="hisaably-trade-tickers"
                    class="input-clean text-xs uppercase"
                    placeholder="Symbol (opt)"
                    aria-label="Edit activity symbol"
                    bind:value={editSymbol}
                    oninput={onEditSymbolInput}
                  />
                  <input
                    type="text"
                    class="input-clean text-xs sm:col-span-2"
                    placeholder="Description / Name"
                    aria-label="Edit activity description"
                    bind:value={editName}
                  />
                  <input
                    type="number"
                    inputmode="decimal"
                    step="0.01"
                    class="input-clean text-xs text-right tabular font-semibold"
                    placeholder="Amount (+/-)"
                    aria-label="Edit activity amount"
                    bind:value={editAmount}
                    required
                  />
                  <select
                    class="input-clean text-xs"
                    aria-label="Edit activity currency"
                    bind:value={editCurrency}
                  >
                    <option value="USD">$ USD</option>
                    <option value="INR">₹ INR</option>
                  </select>
                </div>
                <div class="grid grid-cols-2 sm:grid-cols-6 gap-2">
                  <input
                    type="text"
                    class="input-clean text-xs sm:col-span-3"
                    placeholder="Portfolio / Broker"
                    aria-label="Edit activity broker"
                    bind:value={editBroker}
                  />
                  {#if editKind === 'split' || editKind === 'shares_in'}
                    <input
                      type="number"
                      inputmode="decimal"
                      step="0.000001"
                      class="input-clean text-xs text-right tabular"
                      placeholder="Shares delta"
                      aria-label="Edit activity shares"
                      bind:value={editShares}
                    />
                  {/if}
                </div>
              {/if}

              <div class="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                <span class="text-[11px] text-[var(--danger)]">{editError}</span>
                <div class="flex items-center gap-2 ml-auto">
                  <button
                    type="button"
                    class="btn-ghost px-3 py-1.5 text-xs"
                    onclick={cancelEditActivity}
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    class="btn-primary px-3 py-1.5 text-xs inline-flex items-center gap-1"
                  >
                    <Check class="w-3.5 h-3.5" />
                    Save
                  </button>
                </div>
              </div>
            </form>
          {:else}
            <div class="px-4 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-1.5 sm:gap-3 text-xs hover:bg-[var(--bg-subtle)]/45 transition-colors duration-120">
              <div class="flex items-center justify-between gap-2 sm:flex-1 sm:min-w-0">
                <div class="flex items-center gap-2 sm:gap-2.5 min-w-0">
                  <span class="hidden sm:inline tabular text-[var(--text-muted)] w-[82px] shrink-0">{act.date}</span>
                  <span class="font-semibold sm:w-[56px] shrink-0">{act.ticker || '—'}</span>
                  <span class="text-[10px] font-semibold uppercase px-2 py-0.5 rounded-full bg-[var(--bg-subtle)] text-[var(--text-muted)] shrink-0">
                    {act.transCode}
                  </span>
                  <span class="text-[var(--text-muted)] truncate">{act.name}</span>
                </div>
                <span class="sm:hidden font-semibold tabular shrink-0 privacy-val {act.amount >= 0 ? 'text-[var(--accent)]' : ''}">
                  {fmtSignedMoney(act.amount, act.currency)}
                </span>
              </div>

              <div class="flex items-center justify-between sm:justify-end gap-2.5 shrink-0 tabular">
                <div class="flex items-center gap-1.5 text-[11px] sm:text-xs text-[var(--text-faint)] sm:text-[var(--text-muted)] min-w-0 truncate">
                  <span class="sm:hidden">{act.date}</span>
                  {#if act.quantity > 0}
                    <span class="sm:hidden">·</span>
                    <span>
                      {act.quantity.toLocaleString('en-US', { maximumFractionDigits: 4 })}
                      {#if act.price}
                        @ <span class="privacy-val">{formatMoney(act.price, act.currency)}</span>
                      {/if}
                    </span>
                  {/if}
                  {#if act.costInr}
                    <span>
                      · <span class="privacy-val">{formatMoney(act.costInr, 'INR', { decimals: 0 })}</span>{act.fxRate ? ` @ ${act.fxRate.toFixed(2)}` : ''}
                    </span>
                  {:else if autoFxByActivityId.has(act.id)}
                    <span
                      class="text-[var(--text-faint)]"
                      title="Using purchase-day USD/INR market rate — click Edit to enter exact INR paid"
                    >
                      · ~<span class="privacy-val">{formatMoney(Math.abs(act.amount) * (autoFxByActivityId.get(act.id) ?? 0), 'INR', { decimals: 0 })}</span> @ {(autoFxByActivityId.get(act.id) ?? 0).toFixed(2)} (auto)
                    </span>
                  {/if}
                </div>
                <span class="hidden sm:inline font-semibold w-24 text-right privacy-val {act.amount >= 0 ? 'text-[var(--accent)]' : ''}">
                  {fmtSignedMoney(act.amount, act.currency)}
                </span>
                <div class="flex items-center gap-0.5 shrink-0">
                  <button
                    type="button"
                    class="btn-ghost p-1.5 sm:p-1 hover:text-[var(--text)] shrink-0"
                    aria-label="Edit activity row"
                    onclick={() => startEditActivity(act)}
                  >
                    <Pencil class="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    class="btn-ghost p-1.5 sm:p-1 hover:text-[var(--danger)] shrink-0"
                    aria-label="Delete activity row"
                    onclick={() => {
                      if (editingActId === act.id) cancelEditActivity();
                      vaultStore.deleteInvestmentActivity(act.id);
                    }}
                  >
                    <Trash2 class="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            </div>
          {/if}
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
          <div class="flex items-baseline gap-2">
            <h2 class="text-[15px] font-semibold tracking-[-0.015em] text-[var(--text)]">
              Manual &amp; statement holdings
            </h2>
            <span class="text-xs text-[var(--text-muted)] tabular">{standaloneHoldings.length}</span>
          </div>
          <span class="text-xs font-semibold tabular privacy-val">
            {formatMoney(standaloneSummary.marketValue, currency)}
          </span>
        </div>
      {:else if standaloneSummary.allocation.length > 0}
        <div class="surface rounded-xl p-4 space-y-3">
          <div class="h-2 w-full rounded-full overflow-hidden flex gap-0.5 bg-[var(--bg-subtle)]">
            {#each standaloneSummary.allocation as seg}
              <div
                style={`width:${Math.max(2, seg.share)}%; background:${CLASS_COLORS[seg.assetClass] ?? OTHER_COLOR}`}
                title={`${CLASS_LABELS[seg.assetClass] ?? seg.assetClass}: ${seg.share.toFixed(1)}%`}
              ></div>
            {/each}
          </div>
          <div class="flex flex-wrap gap-x-5 gap-y-1.5 text-xs">
            {#each standaloneSummary.allocation as seg}
              <div class="inline-flex items-center gap-1.5 tabular">
                <span class="w-2 h-2 rounded-full" style={`background:${CLASS_COLORS[seg.assetClass] ?? OTHER_COLOR}`}></span>
                <span class="font-medium">{CLASS_LABELS[seg.assetClass] ?? seg.assetClass}</span>
                <span class="text-[var(--text-muted)]">{seg.share.toFixed(1)}%</span>
              </div>
            {/each}
          </div>
        </div>
      {/if}

      <div class="surface rounded-xl divide-y divide-[var(--border)]">
        {#each standaloneHoldingRows as { h, pnl, pnlPct } (h.id)}
          <div class="px-4 py-3.5 flex items-center justify-between gap-3 hover:bg-[var(--bg-subtle)]/45 transition-colors duration-120">
            <div class="min-w-0">
              <div class="flex items-center gap-2">
                <span class="text-sm font-semibold tracking-tight">{h.symbol}</span>
                <span class="text-[11px] px-2 py-0.5 rounded-full bg-[var(--bg-subtle)] text-[var(--text-muted)]">
                  {CLASS_LABELS[h.assetClass] ?? h.assetClass}
                </span>
                <span class="text-[11px] text-[var(--text-faint)] hidden sm:inline">{h.broker}</span>
              </div>
              <div class="text-xs text-[var(--text-muted)] truncate mt-0.5">
                {h.name} · <span class="tabular">{h.quantity} units @ <span class="privacy-val">{formatMoney(h.currentPrice, h.currency)}</span></span>
              </div>
            </div>

            <div class="flex items-center gap-3 shrink-0">
              <div class="text-right tabular privacy-val">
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
    <div class="surface-subtle rounded-xl p-10 text-center">
      <p class="text-sm font-medium">No holdings yet</p>
      <p class="text-xs text-[var(--text-muted)] mt-1 max-w-md mx-auto">
        Import a brokerage CSV (Robinhood), a portfolio screenshot/PDF/CSV, an investment statement (MF CAS, Zerodha, Fidelity, Schwab, Vanguard), or log buys manually with + Add.
      </p>
      <button
        type="button"
        class="btn-primary mt-4 px-4 py-2 text-xs"
        onclick={() => (vaultStore.activeModule = 'ingest')}
      >
        Import
      </button>
    </div>
  {/if}

  <!-- ====================================================================== -->
  <!-- DETECTED BROKERAGE CONTRIBUTIONS (YTD) FROM BANK STATEMENTS            -->
  <!-- ====================================================================== -->
  {#if brokerageContributions.count > 0}
    <section class="surface rounded-xl overflow-hidden">
      <div class="px-4 py-3 hairline-b bg-[var(--bg-subtle)]/60 flex items-center justify-between gap-3">
        <div class="text-xs font-semibold tracking-tight">
          Brokerage Contributions ({ytdRange.label})
        </div>
        <div class="flex items-center gap-3 shrink-0">
          <div class="text-right tabular">
            <div class="text-sm font-semibold text-[var(--info)]">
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
          <div class="px-4 py-2.5 flex items-center justify-between gap-3 text-xs hover:bg-[var(--bg-subtle)]/45 transition-colors duration-120">
            <div class="min-w-0">
              <div class="font-medium truncate">{tx.merchant}</div>
              <div class="text-[11px] text-[var(--text-muted)] tabular">{tx.date} · {tx.source}</div>
            </div>
            <div class="font-semibold tabular text-[var(--info)] shrink-0">
              {formatMoney(tx.amount, tx.currency)}
            </div>
          </div>
        {/each}
      </div>
    </section>
  {/if}
  {/if}
</div>
