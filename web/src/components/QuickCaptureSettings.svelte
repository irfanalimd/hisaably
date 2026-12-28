<script lang="ts">
  import { Check, Copy, KeyRound, Plus, RefreshCw, Trash2, Webhook } from 'lucide-svelte';
  import { onMount } from 'svelte';
  import { api } from '../lib/api';
  import {
    buildAiSetupPrompt,
    buildCaptureCategoryCatalog,
  } from '../lib/capture/captureInbox';
  import type { CaptureConfigStatus, CaptureTokenInfo } from '../lib/types';
  import { vaultStore } from '../lib/vault/store.svelte';

  let config = $state<CaptureConfigStatus>({
    configured: false,
    defaultCurrency: vaultStore.vault.preferences.displayCurrency,
    categories: [],
  });
  let tokens = $state<CaptureTokenInfo[]>([]);
  let loading = $state(false);
  let creating = $state(false);
  let revokingId = $state('');
  let labelInput = $state('');
  let error = $state('');
  let notice = $state('');

  // One-time revealed token & setup prompt after key creation
  let newlyCreatedToken = $state('');
  let newlyCreatedLabel = $state('');
  let copiedKey = $state<'token' | 'prompt' | ''>('');
  let showPromptPreview = $state(false);

  // Own UPI handles for self-transfer detection (encrypted inside vault.preferences)
  let handlesText = $state((vaultStore.vault.preferences.ownUpiHandles ?? []).join(', '));
  let handlesNotice = $state('');

  const origin = $derived(typeof window !== 'undefined' ? window.location.origin : '');
  const setupPrompt = $derived.by(() => {
    if (!newlyCreatedToken) return '';
    return buildAiSetupPrompt({
      baseUrl: origin,
      rawToken: newlyCreatedToken,
      categories: buildCaptureCategoryCatalog(vaultStore.vault.buckets),
      defaultCurrency: vaultStore.vault.preferences.displayCurrency,
    });
  });

  onMount(() => {
    void loadCaptureState();
  });

  async function loadCaptureState() {
    loading = true;
    error = '';
    try {
      const res = await api.getCaptureTokens();
      config = res.config;
      tokens = res.tokens ?? [];
    } catch (err) {
      error = err instanceof Error ? err.message : 'Failed to load Quick Capture settings';
    } finally {
      loading = false;
    }
  }

  async function createKey(e: SubmitEvent) {
    e.preventDefault();
    creating = true;
    error = '';
    notice = '';
    try {
      const ext = await vaultStore.ensureCaptureInboxKeypair();
      const label = labelInput.trim() || 'Meta Muse';
      const res = await api.createCaptureToken({
        label,
        publicKeySpki: ext.publicKeySpki,
        categories: buildCaptureCategoryCatalog(vaultStore.vault.buckets),
        defaultCurrency: vaultStore.vault.preferences.displayCurrency,
      });
      newlyCreatedToken = res.rawToken;
      newlyCreatedLabel = res.token.label;
      showPromptPreview = false;
      tokens = [res.token, ...tokens];
      config = {
        ...config,
        configured: true,
        defaultCurrency: vaultStore.vault.preferences.displayCurrency,
      };
      labelInput = '';
    } catch (err) {
      error = err instanceof Error ? err.message : 'Failed to generate capture key';
    } finally {
      creating = false;
    }
  }

  async function revokeKey(id: string) {
    revokingId = id;
    error = '';
    try {
      await api.revokeCaptureToken(id);
      tokens = tokens.filter((t) => t.id !== id);
      notice = 'Key revoked.';
      setTimeout(() => (notice = ''), 2000);
    } catch (err) {
      error = err instanceof Error ? err.message : 'Failed to revoke key';
    } finally {
      revokingId = '';
    }
  }

  async function checkInboxNow() {
    notice = '';
    error = '';
    const res = await vaultStore.syncCaptureInbox({ silent: false });
    if (res.added === 0 && res.reconciled === 0 && res.skipped === 0) {
      notice = 'Drop-box is empty — all caught up.';
    } else {
      const parts: string[] = [];
      if (res.added > 0) parts.push(`${res.added} added`);
      if (res.reconciled > 0) parts.push(`${res.reconciled} matched by UTR`);
      if (res.skipped > 0) parts.push(`${res.skipped} skipped`);
      notice = `Synced: ${parts.join(', ')}.`;
    }
    setTimeout(() => (notice = ''), 3500);
  }

  function saveOwnUpiHandles(e: SubmitEvent) {
    e.preventDefault();
    const parsed = Array.from(
      new Set(
        handlesText
          .split(/[,\n]/)
          .map((s) => s.trim().toLowerCase())
          .filter((s) => s.includes('@')),
      ),
    );
    vaultStore.updatePreferences({
      ownUpiHandles: parsed.length > 0 ? parsed : undefined,
    });
    handlesText = parsed.join(', ');
    handlesNotice = parsed.length > 0 ? 'Saved & encrypted in your vault.' : 'Cleared.';
    setTimeout(() => (handlesNotice = ''), 2500);
  }

  async function copyText(val: string, kind: 'token' | 'prompt') {
    try {
      await navigator.clipboard.writeText(val);
      copiedKey = kind;
      setTimeout(() => {
        if (copiedKey === kind) copiedKey = '';
      }, 2000);
    } catch {
      // ignore
    }
  }

  function formatDate(iso?: string): string {
    if (!iso) return 'Never';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  }
