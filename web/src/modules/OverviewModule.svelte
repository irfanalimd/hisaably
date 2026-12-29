<script lang="ts">
  import { ArrowUpRight, ChevronDown, ChevronRight, Plus, ScanLine, SlidersHorizontal, Target } from 'lucide-svelte';
  import AccountSwitcher from '../components/AccountSwitcher.svelte';
  import BudgetPacingModal from '../components/BudgetPacingModal.svelte';
  import CashflowChart from '../components/CashflowChart.svelte';
  import CategoryPickerModal from '../components/CategoryPickerModal.svelte';
  import NotificationBell from '../components/NotificationBell.svelte';
  import OwedToMeDrawer from '../components/OwedToMeDrawer.svelte';
  import type { Transaction, WindowMode } from '../lib/types';
  import {
    buildBucketBreakdown,
    buildBudgetPacing,
    buildCashflowSeries,
    buildCashflowSummary,
    buildInstitutionEcosystem,
    buildPeriodDelta,
    buildSpendStructure,
    buildTopMerchants,
    classifyCashflowRole,
    convertCurrency,
    filterTransactionsByAccount,
    filterTransactionsInRange,
    formatMoney,
    getBucketDisplayPath,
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
  let activityFilter = $state<'all' | 'income' | 'spend'>('all');
  let railMode = $state<'accounts' | 'rails'>('accounts');
  let allocationMode = $state<'categories' | 'merchants'>('categories');
  let budgetModalOpen = $state(false);
  let quickPickerOpen = $state(false);
  let quickPickerTxId = $state<string | null>(null);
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
  const bucketById = $derived(new Map(vaultStore.vault.buckets.map((b) => [b.id, b])));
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
  const structure = $derived(
    buildSpendStructure(rangeTxs, vaultStore.vault.buckets, prefs, vaultStore.vault.accounts),
  );
  const breakdown = $derived(buildBucketBreakdown(rangeTxs, vaultStore.vault.buckets, prefs));
  const topMerchants = $derived(buildTopMerchants(rangeTxs, vaultStore.vault.buckets, prefs, 8));
  const budgetPacing = $derived(buildBudgetPacing(rangeTxs, vaultStore.vault.buckets, range, prefs));
  const pacingByBucket = $derived(new Map(budgetPacing.items.map((p) => [p.bucket.id, p])));
  const topBreakdownRows = $derived(
    breakdown.slice(0, 8).map((item) => ({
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

  // Monarch-style 1-bar Income Flow allocation (Fixed + Variable + Invested + Saved)
  const incomeFlowSegments = $derived.by(() => {
    if (cashflow.earned <= 0) return [];
    const fixedAmt = structure.fixed;
    const varAmt = structure.variable;
    const invAmt = cashflow.invested;
    const savedAmt = Math.max(0, cashflow.earned - fixedAmt - varAmt - invAmt);
    const total = Math.max(cashflow.earned, fixedAmt + varAmt + invAmt + savedAmt);
    if (total <= 0) return [];
    return [
      { id: 'fixed', label: 'Fixed', amount: fixedAmt, pct: (fixedAmt / total) * 100, color: 'var(--fixed)' },
      { id: 'variable', label: 'Variable', amount: varAmt, pct: (varAmt / total) * 100, color: 'var(--danger)' },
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

  const recentTxs = $derived.by(() => {
    const out: Transaction[] = [];
    for (const tx of accountFilteredTxs) {
      const role = classifyCashflowRole(tx, bucketById);
      if (activityFilter === 'income' && role !== 'income') continue;
      if (activityFilter === 'spend' && role !== 'spend' && role !== 'refund') continue;
      out.push(tx);
      if (out.length >= 8) break;
    }
    return out;
  });

  const quickPickerTx = $derived(
    quickPickerTxId ? vaultStore.vault.transactions.find((t) => t.id === quickPickerTxId) ?? null : null,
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

  function openQuickPicker(tx: Transaction) {
    quickPickerTxId = tx.id;
    quickPickerOpen = true;
  }

  function formatSigned(val: number): string {
    const sign = val > 0 ? '+' : val < 0 ? '-' : '';
    return `${sign}${formatMoney(Math.abs(val), currency)}`;
  }
</script>

<div class="space-y-8">
  <div class="flex items-center justify-between gap-3">
    <div class="min-w-0">
      <AccountSwitcher />
    </div>
    <div class="hidden md:flex items-center shrink-0 ml-auto">
      <NotificationBell />
    </div>
  </div>

  <!-- Hero Cashflow Header + Single Diverging Cashflow Plot -->
  <section class="surface rounded-2xl p-4 sm:p-6">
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
              Balance {formatMoney(activeAccount.currentBalance, activeAccount.currency)} / {formatMoney(activeAccount.creditLimit, activeAccount.currency)} ({activeCardUtil.toFixed(0)}%)
            </span>
          {/if}
          {#if owedSummary.pendingCount > 0}
            <button
              type="button"
              class="px-2 py-0.5 rounded-full bg-[var(--warning-soft)] text-[var(--warning)] text-[11px] font-medium tabular hover:opacity-85 transition-opacity cursor-pointer"
              onclick={() => (owedDrawerOpen = true)}
            >
              Owed to you · {formatMoney(owedSummary.totalPendingDisplay, currency)}
            </button>
          {/if}
        </div>

        <div class="mt-1.5 flex flex-wrap items-baseline gap-2.5">
          {#if hasAnyEarningsInWindow}
            <div
              class="text-[34px] sm:text-[44px] font-semibold leading-none hero-num {activeNet > 0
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
            <div class="text-[34px] sm:text-[44px] font-semibold leading-none hero-num">
              {formatMoney(activeSpent, currency)}
            </div>
          {/if}
        </div>
      </div>

      <div class="flex items-center gap-2 shrink-0">
        <button
          type="button"
          class="btn-ghost px-3 py-2 text-xs font-medium inline-flex items-center gap-1.5 border border-[var(--border)] hover:border-[var(--border-strong)]"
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
        <div class="text-[15px] sm:text-lg font-semibold tabular mt-0.5 truncate">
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
        <div class="text-[15px] sm:text-lg font-semibold tabular mt-0.5 truncate">
          {formatMoney(activeSpent, currency)}
        </div>
      </div>

      {#if cashflow.invested > 0}
        <div class="min-w-0">
          <div class="flex items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
            <span class="w-1.5 h-1.5 rounded-full bg-[var(--info)] shrink-0"></span>
            Invested
          </div>
          <div class="text-[15px] sm:text-lg font-semibold tabular mt-0.5 truncate">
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
          class="text-[15px] sm:text-lg font-semibold tabular mt-0.5 truncate {activeNet > 0 && hasAnyEarningsInWindow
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
                class="grid grid-cols-[minmax(108px,1.25fr)_repeat(4,minmax(82px,1fr))_minmax(60px,0.7fr)] gap-2 pr-3 py-2.5 hairline-b bg-[var(--bg-subtle)] text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]"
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
                    <div class="text-right tabular text-[var(--text)]">
                      {row.earned > 0 ? formatMoney(row.earned, currency) : '—'}
                    </div>
                    <div class="text-right tabular text-[var(--text)]">
                      {row.spent > 0 ? formatMoney(row.spent, currency) : '—'}
                    </div>
                    <div class="text-right tabular text-[var(--text-muted)]">
                      {row.invested > 0 ? formatMoney(row.invested, currency) : '—'}
                    </div>
                    <div
                      class="text-right tabular font-semibold {row.net > 0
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
                  <div class="text-right">
                    {monthlyTable.averages.earned > 0
                      ? formatMoney(monthlyTable.averages.earned, currency)
                      : '—'}
                  </div>
                  <div class="text-right">
                    {monthlyTable.averages.spent > 0
                      ? formatMoney(monthlyTable.averages.spent, currency)
                      : '—'}
                  </div>
                  <div class="text-right">
                    {monthlyTable.averages.invested > 0
                      ? formatMoney(monthlyTable.averages.invested, currency)
                      : '—'}
                  </div>
                  <div class="text-right font-medium text-[var(--text)]">
                    {formatSigned(monthlyTable.averages.net)}
                  </div>
                  <div class="text-right text-[var(--text-faint)]">—</div>
                </div>

                <div
                  class="grid grid-cols-[minmax(108px,1.25fr)_repeat(4,minmax(82px,1fr))_minmax(60px,0.7fr)] gap-2 pr-3 py-2.5 text-xs font-semibold tabular"
                >
                  <div class="sticky left-0 z-10 bg-[var(--bg-subtle)] pl-3 pr-2">Total ({monthlyTable.rows.length}m)</div>
                  <div class="text-right">{formatMoney(monthlyTable.totals.earned, currency)}</div>
                  <div class="text-right">{formatMoney(monthlyTable.totals.spent, currency)}</div>
                  <div class="text-right text-[var(--text-muted)]">
                    {monthlyTable.totals.invested > 0
                      ? formatMoney(monthlyTable.totals.invested, currency)
                      : '—'}
                  </div>
                  <div
                    class="text-right {monthlyTable.totals.net > 0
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
        <div class="flex rounded-full surface-subtle p-0.5 text-[10px] font-medium">
          <button
            type="button"
            class="px-2 py-0.5 rounded-full transition-[background-color,color] duration-[120ms] ease-[var(--ease-out)] {cashflowView === 'chart'
              ? 'bg-[var(--bg-elevated)] text-[var(--text)] shadow-xs'
              : 'text-[var(--text-muted)] hover:text-[var(--text)]'}"
            onclick={() => (cashflowView = 'chart')}
          >
            Chart
          </button>
          <button
            type="button"
            class="px-2 py-0.5 rounded-full transition-[background-color,color] duration-[120ms] ease-[var(--ease-out)] {cashflowView === 'monthly'
              ? 'bg-[var(--bg-elevated)] text-[var(--text)] shadow-xs'
              : 'text-[var(--text-muted)] hover:text-[var(--text)]'}"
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
          <span class="text-[var(--text-faint)] tabular">{formatMoney(cashflow.earned, currency)} earned</span>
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
              <strong class="text-[var(--text)]">{formatMoney(seg.amount, currency)}</strong>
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
            class="surface rounded-2xl p-4 text-left hover:border-[var(--border-strong)] transition-[border-color,transform] duration-[120ms] ease-[var(--ease-out)] active:scale-[0.99] space-y-3"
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
              <span class="text-[10px] font-medium px-2 py-0.5 rounded-full surface-subtle text-[var(--text-muted)] shrink-0">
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
                  <div class="font-semibold text-[var(--info)]">{formatMoney(inst.investmentsValue, currency)}</div>
                {:else}
                  <div class="text-[10px] text-[var(--text-faint)]">Spent ({range.label.split(' ')[0]})</div>
                  <div class="font-semibold">{formatMoney(inst.windowSpent, currency)}</div>
                {/if}
              </div>
              <div class="text-right">
                <div class="text-[10px] text-[var(--text-faint)]">
                  {inst.cashAssets + inst.investmentsValue > 0 ? 'Net Position' : 'Card Owed'}
                </div>
                <div class="font-semibold {inst.netPosition < 0 ? 'text-[var(--danger)]' : 'text-[var(--accent)]'}">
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

  <!-- Spend Segregation Pair: Fixed vs Variable + By Payment Rail (Zero Overlap) -->
  {#if structure.totalSpent > 0}
    <section class="grid grid-cols-1 md:grid-cols-2 gap-4">
      <!-- Fixed vs Variable -->
      <div class="surface rounded-2xl p-4 space-y-3.5">
        <div class="flex items-center justify-between">
          <h2 class="text-xs font-semibold tracking-tight">Fixed vs Variable</h2>
          <span class="text-[11px] text-[var(--text-muted)] tabular">
            {structure.fixedPct.toFixed(0)}% fixed
          </span>
        </div>

        <div class="h-2 w-full rounded-full overflow-hidden flex gap-0.5 bg-[var(--bg-subtle)]">
          {#if structure.fixed > 0}
            <div style={`width:${Math.max(2, structure.fixedPct)}%; background:var(--fixed)`}></div>
          {/if}
          {#if structure.variable > 0}
            <div style={`width:${Math.max(2, structure.variablePct)}%; background:var(--text); opacity:0.72`}></div>
          {/if}
        </div>

        <div class="space-y-2 text-xs">
          <div class="flex items-center justify-between gap-2">
            <div class="min-w-0">
              <div class="flex items-center gap-2">
                <span class="w-2 h-2 rounded-full bg-[var(--fixed)] shrink-0"></span>
                <span class="font-medium">Fixed</span>
              </div>
              {#if structure.fixedDrivers.length > 0}
                <div class="text-[11px] text-[var(--text-faint)] pl-4 truncate">
                  {structure.fixedDrivers.join(' · ')}
                </div>
              {/if}
            </div>
            <div class="text-right tabular shrink-0">
              <span class="font-semibold">{formatMoney(structure.fixed, currency)}</span>
              <span class="text-[11px] text-[var(--text-faint)] ml-1.5">{structure.fixedPct.toFixed(0)}%</span>
            </div>
          </div>

          <div class="flex items-center justify-between gap-2">
            <div class="flex items-center gap-2">
              <span class="w-2 h-2 rounded-full bg-[var(--text)] opacity-75 shrink-0"></span>
              <span class="font-medium">Variable</span>
            </div>
            <div class="text-right tabular shrink-0">
              <span class="font-semibold">{formatMoney(structure.variable, currency)}</span>
              <span class="text-[11px] text-[var(--text-faint)] ml-1.5">{structure.variablePct.toFixed(0)}%</span>
            </div>
          </div>
        </div>
      </div>

      <!-- By Account & Card (with Rails micro-toggle & 1-click drill-down) -->
      <div class="surface rounded-2xl p-4 flex flex-col justify-between gap-3.5">
        <div class="space-y-3.5">
          <div class="flex items-center justify-between gap-2">
            <h2 class="text-xs font-semibold tracking-tight">
              {railMode === 'accounts' ? 'By Account' : 'By Rail'}
            </h2>
            <div class="flex rounded-full surface-subtle p-0.5 text-[10px] font-medium">
              <button
                type="button"
                class="px-2 py-0.5 rounded-full transition-[background-color,color] duration-[120ms] ease-[var(--ease-out)] {railMode === 'accounts' ? 'bg-[var(--bg-elevated)] text-[var(--text)] shadow-xs' : 'text-[var(--text-muted)]'}"
                onclick={() => (railMode = 'accounts')}
              >
                Accounts
              </button>
              <button
                type="button"
                class="px-2 py-0.5 rounded-full transition-[background-color,color] duration-[120ms] ease-[var(--ease-out)] {railMode === 'rails' ? 'bg-[var(--bg-elevated)] text-[var(--text)] shadow-xs' : 'text-[var(--text-muted)]'}"
                onclick={() => (railMode = 'rails')}
              >
                Rails
              </button>
            </div>
          </div>

          {#if railMode === 'accounts'}
            <div class="h-2 w-full rounded-full overflow-hidden flex gap-0.5 bg-[var(--bg-subtle)]">
              {#each structure.byAccount as item}
                <div
                  style={`width:${Math.max(2, item.share)}%; background:${item.color}`}
                  title={`${item.label}: ${formatMoney(item.total, currency)} (${item.share.toFixed(0)}%)`}
                ></div>
              {/each}
            </div>

            <div class="space-y-2 text-xs">
              {#each structure.byAccount as item}
                <button
                  type="button"
                  class="w-full flex items-center justify-between gap-2 text-left hover:opacity-80 transition-opacity"
                  onclick={() => {
                    if (item.accountId) vaultStore.selectedAccountId = item.accountId;
                  }}
                >
                  <div class="flex items-center gap-2 min-w-0">
                    <span class="w-2 h-2 rounded-full shrink-0" style={`background:${item.color}`}></span>
                    <span class="font-medium truncate">{item.label}</span>
                  </div>
                  <div class="text-right tabular shrink-0">
                    <span class="font-semibold">{formatMoney(item.total, currency)}</span>
                    <span class="text-[11px] text-[var(--text-faint)] ml-1.5">{item.share.toFixed(0)}%</span>
                  </div>
                </button>
              {/each}
            </div>
          {:else}
            <div class="h-2 w-full rounded-full overflow-hidden flex gap-0.5 bg-[var(--bg-subtle)]">
              {#each structure.rails as rail}
                <div
                  style={`width:${Math.max(2, rail.share)}%; background:${rail.color}`}
                  title={`${rail.label}: ${formatMoney(rail.total, currency)} (${rail.share.toFixed(0)}%)`}
                ></div>
              {/each}
            </div>

            <div class="space-y-2 text-xs">
              {#each structure.rails as rail}
                <div class="flex items-center justify-between gap-2">
                  <div class="flex items-center gap-2 min-w-0">
                    <span class="w-2 h-2 rounded-full shrink-0" style={`background:${rail.color}`}></span>
                    <span class="font-medium truncate">{rail.label}</span>
                  </div>
                  <div class="text-right tabular shrink-0">
                    <span class="font-semibold">{formatMoney(rail.total, currency)}</span>
                    <span class="text-[11px] text-[var(--text-faint)] ml-1.5">{rail.share.toFixed(0)}%</span>
                  </div>
                </div>
              {/each}
            </div>
          {/if}
        </div>

        {#if structure.excludedTransfers > 0}
          <div class="pt-2.5 hairline-t flex items-center justify-between text-[11px] text-[var(--text-faint)] tabular">
            <span>Excluded transfers</span>
            <span>{formatMoney(structure.excludedTransfers, currency)}</span>
          </div>
        {/if}
      </div>
    </section>
  {/if}

  <!-- Two-Column Detail: Primary Allocation + Recent Activity -->
  <section class="grid grid-cols-1 lg:grid-cols-12 gap-6">
    <!-- Primary Allocation / Top Merchants (Strictly Non-Overlapping) -->
    <div class="lg:col-span-5 space-y-3">
      <div class="flex items-center justify-between gap-2">
        <div class="flex items-center gap-2.5">
          <div class="flex rounded-full surface-subtle p-0.5 text-[11px] font-medium">
            <button
              type="button"
              class="px-2.5 py-0.5 rounded-full transition-[background-color,color] duration-[120ms] ease-[var(--ease-out)] {allocationMode === 'categories'
                ? 'bg-[var(--bg-elevated)] text-[var(--text)] shadow-xs'
                : 'text-[var(--text-muted)]'}"
              onclick={() => (allocationMode = 'categories')}
            >
              Categories
            </button>
            <button
              type="button"
              class="px-2.5 py-0.5 rounded-full transition-[background-color,color] duration-[120ms] ease-[var(--ease-out)] {allocationMode === 'merchants'
                ? 'bg-[var(--bg-elevated)] text-[var(--text)] shadow-xs'
                : 'text-[var(--text-muted)]'}"
              onclick={() => (allocationMode = 'merchants')}
            >
              Merchants
            </button>
          </div>
        </div>
        <div class="flex items-center gap-2.5 text-xs">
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

      {#if allocationMode === 'merchants'}
        {#if topMerchants.length === 0}
          <div class="surface-subtle rounded-2xl p-6 text-center text-xs text-[var(--text-muted)]">
            No merchant spend in {range.label.toLowerCase()}.
          </div>
        {:else}
          <div class="surface rounded-2xl divide-y divide-[var(--border)]">
            {#each topMerchants as m (m.merchant)}
              <button
                type="button"
                class="w-full px-3.5 py-3 flex items-center justify-between gap-2 text-left hover:bg-[var(--bg-subtle)] transition-colors"
                onclick={() => vaultStore.navigateToExpenses({ bucketId: 'all', query: m.merchant })}
              >
                <div class="flex items-center gap-2 min-w-0">
                  <span class="w-2 h-2 rounded-full shrink-0" style={`background:${m.bucketColor}`}></span>
                  <span class="text-sm font-medium truncate">{m.merchant}</span>
                  <span class="text-[10px] text-[var(--text-faint)] tabular shrink-0">{m.count}×</span>
                </div>
                <div class="text-right tabular shrink-0 text-sm">
                  <span class="font-semibold">{formatMoney(m.total, currency)}</span>
                  <span class="text-[11px] text-[var(--text-faint)] ml-1.5">{m.share.toFixed(0)}%</span>
                </div>
              </button>
            {/each}
          </div>
        {/if}
      {:else if breakdown.length === 0}
        <div class="surface-subtle rounded-2xl p-6 text-center">
          <p class="text-sm font-medium">No spending in {range.label.toLowerCase()}</p>
          <p class="text-xs text-[var(--text-muted)] mt-1">
            Import a statement to see spending breakdown.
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
        <div class="surface rounded-2xl overflow-hidden">
          <div class="px-4 pt-4 pb-3 hairline-b">
            <div class="h-2 w-full rounded-full overflow-hidden flex gap-0.5 bg-[var(--bg-subtle)]">
              {#each breakdown as item}
                <div
                  style={`width:${Math.max(1.5, item.share)}%; background:${item.bucket.color}`}
                  title={`${item.bucket.name}: ${formatMoney(item.total, currency)} (${item.share.toFixed(1)}%)`}
                ></div>
              {/each}
            </div>
          </div>

          <div class="divide-y divide-[var(--border)]">
            {#each topBreakdownRows as row (row.item.bucket.id)}
              <div class="p-3.5">
                <div class="flex items-center justify-between text-sm gap-2">
                  <button
                    type="button"
                    class="flex items-center gap-2 min-w-0 text-left {row.item.subcategories.length > 0 ? 'cursor-pointer' : 'cursor-default'}"
                    onclick={() => row.item.subcategories.length > 0 && toggleExpand(row.item.bucket.id)}
                  >
                    {#if row.item.subcategories.length > 0}
                      {#if expandedBuckets[row.item.bucket.id]}
                        <ChevronDown class="w-3.5 h-3.5 text-[var(--text-faint)] shrink-0" />
                      {:else}
                        <ChevronRight class="w-3.5 h-3.5 text-[var(--text-faint)] shrink-0" />
                      {/if}
                    {/if}
                    <span class="w-2.5 h-2.5 rounded-full shrink-0" style={`background:${row.item.bucket.color}`}></span>
                    <span class="font-medium truncate">{row.item.bucket.name}</span>
                  </button>

                  <div class="text-right tabular shrink-0">
                    <span class="font-semibold">{formatMoney(row.item.total, currency)}</span>
                    <span class="text-[11px] text-[var(--text-faint)] ml-1.5">{row.item.share.toFixed(0)}%</span>
                  </div>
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
                        {row.pace.status === 'over'
                          ? `Over by ${formatMoney(Math.abs(row.pace.remaining), currency)}`
                          : `${formatMoney(row.pace.remaining, currency)} left`}
                      </span>
                      <span>{formatMoney(row.pace.budget, currency)} target</span>
                    </div>
                  </div>
                {/if}

                {#if row.item.subcategories.length > 0 && expandedBuckets[row.item.bucket.id]}
                  <div class="mt-2.5 pl-5 space-y-1.5 hairline-t pt-2">
                    {#each row.item.subcategories as sub}
                      <div class="flex items-center justify-between text-xs text-[var(--text-muted)]">
                        <span class="truncate">{sub.bucket.name}</span>
                        <span class="tabular font-medium text-[var(--text)]">
                          {formatMoney(sub.total, currency)}
                        </span>
                      </div>
                    {/each}
                  </div>
                {/if}
              </div>
            {/each}
          </div>
        </div>
      {/if}
    </div>

    <!-- Recent Activity (Segregated: All | Income | Spend) -->
    <div class="lg:col-span-7 space-y-3">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="flex flex-wrap items-center gap-2.5">
          <h2 class="text-sm font-semibold tracking-tight">Recent Activity</h2>
          <div class="flex rounded-full surface-subtle p-0.5 text-[11px] font-medium">
            {#each ['all', 'income', 'spend'] as mode}
              <button
                type="button"
                class="px-2.5 py-0.5 rounded-full capitalize transition-[background-color,color] duration-[120ms] ease-[var(--ease-out)] {activityFilter === mode
                  ? 'bg-[var(--bg-elevated)] text-[var(--text)] shadow-xs'
                  : 'text-[var(--text-muted)]'}"
                onclick={() => (activityFilter = mode as 'all' | 'income' | 'spend')}
              >
                {mode}
              </button>
            {/each}
          </div>
        </div>

        <button
          type="button"
          class="text-xs text-[var(--text-muted)] hover:text-[var(--text)] shrink-0"
          onclick={() => (vaultStore.activeModule = 'expenses')}
        >
          View all
        </button>
      </div>

      {#if recentTxs.length === 0}
        <div class="surface-subtle rounded-2xl p-6 text-center">
          <p class="text-sm font-medium">No activity yet</p>
          <p class="text-xs text-[var(--text-muted)] mt-1">
            Add an entry or import a statement.
          </p>
        </div>
      {:else}
        <div class="surface rounded-2xl divide-y divide-[var(--border)]">
          {#each recentTxs as tx (tx.id)}
            <div class="px-4 py-3 flex items-center justify-between gap-3">
              <div class="min-w-0">
                <div class="text-sm font-medium truncate">{tx.merchant}</div>
                <div class="flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--text-muted)] mt-0.5 tabular">
                  <span>{tx.date}</span>
                  <span>·</span>
                  <button
                    type="button"
                    class="inline-flex items-center gap-1 hover:text-[var(--text)] hover:underline"
                    onclick={() => openQuickPicker(tx)}
                    title="Click to move category or cross-tag"
                  >
                    <span
                      class="w-1.5 h-1.5 rounded-full"
                      style={`background:${bucketById.get(tx.bucketId)?.color ?? 'var(--text-faint)'}`}
                    ></span>
                    {getBucketDisplayPath(tx.bucketId, bucketById)}
                  </button>
                  {#if tx.extraBucketIds?.length}
                    <span class="text-[10px] text-[var(--text-faint)]">+{tx.extraBucketIds.length}</span>
                  {/if}
                  <span class="hidden sm:inline">· {tx.source}</span>
                </div>
              </div>
              <div class="text-right shrink-0 tabular">
                <div
                  class="text-sm font-semibold {tx.direction === 'credit'
                    ? 'text-[var(--accent)]'
                    : ''}"
                >
                  {tx.direction === 'credit' ? '+' : '-'}{formatMoney(tx.amount, tx.currency)}
                </div>
                {#if tx.currency !== currency}
                  <div class="text-[10px] text-[var(--text-faint)]">
                    ≈ {formatMoney(convertCurrency(tx.amount, tx.currency, currency, prefs.usdToInrRate), currency)}
                  </div>
                {/if}
              </div>
            </div>
          {/each}
        </div>
      {/if}
    </div>
  </section>

  <!-- Quiet Commitments & Wealth Footer Strip -->
  <section class="pt-4 hairline-t flex flex-wrap items-center justify-between gap-4 text-xs">
    <button
      type="button"
      class="inline-flex items-center gap-2 text-[var(--text-muted)] hover:text-[var(--text)] transition-colors"
      onclick={() => (vaultStore.activeModule = 'subscriptions')}
    >
      <span class="w-1.5 h-1.5 rounded-full bg-[var(--fixed)]"></span>
      <span>Subscriptions</span>
      <strong class="text-[var(--text)] tabular">{formatMoney(monthlySubBurn, currency)}/mo</strong>
      <ArrowUpRight class="w-3.5 h-3.5" />
    </button>

    <button
      type="button"
      class="inline-flex items-center gap-2 text-[var(--text-muted)] hover:text-[var(--text)] transition-colors"
      onclick={() => (vaultStore.activeModule = 'net-worth')}
    >
      <span class="w-1.5 h-1.5 rounded-full bg-[var(--accent)]"></span>
      <span>Net Worth</span>
      <strong class="text-[var(--text)] tabular">{formatMoney(netWorthSummary.netWorth, currency)}</strong>
      <ArrowUpRight class="w-3.5 h-3.5" />
    </button>
  </section>
</div>

<BudgetPacingModal bind:open={budgetModalOpen} />
<OwedToMeDrawer bind:open={owedDrawerOpen} />

<CategoryPickerModal
  bind:open={quickPickerOpen}
  title={quickPickerTx?.merchant ?? 'Move Category'}
  subtitle={quickPickerTx ? `${formatMoney(quickPickerTx.amount, quickPickerTx.currency)} · ${quickPickerTx.date}` : ''}
  primaryBucketId={quickPickerTx?.bucketId ?? ''}
  extraBucketIds={quickPickerTx?.extraBucketIds ?? []}
  onSelectPrimary={(bucketId) => {
    if (quickPickerTxId) vaultStore.updateTransactionBucket(quickPickerTxId, bucketId, true);
  }}
  onToggleExtra={(bucketId) => {
    if (quickPickerTxId) vaultStore.toggleTransactionExtraBucket(quickPickerTxId, bucketId);
  }}
/>
