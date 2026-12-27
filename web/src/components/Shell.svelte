<script lang="ts">
  import {
    Activity,
    Check,
    Copy,
    HelpCircle,
    Landmark,
    Lock,
    Moon,
    Plus,
    Receipt,
    Repeat,
    ScanLine,
    Search,
    ShieldAlert,
    Sliders,
    Sun,
    TrendingUp,
  } from 'lucide-svelte';
  import { onMount } from 'svelte';
  import { MODULE_REGISTRY, type HisaablyModuleMeta } from '../lib/modules/registry';
  import { vaultStore } from '../lib/vault/store.svelte';
  import AskDrawer from './AskDrawer.svelte';
  import NotificationBell from './NotificationBell.svelte';
  import ShortcutsModal from './ShortcutsModal.svelte';
  import ExpensesModule from '../modules/ExpensesModule.svelte';
  import IngestModule from '../modules/IngestModule.svelte';
  import InvestmentsModule from '../modules/InvestmentsModule.svelte';
  import NetWorthModule from '../modules/NetWorthModule.svelte';
  import OverviewModule from '../modules/OverviewModule.svelte';
  import SettingsModule from '../modules/SettingsModule.svelte';
  import SubscriptionsModule from '../modules/SubscriptionsModule.svelte';

  const SHORTCUT_MODULES: Record<string, string> = {
    '1': 'overview',
    '2': 'expenses',
    '3': 'subscriptions',
    '4': 'investments',
    '5': 'net-worth',
    '6': 'ingest',
  };

  let copiedRecovery = $state(false);
  let askOpen = $state(false);
  let shortcutsOpen = $state(false);
  let systemDark = $state(false);

  const isDark = $derived(
    vaultStore.vault.preferences.theme === 'dark' ||
      (vaultStore.vault.preferences.theme === 'system' && systemDark),
  );

  function isEditableTarget(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false;
    const tag = target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
    if (target.isContentEditable) return true;
    return Boolean(target.closest('[contenteditable="true"]'));
  }

  onMount(() => {
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
    if (mq) {
      systemDark = mq.matches;
      const onThemeChange = (ev: MediaQueryListEvent) => {
        systemDark = ev.matches;
        if (vaultStore.vault.preferences.theme === 'system') {
          vaultStore.applyTheme('system');
        }
      };
      mq.addEventListener('change', onThemeChange);
      const onKey = (e: KeyboardEvent) => handleGlobalKeydown(e);
      window.addEventListener('keydown', onKey);
      return () => {
        mq.removeEventListener('change', onThemeChange);
        window.removeEventListener('keydown', onKey);
      };
    }

    const onKey = (e: KeyboardEvent) => handleGlobalKeydown(e);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  function handleGlobalKeydown(e: KeyboardEvent) {
    // ⌘K / Ctrl+K toggles Ask Vault globally
    if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      shortcutsOpen = false;
      askOpen = !askOpen;
      return;
    }

    // Esc closes top-level shell overlays cleanly
    if (e.key === 'Escape') {
      if (shortcutsOpen) {
        shortcutsOpen = false;
        return;
      }
      if (askOpen) {
        askOpen = false;
        return;
      }
      if (vaultStore.quickAddOpen) {
        vaultStore.quickAddOpen = false;
        return;
      }
      return;
    }

    // Ignore all single-key shortcuts when modifiers are held or user is typing in an input
    if (e.metaKey || e.ctrlKey || e.altKey || isEditableTarget(e.target)) {
      return;
    }

    if (e.key === '?') {
      e.preventDefault();
      askOpen = false;
      shortcutsOpen = !shortcutsOpen;
      return;
    }

    // Don't fire navigation/create shortcuts while Ask, QuickAdd, or any modal dialog is open
    if (
      askOpen ||
      vaultStore.quickAddOpen ||
      (typeof document !== 'undefined' &&
        Boolean(document.querySelector('[role="dialog"][aria-modal="true"]')))
    ) {
      return;
    }

    const lower = e.key.toLowerCase();
    if (lower === 'n') {
      e.preventDefault();
      shortcutsOpen = false;
      vaultStore.quickAddOpen = true;
      return;
    }
    if (lower === 'i') {
      e.preventDefault();
      shortcutsOpen = false;
      vaultStore.activeModule = 'ingest';
      return;
    }
    if (SHORTCUT_MODULES[e.key]) {
      e.preventDefault();
      shortcutsOpen = false;
      vaultStore.activeModule = SHORTCUT_MODULES[e.key];
    }
  }

  const iconMap = {
    activity: Activity,
    receipt: Receipt,
    repeat: Repeat,
    'trending-up': TrendingUp,
    landmark: Landmark,
    'scan-line': ScanLine,
    sliders: Sliders,
  };

  const navItems = MODULE_REGISTRY.map((mod) => ({ ...mod, Icon: iconMap[mod.icon] }));
  const mobileTabs = $derived(navItems.filter((m) => m.mobilePin));

  function toggleCurrency() {
    const next = vaultStore.vault.preferences.displayCurrency === 'INR' ? 'USD' : 'INR';
    vaultStore.updatePreferences({ displayCurrency: next });
  }

  function toggleTheme() {
    vaultStore.updatePreferences({ theme: isDark ? 'light' : 'dark' });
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

  function isActive(m: HisaablyModuleMeta) {
    return vaultStore.activeModule === m.id;
  }
</script>

<div class="min-h-dvh flex flex-col md:flex-row">
  <!-- Desktop Hairline Sidebar -->
  <aside class="hidden md:flex md:w-[236px] md:shrink-0 md:flex-col bg-[var(--bg-rail)] hairline-r sticky top-0 h-dvh px-3.5 py-5 justify-between">
    <div class="space-y-6">
      <div class="flex items-center justify-between px-2">
        <span class="font-semibold tracking-[-0.025em] text-[19px] text-[var(--text)]">Hisaably</span>

        <button
          type="button"
          class="text-[11px] font-semibold px-2 py-0.5 rounded-full surface-subtle hover:border-[var(--border-strong)] transition-[border-color,color,transform] duration-[120ms] ease-[var(--ease-out)] active:scale-[0.97] tabular"
          title="Toggle INR / USD"
          onclick={toggleCurrency}
        >
          {vaultStore.vault.preferences.displayCurrency === 'INR' ? '₹ INR' : '$ USD'}
        </button>
      </div>

      <button
        type="button"
        class="w-full px-2.5 py-2 rounded-xl surface-subtle hover:border-[var(--border-strong)] flex items-center justify-between text-xs text-[var(--text-muted)] transition-[border-color,color,transform] duration-[120ms] ease-[var(--ease-out)] active:scale-[0.985]"
        onclick={() => (askOpen = true)}
      >
        <span class="inline-flex items-center gap-2">
          <Search class="w-3.5 h-3.5" />
          Ask vault...
        </span>
        <kbd class="text-[10px] font-mono px-1.5 py-0.5 rounded bg-[var(--bg-elevated)] border border-[var(--border)]">⌘K</kbd>
      </button>

      <nav class="space-y-0.5">
        {#each navItems as mod (mod.id)}
          <button
            type="button"
            class="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-xl text-[13px] transition-[background-color,color,transform] duration-[120ms] ease-[var(--ease-out)] active:scale-[0.985] {isActive(mod)
              ? 'bg-[var(--bg-active)] text-[var(--text)] font-semibold'
              : 'text-[var(--text-muted)] font-medium hover:text-[var(--text)] hover:bg-[var(--bg-subtle)]'}"
            onclick={() => (vaultStore.activeModule = mod.id)}
          >
            <mod.Icon class="w-4 h-4 {isActive(mod) ? 'text-[var(--accent)]' : ''}" />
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
                ? 'bg-[var(--warning)] animate-pulse'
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

        <div class="flex items-center gap-1">
          <button
            type="button"
            class="btn-ghost p-1"
            title={isDark ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
            aria-label={isDark ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
            onclick={toggleTheme}
          >
            {#if isDark}
              <Sun class="w-3.5 h-3.5" />
            {:else}
              <Moon class="w-3.5 h-3.5" />
            {/if}
          </button>
          <button
            type="button"
            class="btn-ghost p-1"
            title="Keyboard shortcuts (?)"
            aria-label="Keyboard shortcuts"
            onclick={() => (shortcutsOpen = !shortcutsOpen)}
          >
            <HelpCircle class="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            class="btn-ghost p-1"
            title="Lock Vault"
            aria-label="Lock Vault"
            onclick={() => vaultStore.lockVault()}
          >
            <Lock class="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </div>
  </aside>

  <!-- Mobile iOS Sticky Top Header -->
  <header class="md:hidden sticky top-0 z-30 backdrop-blur-md bg-[var(--bg)]/85 hairline-b px-4 py-2.5 flex items-center justify-between">
    <span class="font-semibold text-[16px] tracking-[-0.02em] text-[var(--text)]">Hisaably</span>

    <div class="flex items-center gap-1.5">
      <NotificationBell compact />
      <button
        type="button"
        class="btn-ghost p-1.5"
        onclick={() => (askOpen = true)}
        aria-label="Ask Hisaably"
      >
        <Search class="w-4 h-4" />
      </button>
      <button
        type="button"
        class="btn-ghost p-1.5"
        onclick={toggleTheme}
        aria-label={isDark ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
      >
        {#if isDark}
          <Sun class="w-4 h-4" />
        {:else}
          <Moon class="w-4 h-4" />
        {/if}
      </button>
      <button
        type="button"
        class="text-[11px] font-semibold px-2.5 py-1 rounded-full surface-subtle transition-[border-color,transform] duration-[120ms] ease-[var(--ease-out)] active:scale-[0.97] tabular"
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
      <div class="mb-6 rounded-2xl p-4 sm:p-5 border border-[var(--accent)]/35 bg-[var(--accent-soft)] space-y-3">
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
          Because Hisaably is strictly end-to-end encrypted, even the server admin cannot reset your password without this key. Store it in Apple Passwords / 1Password.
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
      {#each mobileTabs as mod (mod.id)}
        <button
          type="button"
          class="flex flex-col items-center justify-center gap-0.5 py-1 text-[10px] font-medium transition-[color,transform] duration-[120ms] ease-[var(--ease-out)] active:scale-[0.96] {isActive(mod)
            ? 'text-[var(--accent)]'
            : 'text-[var(--text-muted)]'}"
          onclick={() => (vaultStore.activeModule = mod.id)}
        >
          <mod.Icon class="w-[19px] h-[19px]" />
          <span>{mod.shortLabel}</span>
        </button>
      {/each}
    </div>
  </nav>
</div>

<AskDrawer bind:open={askOpen} />
<ShortcutsModal bind:open={shortcutsOpen} />
