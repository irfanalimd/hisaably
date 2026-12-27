<script lang="ts">
  import { Check, Pencil, Play, Plus, Search, Sparkles, Trash2, X } from 'lucide-svelte';
  import { swipeToDismiss } from '../lib/ui/sheetSwipe';
  import type { Bucket, MerchantRule } from '../lib/types';
  import { getBucketDisplayPath } from '../lib/vault/analytics';
  import { countRuleMatches, normalizeMerchantPattern } from '../lib/vault/ledger';
  import { vaultStore } from '../lib/vault/store.svelte';

  let { open = $bindable(false) }: { open: boolean } = $props();

  let patternInput = $state('');
  let bucketInput = $state('groceries');
  let recurringInput = $state(false);
  let editingOriginalPattern = $state<string | null>(null);
  let filterQuery = $state('');
  let notice = $state('');
  let noticeTimer: ReturnType<typeof setTimeout> | null = null;

  const bucketMap = $derived(new Map(vaultStore.vault.buckets.map((b) => [b.id, b])));

  const bucketOptions = $derived.by(() => {
    const roots = vaultStore.vault.buckets.filter((b) => !b.parentId);
    const byParent = new Map<string, Bucket[]>();
    for (const b of vaultStore.vault.buckets) {
      if (!b.parentId) continue;
      const arr = byParent.get(b.parentId) ?? [];
      arr.push(b);
      byParent.set(b.parentId, arr);
    }
    const list: { id: string; label: string }[] = [];
    for (const root of roots) {
      list.push({ id: root.id, label: root.name });
      for (const sub of byParent.get(root.id) ?? []) {
        list.push({ id: sub.id, label: `${root.name} › ${sub.name}` });
      }
    }
    return list;
  });

  const draftMatchCount = $derived.by(() => {
    const p = normalizeMerchantPattern(patternInput);
    if (!p) return 0;
    return countRuleMatches(
      { pattern: p, bucketId: bucketInput },
      vaultStore.vault.transactions,
      bucketMap,
    );
  });

  const ruleRows = $derived.by(() => {
    const q = filterQuery.trim().toLowerCase();
    return vaultStore.vault.merchantRules
      .map((rule) => {
        const bucketLabel = getBucketDisplayPath(rule.bucketId, bucketMap);
        const bucketColor = bucketMap.get(rule.bucketId)?.color ?? '#71717A';
        const matchCount = countRuleMatches(rule, vaultStore.vault.transactions, bucketMap);
        return { rule, bucketLabel, bucketColor, matchCount };
      })
      .filter((row) => {
        if (!q) return true;
        return (
          row.rule.pattern.toLowerCase().includes(q) ||
          row.bucketLabel.toLowerCase().includes(q)
        );
      });
  });

  function flash(msg: string) {
    notice = msg;
    if (noticeTimer) clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => (notice = ''), 3200);
  }

  function resetForm() {
    patternInput = '';
    bucketInput = 'groceries';
    recurringInput = false;
    editingOriginalPattern = null;
  }

  function startEdit(rule: MerchantRule) {
    editingOriginalPattern = rule.pattern;
    patternInput = rule.pattern;
    bucketInput = rule.bucketId;
    recurringInput = Boolean(rule.isSubscription || rule.bucketId === 'subscriptions');
  }

  function saveRule(e: SubmitEvent) {
    e.preventDefault();
    const norm = normalizeMerchantPattern(patternInput);
    if (!norm || !bucketInput) return;

    if (
      editingOriginalPattern &&
      normalizeMerchantPattern(editingOriginalPattern) !== norm
    ) {
      vaultStore.deleteMerchantRule(editingOriginalPattern);
    }

    vaultStore.upsertMerchantRule({
      pattern: norm,
      bucketId: bucketInput,
      isSubscription: recurringInput || bucketInput === 'subscriptions',
    });

    const label = getBucketDisplayPath(bucketInput, bucketMap);
    flash(
      editingOriginalPattern
        ? `Updated rule "${norm}" → ${label}.`
        : `Added rule "${norm}" → ${label}.`,
    );
    resetForm();
  }

  function removeRule(pattern: string) {
    if (editingOriginalPattern === pattern) resetForm();
    vaultStore.deleteMerchantRule(pattern);
    flash(`Removed rule "${pattern}".`);
  }

  function applyRulesToLedger() {
    const updated = vaultStore.applyAllMerchantRules();
    flash(
      updated > 0
        ? `Updated ${updated} ${updated === 1 ? 'transaction' : 'transactions'}`
        : 'Updated 0 transactions · ledger already matches your rules',
    );
  }
