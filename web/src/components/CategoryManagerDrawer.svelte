<script lang="ts">
  import { ArrowRightLeft, CornerDownRight, Plus, Trash2, X } from 'lucide-svelte';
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

  let { open = $bindable(false) }: { open: boolean } = $props();

  let newName = $state('');
  let newParentId = $state('');
  let newColor = $state(SWATCHES[0]);
  let newBudget = $state('');

  // Quick "Move all expenses from X -> Y" inline workflow
  let movingFromId = $state<string | null>(null);
  let moveTargetId = $state('other');
  let notice = $state('');

  const roots = $derived(vaultStore.vault.buckets.filter((b) => !b.parentId));
  const subsByParent = $derived.by(() => {
    const m = new Map<string, Bucket[]>();
    for (const b of vaultStore.vault.buckets) {
      if (!b.parentId) continue;
      const arr = m.get(b.parentId) ?? [];
      arr.push(b);
      m.set(b.parentId, arr);
    }
    return m;
  });

  const countByBucket = $derived.by(() => {
    const counts = new Map<string, number>();
    for (const tx of vaultStore.vault.transactions) {
      counts.set(tx.bucketId, (counts.get(tx.bucketId) ?? 0) + 1);
    }
    return counts;
  });

  const rootRows = $derived(
    roots.map((root) => ({
      root,
      count: countByBucket.get(root.id) ?? 0,
      subs: (subsByParent.get(root.id) ?? []).map((sub) => ({
        sub,
        count: countByBucket.get(sub.id) ?? 0,
      })),
    })),
  );

  function createBucket(e: SubmitEvent) {
    e.preventDefault();
    if (!newName.trim()) return;
    const parent = newParentId ? vaultStore.vault.buckets.find((b) => b.id === newParentId) : undefined;
    const budgetNum = Number(newBudget);
    vaultStore.addBucket({
      name: newName.trim(),
      color: parent ? parent.color : newColor,
      icon: parent ? parent.icon : 'tag',
      kind: parent?.kind ?? 'expense',
      parentId: newParentId || undefined,
      monthlyBudget: Number.isFinite(budgetNum) && budgetNum > 0 ? budgetNum : undefined,
      budgetCurrency: vaultStore.vault.preferences.displayCurrency,
    });
    newName = '';
    newParentId = '';
    newBudget = '';
    flash('Category created.');
  }

  function startAddSub(parentId: string) {
    newParentId = parentId;
  }

  function executeMoveAll(fromId: string) {
    const moved = vaultStore.moveAllInBucket(fromId, moveTargetId);
    const fromName = vaultStore.vault.buckets.find((b) => b.id === fromId)?.name ?? fromId;
    const toName = vaultStore.vault.buckets.find((b) => b.id === moveTargetId)?.name ?? moveTargetId;
    movingFromId = null;
    flash(`Moved ${moved} expense${moved === 1 ? '' : 's'} from ${fromName} → ${toName}.`);
  }

  function updateBudget(bucketId: string, raw: string) {
    const val = Number(raw);
    vaultStore.updateBucket(bucketId, {
      monthlyBudget: Number.isFinite(val) && val > 0 ? val : undefined,
      budgetCurrency: vaultStore.vault.preferences.displayCurrency,
    });
  }

  function flash(msg: string) {
    notice = msg;
    setTimeout(() => (notice = ''), 2600);
  }
</script>

