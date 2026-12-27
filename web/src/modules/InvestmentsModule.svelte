<script lang="ts">
  import { ArrowUpRight, FileUp, Plus, Trash2 } from 'lucide-svelte';
  import type { AssetClass, Currency } from '../lib/types';
  import {
    convertCurrency,
    formatMoney,
    isInvestmentBucket,
    resolveDateRange,
    summarizePortfolio,
  } from '../lib/vault/analytics';
  import { vaultStore } from '../lib/vault/store.svelte';

  const prefs = $derived(vaultStore.vault.preferences);
  const currency = $derived(prefs.displayCurrency);
  const bucketMap = $derived(new Map(vaultStore.vault.buckets.map((b) => [b.id, b])));
  const summary = $derived(summarizePortfolio(vaultStore.vault.holdings, prefs));
  const ytdRange = $derived(resolveDateRange('ytd', prefs));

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
  const holdingRows = $derived(
    vaultStore.vault.holdings.map((h) => {
      const pnl = h.marketValue - h.costBasis;
      const pnlPct = h.costBasis > 0 ? (pnl / h.costBasis) * 100 : 0;
      return { h, pnl, pnlPct };
    }),
  );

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
  let holdCurrency = $state<Currency>('INR');
  let broker = $state('Zerodha');

  function addHolding(e: SubmitEvent) {
    e.preventDefault();
    const qty = Number(quantity);
    const avg = Number(avgCost);
    const ltp = Number(currentPrice) || avg;
    if (!symbol.trim() || !Number.isFinite(qty) || qty <= 0 || !Number.isFinite(ltp) || ltp <= 0) return;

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
</script>

<div class="space-y-6">
  <div class="flex flex-wrap items-end justify-between gap-4">
    <div>
      <div class="text-xs font-medium text-[var(--text-muted)]">Investments Portfolio</div>
      <h1 class="text-4xl font-semibold hero-num mt-1">
        {formatMoney(summary.marketValue, currency)}
      </h1>
      <div class="mt-1.5 flex items-center gap-2 text-xs font-medium tabular">
        <span class={summary.gain >= 0 ? 'text-[var(--accent)]' : 'text-[var(--danger)]'}>
          {summary.gain >= 0 ? '+' : ''}{formatMoney(summary.gain, currency)}
          ({summary.gain >= 0 ? '+' : ''}{summary.gainPct.toFixed(2)}%)
        </span>
        <span class="text-[var(--text-faint)]">total return · cost {formatMoney(summary.costBasis, currency)}</span>
      </div>
    </div>

    <div class="flex items-center gap-2">
      <button
        type="button"
        class="btn-ghost surface px-3.5 py-2 text-xs font-medium inline-flex items-center gap-1.5"
        onclick={() => (vaultStore.activeModule = 'ingest')}
      >
        <FileUp class="w-3.5 h-3.5 text-[var(--accent)]" />
        Import Investment PDF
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

  <!-- Asset Allocation Bar -->
  {#if summary.allocation.length > 0}
    <div class="surface rounded-2xl p-4 space-y-3">
      <div class="h-2.5 w-full rounded-full overflow-hidden flex gap-0.5 bg-[var(--bg-subtle)]">
        {#each summary.allocation as seg}
          <div
            style={`width:${Math.max(2, seg.share)}%; background:${CLASS_COLORS[seg.assetClass] ?? '#71717A'}`}
            title={`${CLASS_LABELS[seg.assetClass] ?? seg.assetClass}: ${seg.share.toFixed(1)}%`}
          ></div>
        {/each}
      </div>
      <div class="flex flex-wrap gap-x-5 gap-y-1.5 text-xs">
        {#each summary.allocation as seg}
          <div class="inline-flex items-center gap-1.5 tabular">
            <span class="w-2 h-2 rounded-full" style={`background:${CLASS_COLORS[seg.assetClass] ?? '#71717A'}`}></span>
            <span class="font-medium">{CLASS_LABELS[seg.assetClass] ?? seg.assetClass}</span>
            <span class="text-[var(--text-muted)]">{seg.share.toFixed(1)}%</span>
          </div>
        {/each}
      </div>
    </div>
  {/if}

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
        <option value="INR">₹ INR</option>
        <option value="USD">$ USD</option>
      </select>
      <input type="text" class="input-clean text-xs" placeholder="Broker" bind:value={broker} />
      <input type="number" step="0.0001" class="input-clean text-xs tabular" placeholder="Qty / Units" bind:value={quantity} required />
      <input type="number" step="0.01" class="input-clean text-xs tabular" placeholder="Avg Cost" bind:value={avgCost} />
      <input type="number" step="0.01" class="input-clean text-xs tabular" placeholder="Current Price" bind:value={currentPrice} required />
      <button type="submit" class="btn-primary text-xs py-2 col-span-2 sm:col-span-3">Save Holding</button>
    </form>
  {/if}

  {#if vaultStore.vault.holdings.length === 0}
    <div class="surface-subtle rounded-2xl p-10 text-center">
      <p class="text-sm font-medium">Drop any investment statement PDF to auto-populate</p>
      <p class="text-xs text-[var(--text-muted)] mt-1 max-w-md mx-auto">
        Hisably automatically detects Indian Mutual Fund CAS (CAMS/KFintech), Zerodha, Groww, Robinhood, Fidelity, Schwab, and Vanguard statements without needing manual templates.
      </p>
      <button
        type="button"
        class="btn-primary mt-4 px-4 py-2 text-xs"
        onclick={() => (vaultStore.activeModule = 'ingest')}
      >
        Import Investment PDF
      </button>
    </div>
  {:else}
    <div class="surface rounded-2xl divide-y divide-[var(--border)]">
      {#each holdingRows as row (row.h.id)}
        <div class="px-4 py-3.5 flex items-center justify-between gap-3">
          <div class="min-w-0">
            <div class="flex items-center gap-2">
              <span class="text-sm font-semibold tracking-tight">{row.h.symbol}</span>
              <span class="text-[11px] px-2 py-0.5 rounded-full surface-subtle text-[var(--text-muted)]">
                {CLASS_LABELS[row.h.assetClass] ?? row.h.assetClass}
              </span>
              <span class="text-[11px] text-[var(--text-faint)] hidden sm:inline">{row.h.broker}</span>
            </div>
            <div class="text-xs text-[var(--text-muted)] truncate mt-0.5">
              {row.h.name} · <span class="tabular">{row.h.quantity} units @ {formatMoney(row.h.currentPrice, row.h.currency)}</span>
            </div>
          </div>

          <div class="flex items-center gap-3 shrink-0">
            <div class="text-right tabular">
              <div class="text-sm font-semibold">{formatMoney(row.h.marketValue, row.h.currency)}</div>
              <div class="text-[11px] font-medium {row.pnl >= 0 ? 'text-[var(--accent)]' : 'text-[var(--danger)]'}">
                {row.pnl >= 0 ? '+' : ''}{formatMoney(row.pnl, row.h.currency)} ({row.pnl >= 0 ? '+' : ''}{row.pnlPct.toFixed(1)}%)
              </div>
              {#if row.h.currency !== currency}
                <div class="text-[10px] text-[var(--text-faint)]">
                  ≈ {formatMoney(convertCurrency(row.h.marketValue, row.h.currency, currency, prefs.usdToInrRate), currency)}
                </div>
              {/if}
            </div>
            <button
              type="button"
              class="btn-ghost p-1.5 hover:text-[var(--danger)]"
              onclick={() => vaultStore.deleteHolding(row.h.id)}
              aria-label="Remove holding"
            >
              <Trash2 class="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      {/each}
    </div>
  {/if}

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
