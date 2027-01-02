<script lang="ts">
  import { Search, Sparkles, X } from 'lucide-svelte';
  import { swipeToDismiss } from '../lib/ui/sheetSwipe';
  import { answerVaultQueryLocal, type QueryAnswer } from '../lib/vault/queryEngine';
  import { summarizeReimbursements } from '../lib/vault/reimbursements';
  import { vaultStore } from '../lib/vault/store.svelte';

  let { open = $bindable(false) }: { open: boolean } = $props();

  const suggestions = $derived.by(() => {
    const base = ['This month spend', 'Where did my money go?', 'Food & Coffee YTD'];
    const insts = Array.from(
      new Set(vaultStore.vault.accounts.filter((a) => !a.archived).map((a) => a.institution)),
    );
    if (insts.some((i) => /robinhood/i.test(i))) base.push('Robinhood spending YTD');
    if (insts.some((i) => /chase/i.test(i))) base.push('Chase spending YTD');
    if (insts.some((i) => /america/i.test(i))) base.push('BofA spending');
    if (summarizeReimbursements(vaultStore.vault.transactions, vaultStore.vault.preferences).pendingCount > 0) {
      base.push('Who owes me money?');
    }
    base.push('Subscriptions', 'Net worth snapshot');
    return base;
  });

  let query = $state('');
  let answer = $state<QueryAnswer | null>(null);
  let inputEl: HTMLInputElement | undefined = $state();

  $effect(() => {
    if (open) {
      if (typeof window !== 'undefined' && window.matchMedia('(min-width: 640px)').matches) {
        queueMicrotask(() => inputEl?.focus());
      }
      answer = answerVaultQueryLocal(
        query || 'Where did my money go?',
        vaultStore.vault,
        vaultStore.windowMode,
      );
    }
  });

  function runQuery(text: string) {
    query = text;
    answer = answerVaultQueryLocal(
      text || 'Where did my money go?',
      vaultStore.vault,
      vaultStore.windowMode,
    );
  }

  function handleKey(e: KeyboardEvent) {
    if (e.key === 'Escape') open = false;
  }
</script>

{#if open}
  <div
    class="fixed inset-0 z-50 bg-black/40 dark:bg-black/60 backdrop-blur-[2px] flex items-end sm:items-start justify-center p-0 sm:p-3 sm:pt-20"
    role="dialog"
    aria-modal="true"
  >
    <button
      type="button"
      class="fixed inset-0 cursor-default"
      aria-label="Close Ask Hisaably"
      onclick={() => (open = false)}
    ></button>

    <div
      {@attach swipeToDismiss(() => (open = false))}
      class="relative z-10 surface animate-sheet-instant w-full sm:max-w-lg rounded-t-[20px] sm:rounded-2xl overflow-hidden flex flex-col max-h-[88dvh] sm:max-h-[80dvh] safe-bottom sm:pb-0"
    >
      <div class="sheet-grab sm:hidden" aria-hidden="true"></div>
      <form
        onsubmit={(e) => {
          e.preventDefault();
          runQuery(query);
        }}
        class="px-4 py-3 hairline-b flex items-center gap-2"
      >
        <Search class="w-4 h-4 text-[var(--accent)] shrink-0" />
        <input
          bind:this={inputEl}
          type="text"
          class="flex-1 min-w-0 bg-transparent text-sm focus:outline-none"
          placeholder="Ask your vault (e.g. coffee YTD)"
          bind:value={query}
          oninput={() => runQuery(query)}
          onkeydown={handleKey}
        />
        {#if query.trim().length > 0}
          <button
            type="button"
            class="btn-ghost min-w-[32px] min-h-[32px] inline-flex items-center justify-center rounded-full shrink-0 text-[var(--text-muted)]"
            onclick={() => runQuery('')}
            aria-label="Clear search"
          >
            <X class="w-3.5 h-3.5" />
          </button>
        {/if}
        <button type="button" class="btn-ghost min-w-[40px] min-h-[40px] sm:min-w-0 sm:min-h-0 p-1 inline-flex items-center justify-center shrink-0" onclick={() => (open = false)} aria-label="Close">
          <X class="w-4 h-4" />
        </button>
      </form>

      <!-- Suggestion chips -->
      <div class="relative hairline-b bg-[var(--bg-subtle)]">
        <div class="px-4 pr-8 py-2.5 flex items-center gap-1.5 overflow-x-auto no-scrollbar">
          {#each suggestions as s (s)}
            <button
              type="button"
              class="min-h-[34px] px-3 rounded-full border text-xs whitespace-nowrap transition-[border-color,background-color,color,transform] duration-[120ms] ease-[var(--ease-out)] active:scale-[0.97] shrink-0 {query
                .trim()
                .toLowerCase() === s.toLowerCase()
                ? 'bg-[var(--text)] text-[var(--bg)] border-[var(--text)] font-medium'
                : 'bg-[var(--bg-elevated)] border-[var(--border)] hover:border-[var(--border-strong)] text-[var(--text-muted)] hover:text-[var(--text)]'}"
              onclick={() => runQuery(s)}
            >
              {s}
            </button>
          {/each}
        </div>
        <div
          class="pointer-events-none absolute inset-y-0 right-0 w-8 bg-gradient-to-l from-[var(--bg-subtle)] to-transparent"
          aria-hidden="true"
        ></div>
      </div>

      <!-- Instant Local Answer -->
      {#if answer}
        <div class="p-4 sm:p-5 overflow-y-auto overscroll-contain space-y-4">
          <div class="flex items-start justify-between gap-3">
            <div>
              <div class="text-xs font-medium text-[var(--text-muted)]">{answer.headline}</div>
              {#if answer.metric}
                <div class="text-3xl font-semibold hero-num mt-1">{answer.metric}</div>
              {/if}
              <p class="text-xs text-[var(--text-muted)] mt-1">{answer.detail}</p>
            </div>
            <span class="inline-flex items-center gap-1 text-[10px] font-medium px-2 py-0.5 rounded-full bg-[var(--accent-soft)] text-[var(--accent)] shrink-0">
              <Sparkles class="w-3 h-3" />
              On-Device
            </span>
          </div>

          {#if answer.rows.length > 0}
            <div class="surface-subtle rounded-xl divide-y divide-[var(--border)]">
              {#each answer.rows as r}
                <div class="px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs">
                  <div class="min-w-0">
                    <div class="font-medium truncate">{r.label}</div>
                    {#if r.meta}
                      <div class="text-[11px] text-[var(--text-faint)] truncate">{r.meta}</div>
                    {/if}
                  </div>
                  <div class="font-semibold tabular privacy-val shrink-0">{r.value}</div>
                </div>
              {/each}
            </div>
          {/if}
        </div>
      {/if}
    </div>
  </div>
{/if}
