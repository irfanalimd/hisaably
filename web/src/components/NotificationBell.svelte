<script lang="ts">
  import { Bell, Check, ChevronRight, X } from 'lucide-svelte';
  import { swipeToDismiss } from '../lib/ui/sheetSwipe';
  import {
    buildSmartInsights,
    filterTransactionsByAccount,
    resolveDateRange,
    type SmartInsight,
  } from '../lib/vault/analytics';
  import { vaultStore } from '../lib/vault/store.svelte';

  let {
    compact = false,
  }: {
    compact?: boolean;
  } = $props();

  const STORAGE_KEY = 'hisaably_dismissed_alerts_v1';

  function loadDismissed(): string[] {
    if (typeof sessionStorage === 'undefined') return [];
    try {
      const raw = sessionStorage.getItem(STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
    } catch {
      return [];
    }
  }

  function saveDismissed(keys: string[]) {
    if (typeof sessionStorage === 'undefined') return;
    try {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(keys));
    } catch {
      // ignore storage quota errors
    }
  }

  let open = $state(false);
  let containerEl: HTMLDivElement | undefined = $state();
  let dismissedKeys = $state<string[]>(loadDismissed());

  function portal(node: HTMLElement) {
    document.body.appendChild(node);
    return () => {
      node.remove();
    };
  }

  const prefs = $derived(vaultStore.vault.preferences);
  const range = $derived(resolveDateRange(vaultStore.windowMode, prefs));
  const accountFilteredTxs = $derived(
    filterTransactionsByAccount(
      vaultStore.vault.transactions,
      vaultStore.selectedAccountId,
      vaultStore.vault.accounts,
    ),
  );

  const allAlerts = $derived(
    buildSmartInsights(
      accountFilteredTxs,
      vaultStore.vault.buckets,
      vaultStore.vault.subscriptions,
      range,
      prefs,
    ),
  );

  function alertKey(ins: SmartInsight): string {
    return `${ins.id}::${ins.label}`;
  }

  const alerts = $derived(allAlerts.filter((a) => !dismissedKeys.includes(alertKey(a))));
  const hasAlerts = $derived(alerts.length > 0);

  function dismissOne(ins: SmartInsight, e: MouseEvent) {
    e.stopPropagation();
    const key = alertKey(ins);
    if (!dismissedKeys.includes(key)) {
      dismissedKeys = [...dismissedKeys, key];
      saveDismissed(dismissedKeys);
    }
  }

  function clearAll() {
    const next = Array.from(new Set([...dismissedKeys, ...alerts.map(alertKey)]));
    dismissedKeys = next;
    saveDismissed(next);
  }

  function handleSelect(ins: SmartInsight) {
    open = false;
    if (!ins.action) return;
    if (ins.action.module === 'expenses') {
      vaultStore.navigateToExpenses({
        bucketId: ins.action.filterBucket ?? 'all',
        query: ins.action.searchQuery ?? '',
      });
    } else {
      vaultStore.activeModule = ins.action.module;
    }
  }

  function handleWindowClick(e: MouseEvent) {
    if (!open || !containerEl) return;
    if (typeof window !== 'undefined' && window.innerWidth < 640) return;
    if (!containerEl.contains(e.target as Node)) {
      open = false;
    }
  }

  function handleWindowKeydown(e: KeyboardEvent) {
    if (open && e.key === 'Escape') {
      open = false;
    }
  }
</script>

<svelte:window onclick={handleWindowClick} onkeydown={handleWindowKeydown} />