</script>

{#if open}
  <div
    class="fixed inset-0 z-50 flex items-end sm:items-stretch sm:justify-end animate-backdrop"
    role="dialog"
    aria-modal="true"
    aria-label="Merchant auto-rules"
  >
    <button
      type="button"
      class="fixed inset-0 bg-black/45 backdrop-blur-xs cursor-default"
      aria-label="Close merchant rules"
      onclick={() => (open = false)}
    ></button>

    <div
      {@attach swipeToDismiss(() => (open = false))}
      class="relative z-10 surface sm:hairline-l animate-sheet-drawer w-full sm:max-w-lg rounded-t-[20px] sm:rounded-none max-h-[88dvh] sm:max-h-none sm:h-dvh flex flex-col overflow-hidden safe-bottom sm:pb-0"
    >
      <div class="sheet-grab sm:hidden" aria-hidden="true"></div>
      <!-- Header -->
      <div class="px-5 pt-2 pb-4 sm:py-4 hairline-b flex items-start justify-between gap-3">
        <div>
          <h2 class="text-base font-semibold tracking-tight flex items-center gap-1.5">
            <Sparkles class="w-4 h-4 text-[var(--accent)]" />
            Merchant Auto-Rules
          </h2>
          <p class="text-xs text-[var(--text-muted)] mt-0.5">
            Match merchant substrings to categories automatically on import or across your ledger.
          </p>
        </div>
        <button
          type="button"
          class="btn-ghost min-w-[40px] min-h-[40px] sm:min-w-0 sm:min-h-0 p-1.5 inline-flex items-center justify-center shrink-0"
          onclick={() => (open = false)}
          aria-label="Close"
        >
          <X class="w-4 h-4" />
        </button>
      </div>

      <!-- Apply Rules Action Bar -->
      <div class="px-5 py-3 hairline-b bg-[var(--bg-subtle)] flex items-center justify-between gap-3">
        <div class="text-xs text-[var(--text-muted)] tabular">
          {vaultStore.vault.merchantRules.length} custom {vaultStore.vault.merchantRules.length === 1 ? 'rule' : 'rules'}
        </div>
        <button
          type="button"
          class="btn-accent px-3.5 py-1.5 text-xs inline-flex items-center gap-1.5"
          disabled={vaultStore.vault.merchantRules.length === 0}
          onclick={applyRulesToLedger}
        >
          <Play class="w-3 h-3" />
          Apply Rules to Ledger
        </button>
      </div>

      {#if notice}
        <div class="px-5 py-2.5 text-xs font-medium text-[var(--accent)] bg-[var(--accent-soft)] hairline-b flex items-center gap-1.5">
          <Check class="w-3.5 h-3.5 shrink-0" />
          <span>{notice}</span>
        </div>
      {/if}

      <!-- Add / Edit Form -->
      <form onsubmit={saveRule} class="px-5 py-4 hairline-b space-y-2.5 text-xs">
        <div class="flex items-center justify-between">
          <span class="text-[11px] font-semibold text-[var(--text-muted)]">
            {editingOriginalPattern ? `Editing "${editingOriginalPattern}"` : 'New Rule'}
          </span>
          {#if patternInput.trim()}
            <span class="text-[11px] text-[var(--text-muted)] tabular">
              Matches {draftMatchCount} {draftMatchCount === 1 ? 'entry' : 'entries'}
            </span>
          {/if}
        </div>

        <div class="grid grid-cols-12 gap-2">
          <input
            type="text"
            class="input-clean col-span-6 py-2 text-xs font-mono"
            placeholder="e.g. whole foods, claude.ai"
            bind:value={patternInput}
            required
          />
          <select class="input-clean col-span-6 py-2 text-xs" bind:value={bucketInput}>
            {#each bucketOptions as opt (opt.id)}
              <option value={opt.id}>{opt.label}</option>
            {/each}
          </select>
        </div>

        <div class="flex items-center justify-between gap-2">
          <label class="inline-flex items-center gap-2 text-[11px] text-[var(--text-muted)] cursor-pointer select-none">
            <input
              type="checkbox"
              class="accent-[var(--accent)]"
              bind:checked={recurringInput}
            />
            <span>Mark matched charges as recurring</span>
          </label>

          <div class="flex items-center gap-1.5">
            {#if editingOriginalPattern}
              <button
                type="button"
                class="btn-ghost px-3 py-1.5 text-xs"
                onclick={resetForm}
              >
                Cancel
              </button>
            {/if}
            <button
              type="submit"
              class="btn-primary px-3.5 py-1.5 text-xs inline-flex items-center gap-1"
            >
              <Plus class="w-3.5 h-3.5" />
              {editingOriginalPattern ? 'Update' : 'Add Rule'}
            </button>
          </div>
        </div>
      </form>

      <!-- Search Filter (shown when rules exist) -->
      {#if vaultStore.vault.merchantRules.length > 4}
        <div class="px-5 py-2.5 hairline-b">
          <div class="relative">
            <Search class="w-3.5 h-3.5 text-[var(--text-faint)] absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="search"
              class="input-clean w-full pl-8 py-1.5 text-xs"
              placeholder="Filter rules by pattern or category..."
              bind:value={filterQuery}
            />
          </div>
        </div>
      {/if}

      <!-- Rules List -->
      <div class="flex-1 overflow-y-auto overscroll-contain divide-y divide-[var(--border)]">
        {#if ruleRows.length === 0}
          <div class="px-5 py-12 text-center">
            <p class="text-sm font-medium">
              {vaultStore.vault.merchantRules.length === 0
                ? 'No custom merchant rules yet'
                : 'No rules match your search'}
            </p>
            <p class="text-xs text-[var(--text-muted)] mt-1">
              Add a rule above or click any transaction to create one in a single click.
            </p>
          </div>
        {:else}
          {#each ruleRows as row (row.rule.pattern)}
            <div class="px-5 py-3 flex items-center justify-between gap-3">
              <div class="min-w-0 flex-1">
                <div class="flex flex-wrap items-center gap-2">
                  <code class="text-xs font-mono font-semibold px-2 py-0.5 rounded-md surface-subtle truncate max-w-[190px]">
                    {row.rule.pattern}
                  </code>
                  <span class="text-[var(--text-faint)] text-xs">→</span>
                  <span class="inline-flex items-center gap-1.5 text-xs font-medium min-w-0">
                    <span
                      class="w-2 h-2 rounded-full shrink-0"
                      style={`background:${row.bucketColor}`}
                    ></span>
                    <span class="truncate">{row.bucketLabel}</span>
                  </span>
                </div>
                <div class="text-[11px] text-[var(--text-faint)] mt-1 tabular flex items-center gap-2">
                  <span>{row.matchCount} {row.matchCount === 1 ? 'match' : 'matches'} in ledger</span>
                  {#if row.rule.isSubscription}
                    <span>·</span>
                    <span class="text-[#8B5CF6]">Recurring</span>
                  {/if}
                </div>
              </div>

              <div class="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  class="btn-ghost p-1.5"
                  title="Edit rule"
                  onclick={() => startEdit(row.rule)}
                  aria-label={`Edit rule ${row.rule.pattern}`}
                >
                  <Pencil class="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  class="btn-ghost p-1.5 hover:text-[var(--danger)]"
                  title="Delete rule"
                  onclick={() => removeRule(row.rule.pattern)}
                  aria-label={`Delete rule ${row.rule.pattern}`}
                >
                  <Trash2 class="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          {/each}
        {/if}
      </div>
    </div>
  </div>
{/if}
