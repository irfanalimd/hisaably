<script lang="ts">
  import { ArrowUpRight, ChevronDown, ChevronRight, Plus, ScanLine, SlidersHorizontal, Target } from 'lucide-svelte';
  import AccountSwitcher from '../components/AccountSwitcher.svelte';
  import BudgetPacingModal from '../components/BudgetPacingModal.svelte';
  import CashflowChart from '../components/CashflowChart.svelte';
  import NotificationBell from '../components/NotificationBell.svelte';
  import OwedToMeDrawer from '../components/OwedToMeDrawer.svelte';
  import type { WindowMode } from '../lib/types';
  import {
    buildBucketBreakdown,
    buildBudgetPacing,
    buildCashflowSeries,
    buildCashflowSummary,
    buildInstitutionEcosystem,
    buildPeriodDelta,
    convertCurrency,
    filterTransactionsByAccount,
    filterTransactionsInRange,
    formatMoney,
    monthlyEquivalent,
    resolveDateRange,
    summarizeNetWorth,
    type CashflowBucketPoint,
  } from '../lib/vault/analytics';
  import { buildMonthlyCashflowTable } from '../lib/vault/audit';
  import { summarizeReimbursements } from '../lib/vault/reimbursements';
  import { vaultStore } from '../lib/vault/store.svelte';

  const prefs = $derived(vaultStore.vault.preferences);
  const currency = $derived(prefs.displayCurrency);

  let hovered = $state<CashflowBucketPoint | null>(null);
  let cashflowView = $state<'chart' | 'monthly'>('chart');
  let showWindowTuner = $state(false);
  let expandedBuckets = $state<Record<string, boolean>>({});
  let showAllCategories = $state(false);
  let budgetModalOpen = $state(false);
  let owedDrawerOpen = $state(false);
  const owedSummary = $derived(summarizeReimbursements(vaultStore.vault.transactions, prefs));

  const range = $derived(resolveDateRange(vaultStore.windowMode, prefs));
  const accountFilteredTxs = $derived(
    filterTransactionsByAccount(
      vaultStore.vault.transactions,
      vaultStore.selectedAccountId,
      vaultStore.vault.accounts,
    ),
  );
  const rangeTxs = $derived(filterTransactionsInRange(accountFilteredTxs, range));
  const activeAccount = $derived(
    vaultStore.vault.accounts.find((a) => a.id === vaultStore.selectedAccountId) ?? null,
  );
  const activeInstitutionName = $derived(
    vaultStore.selectedAccountId.startsWith('inst:') ? vaultStore.selectedAccountId.slice(5) : null,
  );
  const fullRangeTxs = $derived(filterTransactionsInRange(vaultStore.vault.transactions, range));
  const ecosystem = $derived(
    buildInstitutionEcosystem(
      vaultStore.vault.accounts,
      fullRangeTxs,
      vaultStore.vault.buckets,
      prefs,
      vaultStore.vault.holdings,
      vaultStore.vault.investmentActivities,
    ),
  );

  const cashflow = $derived(buildCashflowSummary(rangeTxs, vaultStore.vault.buckets, prefs));
  const periodDelta = $derived(
    buildPeriodDelta(accountFilteredTxs, vaultStore.vault.buckets, range, prefs),
  );
  const series = $derived(buildCashflowSeries(accountFilteredTxs, vaultStore.vault.buckets, range, prefs));
  const monthlyTable = $derived(
    buildMonthlyCashflowTable(accountFilteredTxs, vaultStore.vault.buckets, prefs, 12),
  );
  const breakdown = $derived(buildBucketBreakdown(rangeTxs, vaultStore.vault.buckets, prefs));
  const budgetPacing = $derived(buildBudgetPacing(rangeTxs, vaultStore.vault.buckets, range, prefs));
  const pacingByBucket = $derived(new Map(budgetPacing.items.map((p) => [p.bucket.id, p])));
  const visibleBreakdownRows = $derived(
    (showAllCategories ? breakdown : breakdown.slice(0, 10)).map((item) => ({
      item,
      pace: pacingByBucket.get(item.bucket.id) ?? null,
    })),
  );
  const activeCardUtil = $derived(
    activeAccount?.type === 'credit_card' &&
      activeAccount.creditLimit &&
      typeof activeAccount.currentBalance === 'number'
      ? (activeAccount.currentBalance / activeAccount.creditLimit) * 100
      : null,
  );

  // Simplified 1-bar Income Flow allocation (Spent + Invested + Saved)
  const incomeFlowSegments = $derived.by(() => {
    if (cashflow.earned <= 0) return [];
    const spentAmt = cashflow.spent;
    const invAmt = cashflow.invested;
    const savedAmt = Math.max(0, cashflow.earned - spentAmt - invAmt);
    const total = Math.max(cashflow.earned, spentAmt + invAmt + savedAmt);
    if (total <= 0) return [];
    return [
      { id: 'spent', label: 'Spent', amount: spentAmt, pct: (spentAmt / total) * 100, color: 'var(--danger)' },
      { id: 'invested', label: 'Invested', amount: invAmt, pct: (invAmt / total) * 100, color: 'var(--info)' },
      { id: 'saved', label: 'Saved', amount: savedAmt, pct: (savedAmt / total) * 100, color: 'var(--accent)' },
    ].filter((s) => s.amount > 0);
  });

  const monthlySubBurn = $derived(
    vaultStore.vault.subscriptions
      .filter((s) => s.active)
      .reduce(
        (acc, s) =>
          acc + convertCurrency(monthlyEquivalent(s), s.currency, currency, prefs.usdToInrRate),
        0,
      ),
  );

  const netWorthSummary = $derived(
    summarizeNetWorth(
      vaultStore.vault.netWorthAccounts,
      vaultStore.vault.holdings,
      prefs,
      vaultStore.vault.accounts,
      vaultStore.vault.investmentActivities,
      vaultStore.vault.preciousMetalLots ?? [],
      vaultStore.marketPrices,
    ),
  );

  // Active Hero numbers (live-scrubbed or full-window)
  const activeEarned = $derived(hovered ? hovered.earned : cashflow.earned);
  const activeSpent = $derived(hovered ? hovered.spent : cashflow.spent);
  const activeNet = $derived(hovered ? hovered.net : cashflow.net);
  const hasAnyEarningsInWindow = $derived(cashflow.earned > 0);
  const activeSavingsRate = $derived(
    activeEarned > 0 ? ((activeEarned - activeSpent) / activeEarned) * 100 : null,
  );

  const STANDARD_ROLLING_DAYS = [7, 14, 30, 90];
  const windowPills = $derived.by<{ id: WindowMode; label: string }[]>(() => {
    const pills: { id: WindowMode; label: string }[] = [
      { id: '7d', label: '7D' },
      { id: '14d', label: '14D' },
      { id: '30d', label: '30D' },
      { id: '90d', label: '90D' },
    ];
    if (!STANDARD_ROLLING_DAYS.includes(prefs.customRollingDays)) {
      pills.push({ id: 'custom_days', label: `${prefs.customRollingDays}D` });
    }
    pills.push(
      { id: 'cycle', label: 'Cycle' },
      { id: 'ytd', label: 'YTD' },
      { id: 'fy', label: 'FY' },
    );
    return pills;
  });

  function isWindowActive(id: WindowMode): boolean {
    if (vaultStore.windowMode === id) return true;
    if (vaultStore.windowMode === 'custom_days') {
      const alias: Record<number, WindowMode> = { 7: '7d', 14: '14d', 30: '30d', 90: '90d' };
      return alias[prefs.customRollingDays] === id;
    }
    return false;
  }

  function selectWindow(mode: WindowMode) {
    vaultStore.windowMode = mode;
    hovered = null;
  }

  function toggleExpand(bucketId: string) {
    expandedBuckets = { ...expandedBuckets, [bucketId]: !expandedBuckets[bucketId] };
  }

  function formatSigned(val: number): string {
    const sign = val > 0 ? '+' : val < 0 ? '-' : '';
    return `${sign}${formatMoney(Math.abs(val), currency)}`;
  }
