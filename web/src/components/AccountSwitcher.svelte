<script lang="ts">
  import { Building2, Check, ChevronDown, CreditCard, Layers, X } from 'lucide-svelte';
  import { swipeToDismiss } from '../lib/ui/sheetSwipe';
  import type { Account } from '../lib/types';
  import { formatMoney } from '../lib/vault/analytics';
  import { vaultStore } from '../lib/vault/store.svelte';

  const INSTITUTION_META: Record<string, { short: string; color: string }> = {
    'bank of america': { short: 'Bank of America', color: '#E31837' },
    chase: { short: 'Chase', color: '#117ACA' },
    robinhood: { short: 'Robinhood', color: '#D97706' },
    sbi: { short: 'SBI', color: '#2563EB' },
    'icici bank': { short: 'ICICI Bank', color: '#EA580C' },
  };

  let open = $state(false);
  let containerEl: HTMLDivElement | undefined = $state();

  const accounts = $derived(vaultStore.vault.accounts.filter((a) => !a.archived));
  const cardCount = $derived(accounts.filter((a) => a.type === 'credit_card').length);
  const bankCount = $derived(
    accounts.filter((a) => a.type === 'checking' || a.type === 'savings').length,
  );

  const groupedInstitutions = $derived.by(() => {
    const map = new Map<
      string,
      { id: string; name: string; color: string; accounts: Account[] }
    >();
    for (const acc of accounts) {
      const name = acc.institution.trim() || 'Other';
      const key = name.toLowerCase();
      const prev = map.get(key);
      if (prev) {
        prev.accounts.push(acc);
      } else {
        const meta = INSTITUTION_META[key];
        map.set(key, {
          id: `inst:${name}`,
          name: meta?.short ?? name,
          color: meta?.color ?? acc.color,
          accounts: [acc],
        });
      }
    }
    const order: Record<string, number> = {
      checking: 0,
      savings: 1,
      credit_card: 2,
      loan: 3,
      brokerage: 4,
      wallet: 5,
    };
    return Array.from(map.values()).map((g) => ({
      ...g,
      accounts: [...g.accounts].sort((a, b) => (order[a.type] ?? 9) - (order[b.type] ?? 9)),
    }));
  });

  const activeSelection = $derived.by(() => {
    const sel = vaultStore.selectedAccountId;
    if (!sel || sel === 'all') {
      return {
        label: 'All Accounts',
        sublabel: `${accounts.length} connected`,
        color: 'var(--accent)',
        isFiltered: false,
      };
    }
    if (sel === 'group:credit_card') {
      return {
        label: 'All Credit Cards',
        sublabel: `${cardCount} cards`,
        color: 'var(--info)',
        isFiltered: true,
      };
    }
    if (sel === 'group:bank') {
      return {
        label: 'All Bank Accounts',
        sublabel: `${bankCount} accounts`,
        color: 'var(--accent)',
        isFiltered: true,
      };
    }
    if (sel.startsWith('inst:')) {
      const instName = sel.slice(5);
      const group = groupedInstitutions.find(
        (g) => g.id.toLowerCase() === sel.toLowerCase(),
      );
      return {
        label: group?.name ?? instName,
        sublabel: `${group?.accounts.length ?? 1} accounts`,
        color: group?.color ?? 'var(--text)',
        isFiltered: true,
      };
    }
    const acc = accounts.find((a) => a.id === sel);
    if (acc) {
      return {
        label: acc.name,
        sublabel: acc.type === 'credit_card' ? 'Credit Card' : acc.type,
        color: acc.color,
        isFiltered: true,
      };
    }
    return {
      label: 'All Accounts',
      sublabel: `${accounts.length} connected`,
      color: 'var(--accent)',
      isFiltered: false,
    };
  });

  function select(id: string) {
    vaultStore.selectedAccountId = id;
    open = false;
  }

  function handleWindowClick(e: MouseEvent) {
    if (!open || !containerEl) return;
    if (!containerEl.contains(e.target as Node)) {
      open = false;
    }
  }

  function handleWindowKey(e: KeyboardEvent) {
    if (open && e.key === 'Escape') {
      open = false;
    }
  }

  function formatAccountType(type: Account['type']): string {
    if (type === 'credit_card') return 'Card';
    if (type === 'checking') return 'Checking';
    if (type === 'savings') return 'Savings';
    if (type === 'loan') return 'Loan';
    return type;
  }
</script>

<svelte:window onclick={handleWindowClick} onkeydown={handleWindowKey} />

