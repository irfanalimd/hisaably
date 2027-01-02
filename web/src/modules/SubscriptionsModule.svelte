<script lang="ts">
  import {
    Calendar,
    ChevronLeft,
    ChevronRight,
    List,
    Pencil,
    Plus,
    Trash2,
    X,
  } from 'lucide-svelte';
  import { swipeToDismiss } from '../lib/ui/sheetSwipe';
  import type { Bucket, Currency, SubscriptionItem } from '../lib/types';
  import {
    convertCurrency,
    formatMoney,
    getBucketDisplayPath,
    monthlyEquivalent,
    parseISODate,
    resolveRootBucketId,
    toISODate,
  } from '../lib/vault/analytics';
  import {
    buildMonthCalendarGrid,
    getBillsForMonth,
    summarizeRecurringBurn,
  } from '../lib/vault/ledger';
  import { vaultStore } from '../lib/vault/store.svelte';

  const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

  const prefs = $derived(vaultStore.vault.preferences);
  const currency = $derived(prefs.displayCurrency);
  const bucketMap = $derived(new Map(vaultStore.vault.buckets.map((b) => [b.id, b])));

  let viewMode = $state<'list' | 'calendar'>('list');

  // Add new recurring item state
  let showForm = $state(false);
  let name = $state('');
  let amount = $state('');
  let subCurrency = $state<Currency>(vaultStore.vault.preferences.displayCurrency);
  let cadence = $state<SubscriptionItem['cadence']>('monthly');
  let nextBillDate = $state(toISODate(new Date()));
  let bucketId = $state('subscriptions');

  // Inline edit state for any tracked recurring item
  let editingId = $state<string | null>(null);
  let editName = $state('');
  let editAmount = $state('');
  let editCurrency = $state<Currency>('USD');
  let editCadence = $state<SubscriptionItem['cadence']>('monthly');
  let editNextBillDate = $state('');
  let editBucketId = $state('subscriptions');

  // Calendar month navigation & selected day
  const now = new Date();
  const todayIso = toISODate(now);
  let calYear = $state(now.getFullYear());
  let calMonth = $state(now.getMonth()); // 0..11
  let selectedDayIso = $state<string>(todayIso);

  const activeSubs = $derived(vaultStore.vault.subscriptions.filter((s) => s.active));

  const burnSummary = $derived(
    summarizeRecurringBurn(
      vaultStore.vault.subscriptions,
      bucketMap,
      currency,
      prefs.usdToInrRate,
    ),
  );

  // Clean hierarchical category choices for recurring items (Subscriptions, Loans & EMIs, Housing, Utilities, etc.)
  const categoryOptions = $derived.by(() => {
    const roots = vaultStore.vault.buckets.filter(
      (b) => !b.parentId && b.kind !== 'transfer' && b.kind !== 'income',
    );
    const byParent = new Map<string, Bucket[]>();
    for (const b of vaultStore.vault.buckets) {
      if (!b.parentId) continue;
      const arr = byParent.get(b.parentId) ?? [];
      arr.push(b);
      byParent.set(b.parentId, arr);
    }
    const list: { id: string; label: string }[] = [];
    for (const root of roots) {
      list.push({ id: root.id, label: root.name });
      for (const sub of byParent.get(root.id) ?? []) {
        list.push({ id: sub.id, label: `${root.name} › ${sub.name}` });
      }
    }
    return list;
  });

  // Upcoming 30-day renewal timeline
  const upcoming30d = $derived.by(() => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    return activeSubs
      .map((s) => {
        const dt = new Date(s.nextBillDate + 'T00:00:00');
        const diffDays = Math.round((dt.getTime() - today.getTime()) / 86_400_000);
        return { sub: s, diffDays };
      })
      .filter((x) => x.diffDays >= 0 && x.diffDays <= 30)
      .sort((a, b) => a.diffDays - b.diffDays);
  });

  const upcoming30dTotal = $derived(
    upcoming30d.reduce(
      (sum, x) => sum + convertCurrency(x.sub.amount, x.sub.currency, currency, prefs.usdToInrRate),
      0,
    ),
  );

  // Monthly calendar computations
  const calendarMonthLabel = $derived(
    new Date(calYear, calMonth, 1).toLocaleDateString('en-US', {
      month: 'long',
      year: 'numeric',
    }),
  );

  const monthBillsMap = $derived(
    getBillsForMonth(vaultStore.vault.subscriptions, calYear, calMonth),
  );

  const calendarCells = $derived(
    buildMonthCalendarGrid(calYear, calMonth, monthBillsMap, todayIso),
  );

  const monthScheduledTotal = $derived.by(() => {
    let total = 0;
    for (const items of monthBillsMap.values()) {
      for (const s of items) {
        total += convertCurrency(s.amount, s.currency, currency, prefs.usdToInrRate);
      }
    }
    return total;
  });

  const selectedDayBills = $derived(monthBillsMap.get(selectedDayIso) ?? []);
  const selectedDayTotal = $derived(
    selectedDayBills.reduce(
      (sum, b) => sum + convertCurrency(b.amount, b.currency, currency, prefs.usdToInrRate),
      0,
    ),
  );
  const selectedDayLabel = $derived(
    selectedDayIso
      ? parseISODate(selectedDayIso).toLocaleDateString('en-US', {
          weekday: 'short',
          month: 'short',
          day: 'numeric',
        })
      : '',
  );
  const editingSub = $derived(
    editingId ? (vaultStore.vault.subscriptions.find((s) => s.id === editingId) ?? null) : null,
  );

  interface DetectedRecurring {
    key: string;
    merchant: string;
    amount: number;
    currency: Currency;
    cadence: SubscriptionItem['cadence'];
    nextBillDate: string;
    bucketId: string;
    bucketLabel: string;
    source: string;
    count: number;
    lastDate: string;
  }

  function advanceNextBillDate(lastDateIso: string, cad: SubscriptionItem['cadence']): string {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const next = new Date(lastDateIso + 'T00:00:00');
    const step = () => {
      if (cad === 'weekly') next.setDate(next.getDate() + 7);
      else if (cad === 'quarterly') next.setMonth(next.getMonth() + 3);
      else if (cad === 'yearly') next.setFullYear(next.getFullYear() + 1);
      else next.setMonth(next.getMonth() + 1);
    };
    step();
    let guard = 0;
    while (next < today && guard < 36) {
      step();
      guard++;
    }
    return toISODate(next);
  }

  // Crisp detection of untracked recurring subscriptions & loan EMIs from imported statements
  const detectedFromStatements = $derived.by<DetectedRecurring[]>(() => {
    const trackedNames = new Set(
      vaultStore.vault.subscriptions.map((s) => s.name.trim().toLowerCase()),
    );
    const groups = new Map<
      string,
      {
        merchant: string;
        amount: number;
        currency: Currency;
        bucketId: string;
        source: string;
        note: string;
        dates: string[];
      }
    >();

    for (const tx of vaultStore.vault.transactions) {
      if (tx.direction !== 'debit' || tx.amount <= 0) continue;
      const rootId = resolveRootBucketId(tx.bucketId, bucketMap);
      const isRecurringSignal =
        Boolean(tx.isSubscription) ||
        tx.bucketId === 'loans' ||
        rootId === 'subscriptions' ||
        rootId === 'loans';
      if (!isRecurringSignal) continue;

      const key = tx.merchant.trim().toLowerCase();
      if (!key || trackedNames.has(key)) continue;

      const prev = groups.get(key);
      if (!prev) {
        groups.set(key, {
          merchant: tx.merchant.trim(),
          amount: tx.amount,
          currency: tx.currency,
          bucketId: tx.bucketId,
          source: tx.source,
          note: tx.note ?? '',
          dates: [tx.date],
        });
      } else {
        prev.dates.push(tx.date);
        if (tx.date > prev.dates[0]) {
          prev.amount = tx.amount;
          prev.currency = tx.currency;
          prev.source = tx.source;
          prev.bucketId = tx.bucketId;
        }
      }
    }

    const items: DetectedRecurring[] = [];
    for (const [key, g] of groups.entries()) {
      const sortedDates = Array.from(new Set(g.dates)).sort();
      const lastDate = sortedDates[sortedDates.length - 1];
      let inferredCadence: SubscriptionItem['cadence'] = 'monthly';

      if (/\b(annual|yearly|year)\b/i.test(`${g.merchant} ${g.note}`)) {
        inferredCadence = 'yearly';
      } else if (sortedDates.length >= 2) {
        const firstMs = new Date(sortedDates[0] + 'T00:00:00').getTime();
        const lastMs = new Date(lastDate + 'T00:00:00').getTime();
        const avgGap = (lastMs - firstMs) / (sortedDates.length - 1) / 86_400_000;
        if (avgGap >= 300) inferredCadence = 'yearly';
        else if (avgGap >= 75) inferredCadence = 'quarterly';
        else if (avgGap <= 10) inferredCadence = 'weekly';
      }

      items.push({
        key,
        merchant: g.merchant,
        amount: g.amount,
        currency: g.currency,
        cadence: inferredCadence,
        nextBillDate: advanceNextBillDate(lastDate, inferredCadence),
        bucketId: g.bucketId,
        bucketLabel: getBucketDisplayPath(g.bucketId, bucketMap),
        source: g.source,
        count: g.dates.length,
        lastDate,
      });
    }

    return items
      .sort((a, b) => (b.count !== a.count ? b.count - a.count : b.lastDate.localeCompare(a.lastDate)))
      .slice(0, 12);
  });

  function bucketColor(id: string): string {
    return bucketMap.get(id)?.color ?? 'var(--fixed)';
  }

  function bucketLabel(id: string): string {
    return getBucketDisplayPath(id || 'subscriptions', bucketMap);
  }

  function shiftMonth(delta: number) {
    const d = new Date(calYear, calMonth + delta, 1);
    calYear = d.getFullYear();
    calMonth = d.getMonth();
    const firstBillDate = Array.from(
      getBillsForMonth(vaultStore.vault.subscriptions, calYear, calMonth).keys(),
    ).sort()[0];
    if (calYear === now.getFullYear() && calMonth === now.getMonth()) {
      selectedDayIso = todayIso;
    } else {
      selectedDayIso = firstBillDate ?? toISODate(d);
    }
  }

  function jumpToToday() {
    calYear = now.getFullYear();
    calMonth = now.getMonth();
    selectedDayIso = todayIso;
  }

  function trackDetected(item: DetectedRecurring) {
    vaultStore.upsertSubscription({
      name: item.merchant,
      amount: item.amount,
      currency: item.currency,
      cadence: item.cadence,
      nextBillDate: item.nextBillDate,
      bucketId: item.bucketId,
      active: true,
      source: item.source,
    });
  }

  function addSubscription(e: SubmitEvent) {
    e.preventDefault();
    const val = Number(amount);
    if (!name.trim() || !Number.isFinite(val) || val <= 0) return;

    vaultStore.upsertSubscription({
      name: name.trim(),
      amount: Math.round(val * 100) / 100,
      currency: subCurrency,
      cadence,
      nextBillDate,
      bucketId: bucketId || 'subscriptions',
      active: true,
    });

    name = '';
    amount = '';
    bucketId = 'subscriptions';
    showForm = false;
  }

  function startEdit(sub: SubscriptionItem) {
    editingId = sub.id;
    editName = sub.name;
    editAmount = sub.amount.toFixed(2);
    editCurrency = sub.currency;
    editCadence = sub.cadence;
    editNextBillDate = sub.nextBillDate;
    editBucketId = sub.bucketId || 'subscriptions';
  }

  function openBillEdit(bill: SubscriptionItem) {
    if (typeof window !== 'undefined' && window.matchMedia('(max-width: 639px)').matches) {
      startEdit(bill);
      return;
    }
    viewMode = 'list';
    startEdit(bill);
  }

  function cancelEdit() {
    editingId = null;
  }

  function saveEdit(e: SubmitEvent, original: SubscriptionItem) {
    e.preventDefault();
    const val = Number(editAmount);
    if (!editName.trim() || !Number.isFinite(val) || val <= 0) return;

    vaultStore.upsertSubscription({
      ...original,
      name: editName.trim(),
      amount: Math.round(val * 100) / 100,
      currency: editCurrency,
      cadence: editCadence,
      nextBillDate: editNextBillDate || original.nextBillDate,
      bucketId: editBucketId || 'subscriptions',
    });
    editingId = null;
  }

  function toggleActive(sub: SubscriptionItem) {
    vaultStore.upsertSubscription({ ...sub, active: !sub.active });
  }