</script>

<div class="space-y-6">
  <div class="flex items-center justify-between gap-3">
    <div class="min-w-0">
      <AccountSwitcher />
    </div>
    <div class="hidden md:flex items-center shrink-0 ml-auto">
      <NotificationBell />
    </div>
  </div>

  <!-- Hero Cashflow Header + Single Diverging Cashflow Plot -->
  <section class="surface rounded-xl p-4 sm:p-6">
    <div class="flex flex-col sm:flex-row sm:items-start justify-between gap-3 sm:gap-4">
      <div class="min-w-0">
        <div class="text-xs font-medium text-[var(--text-muted)] tracking-tight flex flex-wrap items-center gap-2">
          <span>
            {#if hovered}
              {hovered.rangeLabel}
            {:else if activeAccount}
              {activeAccount.name} · {range.label}
            {:else if activeInstitutionName}
              {activeInstitutionName} Ecosystem · {range.label}
            {:else if vaultStore.selectedAccountId === 'group:credit_card'}
              All Credit Cards · {range.label}
            {:else if vaultStore.selectedAccountId === 'group:bank'}
              All Bank Accounts · {range.label}
            {:else if hasAnyEarningsInWindow}
              Net Cashflow · {range.label}
            {:else}
              Spent · {range.label}
            {/if}
          </span>
          {#if activeAccount && activeCardUtil !== null && activeAccount.creditLimit && typeof activeAccount.currentBalance === 'number'}
            <span class="px-2 py-0.5 rounded-full surface-subtle text-[11px] tabular">
              Balance <span class="privacy-val">{formatMoney(activeAccount.currentBalance, activeAccount.currency)}</span> / <span class="privacy-val">{formatMoney(activeAccount.creditLimit, activeAccount.currency)}</span> ({activeCardUtil.toFixed(0)}%)
            </span>
          {/if}
          {#if owedSummary.pendingCount > 0}
            <button
              type="button"
              class="px-2 py-0.5 rounded-full bg-[var(--warning-soft)] text-[var(--warning)] text-[11px] font-medium tabular hover:opacity-85 transition-opacity cursor-pointer"
              onclick={() => (owedDrawerOpen = true)}
            >
              Owed to you · <span class="privacy-val">{formatMoney(owedSummary.totalPendingDisplay, currency)}</span>
            </button>
          {/if}
        </div>

        <div class="mt-1.5 flex flex-wrap items-baseline gap-2.5">
          {#if hasAnyEarningsInWindow}
            <div
              class="text-[36px] sm:text-[46px] leading-none hero-num {activeNet > 0
                ? 'text-[var(--accent)]'
                : activeNet < 0
                  ? 'text-[var(--danger)]'
                  : ''}"
            >
              {formatSigned(activeNet)}
            </div>
            {#if activeSavingsRate !== null}
              <span
                class="text-[11px] font-semibold px-2.5 py-0.5 rounded-full tabular {activeSavingsRate >= 0
                  ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                  : 'bg-[var(--danger-soft)] text-[var(--danger)]'}"
              >
                {activeSavingsRate >= 0
                  ? `${activeSavingsRate.toFixed(0)}% saved`
                  : `${Math.abs(activeSavingsRate).toFixed(0)}% over`}
              </span>
            {/if}
          {:else}
            <div class="text-[36px] sm:text-[46px] leading-none hero-num">
              {formatMoney(activeSpent, currency)}
            </div>
          {/if}
        </div>
      </div>

      <div class="flex items-center gap-2 shrink-0">
        <button
          type="button"
          class="btn-ghost px-3 py-2 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 border border-[var(--border)] hover:border-[var(--border-strong)]"
          onclick={() => (vaultStore.activeModule = 'ingest')}
        >
          <ScanLine class="w-3.5 h-3.5 text-[var(--accent)]" />
          <span>Import</span>
        </button>
        <button
          type="button"
          class="btn-primary px-3.5 py-2 text-xs inline-flex items-center gap-1.5"
          onclick={() => (vaultStore.quickAddOpen = true)}
        >
          <Plus class="w-3.5 h-3.5" />
          Add
        </button>
      </div>
    </div>

    <!-- Locked Earnings / Spending / Invested / Savings Rate Strip -->
    <div class="mt-5 grid {cashflow.invested > 0 ? 'grid-cols-2 sm:grid-cols-4' : 'grid-cols-3'} gap-2.5 sm:gap-4 py-3 hairline-t hairline-b">
      <div class="min-w-0">
        <div class="flex items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
          <span class="w-1.5 h-1.5 rounded-full bg-[var(--accent)] shrink-0"></span>
          Earned
          {#if !hovered && periodDelta.earnedDeltaPct !== null}
            <span
              class="text-[10px] font-semibold tabular {periodDelta.earnedDeltaPct >= 0
                ? 'text-[var(--accent)]'
                : 'text-[var(--danger)]'}"
              title="vs previous period"
            >
              {periodDelta.earnedDeltaPct >= 0 ? '↑' : '↓'}{Math.abs(periodDelta.earnedDeltaPct).toFixed(0)}%
            </span>
          {/if}
        </div>
        <div class="text-[15px] sm:text-lg font-semibold tabular mt-0.5 truncate privacy-val">
          {formatMoney(activeEarned, currency)}
        </div>
      </div>

      <div class="min-w-0">
        <div class="flex items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
          <span class="w-1.5 h-1.5 rounded-full bg-[var(--danger)] shrink-0"></span>
          Spent
          {#if !hovered && periodDelta.spentDeltaPct !== null}
            <span
              class="text-[10px] font-semibold tabular {periodDelta.spentDeltaPct <= 0
                ? 'text-[var(--accent)]'
                : 'text-[var(--danger)]'}"
              title="vs previous period"
            >
              {periodDelta.spentDeltaPct > 0 ? '↑' : '↓'}{Math.abs(periodDelta.spentDeltaPct).toFixed(0)}%
            </span>
          {/if}
        </div>
        <div class="text-[15px] sm:text-lg font-semibold tabular mt-0.5 truncate privacy-val">
          {formatMoney(activeSpent, currency)}
        </div>
      </div>

      {#if cashflow.invested > 0}
        <div class="min-w-0">
          <div class="flex items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
            <span class="w-1.5 h-1.5 rounded-full bg-[var(--info)] shrink-0"></span>
            Invested
          </div>
          <div class="text-[15px] sm:text-lg font-semibold tabular mt-0.5 truncate privacy-val">
            {formatMoney(cashflow.invested, currency)}
          </div>
        </div>
      {/if}

      <div class="min-w-0">
        <div class="flex items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
          <span class="w-1.5 h-1.5 rounded-full bg-[var(--text)] shrink-0"></span>
          {hovered || !hasAnyEarningsInWindow ? 'Net' : 'Savings Rate'}
        </div>
        <div
          class="text-[15px] sm:text-lg font-semibold tabular mt-0.5 truncate {hovered || !hasAnyEarningsInWindow ? 'privacy-val' : ''} {activeNet > 0 && hasAnyEarningsInWindow
            ? 'text-[var(--accent)]'
            : activeNet < 0 && hasAnyEarningsInWindow
              ? 'text-[var(--danger)]'
              : ''}"
        >
          {#if hovered || !hasAnyEarningsInWindow}
            {formatSigned(activeNet)}
          {:else if activeSavingsRate !== null}
            {activeSavingsRate.toFixed(1)}%
          {:else}
            —
          {/if}
        </div>
      </div>
    </div>

    <!-- Single Cashflow Plot OR Razor-Clean Monthly Cashflow Table -->
    <div class="mt-4">
      {#if cashflowView === 'chart'}
        <CashflowChart points={series.points} height={212} {currency} onHover={(pt) => (hovered = pt)} />
      {:else if monthlyTable.rows.length === 0}
        <div class="py-10 text-center text-xs text-[var(--text-muted)]">
          No monthly cashflow activity yet for this account scope.
        </div>
      {:else}
        <div class="relative overflow-hidden rounded-xl">
          <div class="sm:hidden pb-1.5 text-[10px] font-medium text-[var(--text-faint)] text-right">
            Swipe for more →
          </div>
          <div class="overflow-x-auto no-scrollbar sm:overflow-x-auto">
            <div class="min-w-[540px]">
              <!-- Table Header -->
              <div
                class="grid grid-cols-[minmax(108px,1.25fr)_repeat(4,minmax(82px,1fr))_minmax(60px,0.7fr)] gap-2 pr-3 py-2.5 hairline-b bg-[var(--bg-subtle)] text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]"
              >
                <div class="sticky left-0 z-10 bg-[var(--bg-subtle)] pl-3 pr-2">Month</div>
                <div class="text-right">Earned</div>
                <div class="text-right">Spent</div>
                <div class="text-right">Invested</div>
                <div class="text-right">Net</div>
                <div class="text-right">Rate</div>
              </div>

              <!-- Month Rows (Click to drill straight into that YYYY-MM in Expenses) -->
              <div class="divide-y divide-[var(--border)]">
                {#each monthlyTable.rows as row (row.monthKey)}
                  <button
                    type="button"
                    class="w-full grid grid-cols-[minmax(108px,1.25fr)_repeat(4,minmax(82px,1fr))_minmax(60px,0.7fr)] gap-2 pr-3 py-2.5 text-xs text-left items-center hover:bg-[var(--bg-subtle)]/70 transition-colors cursor-pointer group"
                    onclick={() =>
                      vaultStore.navigateToExpenses({
                        bucketId: 'all',
                        query: '',
                        month: row.monthKey,
                      })}
                    title={`Open ${row.label} in Expenses (${row.txCount} entries)`}
                  >
                    <div class="sticky left-0 z-10 bg-[var(--bg-elevated)] group-hover:bg-[var(--bg-subtle)] pl-3 pr-2 flex items-center gap-1.5 min-w-0 transition-colors">
                      <span class="font-medium text-[var(--text)] truncate">{row.label}</span>
                      <ChevronRight class="w-3 h-3 text-[var(--text-faint)] opacity-0 group-hover:opacity-100 transition-opacity shrink-0" />
                    </div>
                    <div class="text-right tabular text-[var(--text)] privacy-val">
                      {row.earned > 0 ? formatMoney(row.earned, currency) : '—'}
                    </div>
                    <div class="text-right tabular text-[var(--text)] privacy-val">
                      {row.spent > 0 ? formatMoney(row.spent, currency) : '—'}
                    </div>
                    <div class="text-right tabular text-[var(--text-muted)] privacy-val">
                      {row.invested > 0 ? formatMoney(row.invested, currency) : '—'}
                    </div>
                    <div
                      class="text-right tabular font-semibold privacy-val {row.net > 0
                        ? 'text-[var(--accent)]'
                        : row.net < 0
                          ? 'text-[var(--danger)]'
                          : 'text-[var(--text-muted)]'}"
                    >
                      {formatSigned(row.net)}
                    </div>
                    <div
                      class="text-right tabular font-medium {row.savingsRate !== null && row.savingsRate >= 0
                        ? 'text-[var(--accent)]'
                        : row.savingsRate !== null
                          ? 'text-[var(--danger)]'
                          : 'text-[var(--text-faint)]'}"
                    >
                      {row.savingsRate !== null ? `${row.savingsRate.toFixed(0)}%` : '—'}
                    </div>
                  </button>
                {/each}
              </div>

              <!-- Average & Total Footer -->
              <div class="hairline-t bg-[var(--bg-subtle)] divide-y divide-[var(--border)]">
                <div
                  class="grid grid-cols-[minmax(108px,1.25fr)_repeat(4,minmax(82px,1fr))_minmax(60px,0.7fr)] gap-2 pr-3 py-2 text-[11px] text-[var(--text-muted)] tabular"
                >
                  <div class="sticky left-0 z-10 bg-[var(--bg-subtle)] pl-3 pr-2 font-medium">Monthly Avg</div>
                  <div class="text-right privacy-val">
                    {monthlyTable.averages.earned > 0
                      ? formatMoney(monthlyTable.averages.earned, currency)
                      : '—'}
                  </div>
                  <div class="text-right privacy-val">
                    {monthlyTable.averages.spent > 0
                      ? formatMoney(monthlyTable.averages.spent, currency)
                      : '—'}
                  </div>
                  <div class="text-right privacy-val">
                    {monthlyTable.averages.invested > 0
                      ? formatMoney(monthlyTable.averages.invested, currency)
                      : '—'}
                  </div>
                  <div class="text-right font-medium text-[var(--text)] privacy-val">
                    {formatSigned(monthlyTable.averages.net)}
                  </div>
                  <div class="text-right text-[var(--text-faint)]">—</div>
                </div>

                <div
                  class="grid grid-cols-[minmax(108px,1.25fr)_repeat(4,minmax(82px,1fr))_minmax(60px,0.7fr)] gap-2 pr-3 py-2.5 text-xs font-semibold tabular"
                >
                  <div class="sticky left-0 z-10 bg-[var(--bg-subtle)] pl-3 pr-2">Total ({monthlyTable.rows.length}m)</div>
                  <div class="text-right privacy-val">{formatMoney(monthlyTable.totals.earned, currency)}</div>
                  <div class="text-right privacy-val">{formatMoney(monthlyTable.totals.spent, currency)}</div>
                  <div class="text-right text-[var(--text-muted)] privacy-val">
                    {monthlyTable.totals.invested > 0
                      ? formatMoney(monthlyTable.totals.invested, currency)
                      : '—'}
                  </div>
                  <div
                    class="text-right privacy-val {monthlyTable.totals.net > 0
                      ? 'text-[var(--accent)]'
                      : monthlyTable.totals.net < 0
                        ? 'text-[var(--danger)]'
                        : ''}"
                  >
                    {formatSigned(monthlyTable.totals.net)}
                  </div>
                  <div
                    class="text-right {monthlyTable.totals.savingsRate !== null &&
                    monthlyTable.totals.savingsRate >= 0
                      ? 'text-[var(--accent)]'
                      : monthlyTable.totals.savingsRate !== null
                        ? 'text-[var(--danger)]'
                        : 'text-[var(--text-faint)]'}"
                  >
                    {monthlyTable.totals.savingsRate !== null
                      ? `${monthlyTable.totals.savingsRate.toFixed(0)}%`
                      : '—'}
                  </div>
                </div>
              </div>
            </div>
          </div>
          <div
            class="sm:hidden pointer-events-none absolute top-6 bottom-0 right-0 w-6 bg-gradient-to-l from-[var(--bg-elevated)] to-transparent"
            aria-hidden="true"
          ></div>
        </div>
      {/if}
    </div>

    <!-- Window Selector Bar + Chart | Monthly Toggle + Granularity Tag -->
    <div class="mt-2 pt-2 hairline-t flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
      <div class="flex items-center justify-between sm:justify-start gap-0.5 sm:gap-1 overflow-x-auto no-scrollbar">
        {#each windowPills as pill}
          <button
            type="button"
            class="px-2 sm:px-2.5 py-1.5 text-xs font-semibold tracking-tight transition-[color] duration-[120ms] ease-[var(--ease-out)] relative shrink-0 {isWindowActive(pill.id)
              ? 'text-[var(--accent)]'
              : 'text-[var(--text-muted)] hover:text-[var(--text)]'}"
            onclick={() => selectWindow(pill.id)}
          >
            {pill.label}
            {#if isWindowActive(pill.id)}
              <span class="absolute left-1.5 right-1.5 sm:left-2 sm:right-2 bottom-0 h-[2px] rounded-full bg-[var(--accent)]"></span>
            {/if}
          </button>
        {/each}
      </div>

      <div class="flex items-center justify-end gap-2 shrink-0">
        {#if cashflowView === 'chart' && series.granularity.toLowerCase() !== 'monthly'}
          <span class="text-[11px] text-[var(--text-faint)] hidden sm:inline">{series.granularity}</span>
        {/if}
        <div class="flex rounded-lg seg-track p-0.5 text-[10px] font-medium">
          <button
            type="button"
            class="px-2.5 py-1 rounded-md seg-tab {cashflowView === 'chart' ? 'seg-tab-active' : ''}"
            onclick={() => (cashflowView = 'chart')}
          >
            Chart
          </button>
          <button
            type="button"
            class="px-2.5 py-1 rounded-md seg-tab {cashflowView === 'monthly' ? 'seg-tab-active' : ''}"
            onclick={() => {
              cashflowView = 'monthly';
              hovered = null;
            }}
          >
            Monthly
          </button>
        </div>
        <button
          type="button"
          class="btn-ghost p-1.5"
          title="Customize rolling days & billing cycle"
          onclick={() => (showWindowTuner = !showWindowTuner)}
        >
          <SlidersHorizontal class="w-3.5 h-3.5" />
        </button>
      </div>
    </div>

    {#if showWindowTuner}
      <div class="mt-3 pt-3.5 hairline-t grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
        <label class="flex items-center justify-between gap-3">
          <span class="text-[var(--text-muted)]">Rolling window (days)</span>
          <input
            type="number"
            min="2"
            max="365"
            class="input-clean w-20 py-1 text-right tabular"
            value={prefs.customRollingDays}
            onchange={(e) =>
              vaultStore.updatePreferences({
                customRollingDays: Math.max(2, Math.min(365, Number(e.currentTarget.value) || 30)),
              })}
          />
        </label>
        <label class="flex items-center justify-between gap-3">
          <span class="text-[var(--text-muted)]">Billing cycle day</span>
          <input
            type="number"
            min="1"
            max="28"
            class="input-clean w-20 py-1 text-right tabular"
            value={prefs.billingCycleStartDay}
            onchange={(e) =>
              vaultStore.updatePreferences({
                billingCycleStartDay: Math.max(1, Math.min(28, Number(e.currentTarget.value) || 1)),
              })}
          />
        </label>
      </div>
    {/if}

    <!-- Income Flow Ribbon -->
    {#if incomeFlowSegments.length > 1}
      <div class="mt-4 pt-4 hairline-t space-y-2">
        <div class="flex items-center justify-between text-[11px]">
          <span class="font-semibold tracking-tight">Income Flow</span>
          <span class="text-[var(--text-faint)] tabular"><span class="privacy-val">{formatMoney(cashflow.earned, currency)}</span> earned</span>
        </div>
        <div class="h-2 w-full rounded-full overflow-hidden flex gap-0.5 bg-[var(--bg-subtle)]">
          {#each incomeFlowSegments as seg (seg.id)}
            <div
              style={`width:${Math.max(2, seg.pct)}%; background:${seg.color}`}
              title={`${seg.label}: ${formatMoney(seg.amount, currency)} (${seg.pct.toFixed(0)}%)`}
            ></div>
          {/each}
        </div>
        <div class="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] tabular">
          {#each incomeFlowSegments as seg (seg.id)}
            <span class="inline-flex items-center gap-1.5 text-[var(--text-muted)]">
              <span class="w-1.5 h-1.5 rounded-full" style={`background:${seg.color}`}></span>
              <span>{seg.label}</span>
              <strong class="text-[var(--text)] privacy-val">{formatMoney(seg.amount, currency)}</strong>
              <span class="text-[var(--text-faint)]">{seg.pct.toFixed(0)}%</span>
            </span>
          {/each}
        </div>
      </div>
    {/if}
  </section>

  <!-- Institution Ecosystem Subsections (BofA · Chase · Robinhood) -->
  {#if ecosystem.length > 1 && vaultStore.selectedAccountId === 'all'}
    <section class="space-y-2.5">
      <div class="flex items-center justify-between">
        <h2 class="text-xs font-semibold tracking-tight">Ecosystem</h2>
        <button
          type="button"
          class="text-xs text-[var(--text-muted)] hover:text-[var(--text)]"
          onclick={() => (vaultStore.activeModule = 'net-worth')}
        >
          Balances
        </button>
      </div>

      <div class="grid grid-cols-1 {ecosystem.length === 4 ? 'sm:grid-cols-2 lg:grid-cols-4' : 'sm:grid-cols-3'} gap-3">
        {#each ecosystem as inst (inst.id)}
          <button
            type="button"
            class="surface rounded-xl p-4 text-left hover:border-[var(--border-strong)] transition-[border-color,transform] duration-[120ms] ease-[var(--ease-out)] active:scale-[0.99] space-y-3"
            onclick={() => {
              if (inst.accounts.length === 0 && inst.investmentsValue > 0) {
                vaultStore.activeModule = 'investments';
              } else {
                vaultStore.selectedAccountId = inst.id;
              }
            }}
          >
            <div class="flex items-center justify-between gap-2">
              <div class="flex items-center gap-2 min-w-0">
                <span class="w-2.5 h-2.5 rounded-full shrink-0" style={`background:${inst.color}`}></span>
                <span class="text-sm font-semibold truncate">{inst.institution}</span>
              </div>
              <span class="text-[10px] font-medium px-2 py-0.5 rounded-md surface-subtle text-[var(--text-muted)] shrink-0">
                {#if inst.accounts.length > 0 && inst.investmentsValue > 0}
                  {inst.accounts.length} {inst.accounts.length === 1 ? 'acct' : 'accts'} + inv
                {:else if inst.accounts.length > 0}
                  {inst.accounts.length} {inst.accounts.length === 1 ? 'acct' : 'accts'}
                {:else}
                  Portfolio
                {/if}
              </span>
            </div>

            <div class="pt-2 hairline-t flex items-center justify-between text-xs tabular">
              <div>
                {#if inst.accounts.length === 0 && inst.investmentsValue > 0}
                  <div class="text-[10px] text-[var(--text-faint)]">Portfolio</div>
                  <div class="font-semibold text-[var(--info)] privacy-val">{formatMoney(inst.investmentsValue, currency)}</div>
                {:else}
                  <div class="text-[10px] text-[var(--text-faint)]">Spent ({range.label.split(' ')[0]})</div>
                  <div class="font-semibold privacy-val">{formatMoney(inst.windowSpent, currency)}</div>
                {/if}
              </div>
              <div class="text-right">
                <div class="text-[10px] text-[var(--text-faint)]">
                  {inst.cashAssets + inst.investmentsValue > 0 ? 'Net Position' : 'Card Owed'}
                </div>
                <div class="font-semibold privacy-val {inst.netPosition < 0 ? 'text-[var(--danger)]' : 'text-[var(--accent)]'}">
                  {inst.cashAssets + inst.investmentsValue > 0
                    ? formatMoney(inst.netPosition, currency)
                    : inst.cardLiabilities > 0
                      ? `-${formatMoney(inst.cardLiabilities, currency)}`
                      : '—'}
                </div>
              </div>
            </div>
          </button>
        {/each}
      </div>
    </section>
  {/if}

  <!-- Spending by Category (clean standalone breakdown) -->
  <section class="space-y-3">
    <div class="flex items-center justify-between gap-2">
      <h2 class="text-sm font-semibold tracking-tight">Spending by Category</h2>
      <div class="flex items-center gap-3 text-xs">
        <button
          type="button"
          class="inline-flex items-center gap-1 text-[var(--text-muted)] hover:text-[var(--text)]"
          onclick={() => (budgetModalOpen = true)}
        >
          <Target class="w-3 h-3" />
          Budgets
        </button>
        <button
          type="button"
          class="text-[var(--text-muted)] hover:text-[var(--text)]"
          onclick={() => vaultStore.navigateToExpenses({ bucketId: 'all', query: '' })}
        >
          Ledger
        </button>
      </div>
    </div>

    {#if breakdown.length === 0}
      <div class="surface-subtle rounded-xl p-8 text-center">
        <p class="text-sm font-medium">No spending in {range.label.toLowerCase()}</p>
        <p class="text-xs text-[var(--text-muted)] mt-1">
          Import a statement or add an entry to see where your money goes.
        </p>
        <button
          type="button"
          class="btn-primary mt-4 px-4 py-2 text-xs"
          onclick={() => (vaultStore.activeModule = 'ingest')}
        >
          Import
        </button>
      </div>
    {:else}
      <div class="surface rounded-xl overflow-hidden">
        <div class="px-4 pt-4 pb-3 hairline-b">
          <div class="h-2.5 w-full rounded-full overflow-hidden flex gap-0.5 bg-[var(--bg-subtle)]">
            {#each breakdown as item}
              <div
                style={`width:${Math.max(1.5, item.share)}%; background:${item.bucket.color}`}
                title={`${item.bucket.name}: ${formatMoney(item.total, currency)} (${item.share.toFixed(1)}%)`}
              ></div>
            {/each}
          </div>
        </div>

        <div class="px-4 py-2 hairline-b bg-[var(--bg-subtle)] flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
          <span>Category</span>
          <span>Amount / Share</span>
        </div>

        <div class="divide-y divide-[var(--border)]">
          {#each visibleBreakdownRows as row (row.item.bucket.id)}
            <div class="px-4 py-3.5 hover:bg-[var(--bg-subtle)]/55 transition-colors">
              <div class="flex items-center justify-between text-sm gap-3">
                <div class="flex items-center gap-1.5 min-w-0 flex-1">
                  {#if row.item.subcategories.length > 0}
                    <button
                      type="button"
                      class="p-0.5 -ml-1 rounded text-[var(--text-faint)] hover:text-[var(--text)] shrink-0"
                      aria-label={expandedBuckets[row.item.bucket.id] ? `Collapse ${row.item.bucket.name}` : `Expand ${row.item.bucket.name}`}
                      onclick={() => toggleExpand(row.item.bucket.id)}
                    >
                      {#if expandedBuckets[row.item.bucket.id]}
                        <ChevronDown class="w-3.5 h-3.5" />
                      {:else}
                        <ChevronRight class="w-3.5 h-3.5" />
                      {/if}
                    </button>
                  {/if}
                  <button
                    type="button"
                    class="flex items-center gap-2.5 min-w-0 text-left flex-1 group cursor-pointer"
                    onclick={() => vaultStore.navigateToExpenses({ bucketId: row.item.bucket.id, query: '' })}
                    title={`Open ${row.item.bucket.name} in Expenses`}
                  >
                    <span class="w-2.5 h-2.5 rounded-full shrink-0" style={`background:${row.item.bucket.color}`}></span>
                    <span class="font-medium truncate group-hover:underline">{row.item.bucket.name}</span>
                  </button>
                </div>

                <button
                  type="button"
                  class="text-right tabular shrink-0 cursor-pointer"
                  onclick={() => vaultStore.navigateToExpenses({ bucketId: row.item.bucket.id, query: '' })}
                >
                  <span class="font-semibold privacy-val">{formatMoney(row.item.total, currency)}</span>
                  <span class="text-[11px] text-[var(--text-faint)] ml-2 inline-block w-8 text-right">{row.item.share.toFixed(0)}%</span>
                </button>
              </div>

              {#if row.pace}
                <div class="mt-2 space-y-1">
                  <div class="relative h-1.5 w-full rounded-full bg-[var(--bg-subtle)] overflow-hidden">
                    <div
                      class="h-full rounded-full"
                      style={`width:${Math.min(100, row.pace.usedPct)}%; background:${row.pace.status === 'over' ? 'var(--danger)' : row.pace.status === 'watch' ? 'var(--warning)' : 'var(--accent)'}`}
                    ></div>
                    <div
                      class="absolute top-0 bottom-0 w-0.5 bg-[var(--text)]/55"
                      style={`left:${row.pace.pacePct}%`}
                      title="Today's month pace"
                    ></div>
                  </div>
                  <div class="flex items-center justify-between text-[10px] tabular text-[var(--text-muted)]">
                    <span class={row.pace.status === 'over' ? 'text-[var(--danger)] font-semibold' : row.pace.status === 'watch' ? 'text-[var(--warning)] font-medium' : 'text-[var(--accent)]'}>
                      {#if row.pace.status === 'over'}
                        Over by <span class="privacy-val">{formatMoney(Math.abs(row.pace.remaining), currency)}</span>
                      {:else}
                        <span class="privacy-val">{formatMoney(row.pace.remaining, currency)}</span> left
                      {/if}
                    </span>
                    <span><span class="privacy-val">{formatMoney(row.pace.budget, currency)}</span> target</span>
                  </div>
                </div>
              {/if}

              {#if row.item.subcategories.length > 0 && expandedBuckets[row.item.bucket.id]}
                <div class="mt-2.5 pl-6 space-y-1.5 hairline-t pt-2">
                  {#each row.item.subcategories as sub (sub.bucket.id)}
                    <button
                      type="button"
                      class="w-full flex items-center justify-between text-xs text-[var(--text-muted)] hover:text-[var(--text)] cursor-pointer"
                      onclick={() => vaultStore.navigateToExpenses({ bucketId: sub.bucket.id, query: '' })}
                    >
                      <span class="truncate">{sub.bucket.name}</span>
                      <span class="tabular font-medium text-[var(--text)] privacy-val">
                        {formatMoney(sub.total, currency)}
                      </span>
                    </button>
                  {/each}
                </div>
              {/if}
            </div>
          {/each}
        </div>

        {#if breakdown.length > 10}
          <div class="hairline-t px-4 py-2.5 text-center bg-[var(--bg-subtle)]/40">
            <button
              type="button"
              class="text-xs font-medium text-[var(--text-muted)] hover:text-[var(--text)]"
              onclick={() => (showAllCategories = !showAllCategories)}
            >
              {showAllCategories ? 'Show top 10' : `Show all ${breakdown.length} categories`}
            </button>
          </div>
        {/if}
      </div>
    {/if}
  </section>

  <!-- Quiet Commitments, Wealth & Ledger Footer Strip -->
  <section class="pt-4 hairline-t flex flex-wrap items-center justify-between gap-4 text-xs">
    <div class="flex flex-wrap items-center gap-5">
      <button
        type="button"
        class="inline-flex items-center gap-2 text-[var(--text-muted)] hover:text-[var(--text)] transition-colors"
        onclick={() => (vaultStore.activeModule = 'subscriptions')}
      >
        <span class="w-1.5 h-1.5 rounded-full bg-[var(--fixed)]"></span>
        <span>Subscriptions</span>
        <strong class="text-[var(--text)] tabular privacy-val">{formatMoney(monthlySubBurn, currency)}/mo</strong>
        <ArrowUpRight class="w-3.5 h-3.5" />
      </button>

      <button
        type="button"
        class="inline-flex items-center gap-2 text-[var(--text-muted)] hover:text-[var(--text)] transition-colors"
        onclick={() => (vaultStore.activeModule = 'net-worth')}
      >
        <span class="w-1.5 h-1.5 rounded-full bg-[var(--accent)]"></span>
        <span>Net Worth</span>
        <strong class="text-[var(--text)] tabular privacy-val">{formatMoney(netWorthSummary.netWorth, currency)}</strong>
        <ArrowUpRight class="w-3.5 h-3.5" />
      </button>
    </div>

    <button
      type="button"
      class="inline-flex items-center gap-1 text-[var(--text-muted)] hover:text-[var(--text)] transition-colors"
      onclick={() => vaultStore.navigateToExpenses({ bucketId: 'all', query: '' })}
    >
      <span>All Transactions</span>
      <ArrowUpRight class="w-3.5 h-3.5" />
    </button>
  </section>
</div>

<BudgetPacingModal bind:open={budgetModalOpen} />
<OwedToMeDrawer bind:open={owedDrawerOpen} />
