<script lang="ts">
  import {
    Activity,
    Check,
    ChevronDown,
    ChevronUp,
    Copy,
    Eye,
    EyeOff,
    HelpCircle,
    Landmark,
    Lock,
    Menu,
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
  import { onMount, type Component } from 'svelte';
  import { MODULE_REGISTRY, type HisaablyModuleMeta } from '../lib/modules/registry';
  import { vaultStore } from '../lib/vault/store.svelte';
  import AskDrawer from './AskDrawer.svelte';
  import BrandLogo from './BrandLogo.svelte';
  import MobileMoreSheet from './MobileMoreSheet.svelte';
  import NotificationBell from './NotificationBell.svelte';
  import ShortcutsModal from './ShortcutsModal.svelte';

  type ModuleLoader = () => Promise<{ default: Component }>;

  const MODULE_LOADERS: Record<string, ModuleLoader> = {
    overview: () => import('../modules/OverviewModule.svelte'),
    expenses: () => import('../modules/ExpensesModule.svelte'),
    subscriptions: () => import('../modules/SubscriptionsModule.svelte'),
    investments: () => import('../modules/InvestmentsModule.svelte'),
    'net-worth': () => import('../modules/NetWorthModule.svelte'),
    ingest: () => import('../modules/IngestModule.svelte'),
    settings: () => import('../modules/SettingsModule.svelte'),
  };

  const VALID_MODULE_IDS = new Set(Object.keys(MODULE_LOADERS));
  const MORE_MODULE_IDS = new Set(['ingest', 'subscriptions', 'net-worth', 'settings']);
  const SHORTCUT_MODULES: Record<string, string> = {
    '1': 'overview',
    '2': 'expenses',
    '3': 'subscriptions',
    '4': 'investments',
    '5': 'net-worth',
    '6': 'ingest',
  };

  const moduleCache = new Map<string, Component>();
  const inflightLoads = new Map<string, Promise<Component | null>>();

  let activeMod = $state<{ id: string; comp: Component } | null>(null);
  let loadError = $state<string | null>(null);
  let copiedRecovery = $state(false);
  let setupCollapsed = $state(false);
  let gitSyncNoticeDismissed = $state(false);
  const GITSYNC_DISMISS_KEY = 'hisaably_dismiss_gitsync_prompt';
  let askOpen = $state(false);
  let shortcutsOpen = $state(false);
  let moreOpen = $state(false);
  let systemDark = $state(false);
  let hashSyncReady = $state(false);

  let displayedToast = $state('');

  $effect(() => {
    if (vaultStore.toastMessage) {
      displayedToast = vaultStore.toastMessage;
    }
  });

  const isDark = $derived(
    vaultStore.vault.preferences.theme === 'dark' ||
      (vaultStore.vault.preferences.theme === 'system' && systemDark),
  );

  const ActiveComp = $derived(
    moduleCache.get(vaultStore.activeModule) ??
      (activeMod?.id === vaultStore.activeModule ? activeMod.comp : null),
  );

  const isMoreActive = $derived(moreOpen || MORE_MODULE_IDS.has(vaultStore.activeModule));

  function readHashModule(): string | null {
    if (typeof window === 'undefined') return null;
    const raw = window.location.hash.replace(/^#\/?/, '').trim();
    return VALID_MODULE_IDS.has(raw) ? raw : null;
  }

  function loadModule(id: string): Promise<Component | null> {
    const cached = moduleCache.get(id);
    if (cached) return Promise.resolve(cached);
    const pending = inflightLoads.get(id);
    if (pending) return pending;
    const loader = MODULE_LOADERS[id] ?? MODULE_LOADERS.overview;
    const promise = loader()
      .then((mod) => {
        moduleCache.set(id, mod.default);
        return mod.default;
      })
      .catch(() => null)
      .finally(() => {
        inflightLoads.delete(id);
      });
    inflightLoads.set(id, promise);
    return promise;
  }

  function prefetchModule(id: string) {
    if (!VALID_MODULE_IDS.has(id) || moduleCache.has(id)) return;
    void loadModule(id);
  }

  function selectModule(id: string) {
    if (!VALID_MODULE_IDS.has(id)) return;
    vaultStore.activeModule = id;
    loadError = null;
  }

  function retryActiveModule() {
    const id = vaultStore.activeModule;
    loadError = null;
    void loadModule(id).then((comp) => {
      if (vaultStore.activeModule !== id) return;
      if (comp) activeMod = { id, comp };
      else loadError = 'Unable to load this section. Check your connection and try again.';
    });
  }

  // Keep active component in sync with zero flicker on cached tabs
  $effect(() => {
    const targetId = VALID_MODULE_IDS.has(vaultStore.activeModule)
      ? vaultStore.activeModule
      : 'overview';
    const cached = moduleCache.get(targetId);
    if (cached) {
      loadError = null;
      if (activeMod?.id !== targetId) {
        activeMod = { id: targetId, comp: cached };
      }
      return;
    }
    loadError = null;
    void loadModule(targetId).then((comp) => {
      if (vaultStore.activeModule !== targetId) return;
      if (comp) {
        activeMod = { id: targetId, comp };
      } else {
        loadError = 'Unable to load this section. Check your connection and try again.';
      }
    });
  });

  // Sync active module -> URL hash so iOS refresh & swipe-back preserve the user's tab
  $effect(() => {
    if (!hashSyncReady || typeof window === 'undefined') return;
    const id = VALID_MODULE_IDS.has(vaultStore.activeModule)
      ? vaultStore.activeModule
      : 'overview';
    if (readHashModule() !== id) {
      window.history.pushState(null, '', `#${id}`);
    }
  });

  function isEditableTarget(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false;
    const tag = target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
    if (target.isContentEditable) return true;
    return Boolean(target.closest('[contenteditable="true"]'));
  }

  onMount(() => {
    try {
      gitSyncNoticeDismissed = window.sessionStorage.getItem(GITSYNC_DISMISS_KEY) === '1';
    } catch {
      gitSyncNoticeDismissed = false;
    }
    vaultStore.applyPrivacyMode(vaultStore.privacyMode);

    const initialHash = readHashModule();
    if (initialHash) {
      vaultStore.activeModule = initialHash;
    } else if (VALID_MODULE_IDS.has(vaultStore.activeModule)) {
      window.history.replaceState(null, '', `#${vaultStore.activeModule}`);
    }
    hashSyncReady = true;

    // Immediately prefetch overview chunk (and initial active tab if different)
    prefetchModule('overview');
    if (vaultStore.activeModule !== 'overview') {
      prefetchModule(vaultStore.activeModule);
    }

    // Softly prefetch remaining tab chunks during idle time
    let idleHandle: number | null = null;
    let timerHandle: number | null = null;
    const win = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    const queueRest = () => {
      for (const id of VALID_MODULE_IDS) {
        if (id !== 'overview' && id !== vaultStore.activeModule) {
          prefetchModule(id);
        }
      }
    };
    if (win.requestIdleCallback) {
      idleHandle = win.requestIdleCallback(queueRest, { timeout: 2500 });
    } else {
      timerHandle = window.setTimeout(queueRest, 1200);
    }

    const onHashChange = () => {
      const target = readHashModule();
      if (target && target !== vaultStore.activeModule) {
        vaultStore.activeModule = target;
      }
    };
    window.addEventListener('hashchange', onHashChange);

    const onKey = (e: KeyboardEvent) => handleGlobalKeydown(e);
    window.addEventListener('keydown', onKey);

    const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
    const onThemeChange = (ev: MediaQueryListEvent) => {
      systemDark = ev.matches;
      if (vaultStore.vault.preferences.theme === 'system') {
        vaultStore.applyTheme('system');
      }
    };
    if (mq) {
      systemDark = mq.matches;
      mq.addEventListener('change', onThemeChange);
    }

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible' && vaultStore.unlocked) {
        void vaultStore.syncCaptureInbox({ silent: true });
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      if (idleHandle !== null) win.cancelIdleCallback?.(idleHandle);
      if (timerHandle !== null) window.clearTimeout(timerHandle);
      window.removeEventListener('hashchange', onHashChange);
      window.removeEventListener('keydown', onKey);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      mq?.removeEventListener('change', onThemeChange);
    };
  });

  function handleGlobalKeydown(e: KeyboardEvent) {
    // ⌘K / Ctrl+K toggles Ask Vault globally
    if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      shortcutsOpen = false;
      moreOpen = false;
      askOpen = !askOpen;
      return;
    }

    // Esc closes top-level shell overlays cleanly
    if (e.key === 'Escape') {
      if (moreOpen) {
        moreOpen = false;
        return;
      }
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
      moreOpen ||
      vaultStore.quickAddOpen ||
      (typeof document !== 'undefined' &&
        Boolean(document.querySelector('[role="dialog"][aria-modal="true"]')))
    ) {
      return;
    }

    const lower = e.key.toLowerCase();
    if (lower === 'p') {
      e.preventDefault();
      vaultStore.togglePrivacyMode();
      return;
    }
    if (lower === 'n') {
      e.preventDefault();
      shortcutsOpen = false;
      vaultStore.quickAddOpen = true;
      return;
    }
    if (lower === 'i') {
      e.preventDefault();
      shortcutsOpen = false;
      selectModule('ingest');
      return;
    }
    if (SHORTCUT_MODULES[e.key]) {
      e.preventDefault();
      shortcutsOpen = false;
      selectModule(SHORTCUT_MODULES[e.key]);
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
  const PRIMARY_IDS = new Set(['overview', 'expenses', 'investments', 'net-worth']);
  const primaryNavItems = navItems.filter((mod) => PRIMARY_IDS.has(mod.id));
  const toolNavItems = navItems.filter((mod) => !PRIMARY_IDS.has(mod.id));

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

  const syncDotClass = $derived(
    vaultStore.syncState === 'error'
      ? 'bg-[var(--danger)]'
      : vaultStore.syncState === 'syncing'
        ? 'bg-[var(--warning)] animate-pulse'
        : 'bg-[var(--accent)]',
  );

  const railSyncDotClass = $derived(
    vaultStore.syncState === 'error'
      ? 'bg-[#df7465]'
      : vaultStore.syncState === 'syncing'
        ? 'bg-[#e5ae32] animate-pulse'
        : 'bg-[#5fb892]',
  );

  const syncLabel = $derived(
    vaultStore.syncState === 'syncing'
      ? 'Encrypting...'
      : vaultStore.syncState === 'offline'
        ? 'Offline Cache'
        : vaultStore.syncState === 'error'
          ? 'Sync Error'
          : 'E2EE Synced',
  );

  function dismissGitSyncNotice() {
    gitSyncNoticeDismissed = true;
    try {
      window.sessionStorage.setItem(GITSYNC_DISMISS_KEY, '1');
    } catch {
      // ignore
    }
  }

  const hasRecoveryPrompt = $derived(Boolean(vaultStore.pendingRecoveryKey));
  const hasGitSyncPrompt = $derived(
    Boolean(
      vaultStore.user?.role === 'admin' &&
        vaultStore.gitSync.needsSetup &&
        !gitSyncNoticeDismissed &&
        !(vaultStore.activeModule === 'settings' && vaultStore.settingsSection === 'backups'),
    ),
  );
  const setupCount = $derived((hasRecoveryPrompt ? 1 : 0) + (hasGitSyncPrompt ? 1 : 0));
</script>

<div class="min-h-dvh flex flex-col md:flex-row">
  <!-- Desktop Emerald / Monolith Sidebar (Option A: Grouped Full Navigation) -->
  <aside class="hidden md:flex md:w-[228px] md:shrink-0 md:flex-col bg-[var(--bg-rail)] border-r border-[var(--rail-border)] text-[var(--rail-text)] sticky top-0 h-dvh px-3.5 py-5 justify-between">
    <div class="space-y-5">
      <div class="px-2 py-1">
        <BrandLogo variant="primary" tone="on-dark" heightClass="h-[30px]" />
      </div>

      <button
        type="button"
        class="w-full px-2.5 py-2 rounded-lg bg-[var(--rail-surface)] border border-white/10 hover:border-white/20 flex items-center justify-between text-xs text-[var(--rail-muted)] hover:text-[var(--rail-text)] transition-[border-color,color,transform] duration-[120ms] ease-[var(--ease-out)] active:scale-[0.985]"
        onclick={() => (askOpen = true)}
      >
        <span class="inline-flex items-center gap-2">
          <Search class="w-3.5 h-3.5" />
          Ask vault...
        </span>
        <kbd class="text-[10px] font-mono px-1.5 py-0.5 rounded bg-black/20 border border-white/10 text-[var(--rail-muted)]">⌘K</kbd>
      </button>

      <nav class="space-y-0.5" aria-label="Primary navigation">
        {#each primaryNavItems as mod (mod.id)}
          <button
            type="button"
            class="w-full flex items-center gap-2.5 px-3 py-2 rounded-r-lg text-[13px] border-l-2 transition-[background-color,color,border-color,transform] duration-[120ms] ease-[var(--ease-out)] active:scale-[0.985] {isActive(mod)
              ? 'border-[var(--rail-accent)] bg-[var(--rail-active-bg)] text-[var(--rail-text)] font-semibold'
              : 'border-transparent text-[var(--rail-muted)] font-medium hover:text-[var(--rail-text)] hover:bg-[var(--rail-hover-bg)]'}"
            onpointerenter={() => prefetchModule(mod.id)}
            ontouchstart={() => prefetchModule(mod.id)}
            onclick={() => selectModule(mod.id)}
          >
            <mod.Icon class="w-4 h-4 {isActive(mod) ? 'text-[var(--rail-accent)]' : ''}" />
            <span>{mod.label}</span>
          </button>
        {/each}

        <div class="pt-3 mt-3 border-t border-[var(--rail-border)]">
          <div class="px-3 mb-1.5 text-[10px] font-semibold uppercase tracking-[0.14em] text-[var(--rail-faint)]">
            Tools
          </div>
          <div class="space-y-0.5">
            {#each toolNavItems as mod (mod.id)}
              <button
                type="button"
                class="w-full flex items-center gap-2.5 px-3 py-2 rounded-r-lg text-[13px] border-l-2 transition-[background-color,color,border-color,transform] duration-[120ms] ease-[var(--ease-out)] active:scale-[0.985] {isActive(mod)
                  ? 'border-[var(--rail-accent)] bg-[var(--rail-active-bg)] text-[var(--rail-text)] font-semibold'
                  : 'border-transparent text-[var(--rail-muted)] font-medium hover:text-[var(--rail-text)] hover:bg-[var(--rail-hover-bg)]'}"
                onpointerenter={() => prefetchModule(mod.id)}
                ontouchstart={() => prefetchModule(mod.id)}
                onclick={() => selectModule(mod.id)}
              >
                <mod.Icon class="w-4 h-4 {isActive(mod) ? 'text-[var(--rail-accent)]' : ''}" />
                <span>{mod.label}</span>
              </button>
            {/each}
          </div>
        </div>
      </nav>
    </div>

    <div class="space-y-2.5 px-0.5">
      <button
        type="button"
        class="w-full py-2.5 rounded-lg text-xs font-semibold bg-[var(--rail-btn-bg)] text-[var(--rail-btn-text)] hover:opacity-90 active:scale-[0.98] transition-[opacity,transform] duration-[120ms] ease-[var(--ease-out)] inline-flex items-center justify-center gap-1.5"
        onclick={() => (vaultStore.quickAddOpen = true)}
      >
        <Plus class="w-3.5 h-3.5" />
        Quick Expense
      </button>

      <div class="flex items-center justify-between gap-2 px-0.5 pt-2.5 border-t border-[var(--rail-border)]">
        <button
          type="button"
          class="text-[11px] font-semibold px-2.5 py-1 rounded-md bg-[var(--rail-surface)] border border-white/10 text-[var(--rail-text)] hover:border-white/25 transition-[border-color,transform] duration-[120ms] ease-[var(--ease-out)] active:scale-[0.97] tabular shrink-0"
          title="Toggle INR / USD"
          onclick={toggleCurrency}
        >
          {vaultStore.vault.preferences.displayCurrency === 'INR' ? '₹ INR' : '$ USD'}
        </button>

        <div class="flex items-center gap-0.5 shrink-0">
          <button
            type="button"
            class="rail-btn p-1.5 {vaultStore.privacyMode
              ? 'text-[var(--rail-accent)] bg-[var(--rail-active-bg)]'
              : ''}"
            title={vaultStore.privacyMode ? 'Show balances (P)' : 'Hide balances (P)'}
            aria-label={vaultStore.privacyMode ? 'Show balances' : 'Hide balances'}
            aria-pressed={vaultStore.privacyMode}
            onclick={() => vaultStore.togglePrivacyMode()}
          >
            {#if vaultStore.privacyMode}
              <EyeOff class="w-3.5 h-3.5" />
            {:else}
              <Eye class="w-3.5 h-3.5" />
            {/if}
          </button>
          <button
            type="button"
            class="rail-btn p-1.5"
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
            class="rail-btn p-1.5"
            title="Keyboard shortcuts (?)"
            aria-label="Keyboard shortcuts"
            onclick={() => (shortcutsOpen = !shortcutsOpen)}
          >
            <HelpCircle class="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            class="rail-btn p-1.5"
            title="Lock Vault"
            aria-label="Lock Vault"
            onclick={() => vaultStore.lockVault()}
          >
            <Lock class="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      <div class="flex items-center justify-center gap-1.5 text-[11px] text-[var(--rail-faint)]">
        <span class="w-1.5 h-1.5 rounded-full {railSyncDotClass}"></span>
        <span>{syncLabel}</span>
      </div>
    </div>
  </aside>

  <!-- Calm Mobile iOS Sticky Top Header -->
  <header class="md:hidden sticky top-0 z-30 chrome-bar hairline-b safe-top px-4 pb-2 flex items-center justify-between">
    <div class="inline-flex items-center gap-2">
      <BrandLogo variant="primary" tone="auto" heightClass="h-[26px]" />
      <span class="w-1.5 h-1.5 rounded-full {syncDotClass}" title={syncLabel} aria-label={syncLabel}></span>
    </div>

    <div class="flex items-center gap-0.5 -mr-2">
      <button
        type="button"
        class="btn-ghost min-w-[44px] min-h-[44px] inline-flex items-center justify-center {vaultStore.privacyMode
          ? 'text-[var(--accent)] bg-[var(--accent-soft)]'
          : ''}"
        onclick={() => vaultStore.togglePrivacyMode()}
        aria-label={vaultStore.privacyMode ? 'Show balances' : 'Hide balances'}
        aria-pressed={vaultStore.privacyMode}
      >
        {#if vaultStore.privacyMode}
          <EyeOff class="w-[18px] h-[18px]" />
        {:else}
          <Eye class="w-[18px] h-[18px]" />
        {/if}
      </button>
      <button
        type="button"
        class="btn-ghost min-w-[44px] min-h-[44px] inline-flex items-center justify-center"
        onclick={() => (askOpen = true)}
        aria-label="Search vault"
      >
        <Search class="w-[18px] h-[18px]" />
      </button>
      <NotificationBell compact />
    </div>
  </header>

  <!-- Main Content Canvas -->
  <main class="flex-1 min-w-0 px-4 sm:px-7 lg:px-9 py-6 sm:py-7 pb-[calc(5.25rem+env(safe-area-inset-bottom))] md:pb-12 max-w-[1240px] w-full mx-auto">
    <!-- Unified Collapsible Day-1 Setup Checklist -->
    {#if hasRecoveryPrompt || hasGitSyncPrompt}
      <div class="mb-6 surface rounded-xl overflow-hidden">
        <button
          type="button"
          class="w-full px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-[var(--bg-subtle)]/60 transition-colors"
          aria-expanded={!setupCollapsed}
          onclick={() => (setupCollapsed = !setupCollapsed)}
        >
          <div class="flex items-center gap-2 min-w-0">
            <ShieldAlert class="w-4 h-4 text-[var(--accent)] shrink-0" />
            <span class="text-xs sm:text-[13px] font-semibold text-[var(--text)] truncate">
              Finish vault setup
            </span>
            <span class="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-[var(--accent-soft)] text-[var(--accent)] tabular shrink-0">
              {setupCount} left
            </span>
          </div>
          <span class="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--text-muted)] shrink-0">
            <span>{setupCollapsed ? 'Expand' : 'Hide'}</span>
            {#if setupCollapsed}
              <ChevronDown class="w-3.5 h-3.5" />
            {:else}
              <ChevronUp class="w-3.5 h-3.5" />
            {/if}
          </span>
        </button>

        {#if !setupCollapsed}
          <div class="divide-y divide-[var(--border)] hairline-t">
            {#if hasRecoveryPrompt && vaultStore.pendingRecoveryKey}
              <div class="px-4 py-3.5 space-y-2.5">
                <div class="flex flex-wrap items-start justify-between gap-2">
                  <div class="min-w-0">
                    <div class="text-xs font-semibold text-[var(--text)]">
                      Save your one-time recovery key
                    </div>
                    <p class="text-[11px] text-[var(--text-muted)] mt-0.5">
                      End-to-end encrypted — nobody can reset your password without this key. Save it in Apple Passwords or 1Password.
                    </p>
                  </div>
                  <button
                    type="button"
                    class="text-[11px] font-medium text-[var(--text-muted)] hover:text-[var(--text)] shrink-0"
                    onclick={() => vaultStore.dismissRecoveryKey()}
                  >
                    I've saved it
                  </button>
                </div>
                <div class="flex flex-wrap items-center gap-2">
                  <code class="px-2.5 py-1.5 rounded-lg bg-[var(--bg-subtle)] border border-[var(--border)] font-mono text-xs font-semibold tracking-wider select-all">
                    {vaultStore.pendingRecoveryKey}
                  </code>
                  <button
                    type="button"
                    class="btn-primary px-3 py-1.5 text-[11px] inline-flex items-center gap-1.5"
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

            {#if hasGitSyncPrompt}
              <div class="px-4 py-3 flex flex-wrap items-center justify-between gap-2.5 text-xs">
                <span class="text-[var(--text-muted)] min-w-0">
                  Private GitHub encrypted backup repository is not connected on this server yet.
                </span>
                <div class="flex items-center gap-3 shrink-0">
                  <button
                    type="button"
                    class="font-semibold text-[var(--accent)] hover:underline"
                    onclick={() => vaultStore.navigateToSettings('backups')}
                  >
                    Connect →
                  </button>
                  <button
                    type="button"
                    class="text-[11px] font-medium text-[var(--text-faint)] hover:text-[var(--text)]"
                    onclick={dismissGitSyncNotice}
                  >
                    Later
                  </button>
                </div>
              </div>
            {/if}
          </div>
        {/if}
      </div>
    {/if}

    <!-- Active Module View (dynamically split & cached for 0ms repeat switches) -->
    {#if ActiveComp}
      <ActiveComp />
    {:else if loadError}
      <div class="surface-subtle rounded-2xl p-8 text-center space-y-3">
        <p class="text-sm font-medium text-[var(--text)]">{loadError}</p>
        <button type="button" class="btn-primary px-4 py-2 text-xs" onclick={retryActiveModule}>
          Try again
        </button>
      </div>
    {:else}
      <!-- Quiet Editorial Skeleton Placeholder (rare first-time chunk load) -->
      <div class="space-y-6 animate-pulse" aria-busy="true" aria-label="Loading view">
        <div class="h-8 w-40 rounded-lg bg-[var(--bg-subtle)]"></div>
        <div class="surface rounded-2xl p-6 space-y-4">
          <div class="h-3.5 w-28 rounded bg-[var(--bg-subtle)]"></div>
          <div class="h-10 w-52 rounded-lg bg-[var(--bg-subtle)]"></div>
          <div class="h-36 w-full rounded-xl bg-[var(--bg-subtle)]"></div>
        </div>
        <div class="surface rounded-2xl divide-y divide-[var(--border)]">
          <div class="h-14 px-4 flex items-center justify-between">
            <div class="h-3.5 w-36 rounded bg-[var(--bg-subtle)]"></div>
            <div class="h-3.5 w-16 rounded bg-[var(--bg-subtle)]"></div>
          </div>
          <div class="h-14 px-4 flex items-center justify-between">
            <div class="h-3.5 w-44 rounded bg-[var(--bg-subtle)]"></div>
            <div class="h-3.5 w-20 rounded bg-[var(--bg-subtle)]"></div>
          </div>
          <div class="h-14 px-4 flex items-center justify-between">
            <div class="h-3.5 w-32 rounded bg-[var(--bg-subtle)]"></div>
            <div class="h-3.5 w-16 rounded bg-[var(--bg-subtle)]"></div>
          </div>
        </div>
      </div>
    {/if}
  </main>

  <!-- Mobile iOS Bottom Tab Bar -->
  <nav class="md:hidden fixed bottom-0 inset-x-0 z-30 chrome-bar hairline-t safe-bottom" aria-label="Primary">
    <div class="grid grid-cols-5 items-center min-h-[52px] px-1 pt-1 pb-0.5">
      <button
        type="button"
        class="min-h-[44px] flex flex-col items-center justify-center gap-0.5 text-[10px] font-medium transition-[color,transform] duration-[120ms] ease-[var(--ease-out)] active:scale-[0.95] {vaultStore.activeModule === 'overview'
          ? 'text-[var(--accent)]'
          : 'text-[var(--text-muted)]'}"
        onpointerenter={() => prefetchModule('overview')}
        ontouchstart={() => prefetchModule('overview')}
        onclick={() => selectModule('overview')}
      >
        <Activity class="w-[19px] h-[19px]" />
        <span>Home</span>
      </button>

      <button
        type="button"
        class="min-h-[44px] flex flex-col items-center justify-center gap-0.5 text-[10px] font-medium transition-[color,transform] duration-[120ms] ease-[var(--ease-out)] active:scale-[0.95] {vaultStore.activeModule === 'expenses'
          ? 'text-[var(--accent)]'
          : 'text-[var(--text-muted)]'}"
        onpointerenter={() => prefetchModule('expenses')}
        ontouchstart={() => prefetchModule('expenses')}
        onclick={() => selectModule('expenses')}
      >
        <Receipt class="w-[19px] h-[19px]" />
        <span>Spend</span>
      </button>

      <button
        type="button"
        class="w-11 h-11 mx-auto rounded-full bg-[var(--btn-primary-bg)] text-[var(--btn-primary-text)] shadow-[var(--shadow-surface)] flex items-center justify-center transition-[opacity,transform] duration-[120ms] ease-[var(--ease-out)] active:scale-[0.92]"
        aria-label="Quick expense"
        onclick={() => (vaultStore.quickAddOpen = true)}
      >
        <Plus class="w-5 h-5" />
      </button>

      <button
        type="button"
        class="min-h-[44px] flex flex-col items-center justify-center gap-0.5 text-[10px] font-medium transition-[color,transform] duration-[120ms] ease-[var(--ease-out)] active:scale-[0.95] {vaultStore.activeModule === 'investments'
          ? 'text-[var(--accent)]'
          : 'text-[var(--text-muted)]'}"
        onpointerenter={() => prefetchModule('investments')}
        ontouchstart={() => prefetchModule('investments')}
        onclick={() => selectModule('investments')}
      >
        <TrendingUp class="w-[19px] h-[19px]" />
        <span>Invest</span>
      </button>

      <button
        type="button"
        class="min-h-[44px] flex flex-col items-center justify-center gap-0.5 text-[10px] font-medium transition-[color,transform] duration-[120ms] ease-[var(--ease-out)] active:scale-[0.95] {isMoreActive
          ? 'text-[var(--accent)]'
          : 'text-[var(--text-muted)]'}"
        onclick={() => (moreOpen = true)}
        aria-haspopup="dialog"
        aria-expanded={moreOpen}
      >
        <Menu class="w-[19px] h-[19px]" />
        <span>More</span>
      </button>
    </div>
  </nav>
</div>

<MobileMoreSheet
  bind:open={moreOpen}
  {isDark}
  onSelectModule={selectModule}
  onPrefetch={prefetchModule}
  onToggleCurrency={toggleCurrency}
  onToggleTheme={toggleTheme}
  onTogglePrivacy={() => vaultStore.togglePrivacyMode()}
/>
<AskDrawer bind:open={askOpen} />
<ShortcutsModal bind:open={shortcutsOpen} />

<!-- Non-blocking save confirmation toast (transition-driven for smooth rapid retriggers) -->
<div
  class="fixed bottom-[calc(4.75rem+env(safe-area-inset-bottom))] md:bottom-6 left-1/2 -translate-x-1/2 z-40 px-3 pointer-events-none max-w-[calc(100vw-1.5rem)]"
  role="status"
  aria-live="polite"
  aria-atomic="true"
>
  <div
    class="toast-pill bg-[var(--text)] text-[var(--bg)] shadow-[var(--shadow-modal)] rounded-full px-4 py-2 text-xs font-medium inline-flex items-center gap-2 max-w-full"
    data-open={vaultStore.toastMessage ? 'true' : 'false'}
  >
    <Check class="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
    <span class="truncate tabular">{displayedToast}</span>
  </div>
</div>

<style>
  .toast-pill {
    opacity: 0;
    visibility: hidden;
    transform: translateY(8px) scale(0.96);
    transition:
      opacity 180ms var(--ease-out),
      transform 220ms var(--ease-out),
      visibility 180ms;
  }

  .toast-pill[data-open='true'] {
    opacity: 1;
    visibility: visible;
    transform: translateY(0) scale(1);
  }

  @media (prefers-reduced-motion: reduce) {
    .toast-pill {
      transform: none;
      transition:
        opacity 140ms var(--ease-out),
        visibility 140ms;
    }
  }
</style>
