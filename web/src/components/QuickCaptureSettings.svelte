<script lang="ts">
  import { Check, ChevronDown, ChevronUp, Copy, KeyRound, Plus, RefreshCw, Smartphone, Trash2, Webhook } from 'lucide-svelte';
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

  // Setup guide mode & visibility (always accessible even when keys already exist)
  let guideTab = $state<'ios' | 'ai'>('ios');
  let showInstructions = $state(true);
  let showCurlExample = $state(false);

  // One-time revealed token & setup prompt after key creation
  let newlyCreatedToken = $state('');
  let newlyCreatedLabel = $state('');
  let copiedKey = $state<'token' | 'endpoint' | 'auth' | 'curl' | 'prompt' | ''>('');
  let showPromptPreview = $state(false);

  // Own UPI handles for self-transfer detection (encrypted inside vault.preferences)
  let handlesText = $state((vaultStore.vault.preferences.ownUpiHandles ?? []).join(', '));
  let handlesNotice = $state('');

  const origin = $derived(typeof window !== 'undefined' ? window.location.origin : '');
  const captureEndpoint = $derived(`${origin}/api/v1/capture`);
  const authHeaderValue = $derived(`Bearer ${newlyCreatedToken || '<your-capture-key>'}`);
  const curlSnippet = $derived(
    `curl -X POST "${captureEndpoint}" \\\n  -H "Authorization: ${authHeaderValue}" \\\n  -H "Content-Type: application/json" \\\n  -d '{"rawText":"Paid to Greenleaf Store\\n₹485.50\\nUPI transaction ID 635812345678","caption":"groceries","source":"iOS Shortcut"}'`,
  );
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
      if (tokens.length > 0 && !newlyCreatedToken) {
        showInstructions = false;
      }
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
      const label = labelInput.trim() || (guideTab === 'ios' ? 'iPhone Shortcut' : 'Meta Muse');
      const res = await api.createCaptureToken({
        label,
        publicKeySpki: ext.publicKeySpki,
        categories: buildCaptureCategoryCatalog(vaultStore.vault.buckets),
        defaultCurrency: vaultStore.vault.preferences.displayCurrency,
      });
      newlyCreatedToken = res.rawToken;
      newlyCreatedLabel = res.token.label;
      showInstructions = true;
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

  async function copyText(val: string, kind: 'token' | 'endpoint' | 'auth' | 'curl' | 'prompt') {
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

<div class="surface rounded-xl p-4 sm:p-5 space-y-4">
  <div class="flex flex-wrap items-start justify-between gap-3">
    <div class="min-w-0 flex-1">
      <div class="text-sm font-semibold flex items-center gap-2">
        <Webhook class="w-4 h-4 text-[var(--accent)] shrink-0" />
        Quick Capture API (iPhone Shortcut / AI)
      </div>
      <p class="text-xs text-[var(--text-muted)] mt-0.5 leading-relaxed">
        Optional write-only key so an iPhone Shortcut, Meta Muse (WhatsApp), or AI assistant can drop UPI &amp; Apple Pay payments into a locked encrypted inbox. External callers can never read your balance or history.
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
      placeholder="Key label (e.g. iPhone Shortcut, Meta Muse)"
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

  <!-- One-time revealed key banner -->
  {#if newlyCreatedToken}
    <div class="surface-subtle rounded-xl p-3.5 space-y-2.5 border border-[var(--accent)]/30">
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
    </div>
  {/if}

  <!-- Collapsible Setup Instructions (always accessible without creating a new key) -->
  <div class="surface-subtle rounded-xl overflow-hidden">
    <button
      type="button"
      class="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-left text-xs font-semibold text-[var(--text)] hover:bg-[var(--bg-active)]/50 transition-colors"
      aria-expanded={showInstructions}
      onclick={() => (showInstructions = !showInstructions)}
    >
      <span class="inline-flex items-center gap-2">
        <Smartphone class="w-3.5 h-3.5 text-[var(--accent)]" />
        Setup Instructions
      </span>
      <span class="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--text-muted)]">
        <span>{showInstructions ? 'Hide' : 'Show'}</span>
        {#if showInstructions}
          <ChevronUp class="w-3.5 h-3.5" />
        {:else}
          <ChevronDown class="w-3.5 h-3.5" />
        {/if}
      </span>
    </button>

    {#if showInstructions}
      <div class="px-3.5 pb-3.5 pt-2.5 hairline-t space-y-3.5 text-xs">
        <div
          class="inline-flex h-8 items-center rounded-lg seg-track p-0.5 text-[11px] font-medium"
          role="tablist"
          aria-label="Setup guide"
        >
          <button
            type="button"
            role="tab"
            aria-selected={guideTab === 'ios'}
            class="h-full px-3 rounded-md seg-tab {guideTab === 'ios' ? 'seg-tab-active' : ''}"
            onclick={() => (guideTab = 'ios')}
          >
            iPhone Shortcut
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={guideTab === 'ai'}
            class="h-full px-3 rounded-md seg-tab {guideTab === 'ai' ? 'seg-tab-active' : ''}"
            onclick={() => (guideTab = 'ai')}
          >
            Meta Muse / AI
          </button>
        </div>

        {#if guideTab === 'ios'}
          <div class="space-y-3">
            <!-- 1-click Copy Endpoint & Auth Header -->
            <div class="space-y-2">
              <div class="flex flex-wrap items-center gap-2">
                <span class="text-[11px] text-[var(--text-muted)] w-24 shrink-0">Endpoint URL</span>
                <code class="flex-1 min-w-0 truncate bg-[var(--bg-elevated)] border border-[var(--border)] rounded-lg px-2.5 py-1.5 text-[11px] font-mono">
                  {captureEndpoint}
                </code>
                <button
                  type="button"
                  class="surface min-h-[34px] sm:min-h-0 px-2.5 py-1 rounded-full text-[11px] font-medium inline-flex items-center gap-1 shrink-0"
                  onclick={() => copyText(captureEndpoint, 'endpoint')}
                >
                  {#if copiedKey === 'endpoint'}
                    <Check class="w-3 h-3 text-[var(--accent)]" /> Copied
                  {:else}
                    <Copy class="w-3 h-3" /> Copy
                  {/if}
                </button>
              </div>
              <div class="flex flex-wrap items-center gap-2">
                <span class="text-[11px] text-[var(--text-muted)] w-24 shrink-0">Auth Header</span>
                <code class="flex-1 min-w-0 truncate bg-[var(--bg-elevated)] border border-[var(--border)] rounded-lg px-2.5 py-1.5 text-[11px] font-mono">
                  {authHeaderValue}
                </code>
                <button
                  type="button"
                  class="surface min-h-[34px] sm:min-h-0 px-2.5 py-1 rounded-full text-[11px] font-medium inline-flex items-center gap-1 shrink-0"
                  onclick={() => copyText(authHeaderValue, 'auth')}
                >
                  {#if copiedKey === 'auth'}
                    <Check class="w-3 h-3 text-[var(--accent)]" /> Copied
                  {:else}
                    <Copy class="w-3 h-3" /> Copy
                  {/if}
                </button>
              </div>
            </div>

            <ol class="space-y-1.5 text-[11.5px] text-[var(--text-muted)] list-decimal pl-4 leading-relaxed">
              <li>
                Open the <strong class="text-[var(--text)]">Shortcuts</strong> app on iPhone → tap <strong class="text-[var(--text)]">+</strong> → turn on <strong class="text-[var(--text)]">Show in Share Sheet</strong> and accept <strong class="text-[var(--text)]">Images</strong>.
              </li>
              <li>
                Add action <strong class="text-[var(--text)]">Extract Text from Image</strong> (input: <em>Shortcut Input</em>). Apple reads the screenshot on-device with zero third-party cloud OCR.
              </li>
              <li>
                <em>(Optional)</em> Add <strong class="text-[var(--text)]">Ask for Input</strong> (Text, prompt: <em>Category or note?</em>) — supports hints like <code class="font-mono text-[11px]">groceries</code> or <code class="font-mono text-[11px]">dinner, Alex owes me</code>.
              </li>
              <li>
                Add <strong class="text-[var(--text)]">Get Contents of URL</strong> → Method: <code class="font-mono text-[11px]">POST</code> → URL: Endpoint above → Header <code class="font-mono text-[11px]">Authorization</code> = value above → Request Body: <strong class="text-[var(--text)]">JSON</strong> with keys <code class="font-mono text-[11px]">rawText</code> (<em>Text from Image</em>), <code class="font-mono text-[11px]">caption</code> (<em>Provided Input</em>), and <code class="font-mono text-[11px]">source</code> = <code class="font-mono text-[11px]">iOS Shortcut</code>.
              </li>
              <li>
                Add <strong class="text-[var(--text)]">Get Dictionary Value</strong> for key <code class="font-mono text-[11px]">summary</code> → <strong class="text-[var(--text)]">Show Notification</strong> so you get instant confirmation.
              </li>
            </ol>

            <p class="text-[11px] text-[var(--text-faint)] leading-relaxed">
              Tip: On iPhone Back Tap or Action Button, start the shortcut with <strong class="text-[var(--text-muted)]">Take Screenshot</strong> instead of Share Sheet for 1-tap logging right after paying.
            </p>

            <div class="pt-1">
              <button
                type="button"
                class="text-[11px] font-medium text-[var(--text-muted)] hover:text-[var(--text)] inline-flex items-center gap-1"
                onclick={() => (showCurlExample = !showCurlExample)}
              >
                {showCurlExample ? 'Hide curl test' : 'Show curl test'}
              </button>
              {#if showCurlExample}
                <div class="mt-2 space-y-1.5">
                  <pre class="bg-[var(--bg-elevated)] border border-[var(--border)] rounded-lg p-2.5 text-[10.5px] font-mono whitespace-pre-wrap break-all text-[var(--text-muted)]">{curlSnippet}</pre>
                  <button
                    type="button"
                    class="surface px-2.5 py-1 rounded-full text-[11px] font-medium inline-flex items-center gap-1"
                    onclick={() => copyText(curlSnippet, 'curl')}
                  >
                    {#if copiedKey === 'curl'}
                      <Check class="w-3 h-3 text-[var(--accent)]" /> Copied
                    {:else}
                      <Copy class="w-3 h-3" /> Copy curl
                    {/if}
                  </button>
                </div>
              {/if}
            </div>
          </div>
        {:else}
          <div class="space-y-2.5">
            {#if newlyCreatedToken}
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
            {:else}
              <p class="text-[11.5px] text-[var(--text-muted)] leading-relaxed">
                Generate a new key above to reveal the full copy-paste setup prompt pre-filled with your categories and endpoint URL (<code class="font-mono text-[11px]">{captureEndpoint}</code>).
              </p>
            {/if}
          </div>
        {/if}
      </div>
    {/if}
  </div>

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
      No active capture keys. Generate one only if you want to log payments via iPhone Shortcut or a chatbot.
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
