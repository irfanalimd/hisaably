<script lang="ts">
  import { Plus, ScanLine, X } from 'lucide-svelte';
  import { swipeToDismiss } from '../lib/ui/sheetSwipe';
  import type { Currency } from '../lib/types';
  import { classifyMerchant } from '../lib/parsers/categorizer';
  import { formatMoney, isTransferBucket, toISODate } from '../lib/vault/analytics';
  import { vaultStore } from '../lib/vault/store.svelte';

  let { open = $bindable(false) }: { open: boolean } = $props();

  const LAST_SOURCE_KEY = 'hisaably:lastQuickAddSource';
  const PAYMENT_APPS = new Set(['Manual', 'Apple Pay', 'GPay', 'PhonePe', 'Paytm', 'UPI']);

  let merchant = $state('');
  let amount = $state('');
  let currency = $state<Currency>(vaultStore.vault.preferences.displayCurrency);
  let date = $state(toISODate(new Date()));
  let bucketId = $state('food');
  let direction = $state<'debit' | 'credit'>('debit');
  let selectedAccountOrSource = $state('Manual');
  let note = $state('');
  let noteExpanded = $state(false);
  let manualBucketTouched = $state(false);
  let wasOpen = false;

  const activeAccounts = $derived(vaultStore.vault.accounts.filter((a) => !a.archived));
  const bucketMap = $derived(new Map(vaultStore.vault.buckets.map((b) => [b.id, b])));

  interface RecentMerchantChip {
    key: string;
    merchant: string;
    bucketId: string;
    direction: 'debit' | 'credit';
    accountId?: string;
    source: string;
    currency: Currency;
    date: string;
    createdAt: string;
  }

  const recentMerchants = $derived.by<RecentMerchantChip[]>(() => {
    const byKey = new Map<string, RecentMerchantChip>();
    for (const tx of vaultStore.vault.transactions) {
      const name = tx.merchant.trim();
      if (!name) continue;
      if (isTransferBucket(tx.bucketId, bucketMap)) continue;
      const key = name.toLowerCase();
      const prev = byKey.get(key);
      if (
        !prev ||
        tx.date > prev.date ||
        (tx.date === prev.date && tx.createdAt > prev.createdAt)
      ) {
        byKey.set(key, {
          key,
          merchant: name,
          bucketId: tx.bucketId,
          direction: tx.direction,
          accountId: tx.accountId,
          source: tx.source,
          currency: tx.currency,
          date: tx.date,
          createdAt: tx.createdAt,
        });
      }
    }
    return Array.from(byKey.values())
      .sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt))
      .slice(0, 6);
  });

  function resolveDefaultSource(): { source: string; currency: Currency } {
    const fallbackCurrency = vaultStore.vault.preferences.displayCurrency;
    const sel = vaultStore.selectedAccountId;

    // 1. Respect explicit single-account selection in switcher
    if (sel && sel !== 'all' && !sel.startsWith('group:') && !sel.startsWith('inst:')) {
      const selAcc = activeAccounts.find((a) => a.id === sel);
      if (selAcc) return { source: `acc:${selAcc.id}`, currency: selAcc.currency };
    }

    // 2. Restore last used Quick-Add source if still valid
    try {
      const saved = localStorage.getItem(LAST_SOURCE_KEY);
      if (saved) {
        if (saved.startsWith('acc:')) {
          const acc = activeAccounts.find((a) => a.id === saved.slice(4));
          if (acc) return { source: `acc:${acc.id}`, currency: acc.currency };
        } else if (PAYMENT_APPS.has(saved)) {
          return { source: saved, currency: fallbackCurrency };
        }
      }
    } catch {
      // ignore storage restrictions
    }

    // 3. Most-used active card/account from vault transactions
    if (activeAccounts.length > 0) {
      const activeIds = new Set(activeAccounts.map((a) => a.id));
      const counts = new Map<string, number>();
      for (const tx of vaultStore.vault.transactions) {
        if (tx.accountId && activeIds.has(tx.accountId)) {
          counts.set(tx.accountId, (counts.get(tx.accountId) ?? 0) + 1);
        }
      }
      let bestId: string | null = null;
      let bestCount = 0;
      for (const [id, count] of counts.entries()) {
        if (count > bestCount) {
          bestCount = count;
          bestId = id;
        }
      }
      if (bestId) {
        const bestAcc = activeAccounts.find((a) => a.id === bestId);
        if (bestAcc) return { source: `acc:${bestAcc.id}`, currency: bestAcc.currency };
      }
    }

    return { source: 'Manual', currency: fallbackCurrency };
  }

  $effect(() => {
    if (open && !wasOpen) {
      const def = resolveDefaultSource();
      selectedAccountOrSource = def.source;
      currency = def.currency;
      noteExpanded = Boolean(note.trim());
    }
    wasOpen = open;
  });

  function applyRecentMerchant(chip: RecentMerchantChip) {
    merchant = chip.merchant;
    direction = chip.direction;
    if (bucketMap.has(chip.bucketId)) {
      bucketId = chip.bucketId;
      manualBucketTouched = true;
    }
    if (chip.accountId) {
      const acc = activeAccounts.find((a) => a.id === chip.accountId);
      if (acc) {
        selectedAccountOrSource = `acc:${acc.id}`;
        currency = acc.currency;
        return;
      }
    }
    if (PAYMENT_APPS.has(chip.source)) {
      selectedAccountOrSource = chip.source;
    }
    currency = chip.currency;
  }

  function onMerchantInput() {
    if (!manualBucketTouched && merchant.trim().length >= 3) {
      const hit = classifyMerchant(merchant, note, vaultStore.vault.merchantRules, direction);
      bucketId = hit.bucketId;
    }
  }

  function submit(e: SubmitEvent) {
    e.preventDefault();
    const val = Number(amount);
    const trimmedMerchant = merchant.trim();
    if (!trimmedMerchant || !Number.isFinite(val) || val <= 0) return;
    const roundedAmount = Math.round(val * 100) / 100;

    let accountId: string | undefined;
    let source = selectedAccountOrSource;
    if (selectedAccountOrSource.startsWith('acc:')) {
      const id = selectedAccountOrSource.slice(4);
      const acc = activeAccounts.find((a) => a.id === id);
      if (acc) {
        accountId = acc.id;
        source = acc.name;
      } else {
        source = 'Manual';
      }
    }

    try {
      localStorage.setItem(LAST_SOURCE_KEY, selectedAccountOrSource);
    } catch {
      // ignore storage restrictions
    }

    const res = vaultStore.addTransactions([
      {
        date,
        merchant: trimmedMerchant,
        amount: roundedAmount,
        currency,
        direction,
        bucketId,
        source,
        accountId,
        note: note.trim() || undefined,
        isSubscription: bucketId === 'subscriptions',
      },
    ]);

    try {
      navigator.vibrate?.(10);
    } catch {
      // graceful no-op on iOS Safari
    }

    if (res.added > 0 || res.upgraded > 0) {
      vaultStore.showToast(`Saved ${formatMoney(roundedAmount, currency)} · ${trimmedMerchant}`);
    } else if (res.skipped > 0) {
      vaultStore.showToast(`Already logged · ${trimmedMerchant}`);
    }

    merchant = '';
    amount = '';
    note = '';
    noteExpanded = false;
    manualBucketTouched = false;
    open = false;
  }

  function jumpToImport() {
    open = false;
    vaultStore.activeModule = 'ingest';
  }