</script>

<div class="space-y-6">
  <!-- Header + Segmented View Toggle -->
  <div class="flex flex-wrap items-end justify-between gap-4">
    <div>
      <div class="text-xs font-medium text-[var(--text-muted)]">Monthly Fixed</div>
      <h1 class="text-4xl hero-num mt-1 leading-none">
        {formatMoney(burnSummary.totalMonthlyFixed, currency)}
      </h1>
      <div class="text-xs text-[var(--text-muted)] mt-1.5 tabular">
        <span class="privacy-val">{formatMoney(burnSummary.totalYearlyFixed, currency)}</span> / year · {burnSummary.activeCount} active
      </div>
    </div>

    <div class="flex items-center gap-2">
      <!-- List | Calendar Segmented Control -->
      <div class="flex rounded-lg surface-subtle border border-[var(--border)] p-0.5 text-xs font-medium">
        <button
          type="button"
          class="px-3 py-1.5 rounded-md inline-flex items-center gap-1.5 transition-[background-color,color] duration-[120ms] ease-[var(--ease-out)] {viewMode === 'list'
            ? 'bg-[var(--bg-elevated)] text-[var(--text)] shadow-xs'
            : 'text-[var(--text-muted)] hover:text-[var(--text)]'}"
          onclick={() => (viewMode = 'list')}
        >
          <List class="w-3.5 h-3.5" />
          List
        </button>
        <button
          type="button"
          class="px-3 py-1.5 rounded-md inline-flex items-center gap-1.5 transition-[background-color,color] duration-[120ms] ease-[var(--ease-out)] {viewMode === 'calendar'
            ? 'bg-[var(--bg-elevated)] text-[var(--text)] shadow-xs'
            : 'text-[var(--text-muted)] hover:text-[var(--text)]'}"
          onclick={() => (viewMode = 'calendar')}
        >
          <Calendar class="w-3.5 h-3.5" />
          Calendar
        </button>
      </div>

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

  <!-- Segregated Monthly Burn Summary Strip -->
  <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
    <div class="surface rounded-xl p-4">
      <div class="flex items-center gap-1.5 text-[11px] font-medium text-[var(--text-muted)]">
        <span class="w-2 h-2 rounded-full bg-[var(--fixed)]"></span>
        Subscriptions
      </div>
      <div class="text-xl font-semibold tabular mt-1 privacy-val">
        {formatMoney(burnSummary.subscriptionsMonthly, currency)}
      </div>
      <div class="text-[11px] text-[var(--text-faint)] mt-0.5 tabular">
        {burnSummary.subscriptionsCount} active
      </div>
    </div>

    <div class="surface rounded-xl p-4">
      <div class="flex items-center gap-1.5 text-[11px] font-medium text-[var(--text-muted)]">
        <span class="w-2 h-2 rounded-full bg-[var(--info)]"></span>
        Bills & EMIs
      </div>
      <div class="text-xl font-semibold tabular mt-1 privacy-val">
        {formatMoney(burnSummary.fixedBillsMonthly, currency)}
      </div>
      <div class="text-[11px] text-[var(--text-faint)] mt-0.5 tabular">
        {burnSummary.fixedBillsCount} active
      </div>
    </div>

    <div class="surface-subtle rounded-xl p-4">
      <div class="flex items-center gap-1.5 text-[11px] font-medium text-[var(--text-muted)]">
        <span class="w-2 h-2 rounded-full bg-[var(--accent)]"></span>
        Total Monthly
      </div>
      <div class="text-xl font-semibold tabular mt-1 privacy-val">
        {formatMoney(burnSummary.totalMonthlyFixed, currency)}
      </div>
      <div class="text-[11px] text-[var(--text-faint)] mt-0.5 tabular">
        <span class="privacy-val">{formatMoney(burnSummary.totalYearlyFixed, currency)}</span> annualized
      </div>
    </div>
  </div>

  <!-- Add New Recurring Item Form -->
  {#if showForm}
    <form onsubmit={addSubscription} class="surface rounded-xl p-4 space-y-3 text-xs">
      <div class="flex items-center justify-between">
        <span class="font-semibold">New Recurring</span>
        <button
          type="button"
          class="btn-ghost p-1"
          onclick={() => (showForm = false)}
          aria-label="Close form"
        >
          <X class="w-3.5 h-3.5" />
        </button>
      </div>
      <div class="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
        <input
          type="text"
          class="input-clean sm:col-span-4 text-xs"
          placeholder="ChatGPT Plus, Auto EMI, Rent, Fiber..."
          bind:value={name}
          required
        />
        <div class="sm:col-span-3 flex gap-1.5">
          <select class="input-clean px-2 text-xs" bind:value={subCurrency}>
            <option value="USD">$ USD</option>
            <option value="INR">₹ INR</option>
          </select>
          <input
            type="number"
            inputmode="decimal"
            step="0.01"
            min="0.01"
            class="input-clean flex-1 text-right tabular text-xs"
            placeholder="0.00"
            bind:value={amount}
            required
          />
        </div>
        <select class="input-clean sm:col-span-2 text-xs" bind:value={bucketId}>
          {#each categoryOptions as opt (opt.id)}
            <option value={opt.id}>{opt.label}</option>
          {/each}
        </select>
        <select class="input-clean sm:col-span-1 text-xs" bind:value={cadence}>
          <option value="monthly">Mo</option>
          <option value="yearly">Yr</option>
          <option value="quarterly">Qtr</option>
          <option value="weekly">Wk</option>
        </select>
        <input
          type="date"
          class="input-clean sm:col-span-2 text-xs tabular"
          bind:value={nextBillDate}
          required
        />
      </div>
      <div class="flex justify-end gap-2">
        <button type="button" class="btn-ghost px-3 py-1.5 text-xs" onclick={() => (showForm = false)}>
          Cancel
        </button>
        <button type="submit" class="btn-primary px-4 py-1.5 text-xs">Save</button>
      </div>
    </form>
  {/if}

  {#if viewMode === 'calendar'}
    <!-- Monthly Bill Calendar View -->
    <div class="surface rounded-xl overflow-hidden">
      <div class="px-4 py-3 hairline-b flex flex-wrap items-center justify-between gap-3">
        <div class="flex items-center gap-2">
          <button
            type="button"
            class="btn-ghost surface p-1.5"
            onclick={() => shiftMonth(-1)}
            aria-label="Previous month"
          >
            <ChevronLeft class="w-4 h-4" />
          </button>
          <h2 class="text-sm font-semibold tracking-tight min-w-[132px] text-center">
            {calendarMonthLabel}
          </h2>
          <button
            type="button"
            class="btn-ghost surface p-1.5"
            onclick={() => shiftMonth(1)}
            aria-label="Next month"
          >
            <ChevronRight class="w-4 h-4" />
          </button>
          <button
            type="button"
            class="btn-ghost px-2.5 py-1 text-[11px] font-medium"
            onclick={jumpToToday}
          >
            Today
          </button>
        </div>

        <div class="text-xs text-[var(--text-muted)] tabular">
          This month: <strong class="text-[var(--text)] privacy-val">{formatMoney(monthScheduledTotal, currency)}</strong>
        </div>
      </div>

      <!-- Mon–Sun Weekday Header -->
      <div class="grid grid-cols-7 hairline-b bg-[var(--bg-subtle)]">
        {#each WEEKDAYS as wd (wd)}
          <div class="py-2 text-center text-[10px] font-semibold uppercase tracking-wider text-[var(--text-faint)]">
            {wd}
          </div>
        {/each}
      </div>

      <!-- Calendar Cells -->
      <div class="grid grid-cols-7 divide-x divide-y divide-[var(--border)]">
        {#each calendarCells as cell (cell.iso)}
          <button
            type="button"
            disabled={!cell.inMonth}
            onclick={() => (selectedDayIso = cell.iso)}
            class="min-h-[76px] sm:min-h-[88px] p-1.5 sm:p-2 text-left flex flex-col justify-between transition-colors {cell.inMonth
              ? 'hover:bg-[var(--bg-subtle)]/70 cursor-pointer'
              : 'bg-[var(--bg-subtle)]/35 opacity-35 cursor-default'} {selectedDayIso === cell.iso && cell.inMonth
              ? 'bg-[var(--accent-soft)]/50 ring-1 ring-inset ring-[var(--accent)]'
              : ''}"
          >
            <div class="flex items-center justify-between gap-1">
              <span
                class="text-[11px] font-medium tabular w-5 h-5 rounded-full inline-flex items-center justify-center {cell.isToday
                  ? 'bg-[var(--text)] text-[var(--bg)] font-semibold'
                  : 'text-[var(--text-muted)]'}"
              >
                {cell.dayOfMonth}
              </span>
              {#if cell.bills.length > 0}
                <div class="flex items-center gap-0.5">
                  {#each cell.bills.slice(0, 3) as b (b.id)}
                    <span
                      class="w-1.5 h-1.5 rounded-full"
                      style={`background:${bucketColor(b.bucketId)}`}
                    ></span>
                  {/each}
                </div>
              {/if}
            </div>

            {#if cell.bills.length > 0}
              <div class="space-y-0.5 mt-1">
                {#each cell.bills.slice(0, 2) as b (b.id)}
                  <div class="hidden sm:flex items-center gap-1 px-1.5 py-0.5 rounded-md surface-subtle text-[10px] truncate">
                    <span
                      class="w-1.5 h-1.5 rounded-full shrink-0"
                      style={`background:${bucketColor(b.bucketId)}`}
                    ></span>
                    <span class="truncate font-medium">{b.name}</span>
                  </div>
                {/each}
                {#if cell.bills.length > 2}
                  <div class="hidden sm:block text-[9px] text-[var(--text-faint)] pl-1 tabular">
                    +{cell.bills.length - 2} more
                  </div>
                {/if}
                <div class="sm:hidden text-[10px] font-semibold text-[var(--accent)] tabular">
                  {cell.bills.length} due
                </div>
              </div>
            {/if}
          </button>
        {/each}
      </div>

      <!-- Selected Day Detail Strip -->
      <div class="p-4 hairline-t bg-[var(--bg-subtle)] space-y-2.5">
        <div class="flex items-center justify-between gap-2 text-xs">
          <span class="font-semibold">{selectedDayLabel}</span>
          <div class="flex items-center gap-2 tabular shrink-0">
            {#if selectedDayBills.length > 0}
              <span class="font-semibold text-[var(--text)] privacy-val">
                {formatMoney(selectedDayTotal, currency)}
              </span>
              <span class="text-[var(--text-faint)]">·</span>
            {/if}
            <span class="text-[11px] text-[var(--text-muted)]">
              {selectedDayBills.length} {selectedDayBills.length === 1 ? 'item' : 'items'}
            </span>
          </div>
        </div>

        {#if selectedDayBills.length === 0}
          <p class="text-xs text-[var(--text-faint)]">No bills due.</p>
        {:else}
          <div class="divide-y divide-[var(--border)] hairline-t">
            {#each selectedDayBills as bill (bill.id)}
              <button
                type="button"
                class="w-full py-2.5 flex items-center justify-between gap-3 text-left transition-colors active:bg-[var(--bg-elevated)]/60"
                onclick={() => openBillEdit(bill)}
                aria-label={`Edit ${bill.name}`}
              >
                <div class="flex items-center gap-2.5 min-w-0">
                  <span
                    class="w-2.5 h-2.5 rounded-full shrink-0"
                    style={`background:${bucketColor(bill.bucketId)}`}
                  ></span>
                  <div class="min-w-0">
                    <div class="text-xs font-semibold truncate">{bill.name}</div>
                    <div class="text-[11px] text-[var(--text-muted)] truncate">
                      {bucketLabel(bill.bucketId)} · <span class="capitalize">{bill.cadence}</span>
                    </div>
                  </div>
                </div>
                <div class="flex items-center gap-1.5 sm:gap-2 shrink-0">
                  <span class="text-xs font-semibold tabular privacy-val">
                    {formatMoney(bill.amount, bill.currency)}
                  </span>
                  <ChevronRight class="sm:hidden w-4 h-4 text-[var(--text-faint)]" />
                  <Pencil class="hidden sm:block w-3.5 h-3.5 text-[var(--text-muted)]" />
                </div>
              </button>
            {/each}
          </div>
        {/if}
      </div>
    </div>
  {:else}
    <!-- List View -->
    {#if upcoming30d.length > 0}
      <div class="surface rounded-xl p-4 space-y-2.5">
        <div class="flex items-center justify-between text-xs">
          <span class="font-semibold">Upcoming in 30 Days</span>
          <span class="tabular font-semibold privacy-val">{formatMoney(upcoming30dTotal, currency)}</span>
        </div>
        <div class="relative">
          <div class="flex items-center gap-2 overflow-x-auto no-scrollbar pr-6 sm:pr-0 pb-0.5">
            {#each upcoming30d as item (item.sub.id)}
              <button
                type="button"
                class="rounded-xl bg-[var(--bg-subtle)] border border-transparent hover:border-[var(--border-strong)] px-3 py-2 shrink-0 min-w-[146px] text-left transition-[border-color,transform] duration-[120ms] ease-[var(--ease-out)] active:scale-[0.985]"
                onclick={() => startEdit(item.sub)}
              >
                <div class="text-[11px] text-[var(--accent)] font-semibold tabular">
                  {item.diffDays === 0 ? 'Due today' : `In ${item.diffDays}d`}
                </div>
                <div class="text-xs font-medium truncate mt-0.5">{item.sub.name}</div>
                <div class="text-xs font-semibold tabular mt-0.5 privacy-val">
                  {formatMoney(item.sub.amount, item.sub.currency)}
                </div>
              </button>
            {/each}
          </div>
          <div
            class="sm:hidden pointer-events-none absolute inset-y-0 right-0 w-8 bg-gradient-to-l from-[var(--bg-elevated)] to-transparent"
            aria-hidden="true"
          ></div>
        </div>
      </div>
    {/if}

    {#if vaultStore.vault.subscriptions.length === 0}
      <div class="surface-subtle rounded-xl p-10 text-center">
        <p class="text-sm font-medium">No recurring items yet</p>
        <p class="text-xs text-[var(--text-muted)] mt-1">
          Add one above or track detected items below.
        </p>
      </div>
    {:else}
      <div class="surface rounded-xl divide-y divide-[var(--border)]">
        {#each vaultStore.vault.subscriptions as sub (sub.id)}
          <!-- Mobile 1-tap row (opens iOS bottom sheet editor) -->
          <button
            type="button"
            class="sm:hidden w-full px-4 py-3.5 flex items-center justify-between gap-3 text-left transition-colors active:bg-[var(--bg-subtle)]/70 {sub.active
              ? ''
              : 'opacity-55'}"
            onclick={() => startEdit(sub)}
          >
            <div class="min-w-0 flex-1">
              <div class="flex items-center gap-2 min-w-0">
                <span
                  class="w-2 h-2 rounded-full shrink-0"
                  style={`background:${sub.active ? bucketColor(sub.bucketId) : 'var(--border-strong)'}`}
                ></span>
                <span class="text-sm font-medium truncate">{sub.name}</span>
                {#if !sub.active}
                  <span class="text-[10px] px-1.5 py-0.5 rounded-full surface-subtle text-[var(--text-muted)] shrink-0">
                    Paused
                  </span>
                {/if}
              </div>
              <div class="text-[11px] text-[var(--text-muted)] mt-1 tabular truncate">
                {bucketLabel(sub.bucketId)} · <span class="capitalize">{sub.cadence}</span> · Next {sub.nextBillDate}
              </div>
            </div>

            <div class="flex items-center gap-1.5 shrink-0">
              <div class="text-right tabular privacy-val">
                <div class="text-sm font-semibold">{formatMoney(sub.amount, sub.currency)}</div>
                {#if sub.currency !== currency}
                  <div class="text-[10px] text-[var(--text-faint)]">
                    ≈ {formatMoney(convertCurrency(sub.amount, sub.currency, currency, prefs.usdToInrRate), currency)}
                  </div>
                {/if}
              </div>
              <ChevronRight class="w-4 h-4 text-[var(--text-faint)] shrink-0" />
            </div>
          </button>

          {#if editingId === sub.id}
            <!-- Desktop Inline Edit Form -->
            <form
              onsubmit={(e) => saveEdit(e, sub)}
              class="hidden sm:block p-4 bg-[var(--bg-subtle)] space-y-3 text-xs"
            >
              <div class="flex items-center justify-between">
                <span class="text-[11px] font-semibold text-[var(--text-muted)]">
                  Editing Recurring Item
                </span>
                <button
                  type="button"
                  class="btn-ghost p-1"
                  onclick={cancelEdit}
                  aria-label="Cancel edit"
                >
                  <X class="w-3.5 h-3.5" />
                </button>
              </div>

              <div class="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
                <input
                  type="text"
                  class="input-clean sm:col-span-4 text-xs"
                  placeholder="Name"
                  bind:value={editName}
                  required
                />
                <div class="sm:col-span-3 flex gap-1.5">
                  <select class="input-clean px-2 text-xs" bind:value={editCurrency}>
                    <option value="USD">$ USD</option>
                    <option value="INR">₹ INR</option>
                  </select>
                  <input
                    type="number"
                    inputmode="decimal"
                    step="0.01"
                    min="0.01"
                    class="input-clean flex-1 text-right tabular text-xs"
                    bind:value={editAmount}
                    required
                  />
                </div>
                <select class="input-clean sm:col-span-2 text-xs" bind:value={editBucketId}>
                  {#each categoryOptions as opt (opt.id)}
                    <option value={opt.id}>{opt.label}</option>
                  {/each}
                </select>
                <select class="input-clean sm:col-span-1 text-xs" bind:value={editCadence}>
                  <option value="monthly">Mo</option>
                  <option value="yearly">Yr</option>
                  <option value="quarterly">Qtr</option>
                  <option value="weekly">Wk</option>
                </select>
                <input
                  type="date"
                  class="input-clean sm:col-span-2 text-xs tabular"
                  bind:value={editNextBillDate}
                  required
                />
              </div>

              <div class="flex justify-end gap-2">
                <button type="button" class="btn-ghost px-3 py-1.5 text-xs" onclick={cancelEdit}>
                  Cancel
                </button>
                <button type="submit" class="btn-primary px-4 py-1.5 text-xs">Save Changes</button>
              </div>
            </form>
          {:else}
            <div
              class="hidden sm:flex px-4 py-3.5 items-center justify-between gap-3 group hover:bg-[var(--bg-subtle)]/40 transition-colors {sub.active
                ? ''
                : 'opacity-50'}"
            >
              <button
                type="button"
                class="min-w-0 flex-1 text-left cursor-pointer"
                onclick={() => startEdit(sub)}
                title="Click to edit recurring commitment"
              >
                <div class="flex flex-wrap items-center gap-2">
                  <span
                    class="w-2 h-2 rounded-full shrink-0"
                    style={`background:${sub.active ? bucketColor(sub.bucketId) : 'var(--border-strong)'}`}
                  ></span>
                  <span class="text-sm font-medium truncate">{sub.name}</span>
                  <span class="text-[10px] px-2 py-0.5 rounded-full surface-subtle text-[var(--text-muted)]">
                    {bucketLabel(sub.bucketId)}
                  </span>
                  <span class="text-[10px] px-2 py-0.5 rounded-full surface-subtle text-[var(--text-muted)] capitalize">
                    {sub.cadence}
                  </span>
                </div>
                <div class="text-[11px] text-[var(--text-muted)] mt-1 tabular">
                  Next bill: {sub.nextBillDate}
                  {#if sub.cadence !== 'monthly'}
                    · <span class="privacy-val">{formatMoney(monthlyEquivalent(sub), sub.currency)}/mo</span>
                  {/if}
                </div>
              </button>

              <div class="flex items-center justify-end gap-2.5 shrink-0">
                <div class="text-right tabular privacy-val">
                  <div class="text-sm font-semibold">{formatMoney(sub.amount, sub.currency)}</div>
                  {#if sub.currency !== currency}
                    <div class="text-[10px] text-[var(--text-faint)]">
                      ≈ {formatMoney(convertCurrency(sub.amount, sub.currency, currency, prefs.usdToInrRate), currency)}
                    </div>
                  {/if}
                </div>

                <div class="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    class="btn-ghost p-1.5"
                    onclick={() => startEdit(sub)}
                    aria-label={`Edit ${sub.name}`}
                    title="Edit"
                  >
                    <Pencil class="w-3.5 h-3.5" />
                  </button>

                  <button
                    type="button"
                    class="text-[11px] font-medium px-2.5 py-1 rounded-full surface-subtle hover:text-[var(--text)]"
                    onclick={() => toggleActive(sub)}
                  >
                    {sub.active ? 'Pause' : 'Resume'}
                  </button>

                  <button
                    type="button"
                    class="btn-ghost p-1.5 hover:text-[var(--danger)]"
                    onclick={() => vaultStore.deleteSubscription(sub.id)}
                    aria-label="Delete subscription"
                  >
                    <Trash2 class="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            </div>
          {/if}
        {/each}
      </div>
    {/if}
  {/if}

  {#if detectedFromStatements.length > 0}
    <section class="space-y-2.5">
      <div class="flex items-center justify-between">
        <h2 class="text-xs font-semibold tracking-tight">Detected in Statements</h2>
        <span class="text-[11px] text-[var(--text-muted)] tabular">
          {detectedFromStatements.length} found
        </span>
      </div>

      <div class="surface rounded-xl divide-y divide-[var(--border)]">
        {#each detectedFromStatements as item (item.key)}
          <div class="px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 sm:gap-3">
            <div class="min-w-0">
              <div class="flex flex-wrap items-center gap-2">
                <span class="text-sm font-medium truncate">{item.merchant}</span>
                <span class="text-[10px] px-2 py-0.5 rounded-full surface-subtle text-[var(--text-muted)] shrink-0">
                  {item.bucketLabel}
                </span>
                {#if item.count > 1}
                  <span class="text-[10px] text-[var(--text-faint)] tabular shrink-0">{item.count}×</span>
                {/if}
              </div>
              <div class="text-[11px] text-[var(--text-muted)] mt-0.5 tabular truncate">
                {item.source} · Last {item.lastDate} · {item.cadence}
              </div>
            </div>

            <div class="flex items-center justify-between sm:justify-end gap-3 shrink-0">
              <div class="text-left sm:text-right tabular">
                <div class="text-sm font-semibold privacy-val">{formatMoney(item.amount, item.currency)}</div>
              </div>
              <button
                type="button"
                class="btn-accent px-3 py-1.5 text-xs shrink-0"
                onclick={() => trackDetected(item)}
              >
                Track
              </button>
            </div>
          </div>
        {/each}
      </div>
    </section>
  {/if}
</div>

<svelte:window
  onkeydown={(e) => {
    if (e.key === 'Escape' && editingSub) cancelEdit();
  }}
/>

<!-- Mobile Bottom Sheet Editor for Subscriptions & Recurring Bills -->
{#if editingSub}
  <div
    class="sm:hidden fixed inset-0 z-50 flex items-end justify-center animate-backdrop"
    role="dialog"
    aria-modal="true"
    aria-label={`Edit ${editingSub.name}`}
  >
    <button
      type="button"
      class="fixed inset-0 bg-black/45 backdrop-blur-xs cursor-default"
      aria-label="Close subscription editor"
      onclick={cancelEdit}
    ></button>

    <div
      {@attach swipeToDismiss(cancelEdit)}
      class="relative z-10 surface animate-sheet w-full rounded-t-[20px] max-h-[88dvh] flex flex-col overflow-hidden safe-bottom"
    >
      <div class="sheet-grab" aria-hidden="true"></div>

      <div class="px-5 pt-1.5 pb-3 hairline-b flex items-center justify-between gap-2">
        <div class="min-w-0">
          <h2 class="text-[15px] font-semibold tracking-tight truncate">Edit Recurring</h2>
          <p class="text-[11px] text-[var(--text-muted)] truncate">
            {editingSub.active ? 'Active' : 'Paused'} · {bucketLabel(editingSub.bucketId)}
          </p>
        </div>
        <button
          type="button"
          class="btn-ghost min-w-[40px] min-h-[40px] -mr-2 inline-flex items-center justify-center shrink-0"
          onclick={cancelEdit}
          aria-label="Close"
        >
          <X class="w-4 h-4" />
        </button>
      </div>

      <form onsubmit={(e) => editingSub && saveEdit(e, editingSub)} class="overflow-y-auto overscroll-contain p-5 space-y-4">
        <label class="block">
          <span class="block text-xs font-medium text-[var(--text-muted)] mb-1.5">Merchant</span>
          <input
            type="text"
            class="input-clean w-full"
            placeholder="Name"
            bind:value={editName}
            required
          />
        </label>

        <div class="grid grid-cols-3 gap-2.5">
          <label class="block col-span-2">
            <span class="block text-xs font-medium text-[var(--text-muted)] mb-1.5">Amount</span>
            <input
              type="number"
              inputmode="decimal"
              step="0.01"
              min="0.01"
              class="input-clean w-full tabular"
              bind:value={editAmount}
              required
            />
          </label>
          <label class="block">
            <span class="block text-xs font-medium text-[var(--text-muted)] mb-1.5">Currency</span>
            <select class="input-clean w-full" bind:value={editCurrency}>
              <option value="USD">USD</option>
              <option value="INR">INR</option>
            </select>
          </label>
        </div>

        <div class="grid grid-cols-2 gap-2.5">
          <label class="block">
            <span class="block text-xs font-medium text-[var(--text-muted)] mb-1.5">Cadence</span>
            <select class="input-clean w-full" bind:value={editCadence}>
              <option value="monthly">Monthly</option>
              <option value="yearly">Yearly</option>
              <option value="quarterly">Quarterly</option>
              <option value="weekly">Weekly</option>
            </select>
          </label>
          <label class="block">
            <span class="block text-xs font-medium text-[var(--text-muted)] mb-1.5">Next Bill Date</span>
            <input
              type="date"
              class="input-clean w-full tabular"
              bind:value={editNextBillDate}
              required
            />
          </label>
        </div>

        <label class="block">
          <span class="block text-xs font-medium text-[var(--text-muted)] mb-1.5">Category</span>
          <select class="input-clean w-full" bind:value={editBucketId}>
            {#each categoryOptions as opt (opt.id)}
              <option value={opt.id}>{opt.label}</option>
            {/each}
          </select>
        </label>

        <div class="pt-2 hairline-t flex items-center justify-between gap-2">
          <button
            type="button"
            class="surface-subtle min-h-[44px] px-4 rounded-full text-xs font-medium text-[var(--text)]"
            onclick={() => editingSub && toggleActive(editingSub)}
          >
            {editingSub.active ? 'Pause' : 'Resume'}
          </button>

          <button
            type="button"
            class="btn-ghost min-h-[44px] px-3.5 text-xs font-medium text-[var(--danger)] inline-flex items-center gap-1.5"
            onclick={() => {
              if (!editingSub) return;
              vaultStore.deleteSubscription(editingSub.id);
              cancelEdit();
            }}
          >
            <Trash2 class="w-4 h-4" />
            Delete
          </button>
        </div>

        <button type="submit" class="btn-primary w-full min-h-[44px] text-sm">
          Save Changes
        </button>
      </form>
    </div>
  </div>
{/if}
