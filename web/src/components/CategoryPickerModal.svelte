<script lang="ts">
  import { Check, CornerDownRight, Plus, Search, Tag, X } from 'lucide-svelte';
  import { swipeToDismiss } from '../lib/ui/sheetSwipe';
  import type { Bucket } from '../lib/types';
  import { vaultStore } from '../lib/vault/store.svelte';

  const SWATCHES = [
    '#F97316',
    '#0EA5E9',
    '#EC4899',
    '#8B5CF6',
    '#10B981',
    '#3B82F6',
    '#6366F1',
    '#14B8A6',
    '#F59E0B',
    '#EF4444',
  ];

  let {
    open = $bindable(false),
    title = 'Move Category',
    subtitle = '',
    primaryBucketId = '',
    extraBucketIds = [],
    allowCrossTags = true,
    onSelectPrimary,
    onToggleExtra,
  }: {
    open: boolean;
    title?: string;
    subtitle?: string;
    primaryBucketId: string;
    extraBucketIds?: string[];
    allowCrossTags?: boolean;
    onSelectPrimary: (bucketId: string) => void;
    onToggleExtra?: (bucketId: string) => void;
  } = $props();

  let tab = $state<'primary' | 'cross'>('primary');
  let query = $state('');
  let showCreate = $state(false);
  let newName = $state('');
  let newParentId = $state('');
  let newColor = $state(SWATCHES[1]);
  let searchEl: HTMLInputElement | undefined = $state();

  $effect(() => {
    if (open) {
      query = '';
      showCreate = false;
      tab = 'primary';
      setTimeout(() => searchEl?.focus(), 20);
    }
  });

  const roots = $derived(vaultStore.vault.buckets.filter((b) => !b.parentId));
  const childrenByParent = $derived.by(() => {
    const map = new Map<string, Bucket[]>();
    for (const b of vaultStore.vault.buckets) {
      if (!b.parentId) continue;
      const arr = map.get(b.parentId) ?? [];
      arr.push(b);
      map.set(b.parentId, arr);
    }
    return map;
  });

  const flattenedMatches = $derived.by(() => {
    const q = query.trim().toLowerCase();
    const out: {
      bucket: Bucket;
      parent?: Bucket;
      isPrimary: boolean;
      isCross: boolean;
      disabled: boolean;
    }[] = [];
    const pushItem = (bucket: Bucket, parent?: Bucket) => {
      const isPrimary = bucket.id === primaryBucketId;
      const isCross = extraBucketIds.includes(bucket.id);
      const disabled = tab === 'cross' && isPrimary;
      out.push({ bucket, parent, isPrimary, isCross, disabled });
    };
    for (const root of roots) {
      const subs = childrenByParent.get(root.id) ?? [];
      const rootMatches = !q || root.name.toLowerCase().includes(q);
      const matchingSubs = subs.filter(
        (s) => !q || s.name.toLowerCase().includes(q) || root.name.toLowerCase().includes(q),
      );
      if (rootMatches || matchingSubs.length > 0) {
        pushItem(root);
        for (const sub of matchingSubs) {
          pushItem(sub, root);
        }
      }
    }
    return out;
  });

  function pick(bucketId: string) {
    if (tab === 'primary') {
      onSelectPrimary(bucketId);
      open = false;
    } else if (onToggleExtra && bucketId !== primaryBucketId) {
      onToggleExtra(bucketId);
    }
  }

  function handleSearchKeydown(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      open = false;
      return;
    }
    if (e.key === 'Enter' && flattenedMatches.length > 0 && !showCreate) {
      e.preventDefault();
      pick(flattenedMatches[0].bucket.id);
    }
  }

  function handleCreate(e: SubmitEvent) {
    e.preventDefault();
    const trimmed = newName.trim();
    if (!trimmed) return;
    const parent = newParentId ? vaultStore.vault.buckets.find((b) => b.id === newParentId) : undefined;
    const createdId = vaultStore.addBucket({
      name: trimmed,
      color: parent ? parent.color : newColor,
      icon: parent ? parent.icon : 'tag',
      kind: parent?.kind ?? 'expense',
      parentId: newParentId || undefined,
    });
    newName = '';
    newParentId = '';
    showCreate = false;
    if (createdId) {
      pick(createdId);
    }
  }

  function startInlineCreate() {
    newName = query.trim();
    showCreate = true;
  }
</script>

