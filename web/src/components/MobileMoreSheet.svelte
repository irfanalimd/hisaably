<script lang="ts">
  import {
    Eye,
    EyeOff,
    Landmark,
    Lock,
    Moon,
    Repeat,
    ScanLine,
    Sliders,
    Sun,
    X,
  } from 'lucide-svelte';
  import { swipeToDismiss } from '../lib/ui/sheetSwipe';
  import { vaultStore } from '../lib/vault/store.svelte';

  let {
    open = $bindable(false),
    isDark = false,
    onSelectModule,
    onPrefetch,
    onToggleCurrency,
    onToggleTheme,
    onTogglePrivacy,
  }: {
    open: boolean;
    isDark: boolean;
    onSelectModule: (id: string) => void;
    onPrefetch?: (id: string) => void;
    onToggleCurrency: () => void;
    onToggleTheme: () => void;
    onTogglePrivacy?: () => void;
  } = $props();

  const MORE_ITEMS = [
    { id: 'ingest', label: 'Import', desc: 'PDF, CSV & receipts', Icon: ScanLine },
    { id: 'subscriptions', label: 'Subscriptions', desc: 'Bills & renewals', Icon: Repeat },
    { id: 'net-worth', label: 'Net Worth', desc: 'Assets & debt', Icon: Landmark },
    { id: 'settings', label: 'Settings', desc: 'Vault & backups', Icon: Sliders },
  ] as const;

  const syncLabel = $derived(
    vaultStore.syncState === 'syncing'
      ? 'Encrypting...'
      : vaultStore.syncState === 'offline'
        ? 'Offline Cache'
        : vaultStore.syncState === 'error'
          ? 'Sync Error'
          : 'E2EE Synced',
  );

  const items = $derived(
    MORE_ITEMS.map((item) => ({
      ...item,
      active: vaultStore.activeModule === item.id,
    })),
  );

  function pick(id: string) {
    open = false;
    onSelectModule(id);
  }
</script>

{#if open}
  <div
    class="md:hidden fixed inset-0 z-50 bg-black/45 backdrop-blur-xs flex items-end justify-center animate-backdrop"
    role="dialog"
    aria-modal="true"
    aria-label="More navigation and controls"
  >
    <button
      type="button"
      class="fixed inset-0 cursor-default"
      aria-label="Close menu"
      onclick={() => (open = false)}
    ></button>

    <div
      {@attach swipeToDismiss(() => (open = false))}
      class="relative z-10 surface animate-sheet w-full rounded-t-[20px] max-h-[88dvh] flex flex-col overflow-hidden safe-bottom"
    >
      <div class="sheet-grab" aria-hidden="true"></div>

      <div class="px-5 pt-1.5 pb-3 hairline-b flex items-center justify-between gap-2">
        <h2 class="text-[15px] font-semibold tracking-tight text-[var(--text)]">More</h2>
        <button
          type="button"
          class="btn-ghost min-w-[44px] min-h-[44px] -mr-2 inline-flex items-center justify-center"
          onclick={() => (open = false)}
          aria-label="Close"
        >
          <X class="w-4 h-4" />
        </button>
      </div>

      <div class="overflow-y-auto overscroll-contain px-4 py-4 space-y-4">
        <!-- 2x2 Primary Destination Grid -->
        <div class="grid grid-cols-2 gap-2.5">
          {#each items as item (item.id)}
            <button
              type="button"
              class="min-h-[68px] rounded-xl p-3.5 text-left flex flex-col justify-between gap-2 border transition-[border-color,background-color,transform] duration-[120ms] ease-[var(--ease-out)] active:scale-[0.98] {item.active
                ? 'bg-[var(--accent-soft)] border-[var(--accent)]/40 text-[var(--text)]'
                : 'bg-[var(--bg-subtle)] border-[var(--border)] text-[var(--text)]'}"
              onpointerenter={() => onPrefetch?.(item.id)}
              ontouchstart={() => onPrefetch?.(item.id)}
              onclick={() => pick(item.id)}
            >
              <item.Icon class="w-4 h-4 {item.active ? 'text-[var(--accent)]' : 'text-[var(--text-muted)]'}" />
              <div>
                <div class="text-[13px] font-semibold leading-tight">{item.label}</div>
                <div class="text-[11px] text-[var(--text-muted)] leading-tight mt-0.5">{item.desc}</div>
              </div>
            </button>
          {/each}
        </div>

        <!-- Utility List -->
        <div class="rounded-xl bg-[var(--bg-subtle)] border border-[var(--border)] divide-y divide-[var(--border)] overflow-hidden">
          <button
            type="button"
            class="w-full min-h-[48px] px-4 py-2.5 flex items-center justify-between text-[13px] font-medium text-[var(--text)] active:bg-[var(--bg-active)]"
            onclick={onToggleCurrency}
          >
            <span>Display Currency</span>
            <span class="text-xs font-semibold px-2.5 py-1 rounded-full bg-[var(--bg-elevated)] border border-[var(--border)] tabular">
              {vaultStore.vault.preferences.displayCurrency === 'INR' ? '₹ INR' : '$ USD'}
            </span>
          </button>

          <button
            type="button"
            class="w-full min-h-[48px] px-4 py-2.5 flex items-center justify-between text-[13px] font-medium text-[var(--text)] active:bg-[var(--bg-active)]"
            onclick={onToggleTheme}
          >
            <span>Appearance</span>
            <span class="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--text-muted)]">
              {#if isDark}
                <Moon class="w-3.5 h-3.5" />
                Dark
              {:else}
                <Sun class="w-3.5 h-3.5" />
                Light
              {/if}
            </span>
          </button>

          {#if onTogglePrivacy}
            <button
              type="button"
              class="w-full min-h-[48px] px-4 py-2.5 flex items-center justify-between text-[13px] font-medium text-[var(--text)] active:bg-[var(--bg-active)]"
              aria-pressed={vaultStore.privacyMode}
              onclick={onTogglePrivacy}
            >
              <span>Privacy Blur</span>
              <span
                class="inline-flex items-center gap-1.5 text-xs font-medium {vaultStore.privacyMode
                  ? 'text-[var(--accent)]'
                  : 'text-[var(--text-muted)]'}"
              >
                {#if vaultStore.privacyMode}
                  <EyeOff class="w-3.5 h-3.5" />
                  Hidden
                {:else}
                  <Eye class="w-3.5 h-3.5" />
                  Visible
                {/if}
              </span>
            </button>
          {/if}

          <div class="min-h-[48px] px-4 py-2.5 flex items-center justify-between text-[13px]">
            <span class="font-medium text-[var(--text)]">Sync Status</span>
            <span class="inline-flex items-center gap-1.5 text-xs text-[var(--text-muted)]">
              <span
                class="w-1.5 h-1.5 rounded-full {vaultStore.syncState === 'error'
                  ? 'bg-[var(--danger)]'
                  : vaultStore.syncState === 'syncing'
                    ? 'bg-[var(--warning)] animate-pulse'
                    : 'bg-[var(--accent)]'}"
              ></span>
              {syncLabel}
            </span>
          </div>

          <button
            type="button"
            class="w-full min-h-[48px] px-4 py-2.5 flex items-center justify-between text-[13px] font-medium text-[var(--danger)] active:bg-[var(--bg-active)]"
            onclick={() => {
              open = false;
              vaultStore.lockVault();
            }}
          >
            <span>Lock Vault</span>
            <Lock class="w-4 h-4" />
          </button>
        </div>
      </div>
    </div>
  </div>
{/if}