<div class="relative inline-flex" bind:this={containerEl}>
  <button
    type="button"
    class={compact
      ? 'btn-ghost min-w-[44px] min-h-[44px] inline-flex items-center justify-center relative'
      : 'w-8 h-8 rounded-xl surface-subtle hover:border-[var(--border-strong)] flex items-center justify-center relative transition-[border-color,color,transform] duration-[120ms] ease-[var(--ease-out)] active:scale-[0.96]'}
    aria-label={hasAlerts ? `Notifications (${alerts.length})` : 'Notifications'}
    aria-haspopup="menu"
    aria-expanded={open}
    title={hasAlerts ? `${alerts.length} notification${alerts.length === 1 ? '' : 's'}` : 'Notifications'}
    onclick={() => (open = !open)}
  >
    <Bell class="w-[18px] h-[18px] sm:w-4 sm:h-4 text-[var(--text-muted)]" />
    {#if hasAlerts}
      <span
        class="w-2 h-2 rounded-full bg-[var(--danger)] ring-2 ring-[var(--bg)] absolute {compact
          ? 'top-2.5 right-2.5'
          : 'top-1.5 right-1.5'}"
      ></span>
    {/if}
  </button>

  {#snippet notificationPanelBody()}
    <div class="px-3.5 py-2.5 hairline-b flex items-center justify-between gap-2 bg-[var(--bg-subtle)]">
      <div class="flex items-center gap-2 min-w-0">
        <span class="text-xs font-semibold tracking-tight text-[var(--text)]">Notifications</span>
        {#if hasAlerts}
          <span class="text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-[var(--danger-soft)] text-[var(--danger)] tabular">
            {alerts.length}
          </span>
        {/if}
      </div>
      <div class="flex items-center gap-2 shrink-0">
        {#if hasAlerts}
          <button
            type="button"
            class="text-[11px] font-medium text-[var(--text-muted)] hover:text-[var(--text)] transition-colors"
            onclick={clearAll}
          >
            Clear all
          </button>
        {/if}
        <button
          type="button"
          class="sm:hidden btn-ghost min-w-[40px] min-h-[40px] -mr-2 inline-flex items-center justify-center"
          aria-label="Close notifications"
          onclick={() => (open = false)}
        >
          <X class="w-4 h-4" />
        </button>
      </div>
    </div>

    {#if alerts.length === 0}
      <div class="px-4 py-8 text-center space-y-1.5">
        <div class="w-8 h-8 rounded-full surface-subtle mx-auto flex items-center justify-center text-[var(--accent)]">
          <Check class="w-4 h-4" />
        </div>
        <p class="text-xs font-medium text-[var(--text)]">All caught up</p>
        <p class="text-[11px] text-[var(--text-faint)]">No alerts or action items right now.</p>
      </div>
    {:else}
      <div class="max-h-[60dvh] sm:max-h-[300px] overflow-y-auto overscroll-contain divide-y divide-[var(--border)]">
        {#each alerts as ins (ins.id)}
          <div class="group flex items-start gap-2.5 px-3.5 py-3 hover:bg-[var(--bg-subtle)] transition-[background-color] duration-[120ms] ease-[var(--ease-out)]">
            <button
              type="button"
              role="menuitem"
              class="flex-1 min-w-0 flex items-start gap-2.5 text-left"
              onclick={() => handleSelect(ins)}
            >
              <span
                class="w-2 h-2 rounded-full mt-1.5 shrink-0 {ins.tone === 'positive'
                  ? 'bg-[var(--accent)]'
                  : ins.tone === 'warning'
                    ? 'bg-[var(--danger)]'
                    : 'bg-[var(--text-muted)]'}"
              ></span>
              <div class="min-w-0 flex-1">
                <div class="text-xs font-semibold text-[var(--text)] truncate">
                  {ins.label}
                </div>
                <div class="text-[11px] text-[var(--text-muted)] truncate mt-0.5">
                  {ins.detail}
                </div>
              </div>
              <ChevronRight class="w-3.5 h-3.5 text-[var(--text-faint)] mt-1 shrink-0 opacity-0 group-hover:opacity-100 transition-opacity" />
            </button>
            <button
              type="button"
              class="p-1.5 sm:p-1 rounded-md text-[var(--text-faint)] hover:text-[var(--text)] hover:bg-[var(--bg-subtle)] transition-colors shrink-0"
              title="Dismiss"
              aria-label={`Dismiss ${ins.label}`}
              onclick={(e) => dismissOne(ins, e)}
            >
              <X class="w-3.5 h-3.5 sm:w-3 sm:h-3" />
            </button>
          </div>
        {/each}
      </div>
    {/if}
  {/snippet}

  {#if open}
    <!-- Desktop trigger-anchored popover -->
    <div
      role="menu"
      aria-label="Notifications"
      class="hidden sm:block absolute right-0 top-full mt-2 w-[340px] max-w-[calc(100vw-2rem)] rounded-2xl surface animate-popover origin-top-right z-50 overflow-hidden"
    >
      {@render notificationPanelBody()}
    </div>

    <!-- Mobile bottom sheet (portaled to body to escape backdrop-filter header containing block) -->
    <div
      {@attach portal}
      class="sm:hidden fixed inset-0 z-50 flex items-end justify-center animate-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Notifications"
    >
      <button
        type="button"
        class="fixed inset-0 bg-black/45 backdrop-blur-xs cursor-default"
        aria-label="Close notifications"
        onclick={() => (open = false)}
      ></button>
      <div
        {@attach swipeToDismiss(() => (open = false))}
        class="relative z-10 w-full rounded-t-[20px] surface animate-sheet max-h-[82dvh] flex flex-col overflow-hidden safe-bottom"
      >
        <div class="sheet-grab" aria-hidden="true"></div>
        {@render notificationPanelBody()}
      </div>
    </div>
  {/if}
</div>