</script>

{#if open}
  <div
    class="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4 animate-backdrop"
    role="dialog"
    aria-modal="true"
  >
    <button
      type="button"
      class="fixed inset-0 cursor-default"
      aria-label="Close quick entry"
      onclick={() => (open = false)}
    ></button>
    <div
      {@attach swipeToDismiss(() => (open = false))}
      class="relative z-10 surface animate-sheet w-full sm:max-w-md rounded-t-[20px] sm:rounded-2xl max-h-[88dvh] flex flex-col overflow-hidden safe-bottom"
    >
      <div class="sheet-grab sm:hidden" aria-hidden="true"></div>
      <div class="overflow-y-auto overscroll-contain p-5 pt-2 sm:p-6">
        <div class="flex items-center justify-between mb-4">
          <div>
            <h2 class="text-base font-semibold tracking-tight">Quick Entry</h2>
            <p class="text-xs text-[var(--text-muted)]">Appends & encrypts directly into your vault</p>
          </div>
          <button type="button" class="btn-ghost min-w-[40px] min-h-[40px] sm:min-w-0 sm:min-h-0 p-1.5 inline-flex items-center justify-center" onclick={() => (open = false)} aria-label="Close">
            <X class="w-4 h-4" />
          </button>
        </div>

      <form onsubmit={submit} class="space-y-4">
        <!-- 1-tap Expense | Income segmented toggle -->
        <div
          class="grid grid-cols-2 rounded-full surface-subtle p-0.5 text-xs font-semibold"
          role="group"
          aria-label="Transaction type"
        >
          <button
            type="button"
            class="min-h-[36px] py-1.5 rounded-full transition-[background-color,color] duration-[120ms] ease-[var(--ease-out)] {direction === 'debit'
              ? 'bg-[var(--bg-elevated)] text-[var(--text)] shadow-xs'
              : 'text-[var(--text-muted)] hover:text-[var(--text)]'}"
            aria-pressed={direction === 'debit'}
            onclick={() => {
              direction = 'debit';
              onMerchantInput();
            }}
          >
            Expense
          </button>
          <button
            type="button"
            class="min-h-[36px] py-1.5 rounded-full transition-[background-color,color] duration-[120ms] ease-[var(--ease-out)] {direction === 'credit'
              ? 'bg-[var(--bg-elevated)] text-[var(--accent)] shadow-xs'
              : 'text-[var(--text-muted)] hover:text-[var(--text)]'}"
            aria-pressed={direction === 'credit'}
            onclick={() => {
              direction = 'credit';
              onMerchantInput();
            }}
          >
            Income
          </button>
        </div>

        <div class="flex items-center gap-2">
          <div class="flex rounded-full surface-subtle p-0.5 text-xs font-semibold shrink-0">
            <button
              type="button"
              class="min-h-[34px] px-3 py-1.5 rounded-full {currency === 'INR' ? 'bg-[var(--text)] text-[var(--bg)]' : 'text-[var(--text-muted)]'}"
              onclick={() => (currency = 'INR')}
            >
              ₹ INR
            </button>
            <button
              type="button"
              class="min-h-[34px] px-3 py-1.5 rounded-full {currency === 'USD' ? 'bg-[var(--text)] text-[var(--bg)]' : 'text-[var(--text-muted)]'}"
              onclick={() => (currency = 'USD')}
            >
              $ USD
            </button>
          </div>
          <input
            type="number"
            inputmode="decimal"
            step="0.01"
            min="0.01"
            placeholder="0.00"
            class="input-clean flex-1 min-w-0 text-right text-xl font-semibold tabular"
            bind:value={amount}
            required
          />
        </div>

        <div class="space-y-2">
          <div class="flex items-center justify-between">
            <label class="block text-xs font-medium text-[var(--text-muted)]" for="qa-merchant">Merchant</label>
          </div>

          {#if recentMerchants.length > 0}
            <div class="relative">
              <div class="flex items-center gap-1.5 overflow-x-auto no-scrollbar pr-6 pb-0.5" aria-label="Recent merchants">
                {#each recentMerchants as chip (chip.key)}
                  <button
                    type="button"
                    class="min-h-[30px] px-2.5 py-1 rounded-full surface-subtle hover:border-[var(--border-strong)] text-[11px] font-medium text-[var(--text)] shrink-0 max-w-[160px] truncate transition-[border-color,color,transform] duration-[120ms] ease-[var(--ease-out)] active:scale-[0.97]"
                    onclick={() => applyRecentMerchant(chip)}
                  >
                    {chip.merchant}
                  </button>
                {/each}
              </div>
              <div
                class="pointer-events-none absolute inset-y-0 right-0 w-7 bg-gradient-to-l from-[var(--bg-elevated)] to-transparent"
                aria-hidden="true"
              ></div>
            </div>
          {/if}

          <input
            id="qa-merchant"
            type="text"
            class="input-clean w-full"
            placeholder="Swiggy, Blue Tokai, Netflix, Chipotle..."
            bind:value={merchant}
            oninput={onMerchantInput}
            required
          />
        </div>

        <div class="grid grid-cols-2 gap-3">
          <div>
            <label class="block text-xs font-medium text-[var(--text-muted)] mb-1" for="qa-bucket">Primary Category</label>
            <select
              id="qa-bucket"
              class="input-clean w-full"
              bind:value={bucketId}
              onchange={() => (manualBucketTouched = true)}
            >
              {#each vaultStore.vault.buckets.filter((b) => !b.parentId) as root}
                <option value={root.id}>{root.name}</option>
                {#each vaultStore.vault.buckets.filter((s) => s.parentId === root.id) as sub}
                  <option value={sub.id}>↳ {root.name} / {sub.name}</option>
                {/each}
              {/each}
            </select>
          </div>
          <div>
            <label class="block text-xs font-medium text-[var(--text-muted)] mb-1" for="qa-date">Date</label>
            <input id="qa-date" type="date" class="input-clean w-full tabular" bind:value={date} required />
          </div>
        </div>

        <div>
          <label class="block text-xs font-medium text-[var(--text-muted)] mb-1" for="qa-source">Account / Payment App</label>
          <select id="qa-source" class="input-clean w-full" bind:value={selectedAccountOrSource}>
            {#if activeAccounts.length > 0}
              <optgroup label="Your Accounts">
                {#each activeAccounts as acc (acc.id)}
                  <option value={`acc:${acc.id}`}>{acc.name}</option>
                {/each}
              </optgroup>
            {/if}
            <optgroup label="Payment Apps & Cash">
              <option value="Manual">Manual / Cash</option>
              <option value="Apple Pay">Apple Pay</option>
              <option value="GPay">GPay</option>
              <option value="PhonePe">PhonePe</option>
              <option value="Paytm">Paytm</option>
              <option value="UPI">UPI</option>
            </optgroup>
          </select>
        </div>

        <div>
          {#if noteExpanded}
            <input
              type="text"
              class="input-clean w-full text-xs"
              placeholder="Optional note..."
              aria-label="Optional note"
              bind:value={note}
            />
          {:else}
            <button
              type="button"
              class="text-xs font-medium text-[var(--text-muted)] hover:text-[var(--text)] inline-flex items-center gap-1 py-1 min-h-[32px] transition-[color] duration-[120ms] ease-[var(--ease-out)]"
              onclick={() => (noteExpanded = true)}
            >
              <Plus class="w-3.5 h-3.5" />
              Add note
            </button>
          {/if}
        </div>

        <div class="flex items-center justify-between pt-2 gap-3">
          <button
            type="button"
            class="btn-ghost px-3 py-2 text-xs font-medium inline-flex items-center gap-1.5"
            onclick={jumpToImport}
          >
            <ScanLine class="w-3.5 h-3.5" />
            Import CSV / PDF
          </button>
          <button type="submit" class="btn-primary px-6 py-2.5 text-sm min-h-[42px]">
            {direction === 'credit' ? 'Save Income' : 'Save Expense'}
          </button>
        </div>
      </form>
      </div>
    </div>
  </div>
{/if}