{#if open}
  <div
    class="fixed inset-0 z-50 bg-black/45 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4 animate-backdrop"
    role="dialog"
    aria-modal="true"
  >
    <button
      type="button"
      class="fixed inset-0 cursor-default"
      aria-label="Dismiss picker"
      onclick={() => (open = false)}
    ></button>

    <div
      {@attach swipeToDismiss(() => (open = false))}
      class="relative z-10 surface animate-sheet w-full sm:max-w-md rounded-t-[20px] sm:rounded-2xl overflow-hidden flex flex-col max-h-[88dvh]"
    >
      <div class="sheet-grab sm:hidden" aria-hidden="true"></div>
      <!-- Header -->
      <div class="px-4 pt-2 sm:pt-4 pb-3 hairline-b space-y-3">
        <div class="flex items-start justify-between gap-3">
          <div class="min-w-0">
            <h2 class="text-sm font-semibold tracking-tight truncate">{title}</h2>
            {#if subtitle}
              <p class="text-[11px] text-[var(--text-muted)] truncate mt-0.5">{subtitle}</p>
            {/if}
          </div>
          <button type="button" class="btn-ghost min-w-[40px] min-h-[40px] sm:min-w-0 sm:min-h-0 p-1 inline-flex items-center justify-center shrink-0" onclick={() => (open = false)} aria-label="Close">
            <X class="w-4 h-4" />
          </button>
        </div>

        {#if allowCrossTags && onToggleExtra}
          <div class="grid grid-cols-2 p-0.5 rounded-full surface-subtle text-[11px] font-semibold">
            <button
              type="button"
              class="py-1.5 rounded-full transition-colors {tab === 'primary'
                ? 'bg-[var(--bg)] text-[var(--text)] shadow-xs'
                : 'text-[var(--text-muted)]'}"
              onclick={() => (tab = 'primary')}
            >
              Primary (Chart)
            </button>
            <button
              type="button"
              class="py-1.5 rounded-full transition-colors inline-flex items-center justify-center gap-1 {tab === 'cross'
                ? 'bg-[var(--bg)] text-[var(--text)] shadow-xs'
                : 'text-[var(--text-muted)]'}"
              onclick={() => (tab = 'cross')}
            >
              <Tag class="w-3 h-3" />
              Also In ({extraBucketIds.length})
            </button>
          </div>
          {#if tab === 'cross'}
            <p class="text-[11px] text-[var(--text-muted)] leading-snug">
              Cross-tagged expenses show up in both category views. Charts strictly count Primary only so totals never double-count.
            </p>
          {/if}
        {/if}

        <div class="relative">
          <Search class="w-3.5 h-3.5 text-[var(--text-faint)] absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            bind:this={searchEl}
            type="text"
            class="input-clean w-full pl-8 py-2 text-xs"
            placeholder="Jump to category or subcategory (Enter to pick)..."
            bind:value={query}
            onkeydown={handleSearchKeydown}
          />
        </div>
      </div>

      <!-- Hierarchical List -->
      <div class="flex-1 overflow-y-auto overscroll-contain py-1.5 px-2 space-y-0.5">
        {#each flattenedMatches as item (item.bucket.id)}
          <button
            type="button"
            disabled={item.disabled}
            class="w-full px-2.5 py-2 rounded-xl flex items-center justify-between gap-2 text-left text-xs transition-colors {item.disabled
              ? 'opacity-45 cursor-not-allowed'
              : 'hover:bg-[var(--bg-subtle)]'} {tab === 'primary' && item.isPrimary ? 'bg-[var(--bg-subtle)] font-semibold' : ''}"
            onclick={() => pick(item.bucket.id)}
          >
            <div class="flex items-center gap-2 min-w-0 {item.parent ? 'pl-4' : ''}">
              {#if item.parent}
                <CornerDownRight class="w-3 h-3 text-[var(--text-faint)] shrink-0" />
              {/if}
              <span
                class="w-2.5 h-2.5 rounded-full shrink-0"
                style={`background:${item.bucket.color}`}
              ></span>
              <span class="truncate">{item.bucket.name}</span>
              {#if item.parent}
                <span class="text-[10px] text-[var(--text-faint)] shrink-0">{item.parent.name}</span>
              {/if}
            </div>

            <div class="shrink-0">
              {#if tab === 'primary' && item.isPrimary}
                <Check class="w-3.5 h-3.5 text-[var(--accent)]" />
              {:else if tab === 'cross' && item.isPrimary}
                <span class="text-[10px] text-[var(--text-faint)]">Primary</span>
              {:else if tab === 'cross' && item.isCross}
                <span class="w-4 h-4 rounded-md bg-[var(--accent)] text-[#051107] inline-flex items-center justify-center">
                  <Check class="w-3 h-3" />
                </span>
              {:else if tab === 'cross'}
                <span class="w-4 h-4 rounded-md border border-[var(--border-strong)] inline-block"></span>
              {/if}
            </div>
          </button>
        {/each}

        {#if flattenedMatches.length === 0}
          <div class="py-6 text-center text-xs text-[var(--text-muted)]">
            No category matching "{query}".
          </div>
        {/if}
      </div>

      <!-- Inline Quick-Create Footer -->
      <div class="p-3 hairline-t bg-[var(--bg-subtle)] safe-bottom sm:pb-3">
        {#if showCreate}
          <form onsubmit={handleCreate} class="space-y-2.5">
            <div class="flex items-center gap-2">
              <input
                type="text"
                class="input-clean flex-1 py-1.5 text-xs"
                placeholder="Category or subcategory name..."
                bind:value={newName}
                required
              />
              <button type="submit" class="btn-primary px-3.5 py-1.5 text-xs shrink-0">
                Create & Use
              </button>
            </div>
            <div class="flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <select class="input-clean py-1 px-2 text-[11px]" bind:value={newParentId}>
                <option value="">Top-level Category</option>
                {#each roots as r}
                  <option value={r.id}>Subcategory of {r.name}</option>
                {/each}
              </select>

              {#if !newParentId}
                <div class="flex items-center gap-1">
                  {#each SWATCHES as sw}
                    <button
                      type="button"
                      class="w-4 h-4 rounded-full transition-transform {newColor === sw ? 'scale-125 ring-2 ring-[var(--text)] ring-offset-1 ring-offset-[var(--bg)]' : ''}"
                      style={`background:${sw}`}
                      aria-label={`Color ${sw}`}
                      onclick={() => (newColor = sw)}
                    ></button>
                  {/each}
                </div>
              {/if}
            </div>
          </form>
        {:else}
          <button
            type="button"
            class="w-full py-1.5 text-xs font-medium text-[var(--text-muted)] hover:text-[var(--text)] inline-flex items-center justify-center gap-1.5"
            onclick={startInlineCreate}
          >
            <Plus class="w-3.5 h-3.5 text-[var(--accent)]" />
            {query.trim() ? `Create "${query.trim()}"` : 'New Category or Subcategory'}
          </button>
        {/if}
      </div>
    </div>
  </div>
{/if}
