<script lang="ts">
  import { Keyboard, X } from 'lucide-svelte';

  let { open = $bindable(false) }: { open: boolean } = $props();

  const ACTION_SHORTCUTS = [
    { keys: ['⌘', 'K'], label: 'Ask Vault (natural-language search)' },
    { keys: ['N'], label: 'Quick Add Expense' },
    { keys: ['P'], label: 'Toggle Privacy Blur (hide balances)' },
    { keys: ['I'], label: 'Open Import' },
    { keys: ['?'], label: 'Toggle Keyboard Shortcuts' },
    { keys: ['Esc'], label: 'Close active modal or drawer' },
  ];

  const NAV_SHORTCUTS = [
    { keys: ['1'], label: 'Overview (Pulse)' },
    { keys: ['2'], label: 'Expenses & Ledger' },
    { keys: ['3'], label: 'Subscriptions & Calendar' },
    { keys: ['4'], label: 'Investments Portfolio' },
    { keys: ['5'], label: 'Net Worth & Accounts' },
    { keys: ['6'], label: 'Import' },
  ];
</script>

{#if open}
  <div
    class="fixed inset-0 z-50 bg-black/45 backdrop-blur-xs flex items-center justify-center p-4 animate-backdrop"
    role="dialog"
    aria-modal="true"
    aria-label="Keyboard shortcuts"
  >
    <button
      type="button"
      class="fixed inset-0 cursor-default"
      aria-label="Close keyboard shortcuts"
      onclick={() => (open = false)}
    ></button>

    <div class="relative z-10 surface animate-modal w-full max-w-md rounded-2xl overflow-hidden">
      <div class="px-5 py-4 hairline-b flex items-center justify-between gap-3">
        <div class="flex items-center gap-2">
          <Keyboard class="w-4 h-4 text-[var(--accent)]" />
          <h2 class="text-sm font-semibold tracking-tight">Keyboard Shortcuts</h2>
        </div>
        <button
          type="button"
          class="btn-ghost p-1"
          onclick={() => (open = false)}
          aria-label="Close"
        >
          <X class="w-4 h-4" />
        </button>
      </div>

      <div class="p-5 space-y-5 text-xs">
        <div class="space-y-2">
          <div class="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-faint)]">
            Actions
          </div>
          <div class="divide-y divide-[var(--border)] surface-subtle rounded-xl">
            {#each ACTION_SHORTCUTS as item (item.label)}
              <div class="px-3.5 py-2.5 flex items-center justify-between gap-3">
                <span class="text-[var(--text)]">{item.label}</span>
                <span class="inline-flex items-center gap-1 shrink-0">
                  {#each item.keys as k}
                    <kbd class="min-w-[22px] text-center px-1.5 py-0.5 rounded-md surface font-mono text-[11px] font-semibold text-[var(--text)]">
                      {k}
                    </kbd>
                  {/each}
                </span>
              </div>
            {/each}
          </div>
        </div>

        <div class="space-y-2">
          <div class="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-faint)]">
            Modules
          </div>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
            {#each NAV_SHORTCUTS as item (item.label)}
              <div class="px-3 py-2 rounded-xl surface-subtle flex items-center justify-between gap-2">
                <span class="text-[var(--text-muted)] truncate">{item.label}</span>
                <kbd class="min-w-[22px] text-center px-1.5 py-0.5 rounded-md surface font-mono text-[11px] font-semibold text-[var(--text)] shrink-0">
                  {item.keys[0]}
                </kbd>
              </div>
            {/each}
          </div>
        </div>
      </div>

      <div class="px-5 py-3 hairline-t bg-[var(--bg-subtle)] flex items-center justify-between text-[11px] text-[var(--text-faint)]">
        <span>Shortcuts pause while typing in inputs</span>
        <span>Ctrl+K on Windows / Linux</span>
      </div>
    </div>
  </div>
{/if}