{#if accounts.length > 0}
  <div class="relative inline-flex items-center gap-1.5" bind:this={containerEl}>
    <button
      type="button"
      class="surface hover:border-[var(--border-strong)] rounded-full pl-3 pr-2.5 py-1.5 text-xs font-medium inline-flex items-center gap-2 transition-[border-color,background-color,transform] duration-[120ms] ease-[var(--ease-out)] active:scale-[0.98]"
      aria-haspopup="listbox"
      aria-expanded={open}
      onclick={() => (open = !open)}
    >
      <span class="w-2 h-2 rounded-full shrink-0" style={`background:${activeSelection.color}`}></span>
      <span class="font-semibold text-[var(--text)] truncate max-w-[200px] sm:max-w-[260px]">
        {activeSelection.label}
      </span>
      <span class="text-[11px] text-[var(--text-faint)] hidden sm:inline capitalize">
        · {activeSelection.sublabel}
      </span>
      <ChevronDown
        class="w-3.5 h-3.5 text-[var(--text-muted)] transition-transform duration-150 {open ? 'rotate-180' : ''}"
      />
    </button>

    {#if activeSelection.isFiltered}
      <button
        type="button"
        class="btn-ghost p-1.5 text-[var(--text-muted)] hover:text-[var(--text)]"
        title="Reset to All Accounts"
        aria-label="Reset to All Accounts"
        onclick={() => select('all')}
      >
        <X class="w-3.5 h-3.5" />
      </button>
    {/if}

    {#if open}
      <!-- Mobile bottom-sheet backdrop -->
      <button
        type="button"
        class="sm:hidden fixed inset-0 z-40 bg-black/45 backdrop-blur-xs animate-backdrop cursor-default"
        aria-label="Close account picker"
        onclick={() => (open = false)}
      ></button>

      <div
        {@attach swipeToDismiss(() => (open = false))}
        class="fixed inset-x-0 bottom-0 z-50 w-full max-h-[82dvh] rounded-t-[20px] pb-[max(0.5rem,env(safe-area-inset-bottom))] animate-sheet sm:absolute sm:inset-auto sm:left-0 sm:top-full sm:mt-2 sm:z-40 sm:w-[330px] sm:max-h-[70dvh] sm:rounded-2xl sm:animate-popover sm:origin-top-left sm:py-1.5 surface flex flex-col overflow-hidden"
        role="listbox"
        aria-label="Select bank account or credit card"
      >
        <div class="sheet-grab sm:hidden" aria-hidden="true"></div>
        <div class="px-4 pt-1 pb-2.5 hairline-b flex items-center justify-between sm:hidden">
          <span class="text-sm font-semibold text-[var(--text)]">Accounts</span>
          <button
            type="button"
            class="btn-ghost min-w-[40px] min-h-[40px] -mr-2 inline-flex items-center justify-center"
            aria-label="Close"
            onclick={() => (open = false)}
          >
            <X class="w-4 h-4" />
          </button>
        </div>
        <div class="overflow-y-auto overscroll-contain pt-1.5 sm:pt-0">
        <!-- Top-level Portfolio Views -->
        <div class="px-1.5 pb-1.5 hairline-b space-y-0.5">
          <button
            type="button"
            class="w-full px-2.5 py-2 rounded-xl text-xs flex items-center justify-between gap-2 transition-[background-color,color] duration-[120ms] ease-[var(--ease-out)] {vaultStore.selectedAccountId === 'all'
              ? 'bg-[var(--bg-subtle)] font-semibold text-[var(--text)]'
              : 'text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text)]'}"
            onclick={() => select('all')}
          >
            <span class="inline-flex items-center gap-2">
              <Layers class="w-3.5 h-3.5 text-[var(--accent)]" />
              <span>All Accounts</span>
            </span>
            <span class="inline-flex items-center gap-1.5 text-[11px] text-[var(--text-faint)] tabular">
              <span>{accounts.length}</span>
              {#if vaultStore.selectedAccountId === 'all'}
                <Check class="w-3.5 h-3.5 text-[var(--accent)]" />
              {/if}
            </span>
          </button>

          {#if cardCount > 0 && accounts.length > 1}
            <button
              type="button"
              class="w-full px-2.5 py-2 rounded-xl text-xs flex items-center justify-between gap-2 transition-[background-color,color] duration-[120ms] ease-[var(--ease-out)] {vaultStore.selectedAccountId === 'group:credit_card'
                ? 'bg-[var(--bg-subtle)] font-semibold text-[var(--text)]'
                : 'text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text)]'}"
              onclick={() => select('group:credit_card')}
            >
              <span class="inline-flex items-center gap-2">
                <CreditCard class="w-3.5 h-3.5 text-[var(--info)]" />
                <span>All Credit Cards</span>
              </span>
              <span class="inline-flex items-center gap-1.5 text-[11px] text-[var(--text-faint)] tabular">
                <span>{cardCount}</span>
                {#if vaultStore.selectedAccountId === 'group:credit_card'}
                  <Check class="w-3.5 h-3.5 text-[var(--accent)]" />
                {/if}
              </span>
            </button>
          {/if}

          {#if bankCount > 0 && accounts.length > 1}
            <button
              type="button"
              class="w-full px-2.5 py-2 rounded-xl text-xs flex items-center justify-between gap-2 transition-[background-color,color] duration-[120ms] ease-[var(--ease-out)] {vaultStore.selectedAccountId === 'group:bank'
                ? 'bg-[var(--bg-subtle)] font-semibold text-[var(--text)]'
                : 'text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text)]'}"
              onclick={() => select('group:bank')}
            >
              <span class="inline-flex items-center gap-2">
                <Building2 class="w-3.5 h-3.5 text-[var(--accent)]" />
                <span>All Bank Accounts</span>
              </span>
              <span class="inline-flex items-center gap-1.5 text-[11px] text-[var(--text-faint)] tabular">
                <span>{bankCount}</span>
                {#if vaultStore.selectedAccountId === 'group:bank'}
                  <Check class="w-3.5 h-3.5 text-[var(--accent)]" />
                {/if}
              </span>
            </button>
          {/if}
        </div>

        <!-- Institutions & Individual Accounts -->
        <div class="divide-y divide-[var(--border)]">
          {#each groupedInstitutions as group (group.id)}
            <div class="p-1.5 space-y-0.5">
              {#if group.accounts.length > 1}
                <button
                  type="button"
                  class="w-full px-2.5 py-1.5 rounded-lg text-[11px] font-semibold flex items-center justify-between gap-2 transition-[background-color,color] duration-[120ms] ease-[var(--ease-out)] {vaultStore.selectedAccountId === group.id
                    ? 'bg-[var(--bg-subtle)] text-[var(--text)]'
                    : 'text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text)]'}"
                  onclick={() => select(group.id)}
                >
                  <span class="inline-flex items-center gap-2">
                    <span class="w-2 h-2 rounded-full shrink-0" style={`background:${group.color}`}></span>
                    <span>All {group.name}</span>
                  </span>
                  <span class="inline-flex items-center gap-1 text-[10px] text-[var(--text-faint)] tabular">
                    <span>{group.accounts.length} accts</span>
                    {#if vaultStore.selectedAccountId === group.id}
                      <Check class="w-3 h-3 text-[var(--accent)]" />
                    {/if}
                  </span>
                </button>
              {:else}
                <div class="px-2.5 pt-1 pb-0.5 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-faint)]">
                  {group.name}
                </div>
              {/if}

              {#each group.accounts as acc (acc.id)}
                <button
                  type="button"
                  class="w-full px-2.5 py-2 rounded-xl text-xs flex items-center justify-between gap-2 transition-[background-color,color] duration-[120ms] ease-[var(--ease-out)] {vaultStore.selectedAccountId === acc.id
                    ? 'bg-[var(--bg-subtle)] font-semibold text-[var(--text)]'
                    : 'text-[var(--text)] hover:bg-[var(--bg-subtle)]'}"
                  onclick={() => select(acc.id)}
                >
                  <span class="inline-flex items-center gap-2 min-w-0">
                    <span class="w-2 h-2 rounded-full shrink-0" style={`background:${acc.color}`}></span>
                    <span class="truncate">{acc.name}</span>
                    <span class="text-[10px] text-[var(--text-faint)] shrink-0">
                      {formatAccountType(acc.type)}
                    </span>
                  </span>
                  <span class="inline-flex items-center gap-1.5 shrink-0 tabular text-[11px] text-[var(--text-muted)]">
                    {#if typeof acc.currentBalance === 'number'}
                      <span class="privacy-val">{formatMoney(acc.currentBalance, acc.currency)}</span>
                    {/if}
                    {#if vaultStore.selectedAccountId === acc.id}
                      <Check class="w-3.5 h-3.5 text-[var(--accent)]" />
                    {/if}
                  </span>
                </button>
              {/each}
            </div>
          {/each}
        </div>
        </div>
      </div>
    {/if}
  </div>
{/if}
