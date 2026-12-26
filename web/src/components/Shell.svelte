<script lang="ts">
  import {
    Activity,
    Check,
    Copy,
    Landmark,
    Lock,
    Plus,
    Receipt,
    Repeat,
    ScanLine,
    Search,
    ShieldAlert,
    Sliders,
    TrendingUp,
  } from 'lucide-svelte';
  import { onMount } from 'svelte';
  import { MODULE_REGISTRY, type HisablyModuleMeta } from '../lib/modules/registry';
  import { vaultStore } from '../lib/vault/store.svelte';
  import AskDrawer from './AskDrawer.svelte';
  import ExpensesModule from '../modules/ExpensesModule.svelte';
  import IngestModule from '../modules/IngestModule.svelte';
  import InvestmentsModule from '../modules/InvestmentsModule.svelte';
  import NetWorthModule from '../modules/NetWorthModule.svelte';
  import OverviewModule from '../modules/OverviewModule.svelte';
  import SettingsModule from '../modules/SettingsModule.svelte';
  import SubscriptionsModule from '../modules/SubscriptionsModule.svelte';

  let copiedRecovery = $state(false);
  let askOpen = $state(false);

  onMount(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        askOpen = !askOpen;
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const mobileTabs = $derived(MODULE_REGISTRY.filter((m) => m.mobilePin));

  const iconMap = {
    activity: Activity,
    receipt: Receipt,
    repeat: Repeat,
    'trending-up': TrendingUp,
    landmark: Landmark,
    'scan-line': ScanLine,
    sliders: Sliders,
  };

  function toggleCurrency() {
    const next = vaultStore.vault.preferences.displayCurrency === 'INR' ? 'USD' : 'INR';
    vaultStore.updatePreferences({ displayCurrency: next });
  }

  async function copyRecovery() {
    if (!vaultStore.pendingRecoveryKey) return;
    try {
      await navigator.clipboard.writeText(vaultStore.pendingRecoveryKey);
      copiedRecovery = true;
      setTimeout(() => (copiedRecovery = false), 2000);
    } catch {
      // ignore
    }
  }

  function isActive(m: HisablyModuleMeta) {
    return vaultStore.activeModule === m.id;
  }
</script>

<div class="min-h-dvh flex flex-col md:flex-row">
  <!-- Desktop Hairline Sidebar -->
  <aside class="hidden md:flex md:w-[232px] md:shrink-0 md:flex-col hairline-r sticky top-0 h-dvh px-3.5 py-5 justify-between">
    <div class="space-y-6">
      <div class="flex items-center justify-between px-2">
        <div class="flex items-center gap-2.5">
          <div class="w-7 h-7 rounded-lg bg-[var(--text)] text-[var(--bg)] flex items-center justify-center font-bold text-xs tracking-tight">
            H<span class="w-1.5 h-1.5 rounded-full bg-[var(--accent)] ml-0.5 mt-1"></span>
          </div>
          <span class="font-semibold tracking-tight text-[15px]">Hisably</span>
        </div>

        <button
          type="button"
          class="text-[11px] font-semibold px-2 py-0.5 rounded-full surface-subtle hover:border-[var(--text)] tabular"
          title="Toggle INR / USD"
          onclick={toggleCurrency}
        >
          {vaultStore.vault.preferences.displayCurrency === 'INR' ? '₹ INR' : '$ USD'}
        </button>
      </div>

      <button
        type="button"
        class="w-full px-2.5 py-2 rounded-xl surface-subtle hover:border-[var(--border-strong)] flex items-center justify-between text-xs text-[var(--text-muted)] transition-colors"
        onclick={() => (askOpen = true)}
      >
        <span class="inline-flex items-center gap-2">
          <Search class="w-3.5 h-3.5" />
          Ask vault...
        </span>
        <kbd class="text-[10px] font-mono px-1.5 py-0.5 rounded surface">⌘K</kbd>
      </button>

      <nav class="space-y-0.5">
        {#each MODULE_REGISTRY as mod}
          {@const Icon = iconMap[mod.icon]}
          <button
            type="button"
            class="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-xl text-[13px] font-medium transition-colors {isActive(mod)
              ? 'bg-[var(--bg-subtle)] text-[var(--text)] font-semibold'
              : 'text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--bg-subtle)]/60'}"
            onclick={() => (vaultStore.activeModule = mod.id)}
          >
            <Icon class="w-4 h-4 {isActive(mod) ? 'text-[var(--accent)]' : ''}" />
            <span>{mod.label}</span>
          </button>
        {/each}
      </nav>
    </div>

    <div class="space-y-2.5 px-1">
      <button
        type="button"
        class="btn-primary w-full py-2.5 text-xs inline-flex items-center justify-center gap-1.5"
        onclick={() => (vaultStore.quickAddOpen = true)}
      >
        <Plus class="w-3.5 h-3.5" />
        Quick Expense
      </button>

      <div class="flex items-center justify-between px-1.5 pt-1 text-[11px] text-[var(--text-faint)]">
        <span class="inline-flex items-center gap-1.5">
          <span
            class="w-1.5 h-1.5 rounded-full {vaultStore.syncState === 'error'
              ? 'bg-[var(--danger)]'
              : vaultStore.syncState === 'syncing'
                ? 'bg-amber-400 animate-pulse'
                : 'bg-[var(--accent)]'}"
          ></span>
          {vaultStore.syncState === 'syncing'
            ? 'Encrypting...'
            : vaultStore.syncState === 'offline'
              ? 'Offline Cache'
              : vaultStore.syncState === 'error'
                ? 'Sync Error'
                : 'E2EE Synced'}
        </span>
        <button
          type="button"
          class="hover:text-[var(--text)]"
          title="Lock Vault"
          onclick={() => vaultStore.lockVault()}
        >
          <Lock class="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  </aside>

  <!-- Mobile iOS Sticky Top Header -->
  <header class="md:hidden sticky top-0 z-30 backdrop-blur-md bg-[var(--bg)]/85 hairline-b px-4 py-2.5 flex items-center justify-between">
    <div class="flex items-center gap-2">
      <div class="w-6 h-6 rounded-lg bg-[var(--text)] text-[var(--bg)] flex items-center justify-center font-bold text-[11px]">
        H<span class="w-1 h-1 rounded-full bg-[var(--accent)] ml-0.5 mt-1"></span>
      </div>
      <span class="font-semibold text-sm tracking-tight">Hisably</span>
    </div>

    <div class="flex items-center gap-2">
      <button
        type="button"
        class="btn-ghost p-1.5"
        onclick={() => (askOpen = true)}
        aria-label="Ask Hisably"
      >
        <Search class="w-4 h-4" />
      </button>
      <button
        type="button"
        class="text-[11px] font-semibold px-2.5 py-1 rounded-full surface-subtle tabular"
        onclick={toggleCurrency}
      >
        {vaultStore.vault.preferences.displayCurrency === 'INR' ? '₹ INR' : '$ USD'}
      </button>
      <button
        type="button"
        class="btn-ghost p-1.5"
        onclick={() => (vaultStore.activeModule = 'settings')}
        aria-label="Settings"
      >
        <Sliders class="w-4 h-4" />
      </button>
    </div>
  </header>

  <!-- Main Content Canvas -->
  <main class="flex-1 min-w-0 px-4 sm:px-8 lg:px-10 py-6 sm:py-8 pb-24 md:pb-12 max-w-5xl w-full mx-auto">
    <!-- One-Time Recovery Key Reveal Banner -->
    {#if vaultStore.pendingRecoveryKey}
      <div class="mb-6 surface rounded-2xl p-4 sm:p-5 border-[var(--accent)]/50 bg-[var(--accent-soft)] space-y-3">
        <div class="flex items-start justify-between gap-3">
          <div class="flex items-center gap-2 text-sm font-semibold">
            <ShieldAlert class="w-4 h-4 text-[var(--accent)] shrink-0" />
            Save Your One-Time Recovery Key Now
          </div>
          <button
            type="button"
            class="text-xs font-medium text-[var(--text-muted)] hover:text-[var(--text)]"
            onclick={() => vaultStore.dismissRecoveryKey()}
          >
            I've saved it
          </button>
        </div>
        <p class="text-xs text-[var(--text-muted)]">
          Because Hisably is strictly end-to-end encrypted, even the server admin cannot reset your password without this key. Store it in Apple Passwords / 1Password.
        </p>
        <div class="flex flex-wrap items-center gap-2">
          <code class="px-3 py-2 rounded-xl bg-[var(--bg)] border border-[var(--border)] font-mono text-xs sm:text-sm font-semibold tracking-wider select-all">
            {vaultStore.pendingRecoveryKey}
          </code>
          <button
            type="button"
            class="btn-primary px-3.5 py-2 text-xs inline-flex items-center gap-1.5"
            onclick={copyRecovery}
          >
            {#if copiedRecovery}
              <Check class="w-3.5 h-3.5" /> Copied
            {:else}
              <Copy class="w-3.5 h-3.5" /> Copy Key
            {/if}
          </button>
        </div>
      </div>
    {/if}

    <!-- Admin Notice if Private GitHub Data Repo isn't connected yet on this VPS -->
    {#if vaultStore.user?.role === 'admin' && vaultStore.gitSync.needsSetup && vaultStore.activeModule !== 'settings'}
      <div class="mb-6 surface-subtle rounded-xl px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
        <span class="text-[var(--text-muted)]">
          Encrypted private GitHub backup repo isn't connected on this server yet.
        </span>
        <button
          type="button"
          class="font-semibold text-[var(--text)] hover:underline"
          onclick={() => (vaultStore.activeModule = 'settings')}
        >
          Auto-create / Connect →
        </button>
      </div>
    {/if}

    <!-- Active Module View -->
    {#if vaultStore.activeModule === 'overview'}
      <OverviewModule />
    {:else if vaultStore.activeModule === 'expenses'}
      <ExpensesModule />
    {:else if vaultStore.activeModule === 'subscriptions'}
      <SubscriptionsModule />
    {:else if vaultStore.activeModule === 'investments'}
      <InvestmentsModule />
    {:else if vaultStore.activeModule === 'net-worth'}
      <NetWorthModule />
    {:else if vaultStore.activeModule === 'ingest'}
      <IngestModule />
    {:else if vaultStore.activeModule === 'settings'}
      <SettingsModule />
    {/if}
  </main>

  <!-- Mobile iOS Bottom Tab Bar -->
  <nav class="md:hidden fixed bottom-0 inset-x-0 z-30 backdrop-blur-lg bg-[var(--bg)]/90 hairline-t safe-bottom">
    <div class="grid grid-cols-5 px-1 pt-1.5 pb-1">
      {#each mobileTabs as mod}
        {@const Icon = iconMap[mod.icon]}
        <button
          type="button"
          class="flex flex-col items-center justify-center gap-0.5 py-1 text-[10px] font-medium {isActive(mod)
            ? 'text-[var(--accent)]'
            : 'text-[var(--text-muted)]'}"
          onclick={() => (vaultStore.activeModule = mod.id)}
        >
          <Icon class="w-[19px] h-[19px]" />
          <span>{mod.shortLabel}</span>
        </button>
      {/each}
    </div>
  </nav>
</div>

<AskDrawer bind:open={askOpen} />
