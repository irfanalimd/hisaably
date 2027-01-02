<script lang="ts">
  import { ArrowUpRight, Car, ChevronRight, HelpCircle, Pencil, Plus, RefreshCw, Trash2 } from 'lucide-svelte';
  import AccountEditModal from '../components/AccountEditModal.svelte';
  import InteractiveChart, { type ChartPoint } from '../components/InteractiveChart.svelte';
  import type { Account, AccountType, Currency, NetWorthAccount } from '../lib/types';
  import {
    buildInstitutionEcosystem,
    calculateLoanAmortization,
    convertCurrency,
    formatMoney,
    parseISODate,
    resolveDateRange,
    summarizeNetWorth,
    summarizeWealthComposition,
    type LoanAmortizationResult,
  } from '../lib/vault/analytics';
  import { getLiveUsdInrRate } from '../lib/vault/marketPrices';
  import { vaultStore } from '../lib/vault/store.svelte';

  const prefs = $derived(vaultStore.vault.preferences);
  const currency = $derived(prefs.displayCurrency);
  const metalLots = $derived(vaultStore.vault.preciousMetalLots ?? []);
  const liveFxInfo = $derived(getLiveUsdInrRate(vaultStore.marketPrices, prefs.usdToInrRate));
  const hasCrossCurrencyAssets = $derived(
    currency === 'INR' &&
      (vaultStore.vault.holdings.some((h) => h.currency === 'USD') ||
        vaultStore.vault.investmentActivities.some((a) => a.currency === 'USD') ||
        vaultStore.vault.netWorthAccounts.some((a) => a.currency === 'USD') ||
        vaultStore.vault.accounts.some((a) => a.currency === 'USD') ||
        metalLots.length > 0),
  );
  const summary = $derived(
    summarizeNetWorth(
      vaultStore.vault.netWorthAccounts,
      vaultStore.vault.holdings,
      prefs,
      vaultStore.vault.accounts,
      vaultStore.vault.investmentActivities,
      metalLots,
      vaultStore.marketPrices,
    ),
  );

  const composition = $derived(
    summarizeWealthComposition(
      vaultStore.vault.netWorthAccounts,
      vaultStore.vault.holdings,
      prefs,
      vaultStore.vault.accounts,
      vaultStore.vault.investmentActivities,
      metalLots,
      vaultStore.marketPrices,
    ),
  );

  const ytdRange = $derived(resolveDateRange('ytd', prefs));
  const ytdTxs = $derived(
    vaultStore.vault.transactions.filter((t) => t.date >= ytdRange.start && t.date <= ytdRange.end),
  );
  const ecosystem = $derived(
    buildInstitutionEcosystem(
      vaultStore.vault.accounts,
      ytdTxs,
      vaultStore.vault.buckets,
      prefs,
      vaultStore.vault.holdings,
      vaultStore.vault.investmentActivities,
    ),
  );

  interface AccountRowView {
    acc: Account;
    isCard: boolean;
    isLoan: boolean;
    util: number | null;
    loan: LoanAmortizationResult | null;
    payoffLabel: string;
  }

  const ecosystemViews = $derived.by(() => {
    const now = new Date();
    return ecosystem.map((inst) => {
      const rows: AccountRowView[] = inst.accounts.map((acc) => {
        const isCard = acc.type === 'credit_card';
        const isLoan = acc.type === 'loan';
        const util =
          isCard && acc.creditLimit && typeof acc.currentBalance === 'number'
            ? Math.min(100, (acc.currentBalance / acc.creditLimit) * 100)
            : null;
        const loan =
          isLoan &&
          typeof acc.currentBalance === 'number' &&
          acc.currentBalance > 0 &&
          typeof acc.monthlyPayment === 'number' &&
          acc.monthlyPayment > 0
            ? calculateLoanAmortization(
                acc.currentBalance,
                acc.apr ?? 0,
                acc.monthlyPayment,
                now,
                acc.originalPrincipal,
              )
            : null;
        const payoffLabel =
          loan && loan.payoffDate
            ? parseISODate(loan.payoffDate).toLocaleDateString('en-US', {
                month: 'short',
                year: 'numeric',
              })
            : '';
        return { acc, isCard, isLoan, util, loan, payoffLabel };
      });
      const hasLoan = inst.accounts.some((a) => a.type === 'loan');
      return { inst, rows, hasLoan };
    });
  });

  function viewAccountActivity(accId: string) {
    vaultStore.selectedAccountId = accId;
    vaultStore.activeModule = 'expenses';
  }

  function updateAccountBalance(acc: Account, raw: string) {
    const val = Number(raw);
    if (!Number.isFinite(val) || val < 0) return;
    vaultStore.upsertAccount({
      ...acc,
      currentBalance: Math.round(val * 100) / 100,
      balanceAsOf: new Date().toISOString().slice(0, 10),
    });
  }

  const CATEGORY_LABELS: Record<NetWorthAccount['category'], string> = {
    bank: 'Bank',
    cash: 'Cash',
    investment: 'Investment',
    gold: 'Gold',
    silver: 'Silver',
    precious_metal: 'Precious Metal',
    property: 'Property',
    credit_card: 'Credit Card',
    loan: 'Loan',
    other: 'Other',
  };

  const METAL_COLORS: Partial<Record<NetWorthAccount['category'], string>> = {
    gold: '#D97706',
    silver: '#94A3B8',
    precious_metal: '#B45309',
  };

  function isMetalCategory(cat: NetWorthAccount['category']): boolean {
    return cat === 'gold' || cat === 'silver' || cat === 'precious_metal';
  }

  let hovered = $state<ChartPoint | null>(null);
  let showForm = $state(false);
  let showFlowLegend = $state(false);
  let editingManualId = $state<string | null>(null);
  let name = $state('');
  let kind = $state<'asset' | 'liability'>('asset');
  let category = $state<NetWorthAccount['category']>('bank');
  let balance = $state('');
  let accCurrency = $state<Currency>('INR');
  let institution = $state('');
  let weightGrams = $state('');
  let purity = $state('');

  function openNewManualForm() {
    if (showForm && !editingManualId) {
      showForm = false;
      return;
    }
    editingManualId = null;
    name = '';
    kind = 'asset';
    category = 'bank';
    balance = '';
    accCurrency = currency;
    institution = '';
    weightGrams = '';
    purity = '';
    showForm = true;
  }

  function startEditManualAccount(acc: NetWorthAccount) {
    editingManualId = acc.id;
    name = acc.name;
    kind = acc.kind;
    category = acc.category;
    balance = String(acc.balance);
    accCurrency = acc.currency;
    institution = acc.institution ?? '';
    weightGrams = typeof acc.weightGrams === 'number' && acc.weightGrams > 0 ? String(acc.weightGrams) : '';
    purity = acc.purity ?? '';
    showForm = true;
  }

  function cancelManualForm() {
    editingManualId = null;
    showForm = false;
  }

  function onCategoryChange() {
    if (isMetalCategory(category)) {
      kind = 'asset';
    } else if (category === 'credit_card' || category === 'loan') {
      kind = 'liability';
    }
  }

  // Account editor / creator modal state
  let accountModalOpen = $state(false);
  let editingAccount = $state<Account | null>(null);
  let accountModalPreset = $state<AccountType>('checking');

  function openAccountEditor(acc: Account) {
    editingAccount = acc;
    accountModalPreset = acc.type;
    accountModalOpen = true;
  }

  function openLoanCreator() {
    editingAccount = null;
    accountModalPreset = 'loan';
    accountModalOpen = true;
  }

  const chartPoints = $derived.by<ChartPoint[]>(() => {
    const hist = vaultStore.vault.netWorthHistory;
    const todayIso = new Date().toISOString().slice(0, 10);
    const livePoint: ChartPoint = {
      label: todayIso,
      value: summary.netWorth,
      sublabel: `Assets ${formatMoney(summary.assets, currency)} · Debt ${formatMoney(summary.liabilities, currency)}`,
    };
    if (hist.length === 0) {
      return [
        { ...livePoint, label: 'Today' },
        { ...livePoint, label: 'Now' },
      ];
    }
    const pts: ChartPoint[] = hist
      .filter((s) => s.date !== todayIso)
      .map((s) => ({
        label: s.date,
        value: vaultStore.snapshotValue(s.netWorthINR),
        sublabel: `Assets ${formatMoney(vaultStore.snapshotValue(s.totalAssetsINR), currency)} · Debt ${formatMoney(vaultStore.snapshotValue(s.totalLiabilitiesINR), currency)}`,
      }));
    pts.push(livePoint);
    if (pts.length === 1) {
      pts.push({ ...livePoint, label: 'Current' });
    }
    return pts;
  });

  const assets = $derived(vaultStore.vault.netWorthAccounts.filter((a) => a.kind === 'asset'));
  const liabilities = $derived(vaultStore.vault.netWorthAccounts.filter((a) => a.kind === 'liability'));
  const linkedCashAssets = $derived(
    vaultStore.vault.accounts.filter(
      (a) =>
        !a.archived &&
        a.includeInNetWorth !== false &&
        typeof a.currentBalance === 'number' &&
        (a.type === 'checking' || a.type === 'savings' || a.type === 'wallet'),
    ),
  );
  const linkedLiabilities = $derived(
    vaultStore.vault.accounts.filter(
      (a) =>
        !a.archived &&
        a.includeInNetWorth !== false &&
        typeof a.currentBalance === 'number' &&
        a.currentBalance > 0 &&
        (a.type === 'credit_card' || a.type === 'loan'),
    ),
  );

  function saveAccount(e: SubmitEvent) {
    e.preventDefault();
    const val = Number(balance);
    if (!name.trim() || !Number.isFinite(val) || val < 0) return;

    const rawGrams = Number(weightGrams);
    const parsedWeight =
      isMetalCategory(category) && Number.isFinite(rawGrams) && rawGrams > 0
        ? Math.round(rawGrams * 1000) / 1000
        : undefined;
    const parsedPurity = isMetalCategory(category) && purity.trim() ? purity.trim() : undefined;

    vaultStore.upsertNetWorthAccount({
      id: editingManualId ?? undefined,
      name: name.trim(),
      kind,
      category,
      balance: Math.round(val * 100) / 100,
      currency: accCurrency,
      institution: institution.trim() || undefined,
      weightGrams: parsedWeight,
      purity: parsedPurity,
    });

    editingManualId = null;
    name = '';
    balance = '';
    institution = '';
    weightGrams = '';
    purity = '';
    showForm = false;
  }
  const hasLiveHoldings = $derived(
    metalLots.length > 0 ||
      vaultStore.vault.holdings.some((h) => h.quantity > 1e-9 && h.assetClass !== 'cash'),
  );
  const refreshingMarkets = $derived(vaultStore.marketRefreshState === 'loading');

  function refreshNetWorthMarkets() {
    void vaultStore.refreshLiveMarketPrices({ force: true });
  }