{#if open}
  <div class="fixed inset-0 z-50 flex items-end sm:items-stretch sm:justify-end animate-backdrop" role="dialog" aria-modal="true" aria-label="Categories and subcategories">
    <button
      type="button"
      class="fixed inset-0 bg-black/45 backdrop-blur-xs cursor-default"
      aria-label="Close category manager"
      onclick={() => (open = false)}
    ></button>

    <div
      {@attach swipeToDismiss(() => (open = false))}
      class="relative z-10 surface sm:hairline-l animate-sheet-drawer w-full sm:max-w-lg rounded-t-[20px] sm:rounded-none max-h-[88dvh] sm:max-h-none sm:h-dvh flex flex-col overflow-hidden safe-bottom sm:pb-0"
    >
      <div class="sheet-grab sm:hidden" aria-hidden="true"></div>
      <div class="px-5 pt-2 pb-4 sm:py-4 hairline-b flex items-center justify-between gap-2">
        <div>
          <h2 class="text-base font-semibold tracking-tight">Categories & Subcategories</h2>
          <p class="text-xs text-[var(--text-muted)] mt-0.5">
            Create nested buckets, set planned monthly targets, or move all expenses between categories.
          </p>
        </div>
        <div class="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            class="surface px-2.5 py-1.5 rounded-full text-[11px] font-medium hover:border-[var(--text)]"
            onclick={() => {
              const n = vaultStore.reclassifyUncategorized();
              flash(n > 0 ? `Re-classified ${n} uncategorized item${n === 1 ? '' : 's'}.` : 'All items already classified.');
            }}
          >
            Re-classify Other
          </button>
          <button type="button" class="btn-ghost min-w-[40px] min-h-[40px] sm:min-w-0 sm:min-h-0 p-1.5 inline-flex items-center justify-center" onclick={() => (open = false)} aria-label="Close">
            <X class="w-4 h-4" />
          </button>
        </div>
      </div>

      <!-- Create Form -->
      <form onsubmit={createBucket} class="p-4 hairline-b bg-[var(--bg-subtle)] space-y-2.5 text-xs">
        <div class="grid grid-cols-12 gap-2">
          <input
            type="text"
            class="input-clean col-span-7 py-2 text-xs"
            placeholder={newParentId ? 'New subcategory name (e.g., Coffee)' : 'New category name (e.g., Fitness)'}
            bind:value={newName}
            required
          />
          <select class="input-clean col-span-5 py-2 text-xs" bind:value={newParentId}>
            <option value="">Top-Level</option>
            {#each roots as r}
              <option value={r.id}>Under {r.name}</option>
            {/each}
          </select>
        </div>

        <div class="flex flex-wrap items-center justify-between gap-2">
          {#if !newParentId}
            <div class="flex items-center gap-1.5">
              {#each SWATCHES as sw}
                <button
                  type="button"
                  class="w-4 h-4 rounded-full {newColor === sw ? 'ring-2 ring-[var(--text)] ring-offset-1 ring-offset-[var(--bg)]' : ''}"
                  style={`background:${sw}`}
                  aria-label={`Color ${sw}`}
                  onclick={() => (newColor = sw)}
                ></button>
              {/each}
            </div>
            <input
              type="number"
              inputmode="decimal"
              min="0"
              class="input-clean w-28 py-1 text-xs tabular text-right"
              placeholder={`Target (${vaultStore.vault.preferences.displayCurrency})`}
              bind:value={newBudget}
            />
          {:else}
            <span class="text-[11px] text-[var(--text-muted)]">
              Inherits parent color cleanly in charts
            </span>
          {/if}
          <button type="submit" class="btn-primary px-4 py-1.5 text-xs inline-flex items-center gap-1">
            <Plus class="w-3.5 h-3.5" />
            Add
          </button>
        </div>
      </form>

      {#if notice}
        <div class="px-5 py-2 text-xs font-medium text-[var(--accent)] bg-[var(--accent-soft)] hairline-b">
          {notice}
        </div>
      {/if}

      <!-- Tree List -->
      <div class="flex-1 overflow-y-auto overscroll-contain divide-y divide-[var(--border)]">
        {#each rootRows as row (row.root.id)}
          <div class="px-5 py-3.5 space-y-2">
            <div class="flex items-center justify-between gap-2">
              <div class="flex items-center gap-2.5 min-w-0">
                <span class="w-3 h-3 rounded-full shrink-0" style={`background:${row.root.color}`}></span>
                <span class="text-sm font-semibold truncate">{row.root.name}</span>
                <span class="text-[11px] text-[var(--text-faint)] tabular">{row.count}</span>
              </div>

              <div class="flex items-center gap-1.5 shrink-0">
                <input
                  type="number"
                  inputmode="decimal"
                  min="0"
                  title="Planned monthly target"
                  placeholder="Target"
                  class="input-clean w-20 py-1 px-2 text-[11px] text-right tabular"
                  value={row.root.monthlyBudget ?? ''}
                  onchange={(e) => updateBudget(row.root.id, e.currentTarget.value)}
                />
                <button
                  type="button"
                  class="btn-ghost px-2 py-1 text-[11px]"
                  title="Add subcategory"
                  onclick={() => startAddSub(row.root.id)}
                >
                  + Sub
                </button>
                <button
                  type="button"
                  class="btn-ghost p-1"
                  title="Move all expenses out of this category"
                  onclick={() => {
                    movingFromId = movingFromId === row.root.id ? null : row.root.id;
                    moveTargetId = row.root.id === 'other' ? 'food' : 'other';
                  }}
                >
                  <ArrowRightLeft class="w-3.5 h-3.5" />
                </button>
                {#if row.root.id !== 'other' && row.root.id !== 'transfers'}
                  <button
                    type="button"
                    class="btn-ghost p-1 hover:text-[var(--danger)]"
                    title="Delete category (moves expenses to Other)"
                    onclick={() => vaultStore.deleteBucket(row.root.id, 'other')}
                  >
                    <Trash2 class="w-3.5 h-3.5" />
                  </button>
                {/if}
              </div>
            </div>

            {#if movingFromId === row.root.id}
              <div class="surface-subtle rounded-xl p-2.5 flex items-center gap-2 text-xs">
                <span class="text-[var(--text-muted)] shrink-0">Move all to</span>
                <select class="input-clean flex-1 py-1 text-xs" bind:value={moveTargetId}>
                  {#each vaultStore.vault.buckets.filter((b) => b.id !== row.root.id) as opt}
                    <option value={opt.id}>
                      {opt.parentId ? `↳ ${opt.name}` : opt.name}
                    </option>
                  {/each}
                </select>
                <button type="button" class="btn-primary px-3 py-1 text-xs" onclick={() => executeMoveAll(row.root.id)}>
                  Move
                </button>
              </div>
            {/if}

            <!-- Nested Subcategories -->
            {#if row.subs.length > 0}
              <div class="pl-5 space-y-1.5 pt-1">
                {#each row.subs as subRow (subRow.sub.id)}
                  <div class="space-y-1.5">
                    <div class="flex items-center justify-between gap-2 text-xs">
                      <div class="flex items-center gap-2 min-w-0">
                        <CornerDownRight class="w-3 h-3 text-[var(--text-faint)] shrink-0" />
                        <span class="w-2 h-2 rounded-full shrink-0" style={`background:${subRow.sub.color}`}></span>
                        <span class="font-medium truncate">{subRow.sub.name}</span>
                        <span class="text-[11px] text-[var(--text-faint)] tabular">{subRow.count}</span>
                      </div>
                      <div class="flex items-center gap-1">
                        <button
                          type="button"
                          class="btn-ghost p-1"
                          title="Move all expenses in this subcategory"
                          onclick={() => {
                            movingFromId = movingFromId === subRow.sub.id ? null : subRow.sub.id;
                            moveTargetId = row.root.id;
                          }}
                        >
                          <ArrowRightLeft class="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          class="btn-ghost p-1 hover:text-[var(--danger)]"
                          title="Delete subcategory (rolls expenses to parent)"
                          onclick={() => vaultStore.deleteBucket(subRow.sub.id, row.root.id)}
                        >
                          <Trash2 class="w-3 h-3" />
                        </button>
                      </div>
                    </div>

                    {#if movingFromId === subRow.sub.id}
                      <div class="surface-subtle rounded-xl p-2 flex items-center gap-2 text-xs ml-4">
                        <span class="text-[var(--text-muted)] shrink-0">Move to</span>
                        <select class="input-clean flex-1 py-1 text-xs" bind:value={moveTargetId}>
                          {#each vaultStore.vault.buckets.filter((b) => b.id !== subRow.sub.id) as opt}
                            <option value={opt.id}>
                              {opt.parentId ? `↳ ${opt.name}` : opt.name}
                            </option>
                          {/each}
                        </select>
                        <button type="button" class="btn-primary px-3 py-1 text-xs" onclick={() => executeMoveAll(subRow.sub.id)}>
                          Move
                        </button>
                      </div>
                    {/if}
                  </div>
                {/each}
              </div>
            {/if}
          </div>
        {/each}
      </div>
    </div>
  </div>
{/if}
