<script lang="ts">
  import { Target, X } from 'lucide-svelte';
  import { swipeToDismiss } from '../lib/ui/sheetSwipe';
  import { convertCurrency, formatMoney } from '../lib/vault/analytics';
  import { vaultStore } from '../lib/vault/store.svelte';

  let { open = $bindable(false) }: { open: boolean } = $props();

  const prefs = $derived(vaultStore.vault.preferences);
  const currency = $derived(prefs.displayCurrency);

  const budgetableBuckets = $derived(
    vaultStore.vault.buckets.filter(
      (b) => !b.parentId && (b.kind === 'expense' || b.kind === 'subscription'),
    ),
  );

  const totalMonthlyBudget = $derived(
    budgetableBuckets.reduce((sum, b) => {
      if (!b.monthlyBudget || b.monthlyBudget <= 0) return sum;
      return (
        sum +
        convertCurrency(
          b.monthlyBudget,
          b.budgetCurrency ?? currency,
          currency,
          prefs.usdToInrRate,
        )
      );
    }, 0),
  );

  function setBudget(bucketId: string, raw: string) {
    const b = vaultStore.vault.buckets.find((x) => x.id === bucketId);
    if (!b) return;
    const trimmed = raw.trim();
    const val = trimmed === '' ? undefined : Number(trimmed);
    if (val !== undefined && (!Number.isFinite(val) || val < 0)) return;
    vaultStore.updateBucket(b.id, {
      monthlyBudget: val && val > 0 ? Math.round(val * 100) / 100 : undefined,
      budgetCurrency: currency,
    });
  }
</script>

{#if open}
  <div class="fixed inset-0 z-50 flex items-end sm:items-stretch sm:justify-end animate-backdrop" role="dialog" aria-modal="true" aria-label="Monthly budget targets">
    <button
      type="button"
      class="fixed inset-0 bg-black/35 backdrop-blur-[2px] cursor-default"
      aria-label="Close budget planner"
      onclick={() => (open = false)}
    ></button>

    <div
      {@attach swipeToDismiss(() => (open = false))}
      class="relative z-10 w-full sm:max-w-md bg-[var(--bg)] sm:hairline-l rounded-t-[20px] sm:rounded-none animate-sheet-drawer max-h-[88dvh] sm:max-h-none sm:h-dvh flex flex-col overflow-hidden"
    >
      <div class="sheet-grab sm:hidden" aria-hidden="true"></div>
      <div class="px-5 pt-2 pb-4 sm:py-4 hairline-b flex items-center justify-between gap-3">
        <div>
          <div class="text-sm font-semibold flex items-center gap-2">
            <Target class="w-4 h-4 text-[var(--accent)]" />
            Monthly Budget Targets
          </div>
          <p class="text-[11px] text-[var(--text-muted)] mt-0.5">
            Set targets per top-level category · pace markers update live in Overview
          </p>
        </div>
        <button type="button" class="btn-ghost min-w-[40px] min-h-[40px] sm:min-w-0 sm:min-h-0 p-1.5 inline-flex items-center justify-center shrink-0" onclick={() => (open = false)} aria-label="Close">
          <X class="w-4 h-4" />
        </button>
      </div>

      <div class="px-5 py-3.5 hairline-b bg-[var(--bg-subtle)] flex items-center justify-between">
        <div>
          <div class="text-[11px] text-[var(--text-muted)]">Total Monthly Plan</div>
          <div class="text-xl font-semibold tabular mt-0.5 privacy-val">
            {formatMoney(totalMonthlyBudget, currency)}
          </div>
        </div>
        <span class="text-[11px] px-2.5 py-1 rounded-full surface text-[var(--text-muted)] tabular">
          {budgetableBuckets.filter((b) => b.monthlyBudget && b.monthlyBudget > 0).length} / {budgetableBuckets.length} targeted
        </span>
      </div>

      <div class="flex-1 overflow-y-auto overscroll-contain divide-y divide-[var(--border)]">
        {#each budgetableBuckets as b (b.id)}
          <div class="px-5 py-3 flex items-center justify-between gap-3">
            <div class="flex items-center gap-2.5 min-w-0">
              <span class="w-2.5 h-2.5 rounded-full shrink-0" style={`background:${b.color}`}></span>
              <span class="text-sm font-medium truncate">{b.name}</span>
            </div>

            <div class="flex items-center gap-1.5 shrink-0">
              <span class="text-xs text-[var(--text-faint)] font-medium">
                {currency === 'INR' ? '₹' : '$'}
              </span>
              <input
                type="number"
                inputmode="decimal"
                min="0"
                step="10"
                placeholder="No limit"
                class="input-clean w-28 py-1.5 px-2.5 text-xs text-right tabular font-semibold"
                value={b.monthlyBudget ?? ''}
                onchange={(e) => setBudget(b.id, e.currentTarget.value)}
              />
            </div>
          </div>
        {/each}
      </div>

      <div class="px-5 py-3.5 safe-bottom sm:pb-3.5 hairline-t flex items-center justify-between text-xs">
        <span class="text-[var(--text-faint)]">Encrypted & saved automatically</span>
        <button type="button" class="btn-primary px-4 py-1.5 text-xs" onclick={() => (open = false)}>
          Done
        </button>
      </div>
    </div>
  </div>
{/if}