</script>

<div class="space-y-6">
  <section class="surface rounded-xl p-5 sm:p-6">
    <div class="flex flex-wrap items-end justify-between gap-4">
      <div>
        <div class="text-xs font-medium text-[var(--text-muted)]">
          {hovered ? hovered.label : 'Total Net Worth'}
        </div>
        <h1 class="text-4xl sm:text-[46px] hero-num mt-1 leading-none">
          {formatMoney(hovered ? hovered.value : summary.netWorth, currency)}
        </h1>
        <div class="mt-1.5 flex flex-wrap items-center gap-x-3 text-xs text-[var(--text-muted)] tabular">
          {#if hovered?.sublabel}
            <span class="text-[var(--text)] font-medium privacy-val">{hovered.sublabel}</span>
          {:else}
            <span>Assets <strong class="text-[var(--text)] privacy-val">{formatMoney(summary.assets, currency)}</strong></span>
            <span>·</span>
            <span>Liabilities <strong class="text-[var(--danger)] privacy-val">{formatMoney(summary.liabilities, currency)}</strong></span>
            {#if hasCrossCurrencyAssets}
              <span>·</span>
              <span
                class="text-[var(--text-faint)]"
                title={liveFxInfo.isLive
                  ? `Synced with live USD/INR (INR=X)${liveFxInfo.asOf ? ` as of ${liveFxInfo.asOf}` : ''}`
                  : 'Using Settings USD/INR conversion rate'}
              >
                USD/INR ₹{liveFxInfo.rate.toFixed(2)}
              </span>
            {/if}
          {/if}
        </div>
      </div>

      <div class="flex flex-wrap items-center gap-2">
        {#if hasLiveHoldings}
          <button
            type="button"
            class="btn-ghost surface px-3 py-2 text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-60"
            onclick={refreshNetWorthMarkets}
            disabled={refreshingMarkets}
            title={vaultStore.lastMarketRefreshAt
              ? `Live market prices last updated ${vaultStore.lastMarketRefreshAt}`
              : 'Refresh live investment prices for Net Worth'}
          >
            <RefreshCw class="w-3.5 h-3.5 text-[var(--accent)] {refreshingMarkets ? 'animate-spin' : ''}" />
            Refresh
          </button>
        {/if}
        <button
          type="button"
          class="btn-ghost border border-[var(--border)] hover:border-[var(--border-strong)] px-3 py-2 text-xs font-medium inline-flex items-center gap-1.5"
          onclick={openLoanCreator}
        >
          <Car class="w-3.5 h-3.5 text-[var(--warning)]" />
          Add Loan
        </button>
        <button
          type="button"
          class="btn-primary px-3.5 py-2 text-xs inline-flex items-center gap-1.5"
          onclick={openNewManualForm}
        >
          <Plus class="w-3.5 h-3.5" />
          Add Account
        </button>
      </div>
    </div>

    <div class="mt-5">
      <InteractiveChart
        points={chartPoints}
        color="var(--accent)"
        height={164}
        {currency}
        onHover={(p) => (hovered = p)}
      />
    </div>

    <!-- Sleek Wealth Composition Bar -->
    {#if composition.grossTotal > 0}
      <div class="mt-5 pt-4 hairline-t space-y-3">
        <div class="flex items-center justify-between gap-2 text-[11px]">
          <span class="font-semibold tracking-tight text-[var(--text)]">Wealth Composition</span>
          <span class="text-[var(--text-faint)] tabular">
            {((composition.totalAssets / composition.grossTotal) * 100).toFixed(0)}% Assets
            {#if composition.totalLiabilities > 0}
              · {((composition.totalLiabilities / composition.grossTotal) * 100).toFixed(0)}% Liabilities
            {/if}
          </span>
        </div>

        <div class="h-2.5 w-full rounded-full overflow-hidden flex items-center gap-0.5 bg-[var(--bg-subtle)]">
          {#each composition.assetSegments as seg (seg.id)}
            <div
              class="h-full first:rounded-l-full last:rounded-r-full transition-[width] duration-200 ease-[var(--ease-out)]"
              style={`width:${Math.max(2, seg.share)}%; background:${seg.color}`}
              title={`${seg.label}: ${formatMoney(seg.amount, currency)} (${seg.share.toFixed(1)}%)`}
            ></div>
          {/each}
          {#if composition.assetSegments.length > 0 && composition.liabilitySegments.length > 0}
            <div class="w-1 h-full bg-[var(--bg-elevated)] shrink-0"></div>
          {/if}
          {#each composition.liabilitySegments as seg (seg.id)}
            <div
              class="h-full first:rounded-l-full last:rounded-r-full transition-[width] duration-200 ease-[var(--ease-out)]"
              style={`width:${Math.max(2, seg.share)}%; background:${seg.color}`}
              title={`${seg.label}: -${formatMoney(seg.amount, currency)} (${seg.share.toFixed(1)}%)`}
            ></div>
          {/each}
        </div>

        <div class="flex flex-wrap items-center gap-x-5 gap-y-1.5 text-xs tabular">
          {#each composition.segments as seg (seg.id)}
            <div class="inline-flex items-center gap-1.5">
              <span class="w-2 h-2 rounded-full shrink-0" style={`background:${seg.color}`}></span>
              <span class="font-medium text-[var(--text)]">{seg.label}</span>
              <span class="text-[var(--text-muted)] privacy-val">
                {seg.side === 'liability' ? '-' : ''}{formatMoney(seg.amount, currency)}
              </span>
            </div>
          {/each}
        </div>
      </div>
    {/if}
  </section>

  {#if showForm}
    <form onsubmit={saveAccount} class="surface rounded-xl p-4 grid grid-cols-2 sm:grid-cols-6 gap-3">
      <input
        type="text"
        class="input-clean text-xs col-span-2"
        placeholder={isMetalCategory(category) ? 'e.g. 24K Gold Coins, Silver Bars' : 'Account name'}
        aria-label="Account or asset name"
        bind:value={name}
        required
      />
      <select class="input-clean text-xs" aria-label="Asset or liability" bind:value={kind}>
        <option value="asset">Asset</option>
        <option value="liability">Liability</option>
      </select>
      <select
        class="input-clean text-xs"
        aria-label="Category"
        bind:value={category}
        onchange={onCategoryChange}
      >
        <option value="bank">Bank</option>
        <option value="cash">Cash</option>
        <option value="investment">Investment</option>
        <option value="gold">Gold</option>
        <option value="silver">Silver</option>
        <option value="precious_metal">Precious Metal</option>
        <option value="property">Property</option>
        <option value="credit_card">Credit Card</option>
        <option value="loan">Loan</option>
        <option value="other">Other</option>
      </select>
      <select class="input-clean text-xs" aria-label="Currency" bind:value={accCurrency}>
        <option value="INR">₹ INR</option>
        <option value="USD">$ USD</option>
      </select>
      <input
        type="number"
        inputmode="decimal"
        step="0.01"
        min="0"
        class="input-clean text-xs tabular text-right"
        placeholder={isMetalCategory(category) ? 'Current value' : 'Balance'}
        aria-label="Current value or balance"
        bind:value={balance}
        required
      />
      {#if isMetalCategory(category)}
        <input
          type="number"
          inputmode="decimal"
          step="0.001"
          min="0"
          class="input-clean text-xs tabular text-right"
          placeholder="Weight in g (opt)"
          aria-label="Weight in grams"
          bind:value={weightGrams}
        />
        <input
          type="text"
          class="input-clean text-xs"
          placeholder="Purity / form (e.g. 24K, 999)"
          aria-label="Purity or form"
          bind:value={purity}
        />
      {/if}
      <input
        type="text"
        class="input-clean text-xs {isMetalCategory(category) ? 'col-span-2 sm:col-span-2' : 'col-span-2 sm:col-span-4'}"
        placeholder={isMetalCategory(category) ? 'Locker / Vault / Platform (optional)' : 'Institution (optional)'}
        aria-label="Institution or storage location"
        bind:value={institution}
      />
      <div class="col-span-2 flex items-center gap-2">
        {#if editingManualId}
          <button
            type="button"
            class="btn-ghost text-xs py-2 px-3 flex-1 border border-[var(--border)]"
            onclick={cancelManualForm}
          >
            Cancel
          </button>
        {/if}
        <button type="submit" class="btn-primary text-xs py-2 flex-1">
          {editingManualId ? (isMetalCategory(category) ? 'Update Asset' : 'Update Account') : 'Save Account'}
        </button>
      </div>
    </form>
  {/if}

  <!-- Institution Ecosystem Subsections (BofA · Chase · Robinhood) -->
  {#if ecosystemViews.length > 0}
    <section class="space-y-3">
      <div class="flex items-center justify-between gap-2">
        <div class="flex items-center gap-1.5">
          <h2 class="text-sm font-semibold tracking-tight">Institutions</h2>
          <button
            type="button"
            class="btn-ghost p-1 text-[var(--text-faint)] hover:text-[var(--text)]"
            aria-label="Toggle net worth flow legend"
            aria-expanded={showFlowLegend}
            title="How flows affect net worth"
            onclick={() => (showFlowLegend = !showFlowLegend)}
          >
            <HelpCircle class="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {#if showFlowLegend}
        <div class="grid grid-cols-2 lg:grid-cols-4 gap-2 text-[11px]">
          <div class="surface-subtle rounded-xl px-3 py-2">
            <div class="font-semibold text-[var(--accent)]">+ Inflow</div>
            <div class="text-[var(--text-muted)] mt-0.5">Payroll, refunds, interest</div>
          </div>
          <div class="surface-subtle rounded-xl px-3 py-2">
            <div class="font-semibold text-[var(--danger)]">− Outflow</div>
            <div class="text-[var(--text-muted)] mt-0.5">Spending, EMIs, rent</div>
          </div>
          <div class="surface-subtle rounded-xl px-3 py-2">
            <div class="font-semibold text-[var(--info)]">→ Reallocation</div>
            <div class="text-[var(--text-muted)] mt-0.5">Cash moved to investments</div>
          </div>
          <div class="surface-subtle rounded-xl px-3 py-2">
            <div class="font-semibold text-[var(--text)]">⇄ Neutral</div>
            <div class="text-[var(--text-muted)] mt-0.5">Internal transfers &amp; card payoffs</div>
          </div>
        </div>
      {/if}

      <div class="space-y-4">
        {#each ecosystemViews as group (group.inst.id)}
          <div class="surface rounded-xl overflow-hidden">
            <div class="px-4 py-3 hairline-b bg-[var(--bg-subtle)] flex flex-wrap items-center justify-between gap-3">
              <div class="flex items-center gap-2">
                <span class="w-2.5 h-2.5 rounded-full shrink-0" style={`background:${group.inst.color}`}></span>
                <h3 class="text-sm font-semibold tracking-tight">{group.inst.institution}</h3>
                <span class="text-[11px] text-[var(--text-faint)] tabular">
                  · {group.inst.accounts.length} {group.inst.accounts.length === 1 ? 'account' : 'accounts'}
                </span>
              </div>

              <div class="flex items-center gap-4 text-xs tabular">
                {#if group.inst.cashAssets > 0}
                  <div class="text-right">
                    <div class="text-[10px] text-[var(--text-faint)]">Cash</div>
                    <div class="font-semibold text-[var(--accent)] privacy-val">{formatMoney(group.inst.cashAssets, currency)}</div>
                  </div>
                {/if}
                {#if group.inst.investmentsValue > 0}
                  <button
                    type="button"
                    class="text-right hover:opacity-80 transition-opacity"
                    onclick={() => (vaultStore.activeModule = 'investments')}
                    title="Open Investments portfolio"
                  >
                    <div class="text-[10px] text-[var(--text-faint)]">Investments</div>
                    <div class="font-semibold text-[var(--info)] privacy-val">{formatMoney(group.inst.investmentsValue, currency)}</div>
                  </button>
                {/if}
                {#if group.inst.cardLiabilities > 0}
                  <div class="text-right">
                    <div class="text-[10px] text-[var(--text-faint)]">{group.hasLoan ? 'Debt Owed' : 'Card Owed'}</div>
                    <div class="font-semibold text-[var(--danger)] privacy-val">-{formatMoney(group.inst.cardLiabilities, currency)}</div>
                  </div>
                {/if}
                {#if group.inst.accounts.length > 0}
                  <button
                    type="button"
                    class="btn-ghost px-2.5 py-1 text-[11px] inline-flex items-center gap-1 surface"
                    onclick={() => viewAccountActivity(group.inst.id)}
                  >
                    Activity
                    <ArrowUpRight class="w-3 h-3" />
                  </button>
                {:else}
                  <button
                    type="button"
                    class="btn-ghost px-2.5 py-1 text-[11px] inline-flex items-center gap-1 surface"
                    onclick={() => (vaultStore.activeModule = 'investments')}
                  >
                    Portfolio
                    <ArrowUpRight class="w-3 h-3" />
                  </button>
                {/if}
              </div>
            </div>

            <div class="divide-y divide-[var(--border)]">
              {#each group.rows as row (row.acc.id)}
                <div class="px-4 py-3 space-y-2">
                  <div class="flex items-center justify-between gap-3">
                    <div class="min-w-0 flex-1">
                      <div class="flex flex-wrap items-center gap-2">
                        <span class="w-2 h-2 rounded-full shrink-0" style={`background:${row.acc.color}`}></span>
                        <span class="text-sm font-medium truncate">{row.acc.name}</span>
                        <span class="text-[10px] px-1.5 py-0.5 rounded surface-subtle text-[var(--text-muted)] capitalize shrink-0">
                          {row.acc.type.replace('_', ' ')}
                        </span>
                        {#if row.acc.includeInNetWorth === false}
                          <span class="text-[10px] px-1.5 py-0.5 rounded surface-subtle text-[var(--text-faint)] shrink-0">
                            Excluded
                          </span>
                        {/if}
                      </div>
                      {#if (row.isCard && (row.acc.statementCloseDay || row.acc.creditLimit)) || (row.isLoan && (typeof row.acc.apr === 'number' || row.acc.monthlyPayment)) || (!row.isCard && !row.isLoan && row.acc.balanceAsOf)}
                        <div class="text-[11px] text-[var(--text-faint)] mt-0.5">
                          {#if row.isCard}
                            {[
                              row.acc.statementCloseDay ? `Closes ${row.acc.statementCloseDay}th` : '',
                              row.acc.creditLimit ? `Limit ${formatMoney(row.acc.creditLimit, row.acc.currency)}` : '',
                            ]
                              .filter(Boolean)
                              .join(' · ')}
                          {:else if row.isLoan}
                            {[
                              typeof row.acc.apr === 'number' ? `${row.acc.apr.toFixed(2)}% APR` : '',
                              row.acc.monthlyPayment ? `${formatMoney(row.acc.monthlyPayment, row.acc.currency)}/mo` : '',
                            ]
                              .filter(Boolean)
                              .join(' · ')}
                          {:else if row.acc.balanceAsOf}
                            As of {row.acc.balanceAsOf}
                          {/if}
                        </div>
                      {/if}
                    </div>

                    <!-- Mobile: tappable balance opens AccountEditModal cleanly -->
                    <button
                      type="button"
                      class="sm:hidden inline-flex items-center gap-1 min-h-[40px] px-2 -mr-2 rounded-lg shrink-0 text-right tabular active:bg-[var(--bg-subtle)] transition-[background-color,transform] duration-[120ms] ease-[var(--ease-out)] active:scale-[0.98]"
                      aria-label={`Edit balance for ${row.acc.name}`}
                      onclick={() => openAccountEditor(row.acc)}
                    >
                      <span
                        class="text-sm font-semibold {typeof row.acc.currentBalance === 'number'
                          ? `privacy-val ${row.isCard || row.isLoan ? 'text-[var(--danger)]' : 'text-[var(--text)]'}`
                          : 'text-[var(--text-faint)]'}"
                      >
                        {typeof row.acc.currentBalance === 'number'
                          ? `${row.isCard || row.isLoan ? '-' : ''}${formatMoney(row.acc.currentBalance, row.acc.currency)}`
                          : 'Set'}
                      </span>
                      <ChevronRight class="w-4 h-4 text-[var(--text-faint)] shrink-0" />
                    </button>

                    <!-- Desktop: inline balance editing + edit/activity actions -->
                    <div class="hidden sm:flex items-center gap-1.5 shrink-0">
                      <input
                        type="number"
                        inputmode="decimal"
                        step="0.01"
                        placeholder={row.isCard || row.isLoan ? 'Owed' : 'Balance'}
                        class="input-clean w-24 min-w-0 py-1 px-2 text-xs text-right font-semibold tabular privacy-val"
                        value={row.acc.currentBalance ?? ''}
                        onchange={(e) => updateAccountBalance(row.acc, e.currentTarget.value)}
                      />
                      <button
                        type="button"
                        class="btn-ghost p-1.5 shrink-0"
                        title="Edit account, loan terms, or merge"
                        aria-label={`Edit ${row.acc.name}`}
                        onclick={() => openAccountEditor(row.acc)}
                      >
                        <Pencil class="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        class="btn-ghost p-1.5 shrink-0"
                        title="View transactions for this account"
                        aria-label={`View activity for ${row.acc.name}`}
                        onclick={() => viewAccountActivity(row.acc.id)}
                      >
                        <ArrowUpRight class="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  {#if row.util !== null}
                    <div class="flex items-center gap-2">
                      <div class="flex-1 h-1.5 rounded-full bg-[var(--bg-subtle)] overflow-hidden">
                        <div
                          class="h-full rounded-full"
                          style={`width:${Math.max(2, row.util)}%; background:${row.util > 30 ? 'var(--danger)' : 'var(--accent)'}`}
                        ></div>
                      </div>
                      <span class="text-[10px] text-[var(--text-faint)] tabular">{row.util.toFixed(0)}% used</span>
                    </div>
                  {/if}

                  {#if row.loan}
                    <div class="space-y-1.5 pt-0.5">
                      {#if row.loan.negativeAmortization}
                        <div class="text-[11px] font-medium text-[var(--danger)]">
                          Payment does not cover monthly interest at {row.acc.apr ?? 0}% APR
                        </div>
                      {:else}
                        <div class="flex items-center gap-2">
                          <div class="flex-1 h-1.5 rounded-full bg-[var(--bg-subtle)] overflow-hidden">
                            <div
                              class="h-full rounded-full bg-[var(--accent)]"
                              style={`width:${Math.max(3, row.loan.progressPct ?? Math.min(100, (1 / Math.max(1, row.loan.monthsRemaining)) * 100))}%`}
                            ></div>
                          </div>
                          {#if row.loan.progressPct !== undefined}
                            <span class="text-[10px] text-[var(--text-faint)] tabular shrink-0">
                              {row.loan.progressPct.toFixed(0)}% paid
                            </span>
                          {/if}
                        </div>
                        <div class="text-[11px] text-[var(--text-muted)] tabular">
                          Payoff in <strong class="text-[var(--text)]">{row.loan.monthsRemaining} mos</strong> ({row.payoffLabel}) · <span class="privacy-val">{formatMoney(row.loan.totalInterestRemaining, row.acc.currency)}</span> interest left
                        </div>
                      {/if}
                    </div>
                  {/if}
                </div>
              {/each}
            </div>
          </div>
        {/each}
      </div>
    </section>
  {/if}

  <div class="grid grid-cols-1 lg:grid-cols-2 gap-6">
    <!-- Assets -->
    <div class="space-y-3">
      <div class="flex items-center justify-between">
        <h2 class="text-sm font-semibold">Assets</h2>
        <span class="text-xs font-semibold tabular text-[var(--accent)] privacy-val">
          {formatMoney(summary.assets, currency)}
        </span>
      </div>
      <div class="surface rounded-xl divide-y divide-[var(--border)]">
        <!-- Live synced investments line -->
        <button
          type="button"
          class="w-full px-4 py-3.5 flex items-center justify-between text-left hover:bg-[var(--bg-subtle)] transition-colors rounded-t-2xl"
          onclick={() => {
            vaultStore.investmentsSection = 'market';
            vaultStore.activeModule = 'investments';
          }}
        >
          <div>
            <div class="text-sm font-medium">Investments Portfolio</div>
            <div class="text-[11px] text-[var(--text-muted)]">
              {vaultStore.vault.holdings.length} holding{vaultStore.vault.holdings.length === 1 ? '' : 's'}{#if summary.brokerageCash > 0.01} · <span class="privacy-val">{formatMoney(summary.brokerageCash, currency)}</span> cash{/if}
            </div>
          </div>
          <div class="text-sm font-semibold tabular privacy-val">
            {formatMoney(summary.investmentsValue, currency)}
          </div>
        </button>

        {#if metalLots.length > 0}
          <button
            type="button"
            class="w-full px-4 py-3.5 flex items-center justify-between text-left hover:bg-[var(--bg-subtle)] transition-colors"
            onclick={() => {
              vaultStore.investmentsSection = 'metals';
              vaultStore.activeModule = 'investments';
            }}
          >
            <div>
              <div class="text-sm font-medium flex items-center gap-2">
                <span class="w-2 h-2 rounded-full shrink-0 bg-[#D97706]"></span>
                <span>Precious Metals</span>
              </div>
              <div class="text-[11px] text-[var(--text-muted)]">
                {metalLots.length} lot{metalLots.length === 1 ? '' : 's'} · live market rate
              </div>
            </div>
            <div class="text-sm font-semibold tabular privacy-val">
              {formatMoney(summary.preciousMetalsValue, currency)}
            </div>
          </button>
        {/if}

        {#each linkedCashAssets as acc (acc.id)}
          <div class="px-4 py-3 flex items-center justify-between gap-3">
            <div class="min-w-0">
              <div class="text-sm font-medium truncate flex items-center gap-2">
                <span class="w-2 h-2 rounded-full shrink-0" style={`background:${acc.color}`}></span>
                <span class="truncate">{acc.name}</span>
              </div>
              <div class="text-[11px] text-[var(--text-muted)] capitalize">
                {acc.institution} · {acc.type}
              </div>
            </div>
            <div class="text-right tabular shrink-0 privacy-val">
              <div class="text-sm font-semibold">{formatMoney(acc.currentBalance ?? 0, acc.currency)}</div>
              {#if acc.currency !== currency}
                <div class="text-[10px] text-[var(--text-faint)]">
                  ≈ {formatMoney(convertCurrency(acc.currentBalance ?? 0, acc.currency, currency, prefs.usdToInrRate), currency)}
                </div>
              {/if}
            </div>
          </div>
        {/each}

        {#each assets as acc (acc.id)}
          <div class="px-4 py-3 flex items-center justify-between gap-3">
            <div class="min-w-0">
              <div class="text-sm font-medium truncate flex items-center gap-2">
                {#if METAL_COLORS[acc.category]}
                  <span class="w-2 h-2 rounded-full shrink-0" style={`background:${METAL_COLORS[acc.category]}`}></span>
                {/if}
                <span class="truncate">{acc.name}</span>
              </div>
              <div class="text-[11px] text-[var(--text-muted)]">
                {[
                  CATEGORY_LABELS[acc.category],
                  typeof acc.weightGrams === 'number' && acc.weightGrams > 0 ? `${acc.weightGrams}g` : '',
                  acc.purity ?? '',
                  acc.institution ?? '',
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </div>
            </div>
            <div class="flex items-center gap-1 shrink-0">
              <div class="text-right tabular mr-1 privacy-val">
                <div class="text-sm font-semibold">{formatMoney(acc.balance, acc.currency)}</div>
                {#if acc.currency !== currency}
                  <div class="text-[10px] text-[var(--text-faint)]">
                    ≈ {formatMoney(convertCurrency(acc.balance, acc.currency, currency, prefs.usdToInrRate), currency)}
                  </div>
                {/if}
              </div>
              <button
                type="button"
                class="btn-ghost p-1.5 hover:text-[var(--text)]"
                onclick={() => startEditManualAccount(acc)}
                aria-label="Edit asset"
              >
                <Pencil class="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                class="btn-ghost p-1.5 hover:text-[var(--danger)]"
                onclick={() => {
                  if (editingManualId === acc.id) cancelManualForm();
                  vaultStore.deleteNetWorthAccount(acc.id);
                }}
                aria-label="Delete asset"
              >
                <Trash2 class="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        {/each}
      </div>
    </div>

    <!-- Liabilities -->
    <div class="space-y-3">
      <div class="flex items-center justify-between">
        <h2 class="text-sm font-semibold">Liabilities</h2>
        <span class="text-xs font-semibold tabular text-[var(--danger)] privacy-val">
          {formatMoney(summary.liabilities, currency)}
        </span>
      </div>
      {#if liabilities.length === 0 && linkedLiabilities.length === 0}
        <div class="surface-subtle rounded-xl p-6 text-center text-xs text-[var(--text-muted)]">
          No liabilities yet.
        </div>
      {:else}
        <div class="surface rounded-xl divide-y divide-[var(--border)]">
          {#each linkedLiabilities as acc (acc.id)}
            <div class="px-4 py-3 flex items-center justify-between gap-3">
              <div class="min-w-0">
                <div class="text-sm font-medium truncate flex items-center gap-2">
                  <span class="w-2 h-2 rounded-full shrink-0" style={`background:${acc.color}`}></span>
                  <span class="truncate">{acc.name}</span>
                </div>
                <div class="text-[11px] text-[var(--text-muted)] capitalize">
                  {acc.institution} · {acc.type.replace('_', ' ')}
                </div>
              </div>
              <div class="text-right tabular shrink-0">
                <div class="text-sm font-semibold text-[var(--danger)] privacy-val">
                  -{formatMoney(acc.currentBalance ?? 0, acc.currency)}
                </div>
              </div>
            </div>
          {/each}

          {#each liabilities as acc (acc.id)}
            <div class="px-4 py-3 flex items-center justify-between gap-3">
              <div class="min-w-0">
                <div class="text-sm font-medium truncate">{acc.name}</div>
                <div class="text-[11px] text-[var(--text-muted)]">
                  {[CATEGORY_LABELS[acc.category], acc.institution ?? ''].filter(Boolean).join(' · ')}
                </div>
              </div>
              <div class="flex items-center gap-1 shrink-0">
                <div class="text-right tabular mr-1">
                  <div class="text-sm font-semibold text-[var(--danger)] privacy-val">
                    -{formatMoney(acc.balance, acc.currency)}
                  </div>
                </div>
                <button
                  type="button"
                  class="btn-ghost p-1.5 hover:text-[var(--text)]"
                  onclick={() => startEditManualAccount(acc)}
                  aria-label="Edit liability"
                >
                  <Pencil class="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  class="btn-ghost p-1.5 hover:text-[var(--danger)]"
                  onclick={() => {
                    if (editingManualId === acc.id) cancelManualForm();
                    vaultStore.deleteNetWorthAccount(acc.id);
                  }}
                  aria-label="Delete liability"
                >
                  <Trash2 class="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          {/each}
        </div>
      {/if}
    </div>
  </div>
</div>

<AccountEditModal
  bind:open={accountModalOpen}
  account={editingAccount}
  presetType={accountModalPreset}
/>
