<script lang="ts">
  import { X, ScanLine } from 'lucide-svelte';
  import type { Currency } from '../lib/types';
  import { classifyMerchant } from '../lib/parsers/categorizer';
  import { toISODate } from '../lib/vault/analytics';
  import { vaultStore } from '../lib/vault/store.svelte';

  let { open = $bindable(false) }: { open: boolean } = $props();

  let merchant = $state('');
  let amount = $state('');
  let currency = $state<Currency>(vaultStore.vault.preferences.displayCurrency);
  let date = $state(toISODate(new Date()));
  let bucketId = $state('food');
  let direction = $state<'debit' | 'credit'>('debit');
  let selectedAccountOrSource = $state('Manual');
  let note = $state('');
  let manualBucketTouched = $state(false);

  const activeAccounts = $derived(vaultStore.vault.accounts.filter((a) => !a.archived));

  $effect(() => {
    if (open) {
      currency = vaultStore.vault.preferences.displayCurrency;
      const selAcc = activeAccounts.find((a) => a.id === vaultStore.selectedAccountId);
      if (selAcc) {
        selectedAccountOrSource = `acc:${selAcc.id}`;
        currency = selAcc.currency;
      }
    }
  });

  function onMerchantInput() {
    if (!manualBucketTouched && merchant.trim().length >= 3) {
      const hit = classifyMerchant(merchant, note, vaultStore.vault.merchantRules, direction);
      bucketId = hit.bucketId;
    }
  }

  function submit(e: SubmitEvent) {
    e.preventDefault();
    const val = Number(amount);
    if (!merchant.trim() || !Number.isFinite(val) || val <= 0) return;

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

    vaultStore.addTransactions([
      {
        date,
        merchant: merchant.trim(),
        amount: Math.round(val * 100) / 100,
        currency,
        direction,
        bucketId,
        source,
        accountId,
        note: note.trim() || undefined,
        isSubscription: bucketId === 'subscriptions',
      },
    ]);

    merchant = '';
    amount = '';
    note = '';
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
    <div class="relative z-10 surface animate-sheet w-full sm:max-w-md rounded-t-[20px] sm:rounded-2xl max-h-[88dvh] flex flex-col overflow-hidden safe-bottom">
      <div class="sheet-grab sm:hidden" aria-hidden="true"></div>
      <div class="overflow-y-auto overscroll-contain p-5 pt-2 sm:p-6">
        <div class="flex items-center justify-between mb-5">
          <div>
            <h2 class="text-base font-semibold tracking-tight">Quick Entry</h2>
            <p class="text-xs text-[var(--text-muted)]">Appends & encrypts directly into your vault</p>
          </div>
          <button type="button" class="btn-ghost min-w-[40px] min-h-[40px] sm:min-w-0 sm:min-h-0 p-1.5 inline-flex items-center justify-center" onclick={() => (open = false)} aria-label="Close">
            <X class="w-4 h-4" />
          </button>
        </div>

      <form onsubmit={submit} class="space-y-4">
        <div class="flex items-center gap-2">
          <div class="flex rounded-full surface-subtle p-0.5 text-xs font-semibold">
            <button
              type="button"
              class="px-3 py-1.5 rounded-full {currency === 'INR' ? 'bg-[var(--text)] text-[var(--bg)]' : 'text-[var(--text-muted)]'}"
              onclick={() => (currency = 'INR')}
            >
              ₹ INR
            </button>
            <button
              type="button"
              class="px-3 py-1.5 rounded-full {currency === 'USD' ? 'bg-[var(--text)] text-[var(--bg)]' : 'text-[var(--text-muted)]'}"
              onclick={() => (currency = 'USD')}
            >
              $ USD
            </button>
          </div>
          <input
            type="number"
            step="0.01"
            min="0.01"
            placeholder="0.00"
            class="input-clean flex-1 text-right text-xl font-semibold tabular"
            bind:value={amount}
            required
          />
        </div>

        <div>
          <label class="block text-xs font-medium text-[var(--text-muted)] mb-1" for="qa-merchant">Merchant</label>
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

        <div class="grid grid-cols-2 gap-3">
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
            <label class="block text-xs font-medium text-[var(--text-muted)] mb-1" for="qa-dir">Type</label>
            <select id="qa-dir" class="input-clean w-full" bind:value={direction} onchange={onMerchantInput}>
              <option value="debit">Expense</option>
              <option value="credit">Income / Refund</option>
            </select>
          </div>
        </div>

        <div>
          <input
            type="text"
            class="input-clean w-full text-xs"
            placeholder="Optional note..."
            bind:value={note}
          />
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
          <button type="submit" class="btn-primary px-6 py-2.5 text-sm">
            {direction === 'credit' ? 'Save Income' : 'Save Expense'}
          </button>
        </div>
      </form>
      </div>
    </div>
  </div>
{/if}
