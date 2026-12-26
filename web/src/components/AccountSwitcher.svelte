<script lang="ts">
  import { vaultStore } from '../lib/vault/store.svelte';

  const accounts = $derived(vaultStore.vault.accounts.filter((a) => !a.archived));
  const hasCards = $derived(accounts.some((a) => a.type === 'credit_card'));
  const hasBanks = $derived(accounts.some((a) => a.type === 'checking' || a.type === 'savings'));

  function select(id: string) {
    vaultStore.selectedAccountId = id;
  }
</script>

{#if accounts.length > 0}
  <div class="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
    <button
      type="button"
      class="px-3 py-1.5 rounded-full text-xs font-medium shrink-0 transition-colors {vaultStore.selectedAccountId === 'all'
        ? 'bg-[var(--text)] text-[var(--bg)]'
        : 'surface-subtle text-[var(--text-muted)] hover:text-[var(--text)]'}"
      onclick={() => select('all')}
    >
      All Accounts
    </button>

    {#if hasCards && accounts.length > 1}
      <button
        type="button"
        class="px-3 py-1.5 rounded-full text-xs font-medium shrink-0 transition-colors {vaultStore.selectedAccountId === 'group:credit_card'
          ? 'bg-[var(--text)] text-[var(--bg)]'
          : 'surface-subtle text-[var(--text-muted)] hover:text-[var(--text)]'}"
        onclick={() => select('group:credit_card')}
      >
        All Cards
      </button>
    {/if}

    {#if hasBanks && accounts.length > 1}
      <button
        type="button"
        class="px-3 py-1.5 rounded-full text-xs font-medium shrink-0 transition-colors {vaultStore.selectedAccountId === 'group:bank'
          ? 'bg-[var(--text)] text-[var(--bg)]'
          : 'surface-subtle text-[var(--text-muted)] hover:text-[var(--text)]'}"
        onclick={() => select('group:bank')}
      >
        Banks
      </button>
    {/if}

    <span class="w-px h-4 bg-[var(--border)] mx-0.5 shrink-0"></span>

    {#each accounts as acc (acc.id)}
      <button
        type="button"
        class="px-3 py-1.5 rounded-full text-xs font-medium shrink-0 inline-flex items-center gap-1.5 transition-colors {vaultStore.selectedAccountId === acc.id
          ? 'bg-[var(--text)] text-[var(--bg)]'
          : 'surface-subtle text-[var(--text-muted)] hover:text-[var(--text)]'}"
        onclick={() => select(acc.id)}
      >
        <span class="w-2 h-2 rounded-full shrink-0" style={`background:${acc.color}`}></span>
        <span>{acc.name}</span>
      </button>
    {/each}
  </div>
{/if}
