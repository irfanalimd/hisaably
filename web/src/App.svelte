<script lang="ts">
  import { onMount } from 'svelte';
  import AuthGate from './components/AuthGate.svelte';
  import QuickAddModal from './components/QuickAddModal.svelte';
  import Shell from './components/Shell.svelte';
  import { vaultStore } from './lib/vault/store.svelte';

  onMount(() => {
    // Respect system color scheme before vault loads
    vaultStore.applyTheme('system');
    void vaultStore.init();
  });
</script>

{#if vaultStore.booting}
  <div class="min-h-dvh flex items-center justify-center">
    <div class="flex items-center gap-2.5 text-sm text-[var(--text-muted)]">
      <div class="w-6 h-6 rounded-lg bg-[var(--text)] text-[var(--bg)] flex items-center justify-center font-bold text-xs animate-pulse">
        H
      </div>
      <span>Loading Hisaably...</span>
    </div>
  </div>
{:else if !vaultStore.unlocked}
  <AuthGate />
{:else}
  <Shell />
  <QuickAddModal bind:open={vaultStore.quickAddOpen} />
{/if}