</script>

<div class="surface rounded-2xl p-4 sm:p-5 space-y-4">
  <div class="flex flex-wrap items-start justify-between gap-3">
    <div class="min-w-0 flex-1">
      <div class="text-sm font-semibold flex items-center gap-2">
        <Webhook class="w-4 h-4 text-[var(--accent)] shrink-0" />
        Quick Capture API (Meta Muse / AI / Shortcuts)
      </div>
      <p class="text-xs text-[var(--text-muted)] mt-0.5 leading-relaxed">
        Optional write-only key so Meta Muse (WhatsApp), ChatGPT, or iPhone Shortcuts can send UPI payments into a locked encrypted drop-box. External apps can never read your balance or past transactions.
      </p>
    </div>
    {#if config.configured}
      <button
        type="button"
        disabled={vaultStore.inboxSyncing}
        class="surface min-h-[40px] sm:min-h-0 px-3.5 py-1.5 rounded-full text-xs font-medium inline-flex items-center gap-1.5 hover:border-[var(--border-strong)] shrink-0"
        onclick={checkInboxNow}
      >
        <RefreshCw class="w-3.5 h-3.5 {vaultStore.inboxSyncing ? 'animate-spin' : ''}" />
        {vaultStore.inboxSyncing ? 'Checking...' : 'Check Drop-Box'}
      </button>
    {/if}
  </div>

  <!-- Create write-only capture key -->
  <form onsubmit={createKey} class="flex flex-col sm:flex-row gap-2.5 text-xs">
    <input
      type="text"
      class="input-clean flex-1"
      placeholder="Key label (e.g. Meta Muse, iPhone Shortcut)"
      bind:value={labelInput}
    />
    <button
      type="submit"
      disabled={creating}
      class="btn-primary min-h-[42px] sm:min-h-0 px-4 py-2 text-xs inline-flex items-center justify-center gap-1.5 shrink-0"
    >
      <Plus class="w-3.5 h-3.5" />
      {creating ? 'Generating...' : 'Generate Key'}
    </button>
  </form>

  <!-- One-time revealed setup prompt -->
  {#if newlyCreatedToken}
    <div class="surface-subtle rounded-xl p-3.5 space-y-3 border border-[var(--accent)]/30">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="text-xs font-semibold flex items-center gap-1.5 text-[var(--accent)]">
          <KeyRound class="w-3.5 h-3.5 shrink-0" />
          <span>{newlyCreatedLabel} key ready — save it now (shown once)</span>
        </div>
        <button
          type="button"
          class="text-[11px] text-[var(--text-muted)] hover:text-[var(--text)]"
          onclick={() => (newlyCreatedToken = '')}
        >
          Dismiss
        </button>
      </div>

      <div class="flex flex-wrap items-center gap-2">
        <code class="flex-1 min-w-0 truncate bg-[var(--bg-elevated)] border border-[var(--border)] rounded-lg px-2.5 py-1.5 text-[11px] font-mono">
          {newlyCreatedToken}
        </code>
        <button
          type="button"
          class="surface min-h-[36px] sm:min-h-0 px-3 py-1.5 rounded-full text-[11px] font-medium inline-flex items-center gap-1 shrink-0"
          onclick={() => copyText(newlyCreatedToken, 'token')}
        >
          {#if copiedKey === 'token'}
            <Check class="w-3 h-3 text-[var(--accent)]" />
            Copied
          {:else}
            <Copy class="w-3 h-3" />
            Copy Key
          {/if}
        </button>
      </div>

      <div class="flex flex-wrap items-center gap-2">
        <button
          type="button"
          class="btn-primary min-h-[38px] sm:min-h-0 px-3.5 py-1.5 text-[11px] inline-flex items-center gap-1.5"
          onclick={() => copyText(setupPrompt, 'prompt')}
        >
          {#if copiedKey === 'prompt'}
            <Check class="w-3.5 h-3.5" />
            Prompt Copied!
          {:else}
            <Copy class="w-3.5 h-3.5" />
            Copy Setup Prompt for Meta Muse / AI
          {/if}
        </button>
        <button
          type="button"
          class="btn-ghost min-h-[36px] sm:min-h-0 px-2.5 py-1 text-[11px] text-[var(--text-muted)]"
          onclick={() => (showPromptPreview = !showPromptPreview)}
        >
          {showPromptPreview ? 'Hide preview' : 'Preview prompt'}
        </button>
      </div>

      {#if showPromptPreview}
        <pre class="bg-[var(--bg-elevated)] border border-[var(--border)] rounded-lg p-3 text-[11px] font-mono whitespace-pre-wrap break-words max-h-60 overflow-y-auto text-[var(--text-muted)]">{setupPrompt}</pre>
      {/if}
    </div>
  {/if}

  <!-- Active write-only keys -->
  {#if tokens.length > 0}
    <div class="divide-y divide-[var(--border)] surface-subtle rounded-xl">
      {#each tokens as tok (tok.id)}
        <div class="px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs">
          <div class="min-w-0">
            <div class="flex flex-wrap items-center gap-2">
              <span class="font-medium truncate">{tok.label}</span>
              <code class="text-[10px] font-mono text-[var(--text-faint)] bg-[var(--bg-elevated)] border border-[var(--border)] px-1.5 py-0.5 rounded">
                {tok.prefix}…
              </code>
            </div>
            <div class="text-[11px] text-[var(--text-faint)] tabular mt-0.5">
              Created {formatDate(tok.createdAt)} · Last used {formatDate(tok.lastUsedAt)}
            </div>
          </div>
          <button
            type="button"
            disabled={revokingId === tok.id}
            class="btn-ghost min-h-[38px] sm:min-h-0 px-3 sm:px-2.5 py-1 text-[11px] text-[var(--danger)] surface inline-flex items-center gap-1 shrink-0"
            onclick={() => revokeKey(tok.id)}
          >
            <Trash2 class="w-3 h-3" />
            {revokingId === tok.id ? 'Revoking...' : 'Revoke'}
          </button>
        </div>
      {/each}
    </div>
  {:else if !loading}
    <div class="text-xs text-[var(--text-faint)] surface-subtle rounded-xl px-3.5 py-2.5">
      No active capture keys. Generate one only if you want to log payments via a chatbot or shortcut.
    </div>
  {/if}

  {#if notice}
    <p class="text-xs text-[var(--accent)]">{notice}</p>
  {/if}
  {#if error}
    <p class="text-xs text-[var(--danger)]">{error}</p>
  {/if}

  <!-- Own UPI Handles (optional, India self-transfer detection) -->
  <form onsubmit={saveOwnUpiHandles} class="pt-4 hairline-t space-y-2.5 text-xs">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div>
        <h3 class="text-xs font-semibold">My UPI Handles (optional)</h3>
        <p class="text-[11px] text-[var(--text-muted)] mt-0.5">
          Comma-separated UPI IDs or suffixes you own (e.g. <code class="font-mono">4321@oksbi, name@okicici</code>). Statement transfers to these handles count as neutral transfers instead of spending.
        </p>
      </div>
      {#if handlesNotice}
        <span class="text-[11px] text-[var(--accent)] font-medium">{handlesNotice}</span>
      {/if}
    </div>
    <div class="flex flex-col sm:flex-row gap-2.5">
      <input
        type="text"
        class="input-clean flex-1 font-mono text-xs"
        placeholder="4321@oksbi, name@okicici"
        bind:value={handlesText}
      />
      <button
        type="submit"
        class="surface min-h-[40px] sm:min-h-0 px-4 py-1.5 rounded-full text-xs font-medium hover:border-[var(--border-strong)] shrink-0"
      >
        Save Handles
      </button>
    </div>
  </form>
</div>
