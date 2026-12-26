<script lang="ts">
  import { Check, ClipboardPaste, FileText, Image as ImageIcon, ShieldCheck, Sparkles, Upload } from 'lucide-svelte';
  import { onMount } from 'svelte';
  import { parseWithOpenAI } from '../lib/parsers/openaiFallback';
  import { ingestFile } from '../lib/parsers/pipeline';
  import type { IngestResult } from '../lib/parsers/types';
  import { vaultStore } from '../lib/vault/store.svelte';

  let dragging = $state(false);
  let processing = $state(false);
  let progressText = $state('');
  let progressPct = $state(0);
  let forceServerFallback = $state(false);
  let lastFile = $state<File | null>(null);
  let result = $state<IngestResult | null>(null);
  let fileBadges = $state<
    {
      filename: string;
      kindLabel: string;
      count: number;
      dupes: number;
      accountHint?: IngestResult['accountHint'];
      accountHints?: IngestResult['accountHints'];
    }[]
  >([]);
  let reviewFilter = $state<'selected' | 'all' | 'other'>('selected');
  let showRawText = $state(false);
  let toast = $state('');
  let aiBusy = $state(false);
  let error = $state('');

  let fileInputEl: HTMLInputElement | undefined = $state();

  const hasOpenAIKey = $derived(Boolean(vaultStore.vault.preferences.openaiApiKey?.trim()));
  const serverAvailable = $derived(vaultStore.serverOcr.pdf || vaultStore.serverOcr.image);

  async function processFiles(files: FileList | File[]) {
    const list = Array.from(files);
    if (list.length === 0) return;

    error = '';
    toast = '';
    processing = true;
    progressPct = 5;

    try {
      let combined: IngestResult | null = null;
      const filenames: string[] = [];
      const badges: {
        filename: string;
        kindLabel: string;
        count: number;
        dupes: number;
        accountHint?: IngestResult['accountHint'];
        accountHints?: IngestResult['accountHints'];
      }[] = [];
      const existingKeys = vaultStore.buildExistingTxFingerprints();

      for (let i = 0; i < list.length; i++) {
        const f = list[i];
        lastFile = f;
        filenames.push(f.name);
        progressText = `Analyzing ${f.name} (${i + 1}/${list.length})...`;
        const res = await ingestFile(f, {
          customRules: vaultStore.vault.merchantRules,
          serverOcr: vaultStore.serverOcr,
          preferServerFallback: vaultStore.vault.preferences.preferServerOcrForLargeFiles,
          forceServer: forceServerFallback,
          parseOpts: { treatChasePaymentsAsTransfer: true },
          onProgress: (p) => {
            progressText = `${f.name}: ${p.stage}`;
            progressPct = p.percent;
          },
        });

        let dupes = 0;
        const hints = res.accountHints?.length
          ? res.accountHints
          : res.accountHint
            ? [res.accountHint]
            : [];
        const hintMap = new Map(hints.map((h) => [h.fingerprint, h]));

        const checkedTxs = res.transactions.map((t) => {
          const alreadyImported = vaultStore.isDraftAlreadyImported(t, existingKeys);
          if (alreadyImported) dupes++;
          const rowFp = t.account ?? res.accountHint?.fingerprint;
          const rowHint = rowFp ? hintMap.get(rowFp) ?? res.accountHint : res.accountHint;
          const matchedAccount = rowHint ? vaultStore.findMatchingAccount(rowHint) : undefined;
          return {
            ...t,
            accountId: matchedAccount?.id,
            account: rowFp,
            alreadyImported,
            selected: alreadyImported ? false : t.selected,
          };
        });

        badges.push({
          filename: f.name,
          kindLabel: res.kindLabel,
          count: checkedTxs.length + res.holdings.length,
          dupes,
          accountHint: res.accountHint,
          accountHints: hints,
        });

        if (!combined) {
          combined = {
            ...res,
            transactions: checkedTxs,
            holdings: [...res.holdings],
            warnings: [...res.warnings],
          };
        } else {
          combined.transactions.push(...checkedTxs);
          combined.holdings.push(...res.holdings);
          combined.warnings.push(...res.warnings);
          combined.rawText += `\n\n--- ${f.name} ---\n` + res.rawText;
        }
      }
      if (combined && filenames.length > 1) {
        combined.filename = `${filenames.length} files`;
        const distinctLabels = Array.from(new Set(badges.map((b) => b.kindLabel)));
        combined.kindLabel =
          distinctLabels.length === 1 ? distinctLabels[0] : `${distinctLabels.length} Statement Types`;
      }
      fileBadges = badges;
      reviewFilter = combined && combined.transactions.some((t) => t.selected) ? 'selected' : 'all';
      result = combined;
    } catch (err) {
      error = err instanceof Error ? err.message : 'Failed to parse document';
    } finally {
      processing = false;
      progressPct = 0;
      progressText = '';
    }
  }

  async function enhanceWithOpenAI() {
    const apiKey = vaultStore.vault.preferences.openaiApiKey?.trim();
    if (!apiKey || !result) return;
    aiBusy = true;
    error = '';
    try {
      const isImage = Boolean(lastFile && lastFile.type.startsWith('image/'));
      const aiRes = await parseWithOpenAI({
        apiKey,
        model: vaultStore.vault.preferences.openaiModel || 'gpt-4o-mini',
        buckets: vaultStore.vault.buckets,
        rawText: isImage ? undefined : result.rawText,
        imageFile: isImage && lastFile ? lastFile : undefined,
        filename: result.filename,
      });
      result = {
        ...result,
        engine: `openai:${vaultStore.vault.preferences.openaiModel || 'gpt-4o-mini'}`,
        transactions: aiRes.transactions.length > 0 ? aiRes.transactions : result.transactions,
        holdings: aiRes.holdings.length > 0 ? aiRes.holdings : result.holdings,
        warnings: [],
      };
    } catch (err) {
      error = err instanceof Error ? err.message : 'OpenAI parsing failed';
    } finally {
      aiBusy = false;
    }
  }

  function commitImported() {
    if (!result) return;
    let msgParts: string[] = [];

    // Auto-create or update ALL detected accounts (including combined Chase Checking + Savings PDFs)
    const fpToAccountId = new Map<string, string>();
    for (const fb of fileBadges) {
      const hints = fb.accountHints?.length
        ? fb.accountHints
        : fb.accountHint
          ? [fb.accountHint]
          : [];
      for (const h of hints) {
        const acc = vaultStore.upsertAccountFromHint(h, true);
        fpToAccountId.set(h.fingerprint, acc.id);
      }
    }

    const selectedTxs = result.transactions.filter(
      (t) => t.selected && !t.alreadyImported && t.amount > 0,
    );
    if (selectedTxs.length > 0) {
      const { added, skipped } = vaultStore.addTransactions(
        selectedTxs.map((t) => ({
          date: t.date,
          merchant: t.merchant,
          amount: t.amount,
          currency: t.currency,
          direction: t.direction,
          bucketId: t.bucketId,
          isSubscription: t.isSubscription || t.bucketId === 'subscriptions',
          source: t.source,
          accountId: t.accountId ?? (t.account ? fpToAccountId.get(t.account) : undefined),
          note: t.note,
          importedHash: t.importedHash,
        })),
      );
      msgParts.push(
        `${added} new transaction${added === 1 ? '' : 's'} encrypted & saved` +
          (skipped > 0 ? ` (${skipped} duplicate${skipped === 1 ? '' : 's'} skipped)` : ''),
      );
    } else if (result.transactions.some((t) => t.alreadyImported)) {
      msgParts.push('All transactions from this statement are already in your vault (0 duplicates added)');
    }

    const selectedHoldings = result.holdings.filter((h) => h.selected && h.marketValue > 0);
    if (selectedHoldings.length > 0) {
      vaultStore.upsertHoldings(
        selectedHoldings.map((h) => ({
          symbol: h.symbol,
          name: h.name,
          assetClass: h.assetClass,
          quantity: h.quantity,
          avgCost: h.avgCost,
          currentPrice: h.currentPrice,
          marketValue: h.marketValue,
          costBasis: h.costBasis,
          currency: h.currency,
          broker: h.broker,
        })),
      );
      msgParts.push(`${selectedHoldings.length} investment holding${selectedHoldings.length === 1 ? '' : 's'} updated`);
    }

    toast = msgParts.length > 0 ? msgParts.join(' · ') : 'Nothing selected to save.';
    result = null;
  }

  onMount(() => {
    const onPaste = (e: ClipboardEvent) => {
      // Don't hijack paste inside an input/textarea
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;

      const items = e.clipboardData?.items;
      if (!items) return;
      const files: File[] = [];
      for (const item of items) {
        if (item.kind === 'file') {
          const f = item.getAsFile();
          if (f) files.push(f);
        }
      }
      if (files.length > 0) {
        e.preventDefault();
        void processFiles(files);
        return;
      }

      // Also support pasting raw CSV text directly (e.g., Robinhood Gold Card CSV)
      const pastedText = e.clipboardData?.getData('text/plain') ?? '';
      if (pastedText.includes('\n') && pastedText.includes(',') && /date/i.test(pastedText.split('\n')[0] ?? '')) {
        e.preventDefault();
        const csvFile = new File([pastedText], 'pasted_statement.csv', { type: 'text/csv' });
        void processFiles([csvFile]);
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  });
</script>

<div class="space-y-6">
  <div class="flex flex-wrap items-end justify-between gap-4">
    <div>
      <div class="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--accent)]">
        <ShieldCheck class="w-3.5 h-3.5" />
        Local-First CSV, PDF & OCR Engine
      </div>
      <h1 class="text-3xl font-semibold tracking-tight mt-1">Smart Import Studio</h1>
      <p class="text-xs text-[var(--text-muted)] mt-1">
        Auto-detects Robinhood Gold Card CSV · BofA, Chase, SBI & ICICI PDFs/CSVs · Apple Pay, GPay, PhonePe, Paytm, UPI screenshots · Investment PDFs.
      </p>
    </div>

    {#if serverAvailable}
      <label class="inline-flex items-center gap-2 text-xs text-[var(--text-muted)] cursor-pointer surface-subtle px-3 py-1.5 rounded-full">
        <input type="checkbox" bind:checked={forceServerFallback} class="accent-[var(--accent)]" />
        Heavy-batch server fallback
      </label>
    {/if}
  </div>

  <!-- Dropzone + Paste Capture -->
  <button
    type="button"
    aria-label="Upload financial documents or screenshots"
    class="w-full rounded-2xl border-2 border-dashed p-8 sm:p-10 text-center transition-colors cursor-pointer {dragging
      ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
      : 'border-[var(--border-strong)] hover:border-[var(--text)] surface-subtle'}"
    ondragover={(e) => { e.preventDefault(); dragging = true; }}
    ondragleave={() => (dragging = false)}
    ondrop={(e) => {
      e.preventDefault();
      dragging = false;
      if (e.dataTransfer?.files) void processFiles(e.dataTransfer.files);
    }}
    onclick={() => fileInputEl?.click()}
  >
    <input
      bind:this={fileInputEl}
      type="file"
      accept="image/*,application/pdf,.pdf,.csv,text/csv"
      multiple
      class="hidden"
      onchange={(e) => {
        if (e.currentTarget.files) void processFiles(e.currentTarget.files);
        e.currentTarget.value = '';
      }}
    />

    <div class="w-11 h-11 rounded-2xl surface mx-auto flex items-center justify-center mb-3">
      <Upload class="w-5 h-5" />
    </div>

    <p class="text-sm font-semibold">
      Drop CSVs, PDFs, or screenshots here, or tap to choose
    </p>
    <p class="text-xs text-[var(--text-muted)] mt-1.5 max-w-md mx-auto">
      Press <kbd class="px-1.5 py-0.5 rounded surface font-mono text-[11px]">Cmd/Ctrl + V</kbd> anywhere on this screen to paste a payment screenshot or raw CSV straight from your clipboard.
    </p>

    <div class="mt-4 flex flex-wrap items-center justify-center gap-2 text-[11px] text-[var(--text-faint)]">
      <span class="inline-flex items-center gap-1 px-2.5 py-1 rounded-full surface">
        <FileText class="w-3 h-3" /> Robinhood Gold CSV · BofA · Chase · SBI · ICICI
      </span>
      <span class="inline-flex items-center gap-1 px-2.5 py-1 rounded-full surface">
        <ImageIcon class="w-3 h-3" /> Apple Pay · GPay · PhonePe · Paytm · UPI
      </span>
      <span class="inline-flex items-center gap-1 px-2.5 py-1 rounded-full surface">
        <ClipboardPaste class="w-3 h-3" /> Clipboard Paste
      </span>
    </div>
  </button>

  {#if processing}
    <div class="surface rounded-2xl p-5 space-y-2.5">
      <div class="flex items-center justify-between text-xs font-medium">
        <span>{progressText || 'Extracting locally...'}</span>
        <span class="tabular text-[var(--text-muted)]">{progressPct}%</span>
      </div>
      <div class="h-1.5 w-full rounded-full bg-[var(--bg-subtle)] overflow-hidden">
        <div
          class="h-full bg-[var(--accent)] rounded-full transition-all duration-200"
          style={`width: ${Math.max(8, progressPct)}%`}
        ></div>
      </div>
    </div>
  {/if}

  {#if error}
    <div class="text-xs text-[var(--danger)] bg-[var(--danger-soft)] px-4 py-3 rounded-xl">{error}</div>
  {/if}

  {#if toast}
    <div class="text-xs text-[var(--accent)] bg-[var(--accent-soft)] px-4 py-3 rounded-xl flex items-center gap-2 font-medium">
      <Check class="w-4 h-4" />
      {toast}
    </div>
  {/if}

  <!-- Parsed Review & Confirm Studio -->
  {#if result}
    <div class="surface rounded-2xl overflow-hidden">
      <div class="px-4 py-3.5 hairline-b flex flex-wrap items-center justify-between gap-3 bg-[var(--bg-subtle)]">
        <div>
          <div class="text-sm font-semibold">{result.kindLabel}</div>
          <div class="text-[11px] text-[var(--text-muted)]">
            {result.filename} · engine: <code class="font-mono">{result.engine}</code>
          </div>
        </div>

        <div class="flex items-center gap-2">
          <button
            type="button"
            class="btn-ghost px-2.5 py-1.5 text-xs"
            onclick={() => (showRawText = !showRawText)}
          >
            {showRawText ? 'Hide Raw Text' : 'Raw Text'}
          </button>

          {#if hasOpenAIKey}
            <button
              type="button"
              disabled={aiBusy}
              class="surface px-3 py-1.5 rounded-full text-xs font-medium inline-flex items-center gap-1.5 hover:border-[var(--text)]"
              onclick={enhanceWithOpenAI}
            >
              <Sparkles class="w-3.5 h-3.5 text-[var(--accent)]" />
              {aiBusy ? 'Refining...' : 'Enhance with OpenAI'}
            </button>
          {/if}

          <button
            type="button"
            class="btn-accent px-4 py-1.5 text-xs"
            onclick={commitImported}
          >
            Encrypt & Save ({result.transactions.filter((t) => t.selected).length + result.holdings.filter((h) => h.selected).length})
          </button>
        </div>
      </div>

      {#if result.warnings.length > 0}
        <div class="px-4 py-2.5 text-xs text-amber-600 dark:text-amber-400 hairline-b bg-amber-500/5">
          {#each result.warnings as w}
            <p>{w}</p>
          {/each}
        </div>
      {/if}

      {#if showRawText}
        <pre class="p-4 text-[11px] font-mono text-[var(--text-muted)] max-h-48 overflow-auto hairline-b whitespace-pre-wrap">{result.rawText}</pre>
      {/if}

      <!-- Transactions Draft Table -->
      {#if result.transactions.length > 0}
        {#if fileBadges.length > 0}
          <div class="px-4 py-2 hairline-b flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <div class="flex flex-wrap items-center gap-1.5">
              {#each fileBadges as fb}
                <span class="px-2 py-0.5 rounded-full surface-subtle text-[var(--text-muted)]">
                  <strong class="text-[var(--text)]">{fb.kindLabel}</strong> · {fb.filename} ({fb.count}{#if fb.dupes > 0}, <span class="text-[var(--accent)]">{fb.dupes} already saved</span>{/if})
                </span>
              {/each}
            </div>
            <div class="flex items-center gap-1 rounded-full surface-subtle p-0.5 font-medium">
              <button
                type="button"
                class="px-2.5 py-0.5 rounded-full {reviewFilter === 'selected' ? 'bg-[var(--bg)] text-[var(--text)] shadow-xs' : 'text-[var(--text-muted)]'}"
                onclick={() => (reviewFilter = 'selected')}
              >
                Selected ({result.transactions.filter((t) => t.selected).length})
              </button>
              <button
                type="button"
                class="px-2.5 py-0.5 rounded-full {reviewFilter === 'other' ? 'bg-[var(--bg)] text-[var(--text)] shadow-xs' : 'text-[var(--text-muted)]'}"
                onclick={() => (reviewFilter = 'other')}
              >
                Other ({result.transactions.filter((t) => t.selected && t.bucketId === 'other').length})
              </button>
              <button
                type="button"
                class="px-2.5 py-0.5 rounded-full {reviewFilter === 'all' ? 'bg-[var(--bg)] text-[var(--text)] shadow-xs' : 'text-[var(--text-muted)]'}"
                onclick={() => (reviewFilter = 'all')}
              >
                All ({result.transactions.length})
              </button>
            </div>
          </div>
        {/if}

        <div class="divide-y divide-[var(--border)]">
          {#each result.transactions.filter((t) =>
            reviewFilter === 'selected'
              ? t.selected
              : reviewFilter === 'other'
                ? t.selected && t.bucketId === 'other'
                : true
          ) as tx}
            <div class="px-4 py-2.5 flex flex-wrap sm:flex-nowrap items-center gap-2 text-xs {tx.alreadyImported ? 'opacity-45' : ''}">
              <input
                type="checkbox"
                bind:checked={tx.selected}
                disabled={tx.alreadyImported}
                title={tx.alreadyImported ? 'Already in your vault — skipped to prevent duplicates' : 'Include transaction'}
                class="accent-[var(--accent)] w-4 h-4 shrink-0"
              />
              {#if tx.alreadyImported}
                <span class="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-[var(--bg-subtle)] text-[var(--text-muted)] shrink-0">
                  Saved
                </span>
              {:else if tx.status === 'pending'}
                <span class="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-600 dark:text-amber-400 shrink-0">
                  Pending
                </span>
              {/if}
              <input
                type="date"
                bind:value={tx.date}
                class="input-clean py-1.5 px-2 text-xs w-[132px] shrink-0 tabular"
              />
              <input
                type="text"
                bind:value={tx.merchant}
                class="input-clean py-1.5 px-2.5 text-xs flex-1 min-w-[160px] font-medium"
              />
              <select
                bind:value={tx.bucketId}
                class="input-clean py-1.5 px-2 text-xs w-[148px] shrink-0"
              >
                {#each vaultStore.vault.buckets.filter((b) => !b.parentId) as root}
                  <option value={root.id}>{root.name}</option>
                  {#each vaultStore.vault.buckets.filter((s) => s.parentId === root.id) as sub}
                    <option value={sub.id}>↳ {root.name} / {sub.name}</option>
                  {/each}
                {/each}
              </select>
              <select
                bind:value={tx.currency}
                class="input-clean py-1.5 px-1.5 text-xs w-[54px] shrink-0"
              >
                <option value="INR">₹</option>
                <option value="USD">$</option>
              </select>
              <input
                type="number"
                step="0.01"
                bind:value={tx.amount}
                class="input-clean py-1.5 px-2.5 text-xs w-[104px] shrink-0 text-right font-semibold tabular"
              />
              <select
                bind:value={tx.direction}
                class="input-clean py-1.5 px-2 text-xs w-[72px] shrink-0"
              >
                <option value="debit">Out</option>
                <option value="credit">In</option>
              </select>
            </div>
          {/each}
        </div>
      {/if}

      <!-- Investment Holdings Draft Table -->
      {#if result.holdings.length > 0}
        <div class="divide-y divide-[var(--border)]">
          {#each result.holdings as h}
            <div class="px-4 py-3 grid grid-cols-12 gap-2 items-center text-xs">
              <div class="col-span-1">
                <input type="checkbox" bind:checked={h.selected} class="accent-[var(--accent)] w-4 h-4" />
              </div>
              <input
                type="text"
                bind:value={h.symbol}
                class="input-clean py-1 px-2 text-xs col-span-4 sm:col-span-2 font-semibold uppercase"
              />
              <input
                type="text"
                bind:value={h.name}
                class="input-clean py-1 px-2 text-xs col-span-7 sm:col-span-3"
              />
              <select bind:value={h.assetClass} class="input-clean py-1 px-2 text-xs col-span-4 sm:col-span-2">
                <option value="equity">Equity</option>
                <option value="mutual_fund">Mutual Fund</option>
                <option value="etf">ETF</option>
                <option value="bond">Bond</option>
                <option value="crypto">Crypto</option>
                <option value="cash">Cash</option>
              </select>
              <input
                type="number"
                step="0.0001"
                bind:value={h.quantity}
                class="input-clean py-1 px-2 text-xs col-span-4 sm:col-span-2 text-right tabular"
              />
              <input
                type="number"
                step="0.01"
                bind:value={h.marketValue}
                class="input-clean py-1 px-2 text-xs col-span-4 sm:col-span-2 text-right font-semibold tabular"
              />
            </div>
          {/each}
        </div>
      {/if}
    </div>
  {/if}
</div>
