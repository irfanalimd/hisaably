<script lang="ts">
  import { vaultStore } from '../lib/vault/store.svelte';

  const accounts = $derived(vaultStore.vault.accounts.filter((a) => !a.archived));
  const hasCards = $derived(accounts.some((a) => a.type === 'credit_card'));
  const hasBanks = $derived(accounts.some((a) => a.type === 'checking' || a.type === 'savings'));

  const INSTITUTION_BADGE: Record<string, { short: string; color: string }> = {
    'bank of america': { short: 'BofA', color: '#E31837' },
    chase: { short: 'Chase', color: '#117ACA' },
    robinhood: { short: 'Robinhood', color: '#D97706' },
  };

  const institutions = $derived.by(() => {
    const seen = new Map<string, { id: string; label: string; color: string; count: number }>();
    for (const acc of accounts) {
      const name = acc.institution.trim();
      if (!name) continue;
      const key = name.toLowerCase();
      const prev = seen.get(key);
      if (prev) {
        prev.count++;
      } else {
        const meta = INSTITUTION_BADGE[key];
        seen.set(key, {
          id: `inst:${name}`,
          label: meta?.short ?? name,
          color: meta?.color ?? acc.color,
          count: 1,
        });
      }
    }
    return Array.from(seen.values());
  });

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
      All Ecosystem
    </button>

    {#if institutions.length > 1}
      {#each institutions as inst (inst.id)}
        <button
          type="button"
          class="px-3 py-1.5 rounded-full text-xs font-medium shrink-0 inline-flex items-center gap-1.5 transition-colors {vaultStore.selectedAccountId === inst.id
            ? 'bg-[var(--text)] text-[var(--bg)]'
            : 'surface-subtle text-[var(--text-muted)] hover:text-[var(--text)]'}"
          onclick={() => select(inst.id)}
        >
          <span class="w-2 h-2 rounded-full shrink-0" style={`background:${inst.color}`}></span>
          <span>{inst.label}</span>
          {#if inst.count > 1}
            <span class="opacity-60 text-[10px] tabular">{inst.count}</span>
          {/if}
        </button>
      {/each}
    {/if}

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
