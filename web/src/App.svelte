<script lang="ts">
  import { onMount, type Component } from 'svelte';
  import AuthGate from './components/AuthGate.svelte';
  import BrandLogo from './components/BrandLogo.svelte';
  import { vaultStore } from './lib/vault/store.svelte';

  let ShellComp = $state<Component | null>(null);
  let QuickAddComp = $state<Component<{ open: boolean }> | null>(null);
  let shellLoading = false;
  let quickAddLoading = false;

  function loadShell() {
    if (ShellComp || shellLoading) return;
    shellLoading = true;
    void import('./components/Shell.svelte')
      .then((mod) => {
        ShellComp = mod.default;
      })
      .finally(() => {
        shellLoading = false;
      });
  }

  function loadQuickAdd() {
    if (QuickAddComp || quickAddLoading) return;
    quickAddLoading = true;
    void import('./components/QuickAddModal.svelte')
      .then((mod) => {
        QuickAddComp = mod.default;
      })
      .finally(() => {
        quickAddLoading = false;
      });
  }

  onMount(() => {
    // Respect system color scheme before vault loads
    vaultStore.applyTheme('system');
    void vaultStore.init();
  });

  $effect(() => {
    if (vaultStore.unlocked) {
      loadShell();
    }
  });

  $effect(() => {
    if (vaultStore.unlocked && vaultStore.quickAddOpen) {
      loadQuickAdd();
    }
  });

  // Softly idle-prefetch QuickAddModal after Shell finishes loading so + taps feel instant
  $effect(() => {
    if (!vaultStore.unlocked || !ShellComp || QuickAddComp) return;
    const ric = (window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    }).requestIdleCallback;
    if (ric) {
      const id = ric(() => loadQuickAdd(), { timeout: 1500 });
      return () => {
        (window as Window & { cancelIdleCallback?: (id: number) => void }).cancelIdleCallback?.(id);
      };
    }
    const timer = window.setTimeout(() => loadQuickAdd(), 900);
    return () => window.clearTimeout(timer);
  });
</script>

{#if vaultStore.booting || (vaultStore.unlocked && !ShellComp)}
  <div class="min-h-dvh flex items-center justify-center">
    <div class="flex flex-col items-center gap-3 text-sm text-[var(--text-muted)]">
      <BrandLogo variant="mark" heightClass="h-12 animate-pulse" />
      <span class="font-editorial text-base text-[var(--text)]">Loading Hisaably...</span>
    </div>
  </div>
{:else if !vaultStore.unlocked}
  <AuthGate />
{:else if ShellComp}
  <ShellComp />
  {#if QuickAddComp}
    <QuickAddComp bind:open={vaultStore.quickAddOpen} />
  {/if}
{/if}
