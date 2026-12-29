<script lang="ts">
  import {
    ArrowRightLeft,
    ArrowUpDown,
    Calendar,
    Download,
    FolderTree,
    HandCoins,
    ListChecks,
    Plus,
    Search,
    Sparkles,
    Tag,
    Trash2,
    X,
  } from 'lucide-svelte';
  import AccountSwitcher from '../components/AccountSwitcher.svelte';
  import CategoryManagerDrawer from '../components/CategoryManagerDrawer.svelte';
  import CategoryPickerModal from '../components/CategoryPickerModal.svelte';
  import MerchantRulesDrawer from '../components/MerchantRulesDrawer.svelte';
  import OwedToMeDrawer from '../components/OwedToMeDrawer.svelte';
  import TransactionDrawer from '../components/TransactionDrawer.svelte';
  import TriageDrawer from '../components/TriageDrawer.svelte';
  import type { Transaction } from '../lib/types';
  import {
    classifyCashflowRole,
    convertCurrency,
    filterTransactionsByAccount,
    filterTransactionsInRange,
    formatMoney,
    getBucketDisplayPath,
    isIncomeBucket,
    isInvestmentBucket,
    isTransferBucket,
    matchTransactionBucket,
    resolveDateRange,
    resolveRootBucketId,
    toISODate,
  } from '../lib/vault/analytics';
  import { formatMonthLabel, getAvailableMonths } from '../lib/vault/audit';
  import { exportTransactionsToCsv } from '../lib/vault/ledger';
  import {
    getEffectiveSpendAmount,
    getRemainingOwedAmount,
    summarizeReimbursements,
  } from '../lib/vault/reimbursements';
  import { vaultStore } from '../lib/vault/store.svelte';

  const prefs = $derived(vaultStore.vault.preferences);
  const currency = $derived(prefs.displayCurrency);

  let query = $state(vaultStore.expenseSearchQuery);
  let selectedBucket = $state<string>(vaultStore.expenseFilterBucket);
  let scope = $state<'window' | 'all'>('window');
  let directionFilter = $state<'all' | 'debit' | 'credit'>('all');
  let sortBy = $state<'newest' | 'highest' | 'lowest'>('newest');
  let managerOpen = $state(false);
  let rulesOpen = $state(false);
  let triageOpen = $state(false);
  let owedDrawerOpen = $state(false);

  // Slide-over transaction detail & split inspector
  let drawerOpen = $state(false);
  let drawerTxId = $state<string | null>(null);

  $effect(() => {
    vaultStore.expenseSearchQuery = query;
    vaultStore.expenseFilterBucket = selectedBucket;
  });

  // Single-row swift category/cross-tag picker
  let pickerOpen = $state(false);
  let pickerMode = $state<'single' | 'bulk-primary' | 'bulk-cross'>('single');
  let activeTxId = $state<string | null>(null);

  // Multi-select bulk move (supports Shift+Click range selection!)
  let selectedIds = $state<string[]>([]);
  let lastClickedIdx = $state<number | null>(null);
  let mobileSelectMode = $state(false);

  function toggleMobileSelectMode() {
    mobileSelectMode = !mobileSelectMode;
    if (!mobileSelectMode) {
      selectedIds = [];
      lastClickedIdx = null;
    }
  }

  // Merchant bulk-apply smart toast after moving a single transaction
  let merchantPrompt = $state<{
    merchant: string;
    bucketId: string;
    bucketLabel: string;
    otherMatches: number;
  } | null>(null);
  let promptTimer: ReturnType<typeof setTimeout> | null = null;

  const range = $derived(resolveDateRange(vaultStore.windowMode, prefs));
  const bucketMap = $derived(new Map(vaultStore.vault.buckets.map((b) => [b.id, b])));
  const accountMap = $derived(new Map(vaultStore.vault.accounts.map((a) => [a.id, a])));
  const rootBuckets = $derived(vaultStore.vault.buckets.filter((b) => !b.parentId));
  const selectedIdSet = $derived(new Set(selectedIds));
  const reimbursementSummary = $derived(summarizeReimbursements(vaultStore.vault.transactions, prefs));

  const scopeLabel = $derived.by(() => {
    const sel = vaultStore.selectedAccountId;
    if (!sel || sel === 'all') return null;
    if (sel === 'group:credit_card') return 'All Credit Cards';
    if (sel === 'group:bank') return 'All Bank Accounts';
    if (sel.startsWith('inst:')) return `${sel.slice(5)} Ecosystem`;
    return accountMap.get(sel)?.name ?? null;
  });

  const availableMonths = $derived.by(() => {
    const list = getAvailableMonths(vaultStore.vault.transactions);
    const activeMonth = vaultStore.expenseMonthFilter;
    if (activeMonth !== 'all' && !list.some((m) => m.key === activeMonth)) {
      return [{ key: activeMonth, label: formatMonthLabel(activeMonth) }, ...list];
    }
    return list;
  });

  const periodPickerValue = $derived(
    vaultStore.expenseMonthFilter !== 'all' ? vaultStore.expenseMonthFilter : scope,
  );

  const periodLabel = $derived(
    vaultStore.expenseMonthFilter !== 'all'
      ? formatMonthLabel(vaultStore.expenseMonthFilter)
      : scope === 'window'
        ? range.label
        : 'All time',
  );

  // Subcategories under the currently selected parent category (if any)
  const activeParentId = $derived(
    selectedBucket === 'all' ? null : resolveRootBucketId(selectedBucket, bucketMap),
  );
  const visibleSubcategories = $derived(
    activeParentId ? vaultStore.vault.buckets.filter((b) => b.parentId === activeParentId) : [],
  );

  const periodTxs = $derived.by(() => {
    const byAcc = filterTransactionsByAccount(
      vaultStore.vault.transactions,
      vaultStore.selectedAccountId,
      vaultStore.vault.accounts,
    );
    if (vaultStore.expenseMonthFilter !== 'all') {
      return byAcc.filter((t) => t.date.startsWith(vaultStore.expenseMonthFilter));
    }
    return scope === 'window' ? filterTransactionsInRange(byAcc, range) : byAcc;
  });

  const filteredRows = $derived.by(() => {
    const q = query.trim().toLowerCase();
    const out: { tx: Transaction; isSecondary: boolean; displayAmount: number }[] = [];

    for (const tx of periodTxs) {
      if (directionFilter !== 'all' && tx.direction !== directionFilter) continue;

      const match = matchTransactionBucket(tx, selectedBucket, bucketMap);
      if (!match.matched) continue;

      if (q) {
        const primaryPath = getBucketDisplayPath(tx.bucketId, bucketMap).toLowerCase();
        const extraNames = (tx.extraBucketIds ?? [])
          .map((id) => getBucketDisplayPath(id, bucketMap).toLowerCase())
          .join(' ');
        const linkedAcc = tx.accountId ? accountMap.get(tx.accountId) : undefined;
        const hit =
          tx.merchant.toLowerCase().includes(q) ||
          tx.source.toLowerCase().includes(q) ||
          (tx.note ?? '').toLowerCase().includes(q) ||
          (tx.reimbursement?.counterparty ?? '').toLowerCase().includes(q) ||
          (linkedAcc?.name.toLowerCase().includes(q) ?? false) ||
          (linkedAcc?.institution.toLowerCase().includes(q) ?? false) ||
          primaryPath.includes(q) ||
          extraNames.includes(q);
        if (!hit) continue;
      }

      const displayAmount = convertCurrency(tx.amount, tx.currency, currency, prefs.usdToInrRate);
      out.push({ tx, isSecondary: match.isSecondary, displayAmount });
    }

    if (sortBy === 'highest') {
      out.sort((a, b) => b.displayAmount - a.displayAmount || b.tx.date.localeCompare(a.tx.date));
    } else if (sortBy === 'lowest') {
      out.sort((a, b) => a.displayAmount - b.displayAmount || b.tx.date.localeCompare(a.tx.date));
    } else {
      out.sort(
        (a, b) =>
          b.tx.date.localeCompare(a.tx.date) || b.tx.createdAt.localeCompare(a.tx.createdAt),
      );
    }

    return out;
  });

  const uncategorizedIds = $derived(
    filteredRows.filter((r) => r.tx.bucketId === 'other').map((r) => r.tx.id),
  );

  // Reconciled hero total: uses exact same cashflow accounting rules as Overview (nets refunds,
  // excludes transfers/investments/income when viewing spending, avoids double-counting cross-tags,
  // and applies Option A reimbursement exclusions)
  const filteredHeroTotal = $derived.by(() => {
    const viewingTransfers = selectedBucket !== 'all' && isTransferBucket(selectedBucket, bucketMap);
    const viewingIncome = selectedBucket !== 'all' && isIncomeBucket(selectedBucket, bucketMap);
    const viewingInvestments =
      selectedBucket !== 'all' && isInvestmentBucket(selectedBucket, bucketMap);

    let total = 0;
    for (const r of filteredRows) {
      if (r.isSecondary) continue;
      if (viewingTransfers) {
        total += r.displayAmount;
        continue;
      }
      if (viewingIncome || directionFilter === 'credit') {
        if (r.tx.direction === 'credit' && !isTransferBucket(r.tx.bucketId, bucketMap)) {
          total += r.displayAmount;
        }
        continue;
      }
      if (viewingInvestments) {
        total += r.tx.direction === 'debit' ? r.displayAmount : -r.displayAmount;
        continue;
      }

      const role = classifyCashflowRole(r.tx, bucketMap, accountMap);
      if (role === 'spend') {
        const eff = getEffectiveSpendAmount(r.tx);
        if (eff > 0) {
          total += convertCurrency(eff, r.tx.currency, currency, prefs.usdToInrRate);
        }
      } else if (role === 'refund') total -= r.displayAmount;
    }
    return Math.max(0, total);
  });

  const secondaryCount = $derived(filteredRows.filter((r) => r.isSecondary).length);

  const activeTx = $derived(
    activeTxId ? vaultStore.vault.transactions.find((t) => t.id === activeTxId) ?? null : null,
  );

  function handlePeriodChange(value: string) {
    if (value === 'window') {
      scope = 'window';
      vaultStore.expenseMonthFilter = 'all';
    } else if (value === 'all') {
      scope = 'all';
      vaultStore.expenseMonthFilter = 'all';
    } else {
      vaultStore.expenseMonthFilter = value;
    }
    selectedIds = [];
  }

  function openInspector(tx: Transaction) {
    drawerTxId = tx.id;
    drawerOpen = true;
  }

  function openRowPicker(tx: Transaction) {
    pickerMode = 'single';
    activeTxId = tx.id;
    pickerOpen = true;
  }

  function openBulkPicker(mode: 'bulk-primary' | 'bulk-cross') {
    pickerMode = mode;
    activeTxId = null;
    pickerOpen = true;
  }

  function handlePickerPrimary(bucketId: string) {
    if (pickerMode === 'single' && activeTxId) {
      const res = vaultStore.updateTransactionBucket(activeTxId, bucketId, true);
      if (res.otherMatches > 0) {
        merchantPrompt = {
          merchant: res.merchant,
          bucketId,
          bucketLabel: getBucketDisplayPath(bucketId, bucketMap),
          otherMatches: res.otherMatches,
        };
        if (promptTimer) clearTimeout(promptTimer);
        promptTimer = setTimeout(() => (merchantPrompt = null), 8000);
      }
    } else if (pickerMode === 'bulk-primary' && selectedIds.length > 0) {
      vaultStore.bulkMoveTransactions(selectedIds, bucketId);
      selectedIds = [];
    } else if (pickerMode === 'bulk-cross' && selectedIds.length > 0) {
      vaultStore.bulkAddExtraBucket(selectedIds, bucketId);
      selectedIds = [];
    }
  }

  function handleToggleExtra(bucketId: string) {
    if (pickerMode === 'single' && activeTxId) {
      vaultStore.toggleTransactionExtraBucket(activeTxId, bucketId);
    }
  }

  function applyMerchantMove() {
    if (!merchantPrompt) return;
    vaultStore.applyBucketToMerchant(merchantPrompt.merchant, merchantPrompt.bucketId);
    merchantPrompt = null;
  }

  function toggleRowSelection(idx: number, txId: string, shiftKey: boolean) {
    const set = new Set(selectedIds);
    if (shiftKey && lastClickedIdx !== null) {
      const start = Math.min(lastClickedIdx, idx);
      const end = Math.max(lastClickedIdx, idx);
      for (let i = start; i <= end; i++) {
        const row = filteredRows[i];
        if (row) set.add(row.tx.id);
      }
    } else if (set.has(txId)) {
      set.delete(txId);
    } else {
      set.add(txId);
    }
    lastClickedIdx = idx;
    selectedIds = Array.from(set);
  }

  function toggleSelectAll() {
    if (selectedIds.length === filteredRows.length && filteredRows.length > 0) {
      selectedIds = [];
    } else {
      selectedIds = filteredRows.map((r) => r.tx.id);
    }
  }

  function bulkDelete() {
    vaultStore.bulkDeleteTransactions(selectedIds);
    selectedIds = [];
  }

  function exportFilteredCsv() {
    if (filteredRows.length === 0) return;
    const csv = exportTransactionsToCsv(
      filteredRows.map((r) => r.tx),
      vaultStore.vault.buckets,
      vaultStore.vault.accounts,
    );
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `hisaably-ledger-${toISODate(new Date())}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  function bucketColor(bucketId: string): string {
    return bucketMap.get(bucketId)?.color ?? 'var(--text-faint)';
  }
</script>

<div class="space-y-6">
  <AccountSwitcher />

  <div class="flex flex-wrap items-end justify-between gap-4">
    <div>
      <div class="text-xs font-medium text-[var(--text-muted)]">
        {#if scopeLabel}
          <span class="text-[var(--text)] font-semibold">{scopeLabel}</span> ·
        {/if}
        {periodLabel} · {filteredRows.length} {filteredRows.length === 1 ? 'entry' : 'entries'}
        {#if secondaryCount > 0}
          <span class="text-[var(--accent)]">· +{secondaryCount} tagged</span>
        {/if}
      </div>
      <h1
        class="text-3xl font-semibold tracking-tight hero-num mt-1 {directionFilter === 'credit'
          ? 'text-[var(--accent)]'
          : ''}"
      >
        {directionFilter === 'credit' ? '+' : ''}{formatMoney(filteredHeroTotal, currency)}
      </h1>
    </div>

    <div class="flex flex-wrap items-center gap-1.5 sm:gap-2">
      <button
        type="button"
        class="btn-ghost surface min-h-[40px] sm:min-h-0 px-2.5 sm:px-3 py-2 text-xs font-medium inline-flex items-center gap-1.5"
        onclick={() => (rulesOpen = true)}
        title="Manage merchant auto-categorization rules"
      >
        <Sparkles class="w-3.5 h-3.5 text-[var(--accent)]" />
        Rules
        {#if vaultStore.vault.merchantRules.length > 0}
          <span class="text-[10px] tabular text-[var(--text-muted)]">
            {vaultStore.vault.merchantRules.length}
          </span>
        {/if}
      </button>

      <button
        type="button"
        class="btn-ghost surface min-h-[40px] sm:min-h-0 px-2.5 sm:px-3 py-2 text-xs font-medium inline-flex items-center gap-1.5"
        onclick={() => (managerOpen = true)}
      >
        <FolderTree class="w-3.5 h-3.5" />
        Categories
      </button>

      <button
        type="button"
        class="btn-ghost surface min-w-[40px] min-h-[40px] sm:min-w-0 sm:min-h-0 p-2 text-xs font-medium inline-flex items-center justify-center disabled:opacity-40"
        onclick={exportFilteredCsv}
        disabled={filteredRows.length === 0}
        title="Export filtered ledger as CSV"
        aria-label="Export CSV"
      >
        <Download class="w-3.5 h-3.5" />
      </button>

      <button
        type="button"
        class="btn-primary min-h-[40px] sm:min-h-0 px-3.5 py-2 text-xs inline-flex items-center gap-1.5"
        onclick={() => (vaultStore.quickAddOpen = true)}
      >
        <Plus class="w-3.5 h-3.5" />
        Add
      </button>
    </div>
  </div>

  <!-- Search + Compact Pro Ledger Control Bar + Category Pills -->
  <div class="space-y-2.5">
    <div class="relative">
      <Search class="w-4 h-4 text-[var(--text-faint)] absolute left-3.5 top-1/2 -translate-y-1/2" />
      <input
        type="search"
        class="input-clean w-full pl-10 text-sm"
        placeholder="Search merchants, categories..."
        bind:value={query}
      />
    </div>

    <!-- Single-Line Pro Ledger Filter & Hygiene Strip -->
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div class="flex flex-wrap items-center gap-2">
        <!-- Month Picker -->
        <label class="inline-flex items-center gap-1.5 surface-subtle rounded-full px-2.5 py-1 text-xs">
          <Calendar class="w-3.5 h-3.5 text-[var(--text-faint)] shrink-0" />
          <select
            class="bg-transparent text-xs font-medium text-[var(--text)] focus:outline-none cursor-pointer pr-1"
            aria-label="Filter by period or month"
            value={periodPickerValue}
            onchange={(e) => handlePeriodChange(e.currentTarget.value)}
          >
            <option value="window">{range.label.split(' ')[0]} window</option>
            <option value="all">All Time</option>
            {#if availableMonths.length > 0}
              <optgroup label="By Month">
                {#each availableMonths as m (m.key)}
                  <option value={m.key}>{m.label}</option>
                {/each}
              </optgroup>
            {/if}
          </select>
        </label>

        <!-- Direction Pill (All | Out | In) -->
        <div class="flex rounded-full surface-subtle p-0.5 text-xs font-medium">
          <button
            type="button"
            class="px-2.5 py-1 rounded-full transition-[background-color,color] duration-[120ms] ease-[var(--ease-out)] {directionFilter === 'all'
              ? 'bg-[var(--bg-elevated)] text-[var(--text)] shadow-xs'
              : 'text-[var(--text-muted)] hover:text-[var(--text)]'}"
            onclick={() => (directionFilter = 'all')}
          >
            All
          </button>
          <button
            type="button"
            class="px-2.5 py-1 rounded-full transition-[background-color,color] duration-[120ms] ease-[var(--ease-out)] {directionFilter === 'debit'
              ? 'bg-[var(--bg-elevated)] text-[var(--text)] shadow-xs'
              : 'text-[var(--text-muted)] hover:text-[var(--text)]'}"
            onclick={() => (directionFilter = 'debit')}
          >
            Out
          </button>
          <button
            type="button"
            class="px-2.5 py-1 rounded-full transition-[background-color,color] duration-[120ms] ease-[var(--ease-out)] {directionFilter === 'credit'
              ? 'bg-[var(--bg-elevated)] text-[var(--text)] shadow-xs'
              : 'text-[var(--text-muted)] hover:text-[var(--text)]'}"
            onclick={() => (directionFilter = 'credit')}
          >
            In
          </button>
        </div>

        <!-- Sort Selector -->
        <label class="inline-flex items-center gap-1.5 surface-subtle rounded-full px-2.5 py-1 text-xs">
          <ArrowUpDown class="w-3 h-3 text-[var(--text-faint)] shrink-0" />
          <select
            class="bg-transparent text-xs font-medium text-[var(--text)] focus:outline-none cursor-pointer pr-1"
            aria-label="Sort transactions"
            bind:value={sortBy}
          >
            <option value="newest">Newest</option>
            <option value="highest">Highest</option>
            <option value="lowest">Lowest</option>
          </select>
        </label>
      </div>

      <!-- Subtle Inline Hygiene Triggers -->
      <div class="flex flex-wrap items-center gap-1.5">
        {#if reimbursementSummary.pendingCount > 0}
          <button
            type="button"
            class="surface-subtle hover:border-[var(--border-strong)] rounded-full px-3 py-1 text-xs font-medium inline-flex items-center gap-1.5 transition-[border-color,color] duration-[120ms] ease-[var(--ease-out)]"
            onclick={() => (owedDrawerOpen = true)}
          >
            <HandCoins class="w-3.5 h-3.5 text-[var(--warning)]" />
            <span class="tabular">Owed to me · {formatMoney(reimbursementSummary.totalPendingDisplay, currency)}</span>
            <span class="text-[10px] font-semibold tabular px-1.5 py-0.2 rounded-full bg-[var(--bg-elevated)] text-[var(--text)]">
              {reimbursementSummary.pendingCount}
            </span>
          </button>
        {/if}
        {#if uncategorizedIds.length > 0}
          <button
            type="button"
            class="surface-subtle hover:border-[var(--border-strong)] rounded-full px-3 py-1 text-xs font-medium inline-flex items-center gap-1.5 transition-[border-color,color] duration-[120ms] ease-[var(--ease-out)]"
            onclick={() => (triageOpen = true)}
          >
            <ListChecks class="w-3.5 h-3.5 text-[var(--accent)]" />
            <span>Triage Other</span>
            <span class="text-[10px] font-semibold tabular px-1.5 py-0.2 rounded-full bg-[var(--bg-elevated)] text-[var(--text)]">
              {uncategorizedIds.length}
            </span>
          </button>
        {/if}
      </div>
    </div>

    <!-- Top-Level Categories (2 tidy wrapped rows on desktop, swipeable with fade on mobile) -->
    <div class="relative">
      <div class="flex items-center gap-1.5 overflow-x-auto no-scrollbar pr-6 sm:pr-0 sm:flex-wrap sm:overflow-visible pb-0.5">
        <button
          type="button"
          class="px-2.5 py-1 rounded-full text-xs font-medium shrink-0 transition-colors {selectedBucket === 'all'
            ? 'bg-[var(--text)] text-[var(--bg)]'
            : 'surface-subtle text-[var(--text-muted)] hover:text-[var(--text)]'}"
          onclick={() => (selectedBucket = 'all')}
        >
          All
        </button>
        {#each rootBuckets as b (b.id)}
          <button
            type="button"
            class="px-2.5 py-1 rounded-full text-xs font-medium shrink-0 inline-flex items-center gap-1.5 transition-colors {activeParentId === b.id
              ? 'bg-[var(--text)] text-[var(--bg)]'
              : 'surface-subtle text-[var(--text-muted)] hover:text-[var(--text)]'}"
            onclick={() => (selectedBucket = b.id)}
          >
            <span class="w-2 h-2 rounded-full" style={`background:${b.color}`}></span>
            {b.name}
          </button>
        {/each}
        <button
          type="button"
          class="px-2.5 py-1 rounded-full text-xs font-medium shrink-0 border border-dashed border-[var(--border-strong)] text-[var(--text-muted)] hover:text-[var(--text)]"
          onclick={() => (managerOpen = true)}
        >
          + Manage
        </button>
      </div>
      <div
        class="sm:hidden pointer-events-none absolute inset-y-0 right-0 w-8 bg-gradient-to-l from-[var(--bg)] to-transparent"
        aria-hidden="true"
      ></div>
    </div>

    <!-- Nested Subcategories for the Selected Category -->
    {#if visibleSubcategories.length > 0 && activeParentId}
      <div class="relative">
        <div class="flex items-center gap-1.5 overflow-x-auto no-scrollbar pr-6 sm:pr-0 sm:flex-wrap sm:overflow-visible pl-1">
          <button
            type="button"
            class="px-2.5 py-1 rounded-full text-[11px] font-medium shrink-0 {selectedBucket === activeParentId
              ? 'bg-[var(--accent-soft)] text-[var(--accent)] font-semibold'
              : 'text-[var(--text-muted)] hover:text-[var(--text)] surface-subtle'}"
            onclick={() => (selectedBucket = activeParentId)}
          >
            All {bucketMap.get(activeParentId)?.name}
          </button>
          {#each visibleSubcategories as sub (sub.id)}
            <button
              type="button"
              class="px-2.5 py-1 rounded-full text-[11px] font-medium shrink-0 inline-flex items-center gap-1.5 {selectedBucket === sub.id
                ? 'bg-[var(--accent-soft)] text-[var(--accent)] font-semibold'
                : 'text-[var(--text-muted)] hover:text-[var(--text)] surface-subtle'}"
              onclick={() => (selectedBucket = sub.id)}
            >
              <span class="w-1.5 h-1.5 rounded-full" style={`background:${sub.color}`}></span>
              {sub.name}
            </button>
          {/each}
        </div>
        <div
          class="sm:hidden pointer-events-none absolute inset-y-0 right-0 w-8 bg-gradient-to-l from-[var(--bg)] to-transparent"
          aria-hidden="true"
        ></div>
      </div>
    {/if}
  </div>

  <!-- Ledger List -->
  {#if filteredRows.length === 0}
    <div class="surface-subtle rounded-2xl p-10 text-center">
      <p class="text-sm font-medium">No matching transactions</p>
      <p class="text-xs text-[var(--text-muted)] mt-1">
        Try different filters or import a statement.
      </p>
    </div>
  {:else}
    <div class="surface rounded-2xl overflow-hidden">
      <!-- Slim Selection Header (mobile hides checkboxes until Select mode is toggled) -->
      <div class="px-4 py-1.5 sm:py-2 hairline-b bg-[var(--bg-subtle)] flex items-center justify-between text-[11px] text-[var(--text-muted)]">
        <label
          class="items-center gap-2 cursor-pointer select-none min-h-[32px] sm:min-h-0 {mobileSelectMode
            ? 'inline-flex'
            : 'hidden sm:inline-flex'}"
          title="Shift+Click to select a range"
        >
          <input
            type="checkbox"
            checked={selectedIds.length > 0 && selectedIds.length === filteredRows.length}
            onchange={toggleSelectAll}
            class="accent-[var(--accent)] rounded"
          />
          <span>
            {selectedIds.length > 0
              ? `${selectedIds.length} selected`
              : 'Select all'}
          </span>
        </label>

        {#if !mobileSelectMode}
          <span class="sm:hidden tabular">
            {filteredRows.length} {filteredRows.length === 1 ? 'transaction' : 'transactions'}
          </span>
        {/if}

        <button
          type="button"
          class="sm:hidden btn-ghost min-h-[32px] px-2.5 -mr-2 text-xs font-semibold {mobileSelectMode
            ? 'text-[var(--accent)]'
            : 'text-[var(--text)]'}"
          onclick={toggleMobileSelectMode}
        >
          {mobileSelectMode ? 'Done' : 'Select'}
        </button>
      </div>

      <div class="divide-y divide-[var(--border)]">
        {#each filteredRows as row, idx (row.tx.id)}
          <div
            class="px-4 py-3 flex items-center justify-between gap-3 group transition-[background-color] duration-[120ms] ease-[var(--ease-out)] hover:bg-[var(--bg-subtle)] {selectedIdSet.has(row.tx.id)
              ? 'bg-[var(--accent-soft)]'
              : ''}"
          >
            <div class="flex items-center gap-3 min-w-0 flex-1">
              <input
                type="checkbox"
                checked={selectedIdSet.has(row.tx.id)}
                onclick={(e) => {
                  e.stopPropagation();
                  toggleRowSelection(idx, row.tx.id, e.shiftKey);
                }}
                class="accent-[var(--accent)] shrink-0 cursor-pointer w-4 h-4 sm:w-auto sm:h-auto {mobileSelectMode
                  ? ''
                  : 'hidden sm:block'}"
                aria-label={`Select ${row.tx.merchant}`}
              />

              <div class="min-w-0 flex-1">
                <button
                  type="button"
                  class="w-full min-w-0 text-left cursor-pointer"
                  onclick={() => openInspector(row.tx)}
                  title="Inspect, edit, or split transaction"
                >
                  <div class="flex items-center gap-2 min-w-0">
                    <span class="text-sm font-medium truncate group-hover:text-[var(--text)]">
                      {row.tx.merchant}
                    </span>
                    {#if row.isSecondary}
                      <span class="text-[10px] font-medium px-1.5 py-0.5 rounded bg-[var(--bg-subtle)] text-[var(--text-muted)] shrink-0">
                        Also in
                      </span>
                    {/if}
                    {#if row.tx.importedHash?.includes('|split-')}
                      <span class="text-[10px] font-medium px-1.5 py-0.5 rounded bg-[var(--bg-subtle)] text-[var(--text-muted)] shrink-0">
                        Split
                      </span>
                    {/if}
                    {#if row.tx.reimbursement}
                      {#if row.tx.reimbursement.status === 'pending'}
                        <span class="text-[10px] font-medium px-1.5 py-0.5 rounded bg-[var(--warning-soft)] text-[var(--warning)] shrink-0 tabular">
                          Owed {formatMoney(getRemainingOwedAmount(row.tx), row.tx.currency)} · {row.tx.reimbursement.counterparty}
                        </span>
                      {:else if row.tx.reimbursement.status === 'settled'}
                        <span class="text-[10px] font-medium px-1.5 py-0.5 rounded bg-[var(--accent-soft)] text-[var(--accent)] shrink-0">
                          Paid back · {row.tx.reimbursement.counterparty}
                        </span>
                      {:else}
                        <span class="text-[10px] font-medium px-1.5 py-0.5 rounded bg-[var(--bg-subtle)] text-[var(--text-muted)] shrink-0">
                          My spend
                        </span>
                      {/if}
                    {:else if row.tx.settlesReimbursementTxId}
                      <span class="text-[10px] font-medium px-1.5 py-0.5 rounded bg-[var(--accent-soft)] text-[var(--accent)] shrink-0">
                        Payback
                      </span>
                    {/if}
                  </div>
                </button>
                <div class="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 text-[11px] text-[var(--text-muted)] mt-1 tabular">
                  <button
                    type="button"
                    class="sm:hidden min-h-[28px] text-[11px] font-medium rounded-full px-2.5 py-1 surface-subtle inline-flex items-center gap-1.5 max-w-[175px] text-[var(--text)]"
                    onclick={() => openRowPicker(row.tx)}
                    aria-label={`Change category for ${row.tx.merchant}`}
                  >
                    <span class="w-1.5 h-1.5 rounded-full shrink-0" style={`background:${bucketColor(row.tx.bucketId)}`}></span>
                    <span class="truncate">{getBucketDisplayPath(row.tx.bucketId, bucketMap)}</span>
                  </button>
                  <span>{row.tx.date}</span>
                  <span class="hidden sm:inline">·</span>
                  <span class="truncate max-w-[140px] sm:max-w-none">{row.tx.source}</span>
                  {#if row.tx.note}
                    <span class="hidden sm:inline">·</span>
                    <span class="hidden sm:inline truncate max-w-[180px] text-[var(--text-faint)]">{row.tx.note}</span>
                  {/if}
                  {#if row.tx.extraBucketIds?.length}
                    {#each row.tx.extraBucketIds as extraId}
                      <span class="inline-flex items-center gap-1 text-[10px] px-1.5 py-0.2 rounded-full surface-subtle">
                        <span class="w-1.5 h-1.5 rounded-full" style={`background:${bucketColor(extraId)}`}></span>
                        +{bucketMap.get(extraId)?.name ?? extraId}
                      </span>
                    {/each}
                  {/if}
                </div>
              </div>
            </div>

            <div class="flex items-center gap-2.5 shrink-0 self-start sm:self-center">
              <!-- Swift 1-click Category / Subcategory / Cross-Tag Pill (desktop; mobile uses line 2 pill) -->
              <button
                type="button"
                class="hidden sm:inline-flex text-[11px] font-medium rounded-full px-2.5 py-1 surface-subtle hover:border-[var(--border-strong)] items-center gap-1.5 max-w-[165px] transition-[border-color,color] duration-[120ms] ease-[var(--ease-out)]"
                onclick={() => openRowPicker(row.tx)}
                title="Click to move category, pick subcategory, or cross-tag"
              >
                <span class="w-2 h-2 rounded-full shrink-0" style={`background:${bucketColor(row.tx.bucketId)}`}></span>
                <span class="truncate">{getBucketDisplayPath(row.tx.bucketId, bucketMap)}</span>
              </button>

              <button
                type="button"
                class="text-right min-w-[70px] sm:min-w-[82px] tabular cursor-pointer"
                onclick={() => openInspector(row.tx)}
              >
                <div class="text-sm font-semibold {row.tx.direction === 'credit' ? 'text-[var(--accent)]' : ''}">
                  {row.tx.direction === 'credit' ? '+' : '-'}{formatMoney(row.tx.amount, row.tx.currency)}
                </div>
                {#if row.tx.reimbursement && row.tx.reimbursement.status !== 'written_off'}
                  <div class="text-[10px] text-[var(--text-muted)] tabular">
                    {getEffectiveSpendAmount(row.tx) > 0
                      ? `Yours ${formatMoney(getEffectiveSpendAmount(row.tx), row.tx.currency)}`
                      : 'Excluded'}
                  </div>
                {/if}
              </button>

              <button
                type="button"
                class="hidden sm:inline-flex btn-ghost p-1.5 opacity-0 group-hover:opacity-100 hover:text-[var(--danger)]"
                onclick={() => vaultStore.deleteTransaction(row.tx.id)}
                aria-label="Delete transaction"
              >
                <Trash2 class="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        {/each}
      </div>
    </div>
  {/if}
</div>

<!-- Floating Bulk Action Bar -->
{#if selectedIds.length > 0}
  <div class="fixed bottom-[calc(4.75rem+env(safe-area-inset-bottom))] md:bottom-6 left-1/2 -translate-x-1/2 z-40 px-3 w-full max-w-lg">
    <div class="bg-[var(--text)] text-[var(--bg)] rounded-full px-4 py-2.5 shadow-[var(--shadow-modal)] flex items-center justify-between gap-2 text-xs">
      <div class="flex items-center gap-2 font-semibold pl-1">
        <span class="tabular">{selectedIds.length} selected</span>
        <button
          type="button"
          class="opacity-70 hover:opacity-100"
          onclick={() => (selectedIds = [])}
          aria-label="Clear selection"
        >
          <X class="w-3.5 h-3.5" />
        </button>
      </div>

      <div class="flex items-center gap-1.5">
        <button
          type="button"
          class="px-3 py-1.5 rounded-full bg-[var(--accent)] text-[#FCFBF8] dark:text-[#0B1611] font-semibold inline-flex items-center gap-1 transition-[opacity,transform] duration-[120ms] ease-[var(--ease-out)] active:scale-[0.97]"
          onclick={() => openBulkPicker('bulk-primary')}
        >
          <ArrowRightLeft class="w-3.5 h-3.5" />
          Move
        </button>
        <button
          type="button"
          class="px-3 py-1.5 rounded-full bg-[var(--bg)]/12 hover:bg-[var(--bg)]/20 font-medium inline-flex items-center gap-1 transition-[background-color,transform] duration-[120ms] ease-[var(--ease-out)] active:scale-[0.97]"
          onclick={() => openBulkPicker('bulk-cross')}
        >
          <Tag class="w-3.5 h-3.5" />
          Also Tag
        </button>
        <button
          type="button"
          class="p-1.5 rounded-full hover:bg-[var(--bg)]/15 text-[var(--danger)] transition-[background-color,transform] duration-[120ms] ease-[var(--ease-out)] active:scale-[0.97]"
          onclick={bulkDelete}
          aria-label="Delete selected"
        >
          <Trash2 class="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  </div>
{/if}

<!-- Smart 1-Click Merchant Bulk-Apply Toast -->
{#if merchantPrompt && selectedIds.length === 0}
  <div class="fixed bottom-[calc(4.75rem+env(safe-area-inset-bottom))] md:bottom-6 left-1/2 -translate-x-1/2 z-40 px-3 w-full max-w-md">
    <div class="surface rounded-2xl px-4 py-3 shadow-[var(--shadow-modal)] flex items-center justify-between gap-3 text-xs">
      <span class="min-w-0 truncate">
        Apply <strong>{merchantPrompt.bucketLabel}</strong> to {merchantPrompt.otherMatches} other "{merchantPrompt.merchant}"?
      </span>
      <div class="flex items-center gap-1.5 shrink-0">
        <button type="button" class="btn-accent px-3 py-1.5 text-xs" onclick={applyMerchantMove}>
          Move All
        </button>
        <button type="button" class="btn-ghost p-1" onclick={() => (merchantPrompt = null)} aria-label="Dismiss">
          <X class="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  </div>
{/if}

<CategoryPickerModal
  bind:open={pickerOpen}
  title={pickerMode === 'single'
    ? activeTx?.merchant ?? 'Move Category'
    : pickerMode === 'bulk-primary'
      ? `Move ${selectedIds.length} Expenses`
      : `Cross-Tag ${selectedIds.length} Expenses`}
  subtitle={pickerMode === 'single' && activeTx
    ? `${formatMoney(activeTx.amount, activeTx.currency)} · ${activeTx.date}`
    : pickerMode === 'bulk-cross'
      ? 'Secondary tag (excluded from totals)'
      : 'Primary category'}
  primaryBucketId={pickerMode === 'single' ? activeTx?.bucketId ?? '' : ''}
  extraBucketIds={pickerMode === 'single' ? activeTx?.extraBucketIds ?? [] : []}
  allowCrossTags={pickerMode === 'single'}
  onSelectPrimary={handlePickerPrimary}
  onToggleExtra={handleToggleExtra}
/>

<OwedToMeDrawer
  bind:open={owedDrawerOpen}
  onInspectTransaction={(id) => {
    owedDrawerOpen = false;
    drawerTxId = id;
    drawerOpen = true;
  }}
/>
<TriageDrawer bind:open={triageOpen} transactionIds={uncategorizedIds} />
<TransactionDrawer bind:open={drawerOpen} transactionId={drawerTxId} />
<MerchantRulesDrawer bind:open={rulesOpen} />
<CategoryManagerDrawer bind:open={managerOpen} />
