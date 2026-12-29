<script lang="ts">
  import {
    ArrowUpRight,
    Check,
    ClipboardPaste,
    FileText,
    HandCoins,
    Image as ImageIcon,
    Pencil,
    Search,
    ShieldCheck,
    Sparkles,
    TrendingUp,
    Upload,
    X,
  } from 'lucide-svelte';
  import { onMount } from 'svelte';
  import { isLikelyCsvText } from '../lib/parsers/csvParser';
  import { parseWithOpenAI } from '../lib/parsers/openaiFallback';
  import { ingestFile } from '../lib/parsers/pipeline';
  import { inferPortfolioAssetClass } from '../lib/parsers/portfolioSheetParser';
  import type {
    DetectedAccountHint,
    IngestResult,
    ParsedInvestmentActivityDraft,
    ParsedTransactionDraft,
  } from '../lib/parsers/types';
  import type { Currency, MerchantRule } from '../lib/types';
  import {
    convertCurrency,
    formatMoney,
    getBucketDisplayPath,
    isTransferBucket,
  } from '../lib/vault/analytics';
  import { resolveBucketIdForVault } from '../lib/vault/categories';
  import {
    classifyIncomingInvestmentActivities,
    classifyIncomingTransactions,
  } from '../lib/vault/dedup';
  import { suggestMerchantPattern } from '../lib/vault/ledger';
  import { deriveHoldingsFromActivities } from '../lib/vault/portfolioAnalytics';
  import {
    findReimbursementMatchesForCredit,
    summarizeReimbursements,
  } from '../lib/vault/reimbursements';
  import { vaultStore } from '../lib/vault/store.svelte';

  vaultStore.registerHoldingsDeriver(deriveHoldingsFromActivities);

  const PAGE_SIZE = 60;

  interface DraftReimbursementSuggestion {
    txId: string;
    counterparty: string;
    merchant: string;
    remainingOwed: number;
    date: string;
    currency: Currency;
  }

  interface DraftTx extends ParsedTransactionDraft {
    _uid: string;
    _fileIdx: number;
    _filename: string;
    _accountKey: string;
    _accountLabel: string;
    _replacesPendingId?: string;
    _reconcilesTxId?: string;
    _settlesReimbursementTxId?: string;
    _suggestedReimbursement?: DraftReimbursementSuggestion;
    _owedEditorOpen?: boolean;
    _owedByInput?: string;
    _owedAmountInput?: string;
  }

  interface DraftActivity extends ParsedInvestmentActivityDraft {
    _uid: string;
    _fileIdx: number;
    _filename: string;
    _accountFp?: string;
    _editing?: boolean;
    _editPaid?: string;
    _editPrice?: string;
    _editShares?: string;
    _editFxRate?: string;
    _editCostInr?: string;
  }

  interface FileBadge {
    index: number;
    filename: string;
    kindLabel: string;
    count: number;
    dupes: number;
    accountHint?: DetectedAccountHint;
    accountHints?: DetectedAccountHint[];
  }

  interface DetectedAccountChip {
    key: string;
    label: string;
    color?: string;
    count: number;
  }

  interface BatchRulePrompt {
    normMerchant: string;
    merchantLabel: string;
    bucketId: string;
    bucketLabel: string;
    otherCount: number;
    learnRule: boolean;
  }

  let dragging = $state(false);
  let processing = $state(false);
  let progressText = $state('');
  let progressPct = $state(0);
  let forceServerFallback = $state(false);
  let lastFile = $state<File | null>(null);
  let result = $state<IngestResult | null>(null);
  let drafts = $state<DraftTx[]>([]);
  let activityDrafts = $state<DraftActivity[]>([]);
  let activityFilter = $state<'selected' | 'saved' | 'all'>('selected');
  let activityKindFilter = $state<string>('all');
  let activitySearch = $state('');
  let activityVisibleCount = $state(PAGE_SIZE);
  let fileBadges = $state<FileBadge[]>([]);
  let sourceFilter = $state<string>('all');
  let reviewFilter = $state<'selected' | 'review' | 'other' | 'saved' | 'all'>('selected');
  let searchQuery = $state('');
  let visibleCount = $state(PAGE_SIZE);
  let showRawText = $state(false);
  let batchRulePrompt = $state<BatchRulePrompt | null>(null);
  let pendingLearnedRules = $state<MerchantRule[]>([]);
  let toast = $state('');
  let toastHasInvestments = $state(false);
  let aiBusy = $state(false);
  let error = $state('');

  let fileInputEl: HTMLInputElement | undefined = $state();
  let photoInputEl: HTMLInputElement | undefined = $state();
  let docInputEl: HTMLInputElement | undefined = $state();
  let canReadClipboard = $state(false);
  let uidCounter = 0;

  const prefs = $derived(vaultStore.vault.preferences);
  const displayCurrency = $derived(prefs.displayCurrency);
  const knownCounterparties = $derived(
    summarizeReimbursements(vaultStore.vault.transactions, prefs).knownCounterparties.slice(0, 5),
  );
  let activityPortfolioName = $state('Personal Portfolio');
  const existingCustomPortfolios = $derived.by(() => {
    const names = new Set<string>(['Personal Portfolio']);
    for (const act of vaultStore.vault.investmentActivities) {
      const b = (act.broker || '').trim();
      if (b && b.toLowerCase() !== 'robinhood') names.add(b);
    }
    return Array.from(names);
  });
  const hasCustomPortfolioActivities = $derived(
    activityDrafts.some((a) => (a.broker || '').trim().toLowerCase() !== 'robinhood'),
  );
  const hasOpenAIKey = $derived(Boolean(prefs.openaiApiKey?.trim()));
  const serverAvailable = $derived(vaultStore.serverOcr.pdf || vaultStore.serverOcr.image);
  const bucketMap = $derived(new Map(vaultStore.vault.buckets.map((b) => [b.id, b])));

  // Precomputed flat bucket list so each visible row renders cleanly without repeated O(N^2) filtering
  const bucketOptions = $derived.by(() => {
    const out: { id: string; label: string }[] = [];
    const roots = vaultStore.vault.buckets.filter((b) => !b.parentId);
    for (const root of roots) {
      out.push({ id: root.id, label: root.name });
      for (const sub of vaultStore.vault.buckets) {
        if (sub.parentId === root.id) {
          out.push({ id: sub.id, label: `↳ ${root.name} / ${sub.name}` });
        }
      }
    }
    return out;
  });

  // Deduplicated detected accounts across all imported files in the batch
  const detectedAccounts = $derived.by<DetectedAccountChip[]>(() => {
    const map = new Map<string, DetectedAccountChip>();
    for (const fb of fileBadges) {
      const hints = fb.accountHints?.length
        ? fb.accountHints
        : fb.accountHint
          ? [fb.accountHint]
          : [];
      for (const h of hints) {
        if (!map.has(h.fingerprint)) {
          const matched = vaultStore.findMatchingAccount(h);
          map.set(h.fingerprint, {
            key: `acc:${h.fingerprint}`,
            label: matched?.name || h.suggestedName,
            color: matched?.color || h.color,
            count: 0,
          });
        }
      }
    }
    for (const tx of drafts) {
      if (tx._accountKey.startsWith('acc:')) {
        const fp = tx._accountKey.slice(4);
        const existing = map.get(fp);
        if (existing) {
          existing.count++;
        } else {
          map.set(fp, {
            key: tx._accountKey,
            label: tx._accountLabel,
            count: 1,
          });
        }
      }
    }
    return Array.from(map.values());
  });

  // Files without any detected account hint (e.g. payment screenshots) still get a filter pill
  const unattributedFiles = $derived.by(() => {
    return fileBadges.filter((fb) => {
      const hints = fb.accountHints?.length
        ? fb.accountHints
        : fb.accountHint
          ? [fb.accountHint]
          : [];
      return hints.length === 0;
    });
  });

  // Pre-Save Reconciliation Metrics (single O(N) pass across the batch)
  const reconciliation = $derived.by(() => {
    let newCount = 0;
    let newOutflow = 0;
    let newInflow = 0;
    let alreadySavedCount = 0;
    let neutralTransferCount = 0;
    let neutralTransferVolume = 0;

    for (const tx of drafts) {
      if (tx.alreadyImported) {
        alreadySavedCount++;
        continue;
      }
      const amtDisplay = convertCurrency(
        tx.amount,
        tx.currency,
        displayCurrency,
        prefs.usdToInrRate,
      );
      if (tx.selected && tx.amount > 0) {
        newCount++;
        if (tx.direction === 'debit') {
          newOutflow += amtDisplay;
        } else {
          newInflow += amtDisplay;
        }
      } else if (!tx.selected && isTransferBucket(tx.bucketId, bucketMap)) {
        neutralTransferCount++;
        neutralTransferVolume += amtDisplay;
      }
    }

    const holdingsToSave = result
      ? result.holdings.filter((h) => h.selected && h.marketValue > 0).length
      : 0;

    let newActivityCount = 0;
    let alreadySavedActivityCount = 0;
    for (const act of activityDrafts) {
      if (act.alreadyImported) alreadySavedActivityCount++;
      else if (act.selected) newActivityCount++;
    }

    return {
      newCount,
      newOutflow,
      newInflow,
      alreadySavedCount: alreadySavedCount + alreadySavedActivityCount,
      neutralTransferCount,
      neutralTransferVolume,
      holdingsToSave,
      newActivityCount,
      alreadySavedActivityCount,
      totalToSave: newCount + holdingsToSave + newActivityCount,
    };
  });

  const activitySummary = $derived.by(() => {
    let selected = 0;
    let saved = 0;
    let buys = 0;
    let sells = 0;
    let deposits = 0;
    let dividends = 0;
    let fees = 0;
    const tickers = new Set<string>();
    for (const act of activityDrafts) {
      if (act.ticker) tickers.add(act.ticker);
      if (act.alreadyImported) saved++;
      else if (act.selected) selected++;
      if (act.kind === 'buy') buys++;
      else if (act.kind === 'sell') sells++;
      else if (act.kind === 'deposit') deposits++;
      else if (act.kind === 'dividend' || act.kind === 'divtax') dividends++;
      else if (act.kind === 'fee') fees++;
    }
    return {
      total: activityDrafts.length,
      selected,
      saved,
      buys,
      sells,
      deposits,
      dividends,
      fees,
      tickerCount: tickers.size,
      firstDate: activityDrafts[0]?.date ?? '',
      lastDate: activityDrafts[activityDrafts.length - 1]?.date ?? '',
    };
  });

  const filteredActivities = $derived.by(() => {
    const q = activitySearch.trim().toLowerCase();
    const out: DraftActivity[] = [];
    for (const act of activityDrafts) {
      if (activityFilter === 'selected' && (!act.selected || act.alreadyImported)) continue;
      if (activityFilter === 'saved' && !act.alreadyImported) continue;
      if (activityKindFilter !== 'all') {
        if (activityKindFilter === 'dividend') {
          if (act.kind !== 'dividend' && act.kind !== 'divtax') continue;
        } else if (act.kind !== activityKindFilter) {
          continue;
        }
      }
      if (q) {
        const hit =
          act.ticker.toLowerCase().includes(q) ||
          act.name.toLowerCase().includes(q) ||
          act.transCode.toLowerCase().includes(q) ||
          act.kind.toLowerCase().includes(q) ||
          act.date.includes(q);
        if (!hit) continue;
      }
      out.push(act);
    }
    return out;
  });

  const visibleActivities = $derived(filteredActivities.slice(0, activityVisibleCount));
  const remainingActivities = $derived(
    Math.max(0, filteredActivities.length - visibleActivities.length),
  );

  const scopedDrafts = $derived.by(() => {
    if (sourceFilter === 'all') return drafts;
    if (sourceFilter.startsWith('acc:')) {
      return drafts.filter((tx) => tx._accountKey === sourceFilter);
    }
    if (sourceFilter.startsWith('file:')) {
      const idx = Number(sourceFilter.slice(5));
      return drafts.filter((tx) => tx._fileIdx === idx);
    }
    return drafts;
  });

  const filterCounts = $derived.by(() => {
    let selected = 0;
    let review = 0;
    let other = 0;
    let saved = 0;
    for (const tx of scopedDrafts) {
      if (tx.alreadyImported) {
        saved++;
      } else {
        if (tx.needsCategoryReview) review++;
        if (tx.selected) {
          selected++;
          if (tx.bucketId === 'other') other++;
        }
      }
    }
    return {
      selected,
      review,
      other,
      saved,
      all: scopedDrafts.length,
    };
  });

  const filteredDrafts = $derived.by(() => {
    const q = searchQuery.trim().toLowerCase();
    const out: DraftTx[] = [];
    for (const tx of scopedDrafts) {
      if (reviewFilter === 'selected') {
        if (!tx.selected || tx.alreadyImported) continue;
      } else if (reviewFilter === 'review') {
        if (tx.alreadyImported || !tx.needsCategoryReview) continue;
      } else if (reviewFilter === 'other') {
        if (!tx.selected || tx.alreadyImported || tx.bucketId !== 'other') continue;
      } else if (reviewFilter === 'saved') {
        if (!tx.alreadyImported) continue;
      }

      if (q) {
        const catPath = getBucketDisplayPath(tx.bucketId, bucketMap).toLowerCase();
        const hit =
          tx.merchant.toLowerCase().includes(q) ||
          (tx.note ?? '').toLowerCase().includes(q) ||
          tx.source.toLowerCase().includes(q) ||
          tx._accountLabel.toLowerCase().includes(q) ||
          tx._filename.toLowerCase().includes(q) ||
          tx.date.includes(q) ||
          tx.amount.toFixed(2).includes(q) ||
          catPath.includes(q);
        if (!hit) continue;
      }

      out.push(tx);
    }
    return out;
  });

  const visibleDrafts = $derived(filteredDrafts.slice(0, visibleCount));
  const remainingCount = $derived(Math.max(0, filteredDrafts.length - visibleDrafts.length));

  function normalizeDraftMerchant(merchant: string): string {
    return merchant.trim().toLowerCase().replace(/\s+/g, ' ');
  }

  function setSourceFilter(next: string) {
    sourceFilter = next;
    visibleCount = PAGE_SIZE;
  }

  function setReviewFilter(next: 'selected' | 'review' | 'other' | 'saved' | 'all') {
    reviewFilter = next;
    visibleCount = PAGE_SIZE;
  }

  function getShortBucketLabel(bucketId: string): string {
    return bucketMap.get(bucketId)?.name ?? bucketId;
  }

  function getConfirmTarget(tx: DraftTx): string {
    return tx.suggestedBucketId || tx.bucketId;
  }

  function getAltBuckets(tx: DraftTx): string[] {
    const confirmTarget = getConfirmTarget(tx);
    return (tx.suggestedAlternatives ?? []).filter(
      (id) => id !== confirmTarget && id !== tx.bucketId && bucketMap.has(id),
    );
  }

  function confirmSuggestedBucket(tx: DraftTx) {
    const target = tx.suggestedBucketId || tx.bucketId;
    const changed = target !== tx.bucketId;
    tx.bucketId = target;
    tx.isSubscription = target === 'subscriptions';
    tx.needsCategoryReview = false;
    if (changed) handleDraftBucketChange(tx);
  }

  function pickAlternativeBucket(tx: DraftTx, altBucketId: string) {
    tx.bucketId = altBucketId;
    tx.isSubscription = altBucketId === 'subscriptions';
    tx.needsCategoryReview = false;
    handleDraftBucketChange(tx);
  }

  function confirmAllSuggestions() {
    for (const tx of drafts) {
      if (tx.alreadyImported || !tx.needsCategoryReview) continue;
      if (tx.suggestedBucketId && tx.suggestedBucketId !== tx.bucketId) {
        tx.bucketId = tx.suggestedBucketId;
        tx.isSubscription = tx.bucketId === 'subscriptions';
      }
      tx.needsCategoryReview = false;
    }
    if (reviewFilter === 'review') {
      reviewFilter = 'selected';
    }
  }

  function clearBatch() {
    result = null;
    drafts = [];
    activityDrafts = [];
    activityFilter = 'selected';
    activityKindFilter = 'all';
    activitySearch = '';
    activityVisibleCount = PAGE_SIZE;
    fileBadges = [];
    sourceFilter = 'all';
    reviewFilter = 'selected';
    searchQuery = '';
    visibleCount = PAGE_SIZE;
    showRawText = false;
    batchRulePrompt = null;
    pendingLearnedRules = [];
    error = '';
  }

  function handleDraftBucketChange(tx: DraftTx) {
    tx.needsCategoryReview = false;
    tx.isSubscription = tx.bucketId === 'subscriptions';
    const norm = normalizeDraftMerchant(tx.merchant);
    if (!norm) return;

    let otherCount = 0;
    for (const other of drafts) {
      if (other._uid === tx._uid || other.alreadyImported) continue;
      if (normalizeDraftMerchant(other.merchant) === norm && other.bucketId !== tx.bucketId) {
        otherCount++;
      }
    }

    if (otherCount > 0) {
      batchRulePrompt = {
        normMerchant: norm,
        merchantLabel: tx.merchant.trim(),
        bucketId: tx.bucketId,
        bucketLabel: getBucketDisplayPath(tx.bucketId, bucketMap),
        otherCount,
        learnRule: true,
      };
    } else if (batchRulePrompt?.normMerchant === norm) {
      batchRulePrompt = null;
    }
  }

  function applyBatchMerchantRule() {
    if (!batchRulePrompt) return;
    const { normMerchant, merchantLabel, bucketId, learnRule } = batchRulePrompt;
    for (const tx of drafts) {
      if (tx.alreadyImported) continue;
      if (normalizeDraftMerchant(tx.merchant) === normMerchant) {
        tx.bucketId = bucketId;
        tx.isSubscription = bucketId === 'subscriptions';
      }
    }

    if (learnRule) {
      const pattern = suggestMerchantPattern(merchantLabel);
      if (pattern.length >= 2) {
        const nextRule: MerchantRule = {
          pattern,
          bucketId,
          isSubscription: bucketId === 'subscriptions',
        };
        const existingIdx = pendingLearnedRules.findIndex((r) => r.pattern === pattern);
        if (existingIdx >= 0) {
          pendingLearnedRules[existingIdx] = nextRule;
        } else {
          pendingLearnedRules = [...pendingLearnedRules, nextRule];
        }
      }
    }

    batchRulePrompt = null;
  }

  async function processFiles(files: FileList | File[]) {
    const list = Array.from(files);
    if (list.length === 0) return;

    error = '';
    toast = '';
    toastHasInvestments = false;
    batchRulePrompt = null;
    pendingLearnedRules = [];
    processing = true;
    progressPct = 5;

    try {
      let combined: IngestResult | null = null;
      const filenames: string[] = [];
      const badges: FileBadge[] = [];
      const nextDrafts: DraftTx[] = [];
      const nextActivityDrafts: DraftActivity[] = [];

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
          parseOpts: {
            treatChasePaymentsAsTransfer: true,
            ownUpiHandles: vaultStore.vault.preferences.ownUpiHandles,
          },
          onProgress: (p) => {
            progressText = `${f.name} (${i + 1}/${list.length}): ${p.stage}`;
            progressPct = Math.max(
              5,
              Math.min(99, Math.round(((i + p.percent / 100) / list.length) * 100)),
            );
          },
        });

        const hints = res.accountHints?.length
          ? res.accountHints
          : res.accountHint
            ? [res.accountHint]
            : [];
        const hintMap = new Map(hints.map((h) => [h.fingerprint, h]));

        const stagedTxs: DraftTx[] = res.transactions.map((t) => {
          const rowFp = t.account ?? res.accountHint?.fingerprint;
          const rowHint = rowFp ? hintMap.get(rowFp) ?? res.accountHint : res.accountHint;
          let matchedAccount = rowHint ? vaultStore.findMatchingAccount(rowHint) : undefined;
          if (!matchedAccount && t.accountLast4) {
            const byLast4 = vaultStore.vault.accounts.filter(
              (a) => !a.archived && a.last4 === t.accountLast4 && a.currency === t.currency,
            );
            if (byLast4.length === 1) matchedAccount = byLast4[0];
          }
          const accountKey = rowFp ? `acc:${rowFp}` : `file:${i}`;
          const accountLabel =
            matchedAccount?.name || rowHint?.suggestedName || res.kindLabel || f.name;
          return {
            ...t,
            bucketId: resolveBucketIdForVault(t.bucketId, vaultStore.vault.buckets),
            suggestedBucketId: t.suggestedBucketId
              ? resolveBucketIdForVault(t.suggestedBucketId, vaultStore.vault.buckets)
              : undefined,
            suggestedAlternatives: t.suggestedAlternatives
              ? Array.from(
                  new Set(
                    t.suggestedAlternatives.map((id) =>
                      resolveBucketIdForVault(id, vaultStore.vault.buckets),
                    ),
                  ),
                )
              : undefined,
            accountId: matchedAccount?.id,
            account: rowFp,
            alreadyImported: false,
            _uid: `draft-${++uidCounter}`,
            _fileIdx: i,
            _filename: f.name,
            _accountKey: accountKey,
            _accountLabel: accountLabel,
          };
        });

        nextDrafts.push(...stagedTxs);

        const matchedBrokerAcc = res.accountHint
          ? vaultStore.findMatchingAccount(res.accountHint)
          : undefined;
        const stagedActivities: DraftActivity[] = (res.investmentActivities ?? []).map((act) => ({
          ...act,
          accountId: matchedBrokerAcc?.id,
          alreadyImported: false,
          _uid: `act-${++uidCounter}`,
          _fileIdx: i,
          _filename: f.name,
          _accountFp: res.accountHint?.fingerprint,
        }));
        nextActivityDrafts.push(...stagedActivities);

        badges.push({
          index: i,
          filename: f.name,
          kindLabel: res.kindLabel,
          count: stagedTxs.length + res.holdings.length + stagedActivities.length,
          dupes: 0,
          accountHint: res.accountHint,
          accountHints: hints,
        });

        if (!combined) {
          combined = {
            ...res,
            transactions: [],
            holdings: [...res.holdings],
            investmentActivities: [],
            warnings: [...res.warnings],
          };
        } else {
          combined.holdings.push(...res.holdings);
          combined.warnings.push(...res.warnings);
          combined.rawText += `\n\n--- ${f.name} ---\n` + res.rawText;
        }
      }

      // Multiset-safe batch deduplication across BOTH existing vault AND all staged files
      const txDedup = classifyIncomingTransactions(
        nextDrafts.map((t) => ({
          date: t.date,
          merchant: t.merchant,
          amount: t.amount,
          currency: t.currency,
          direction: t.direction,
          source: t.source,
          accountId: t.accountId,
          account: t.account,
          importedHash: t.importedHash,
          note: t.note,
          bucketId: t.bucketId,
          isSubscription: t.isSubscription,
          status: t.status,
          upiRef: t.upiRef,
          vpa: t.vpa,
          _fileIdx: t._fileIdx,
        })),
        vaultStore.vault.transactions,
      );
      const supersededSet = new Set(txDedup.supersededDraftIndices);
      const finalDrafts: DraftTx[] = [];
      for (let k = 0; k < nextDrafts.length; k++) {
        if (supersededSet.has(k)) {
          // Dropped cleanly in favor of the posted record in the same staged batch
          badges[nextDrafts[k]._fileIdx].count = Math.max(
            0,
            badges[nextDrafts[k]._fileIdx].count - 1,
          );
          continue;
        }
        const d = nextDrafts[k];
        const upgradeId = txDedup.upgradeTargetIds[k];
        const reconcileId = txDedup.reconcileTargetIds[k];
        if (upgradeId) {
          // Pending -> Posted promotion: keep checked, do NOT miscount as a skipped duplicate!
          d._replacesPendingId = upgradeId;
          d.alreadyImported = false;
          d.selected = true;
        } else if (reconcileId) {
          // UPI UTR reconciliation: keep checked to attach bank account/posted status without doubling
          d._reconcilesTxId = reconcileId;
          d.alreadyImported = false;
          d.selected = true;
        } else if (txDedup.isDuplicate[k]) {
          d.alreadyImported = true;
          d.selected = false;
          badges[d._fileIdx].dupes++;
        }
        finalDrafts.push(d);
      }
      annotateReimbursementMatches(finalDrafts);
      nextDrafts.length = 0;
      nextDrafts.push(...finalDrafts);

      const customActs = nextActivityDrafts.filter(
        (a) => (a.broker || '').trim().toLowerCase() !== 'robinhood',
      );
      if (customActs.length > 0) {
        const existingCustomOnly = Array.from(
          new Set(
            vaultStore.vault.investmentActivities
              .map((a) => (a.broker || '').trim())
              .filter((b) => b && b.toLowerCase() !== 'robinhood'),
          ),
        );
        const preferredPortfolio =
          existingCustomOnly.length === 1 ? existingCustomOnly[0] : 'Personal Portfolio';
        activityPortfolioName = preferredPortfolio;
        const fp = `${preferredPortfolio.toLowerCase().replace(/[^a-z0-9]/g, '') || 'personalportfolio'}:brokerage:default`;
        for (const a of customActs) {
          a.broker = preferredPortfolio;
          a._accountFp = fp;
          a.importedHash = '';
        }
        const customFileIndices = new Set(customActs.map((a) => a._fileIdx));
        for (const fb of badges) {
          if (
            customFileIndices.has(fb.index) &&
            fb.accountHint?.type === 'brokerage' &&
            fb.accountHint.institution.toLowerCase() !== 'robinhood'
          ) {
            fb.accountHint = {
              ...fb.accountHint,
              institution: preferredPortfolio,
              suggestedName: preferredPortfolio,
              fingerprint: fp,
            };
          }
        }
      }

      const actDedup = classifyIncomingInvestmentActivities(
        nextActivityDrafts.map((a) => ({
          date: a.date,
          kind: a.kind,
          ticker: a.ticker,
          name: a.name,
          transCode: a.transCode,
          quantity: a.quantity,
          price: a.price,
          amount: a.amount,
          currency: a.currency,
          broker: a.broker,
          accountId: a.accountId,
          assetClass: a.assetClass,
          cashback: a.cashback,
          fxRate: a.fxRate,
          costInr: a.costInr,
          importedHash: a.importedHash || undefined,
          _fileIdx: a._fileIdx,
        })),
        vaultStore.vault.investmentActivities,
      );
      for (let k = 0; k < nextActivityDrafts.length; k++) {
        const a = nextActivityDrafts[k];
        a.importedHash = actDedup.canonicalHashes[k] || a.importedHash;
        if (actDedup.isDuplicate[k]) {
          a.alreadyImported = true;
          a.selected = false;
          badges[a._fileIdx].dupes++;
        }
      }

      if (combined) {
        combined.transactions = nextDrafts;
        combined.investmentActivities = nextActivityDrafts;
      }

      if (combined && filenames.length > 1) {
        combined.filename = `${filenames.length} files`;
        const distinctLabels = Array.from(new Set(badges.map((b) => b.kindLabel)));
        combined.kindLabel =
          distinctLabels.length === 1
            ? distinctLabels[0]
            : `${distinctLabels.length} Statement Types`;
      }

      fileBadges = badges;
      drafts = nextDrafts;
      activityDrafts = nextActivityDrafts;
      activityFilter = nextActivityDrafts.some((a) => a.selected && !a.alreadyImported)
        ? 'selected'
        : nextActivityDrafts.some((a) => a.alreadyImported)
          ? 'saved'
          : 'all';
      activityKindFilter = 'all';
      activitySearch = '';
      activityVisibleCount = PAGE_SIZE;
      sourceFilter = 'all';
      searchQuery = '';
      visibleCount = PAGE_SIZE;
      reviewFilter = nextDrafts.some((t) => t.selected && !t.alreadyImported)
        ? 'selected'
        : nextDrafts.some((t) => t.alreadyImported)
          ? 'saved'
          : 'all';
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

      if (aiRes.transactions.length > 0) {
        const fallbackHint = result.accountHint;
        const matched = fallbackHint ? vaultStore.findMatchingAccount(fallbackHint) : undefined;
        const accountKey = fallbackHint ? `acc:${fallbackHint.fingerprint}` : 'file:0';
        const accountLabel =
          matched?.name || fallbackHint?.suggestedName || result.kindLabel || result.filename;
        const dedupRes = classifyIncomingTransactions(
          aiRes.transactions.map((t) => ({
            date: t.date,
            merchant: t.merchant,
            amount: t.amount,
            currency: t.currency,
            direction: t.direction,
            source: t.source,
            accountId: matched?.id,
            account: t.account ?? fallbackHint?.fingerprint,
            importedHash: t.importedHash,
            note: t.note,
            bucketId: t.bucketId,
            isSubscription: t.isSubscription,
            status: t.status,
            _fileIdx: 0,
          })),
          vaultStore.vault.transactions,
        );
        const supersededSet = new Set(dedupRes.supersededDraftIndices);
        let aiDupes = 0;
        const nextAiDrafts: DraftTx[] = [];
        for (let k = 0; k < aiRes.transactions.length; k++) {
          if (supersededSet.has(k)) continue;
          const t = aiRes.transactions[k];
          const upgradeId = dedupRes.upgradeTargetIds[k];
          const alreadyImported = upgradeId ? false : dedupRes.isDuplicate[k];
          if (alreadyImported) aiDupes++;
          nextAiDrafts.push({
            ...t,
            bucketId: resolveBucketIdForVault(t.bucketId, vaultStore.vault.buckets),
            suggestedBucketId: t.suggestedBucketId
              ? resolveBucketIdForVault(t.suggestedBucketId, vaultStore.vault.buckets)
              : undefined,
            suggestedAlternatives: t.suggestedAlternatives
              ? Array.from(
                  new Set(
                    t.suggestedAlternatives.map((id) =>
                      resolveBucketIdForVault(id, vaultStore.vault.buckets),
                    ),
                  ),
                )
              : undefined,
            accountId: matched?.id,
            account: t.account ?? fallbackHint?.fingerprint,
            alreadyImported,
            selected: upgradeId ? true : alreadyImported ? false : t.selected,
            _uid: `draft-${++uidCounter}`,
            _fileIdx: 0,
            _filename: result!.filename,
            _accountKey: accountKey,
            _accountLabel: accountLabel,
            _replacesPendingId: upgradeId,
          });
        }
        annotateReimbursementMatches(nextAiDrafts);
        drafts = nextAiDrafts;
        if (fileBadges.length > 0) {
          fileBadges[0] = {
            ...fileBadges[0],
            count: nextAiDrafts.length + aiRes.holdings.length,
            dupes: aiDupes,
          };
        }
        visibleCount = PAGE_SIZE;
      }

      if (aiRes.investmentActivities.length > 0) {
        const targetBroker = activityPortfolioName.trim() || 'Personal Portfolio';
        const fp = `${targetBroker.toLowerCase().replace(/[^a-z0-9]/g, '') || 'personalportfolio'}:brokerage:default`;
        const stagedActs: DraftActivity[] = aiRes.investmentActivities.map((a) => ({
          ...a,
          broker: (a.broker || '').trim().toLowerCase() === 'robinhood' ? 'Robinhood' : targetBroker,
          importedHash: (a.broker || '').trim().toLowerCase() === 'robinhood' ? a.importedHash : '',
          alreadyImported: false,
          _uid: `act-${++uidCounter}`,
          _fileIdx: 0,
          _filename: result!.filename,
          _accountFp: fp,
        }));
        const actDedup = classifyIncomingInvestmentActivities(
          stagedActs.map((a) => ({
            date: a.date,
            kind: a.kind,
            ticker: a.ticker,
            name: a.name,
            transCode: a.transCode,
            quantity: a.quantity,
            price: a.price,
            amount: a.amount,
            currency: a.currency,
            broker: a.broker,
            assetClass: a.assetClass,
            fxRate: a.fxRate,
            costInr: a.costInr,
            importedHash: a.importedHash || undefined,
            _fileIdx: 0,
          })),
          vaultStore.vault.investmentActivities,
        );
        let aiActDupes = 0;
        for (let k = 0; k < stagedActs.length; k++) {
          stagedActs[k].importedHash = actDedup.canonicalHashes[k] || stagedActs[k].importedHash;
          if (actDedup.isDuplicate[k]) {
            stagedActs[k].alreadyImported = true;
            stagedActs[k].selected = false;
            aiActDupes++;
          }
        }
        activityDrafts = stagedActs;
        activityFilter = stagedActs.some((a) => a.selected && !a.alreadyImported)
          ? 'selected'
          : stagedActs.some((a) => a.alreadyImported)
            ? 'saved'
            : 'all';
        activityVisibleCount = PAGE_SIZE;
        if (fileBadges.length > 0 && aiRes.transactions.length === 0) {
          fileBadges[0] = {
            ...fileBadges[0],
            kindLabel: 'Portfolio Trade Sheet',
            count: stagedActs.length,
            dupes: aiActDupes,
          };
        }
      }

      result = {
        ...result,
        engine: `openai:${vaultStore.vault.preferences.openaiModel || 'gpt-4o-mini'}`,
        kind: aiRes.investmentActivities.length > 0 && aiRes.transactions.length === 0 ? 'portfolio_lot_sheet' : result.kind,
        kindLabel: aiRes.investmentActivities.length > 0 && aiRes.transactions.length === 0 ? 'Portfolio Trade Sheet' : result.kindLabel,
        transactions: drafts,
        holdings: aiRes.holdings.length > 0 ? aiRes.holdings : result.holdings,
        investmentActivities: activityDrafts,
        warnings: [],
      };
    } catch (err) {
      error = err instanceof Error ? err.message : 'OpenAI parsing failed';
    } finally {
      aiBusy = false;
    }
  }

  function reclassifyStagedActivities() {
    if (activityDrafts.length === 0) return;
    const dedup = classifyIncomingInvestmentActivities(
      activityDrafts.map((a) => ({
        date: a.date,
        kind: a.kind,
        ticker: a.ticker,
        name: a.name,
        transCode: a.transCode,
        quantity: a.quantity,
        price: a.price,
        amount: a.amount,
        currency: a.currency,
        broker: a.broker,
        accountId: a.accountId,
        assetClass: a.assetClass,
        cashback: a.cashback,
        fxRate: a.fxRate,
        costInr: a.costInr,
        importedHash: a.importedHash || undefined,
        _fileIdx: a._fileIdx,
      })),
      vaultStore.vault.investmentActivities,
    );
    const dupesByFile = new Map<number, number>();
    for (let k = 0; k < activityDrafts.length; k++) {
      const a = activityDrafts[k];
      a.importedHash = dedup.canonicalHashes[k] || a.importedHash;
      if (dedup.isDuplicate[k]) {
        a.alreadyImported = true;
        a.selected = false;
        dupesByFile.set(a._fileIdx, (dupesByFile.get(a._fileIdx) ?? 0) + 1);
      } else {
        a.alreadyImported = false;
        a.selected = true;
      }
    }
    for (const fb of fileBadges) {
      const txDupes = drafts.filter((d) => d._fileIdx === fb.index && d.alreadyImported).length;
      fb.dupes = txDupes + (dupesByFile.get(fb.index) ?? 0);
    }
  }

  function applyPortfolioNameToDrafts(rawName: string) {
    const clean = rawName.trim() || 'Personal Portfolio';
    activityPortfolioName = clean;
    const fp = `${clean.toLowerCase().replace(/[^a-z0-9]/g, '') || 'personalportfolio'}:brokerage:default`;
    const customFileIndices = new Set<number>();
    for (const a of activityDrafts) {
      if ((a.broker || '').trim().toLowerCase() === 'robinhood') continue;
      a.broker = clean;
      a._accountFp = fp;
      a.importedHash = '';
      customFileIndices.add(a._fileIdx);
    }
    for (const fb of fileBadges) {
      if (
        customFileIndices.has(fb.index) &&
        fb.accountHint?.type === 'brokerage' &&
        fb.accountHint.institution.toLowerCase() !== 'robinhood'
      ) {
        fb.accountHint = {
          ...fb.accountHint,
          institution: clean,
          suggestedName: clean,
          fingerprint: fp,
        };
      }
    }
    reclassifyStagedActivities();
  }

  function toggleActivityEditor(act: DraftActivity) {
    if (act._editing) {
      finishActivityEdit(act);
      return;
    }
    act._editPaid = Math.abs(act.amount).toFixed(2);
    act._editPrice = act.price !== undefined ? String(act.price) : '';
    act._editShares = act.quantity > 0 ? String(act.quantity) : '';
    act._editFxRate = act.fxRate !== undefined ? String(act.fxRate) : '';
    act._editCostInr = act.costInr !== undefined ? act.costInr.toFixed(2) : '';
    act._editing = true;
  }

  function onEditActPaid(act: DraftActivity, val: string) {
    act._editPaid = val;
    const paid = Number(val);
    const price = Number(act._editPrice);
    const shares = Number(act._editShares);
    const fx = Number(act._editFxRate);
    if (Number.isFinite(paid) && paid > 0) {
      if (Number.isFinite(price) && price > 0) {
        act._editShares = (Math.round((paid / price) * 1_000_000) / 1_000_000).toString();
      } else if (Number.isFinite(shares) && shares > 0) {
        act._editPrice = (Math.round((paid / shares) * 10000) / 10000).toString();
      }
      if (Number.isFinite(fx) && fx > 0) {
        act._editCostInr = (Math.round(paid * fx * 100) / 100).toFixed(2);
      }
    }
  }

  function onEditActPrice(act: DraftActivity, val: string) {
    act._editPrice = val;
    const paid = Number(act._editPaid);
    const price = Number(val);
    const shares = Number(act._editShares);
    if (Number.isFinite(price) && price > 0) {
      if (Number.isFinite(paid) && paid > 0) {
        act._editShares = (Math.round((paid / price) * 1_000_000) / 1_000_000).toString();
      } else if (Number.isFinite(shares) && shares > 0) {
        act._editPaid = (Math.round(price * shares * 100) / 100).toFixed(2);
      }
    }
  }

  function onEditActShares(act: DraftActivity, val: string) {
    act._editShares = val;
    const paid = Number(act._editPaid);
    const price = Number(act._editPrice);
    const shares = Number(val);
    if (Number.isFinite(shares) && shares > 0) {
      if (Number.isFinite(paid) && paid > 0) {
        act._editPrice = (Math.round((paid / shares) * 10000) / 10000).toString();
      } else if (Number.isFinite(price) && price > 0) {
        act._editPaid = (Math.round(price * shares * 100) / 100).toFixed(2);
      }
    }
  }

  function onEditActFx(act: DraftActivity, val: string) {
    act._editFxRate = val;
    const fx = Number(val);
    const paid = Number(act._editPaid);
    if (Number.isFinite(fx) && fx > 0 && Number.isFinite(paid) && paid > 0) {
      act._editCostInr = (Math.round(paid * fx * 100) / 100).toFixed(2);
    }
  }

  function onEditActInr(act: DraftActivity, val: string) {
    act._editCostInr = val;
    const inr = Number(val);
    const paid = Number(act._editPaid);
    if (Number.isFinite(inr) && inr > 0 && Number.isFinite(paid) && paid > 0) {
      act._editFxRate = (Math.round((inr / paid) * 10000) / 10000).toString();
    }
  }

  function finishActivityEdit(act: DraftActivity) {
    const cleanedTicker = (act.ticker || '').trim().replace(/\s+/g, '').toUpperCase();
    if (cleanedTicker) act.ticker = cleanedTicker;
    act.transCode = act.kind.toUpperCase();
    const paid = Number(act._editPaid);
    const price = Number(act._editPrice);
    const shares = Number(act._editShares);
    const fx = Number(act._editFxRate);
    const inr = Number(act._editCostInr);
    if (Number.isFinite(paid) && paid > 0) {
      const rPaid = Math.round(paid * 100) / 100;
      act.amount = act.kind === 'buy' ? -rPaid : rPaid;
    }
    if (Number.isFinite(shares) && shares > 0) {
      act.quantity = Math.round(shares * 1_000_000) / 1_000_000;
    }
    if (Number.isFinite(price) && price > 0) {
      act.price = Math.round(price * 10000) / 10000;
    } else if (act.quantity > 0 && Math.abs(act.amount) > 0) {
      act.price = Math.round((Math.abs(act.amount) / act.quantity) * 10000) / 10000;
    }
    act.fxRate = Number.isFinite(fx) && fx > 0 ? Math.round(fx * 10000) / 10000 : undefined;
    act.costInr = Number.isFinite(inr) && inr > 0 ? Math.round(inr * 100) / 100 : undefined;
    act.assetClass = inferPortfolioAssetClass(act.ticker, act.name);
    act.needsReviewNote = undefined;
    act.importedHash = '';
    act._editing = false;
    reclassifyStagedActivities();
  }

  function annotateReimbursementMatches(list: DraftTx[]) {
    for (const d of list) {
      if (d.direction !== 'credit' || d.alreadyImported || d._reconcilesTxId || d._replacesPendingId) {
        d._suggestedReimbursement = undefined;
        continue;
      }
      const top = findReimbursementMatchesForCredit(d, vaultStore.vault.transactions)[0];
      d._suggestedReimbursement = top
        ? {
            txId: top.tx.id,
            counterparty: top.counterparty,
            merchant: top.tx.merchant,
            remainingOwed: top.remainingOwed,
            date: top.tx.date,
            currency: top.tx.currency,
          }
        : undefined;
    }
  }

  function linkDraftAsPayback(tx: DraftTx) {
    if (!tx._suggestedReimbursement) return;
    tx._settlesReimbursementTxId = tx._suggestedReimbursement.txId;
    tx.bucketId = 'transfers';
    tx.needsCategoryReview = false;
  }

  function unlinkDraftPayback(tx: DraftTx) {
    tx._settlesReimbursementTxId = undefined;
  }

  function toggleDraftOwedEditor(tx: DraftTx) {
    if (tx._owedEditorOpen) {
      tx._owedEditorOpen = false;
      return;
    }
    tx._owedByInput = tx.reimbursement?.counterparty ?? '';
    tx._owedAmountInput = (tx.reimbursement?.owedAmount ?? tx.amount).toFixed(2);
    tx._owedEditorOpen = true;
  }

  function saveDraftReimbursement(tx: DraftTx) {
    const raw = Number(tx._owedAmountInput);
    const owed =
      Number.isFinite(raw) && raw > 0
        ? Math.min(tx.amount, Math.round(raw * 100) / 100)
        : Math.round(tx.amount * 100) / 100;
    if (owed <= 0) return;
    tx.reimbursement = {
      owedAmount: owed,
      counterparty: tx._owedByInput?.trim() || 'Someone',
      status: 'pending',
    };
    tx._owedEditorOpen = false;
  }

  function clearDraftReimbursement(tx: DraftTx) {
    tx.reimbursement = undefined;
    tx._owedEditorOpen = false;
  }

  function commitImported() {
    if (!result) return;
    for (const act of activityDrafts) {
      if (act._editing) finishActivityEdit(act);
    }
    const msgParts: string[] = [];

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

    // Persist any merchant rules learned during batch propagation
    if (pendingLearnedRules.length > 0) {
      for (const rule of pendingLearnedRules) {
        vaultStore.upsertMerchantRule(rule);
      }
    }

    const pendingUpgrades = drafts
      .filter((t) => t.selected && Boolean(t._replacesPendingId) && t.amount > 0)
      .map((t) => ({
        pendingId: t._replacesPendingId!,
        posted: {
          date: t.date,
          merchant: t.merchant,
          amount: t.amount,
          currency: t.currency,
          direction: t.direction,
          bucketId: t.bucketId,
          isSubscription: t.isSubscription || t.bucketId === 'subscriptions',
          source: t.source,
          accountId: t.accountId ?? (t.account ? fpToAccountId.get(t.account) : undefined),
          account: t.account,
          note: t.note,
          upiRef: t.upiRef,
          vpa: t.vpa,
          reimbursement: t.reimbursement,
          importedHash: t.importedHash,
          status: 'posted' as const,
        },
      }));
    const upgradedCount =
      pendingUpgrades.length > 0 ? vaultStore.promotePendingTransactions(pendingUpgrades) : 0;

    const upiReconciliations = drafts
      .filter((t) => t.selected && Boolean(t._reconcilesTxId) && !t._replacesPendingId && t.amount > 0)
      .map((t) => ({
        targetId: t._reconcilesTxId!,
        incoming: {
          date: t.date,
          merchant: t.merchant,
          amount: t.amount,
          currency: t.currency,
          direction: t.direction,
          bucketId: t.bucketId,
          isSubscription: t.isSubscription || t.bucketId === 'subscriptions',
          source: t.source,
          accountId: t.accountId ?? (t.account ? fpToAccountId.get(t.account) : undefined),
          account: t.account,
          note: t.note,
          upiRef: t.upiRef,
          vpa: t.vpa,
          reimbursement: t.reimbursement,
          importedHash: t.importedHash,
          status: t.status ?? 'posted',
        },
      }));
    const reconciledCount =
      upiReconciliations.length > 0 ? vaultStore.reconcileUpiTransactions(upiReconciliations) : 0;

    const selectedTxs = drafts.filter(
      (t) =>
        t.selected &&
        !t.alreadyImported &&
        !t._replacesPendingId &&
        !t._reconcilesTxId &&
        t.amount > 0,
    );
    const settledCount = selectedTxs.filter((t) => Boolean(t._settlesReimbursementTxId)).length;
    if (selectedTxs.length > 0) {
      const { added, skipped, upgraded, reconciled } = vaultStore.addTransactions(
        selectedTxs.map((t) => ({
          date: t.date,
          merchant: t.merchant,
          amount: t.amount,
          currency: t.currency,
          direction: t.direction,
          bucketId: t._settlesReimbursementTxId ? 'transfers' : t.bucketId,
          isSubscription: t.isSubscription || t.bucketId === 'subscriptions',
          source: t.source,
          accountId: t.accountId ?? (t.account ? fpToAccountId.get(t.account) : undefined),
          account: t.account,
          note: t.note,
          upiRef: t.upiRef,
          vpa: t.vpa,
          reimbursement: t.reimbursement,
          settlesReimbursementTxId: t._settlesReimbursementTxId,
          importedHash: t.importedHash,
          status: t.status,
          _fileIdx: t._fileIdx,
        })),
      );
      const totalUpgraded = upgradedCount + upgraded;
      const totalReconciled = reconciledCount + reconciled;
      msgParts.push(
        `${added} new transaction${added === 1 ? '' : 's'} encrypted & saved` +
          (totalUpgraded > 0
            ? ` (${totalUpgraded} pending updated to posted)`
            : '') +
          (totalReconciled > 0
            ? ` (${totalReconciled} UPI payment${totalReconciled === 1 ? '' : 's'} matched by UTR)`
            : '') +
          (settledCount > 0
            ? ` (${settledCount} payback${settledCount === 1 ? '' : 's'} settled)`
            : '') +
          (skipped > 0 ? ` (${skipped} duplicate${skipped === 1 ? '' : 's'} skipped)` : ''),
      );
    } else if (upgradedCount > 0 || reconciledCount > 0) {
      const parts: string[] = [];
      if (upgradedCount > 0) {
        parts.push(`${upgradedCount} pending updated to posted`);
      }
      if (reconciledCount > 0) {
        parts.push(`${reconciledCount} UPI payment${reconciledCount === 1 ? '' : 's'} matched by UTR`);
      }
      msgParts.push(`${parts.join(', ')} (0 duplicates added)`);
    } else if (drafts.some((t) => t.alreadyImported)) {
      msgParts.push(
        'All transactions from this statement are already in your vault (0 duplicates added)',
      );
    }

    let savedInvestments = false;
    const selectedActivities = activityDrafts.filter((a) => a.selected && !a.alreadyImported);
    if (selectedActivities.length > 0) {
      const { added, skipped } = vaultStore.addInvestmentActivities(
        selectedActivities.map((a) => ({
          date: a.date,
          kind: a.kind,
          ticker: a.ticker,
          name: a.name,
          transCode: a.transCode,
          quantity: a.quantity,
          price: a.price,
          amount: a.amount,
          currency: a.currency,
          broker: a.broker,
          accountId: a.accountId ?? (a._accountFp ? fpToAccountId.get(a._accountFp) : undefined),
          assetClass: a.assetClass,
          cashback: a.cashback,
          fxRate: a.fxRate,
          costInr: a.costInr,
          importedHash: a.importedHash,
          _fileIdx: a._fileIdx,
        })),
      );
      savedInvestments = true;
      msgParts.push(
        `${added} investment event${added === 1 ? '' : 's'} encrypted & synced` +
          (skipped > 0 ? ` (${skipped} duplicate${skipped === 1 ? '' : 's'} skipped)` : ''),
      );
    } else if (activityDrafts.some((a) => a.alreadyImported)) {
      savedInvestments = true;
      msgParts.push(
        'All brokerage activity rows from this import are already in your vault (0 duplicates added)',
      );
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
        { preserveExistingMark: true },
      );
      savedInvestments = true;
      msgParts.push(
        `${selectedHoldings.length} investment holding${selectedHoldings.length === 1 ? '' : 's'} updated`,
      );
    }

    if (pendingLearnedRules.length > 0) {
      msgParts.push(
        `${pendingLearnedRules.length} merchant rule${pendingLearnedRules.length === 1 ? '' : 's'} learned`,
      );
    }

    toast = msgParts.length > 0 ? msgParts.join(' · ') : 'Nothing selected to save.';
    toastHasInvestments = savedInvestments;
    clearBatch();
  }

  async function pasteFromClipboard() {
    error = '';
    try {
      if (navigator.clipboard?.read) {
        const items = await navigator.clipboard.read();
        const files: File[] = [];
        for (const item of items) {
          const imgType = item.types.find((t) => t.startsWith('image/'));
          if (imgType) {
            const blob = await item.getType(imgType);
            const ext = imgType.split('/')[1]?.replace('jpeg', 'jpg') || 'png';
            files.push(new File([blob], `clipboard_screenshot.${ext}`, { type: imgType }));
          }
        }
        if (files.length > 0) {
          void processFiles(files);
          return;
        }
      }
      if (navigator.clipboard?.readText) {
        const text = await navigator.clipboard.readText();
        if (text.includes('\n') && text.includes(',') && isLikelyCsvText('', text)) {
          const csvFile = new File([text], 'pasted_statement.csv', { type: 'text/csv' });
          void processFiles([csvFile]);
          return;
        }
      }
      error = 'Clipboard does not contain a screenshot or CSV statement.';
    } catch {
      error = 'Allow clipboard access to paste a screenshot or CSV.';
    }
  }

  onMount(() => {
    canReadClipboard =
      typeof navigator !== 'undefined' &&
      (typeof navigator.clipboard?.read === 'function' ||
        typeof navigator.clipboard?.readText === 'function');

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

      // Support pasting raw CSV text directly (Robinhood Gold, Chase, or BofA with summary preamble)
      const pastedText = e.clipboardData?.getData('text/plain') ?? '';
      if (pastedText.includes('\n') && pastedText.includes(',') && isLikelyCsvText('', pastedText)) {
        e.preventDefault();
        const csvFile = new File([pastedText], 'pasted_statement.csv', { type: 'text/csv' });
        void processFiles([csvFile]);
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  });
</script>

<div class="space-y-8">
  <div class="flex flex-wrap items-end justify-between gap-4">
    <div>
      <h1 class="text-3xl font-semibold tracking-tight">Import</h1>
      <p class="text-xs text-[var(--text-muted)] mt-1 inline-flex items-center gap-1.5">
        <ShieldCheck class="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
        <span>Parsed locally. Supports bank statements, brokerage CSVs, investment PDFs, and screenshots.</span>
      </p>
    </div>

    {#if serverAvailable}
      <label class="inline-flex items-center gap-2 text-xs text-[var(--text-muted)] cursor-pointer surface-subtle px-3 py-1.5 rounded-full">
        <input type="checkbox" bind:checked={forceServerFallback} class="accent-[var(--accent)]" />
        Server fallback
      </label>
    {/if}
  </div>

  <!-- Mobile Split Upload Cards (Photos vs Files) -->
  <div class="sm:hidden space-y-3">
    <input
      bind:this={photoInputEl}
      type="file"
      accept="image/*"
      multiple
      class="hidden"
      onchange={(e) => {
        if (e.currentTarget.files) void processFiles(e.currentTarget.files);
        e.currentTarget.value = '';
      }}
    />
    <input
      bind:this={docInputEl}
      type="file"
      accept=".pdf,.csv,application/pdf,text/csv"
      multiple
      class="hidden"
      onchange={(e) => {
        if (e.currentTarget.files) void processFiles(e.currentTarget.files);
        e.currentTarget.value = '';
      }}
    />

    <div class="grid grid-cols-2 gap-3">
      <button
        type="button"
        class="surface rounded-2xl p-4 min-h-[104px] flex flex-col items-start justify-between gap-3 text-left transition-[border-color,transform] duration-[120ms] ease-[var(--ease-out)] active:scale-[0.985]"
        onclick={() => photoInputEl?.click()}
      >
        <div class="w-9 h-9 rounded-xl surface-subtle flex items-center justify-center text-[var(--accent)]">
          <ImageIcon class="w-4 h-4" />
        </div>
        <div>
          <div class="text-sm font-semibold leading-tight">Screenshot / Photos</div>
          <div class="text-[11px] text-[var(--text-muted)] mt-0.5">Apple Pay · UPI</div>
        </div>
      </button>

      <button
        type="button"
        class="surface rounded-2xl p-4 min-h-[104px] flex flex-col items-start justify-between gap-3 text-left transition-[border-color,transform] duration-[120ms] ease-[var(--ease-out)] active:scale-[0.985]"
        onclick={() => docInputEl?.click()}
      >
        <div class="w-9 h-9 rounded-xl surface-subtle flex items-center justify-center text-[var(--info)]">
          <FileText class="w-4 h-4" />
        </div>
        <div>
          <div class="text-sm font-semibold leading-tight">PDF / CSV</div>
          <div class="text-[11px] text-[var(--text-muted)] mt-0.5">Statements · Brokerage</div>
        </div>
      </button>
    </div>

    {#if canReadClipboard}
      <div class="flex justify-center">
        <button
          type="button"
          class="btn-ghost px-3 py-2 min-h-[38px] text-xs font-medium inline-flex items-center gap-1.5"
          onclick={pasteFromClipboard}
        >
          <ClipboardPaste class="w-3.5 h-3.5" />
          Paste from clipboard
        </button>
      </div>
    {/if}
  </div>

  <!-- Desktop Dropzone + Paste Capture -->
  <button
    type="button"
    aria-label="Upload financial documents or screenshots"
    class="hidden sm:block w-full rounded-2xl border-2 border-dashed p-8 sm:p-10 text-center transition-colors cursor-pointer {dragging
      ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
      : 'border-[var(--border-strong)] hover:border-[var(--text)] surface-subtle'}"
    ondragover={(e) => {
      e.preventDefault();
      dragging = true;
    }}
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
      Drop files here or click to browse
    </p>
    <p class="text-xs text-[var(--text-muted)] mt-1.5 max-w-md mx-auto">
      Or press <kbd class="px-1.5 py-0.5 rounded surface font-mono text-[11px]">Cmd/Ctrl + V</kbd> to paste a screenshot or CSV.
    </p>

    <div class="mt-4 flex flex-wrap items-center justify-center gap-2 text-[11px] text-[var(--text-faint)]">
      <span class="inline-flex items-center gap-1 px-2.5 py-1 rounded-full surface">
        <FileText class="w-3 h-3" /> BofA · Chase · SBI · ICICI
      </span>
      <span class="inline-flex items-center gap-1 px-2.5 py-1 rounded-full surface">
        <TrendingUp class="w-3 h-3" /> Robinhood · Funds
      </span>
      <span class="inline-flex items-center gap-1 px-2.5 py-1 rounded-full surface">
        <ImageIcon class="w-3 h-3" /> Apple Pay · UPI
      </span>
      <span class="inline-flex items-center gap-1 px-2.5 py-1 rounded-full surface">
        <ClipboardPaste class="w-3 h-3" /> Paste
      </span>
    </div>
  </button>

  {#if processing}
    <div class="surface rounded-2xl p-5 space-y-2.5">
      <div class="flex items-center justify-between text-xs font-medium">
        <span class="truncate pr-3">{progressText || 'Extracting locally...'}</span>
        <span class="tabular text-[var(--text-muted)] shrink-0">{progressPct}%</span>
      </div>
      <div class="h-1.5 w-full rounded-full bg-[var(--bg-subtle)] overflow-hidden">
        <div
          class="h-full bg-[var(--accent)] rounded-full transition-[width] duration-200 ease-[var(--ease-out)]"
          style={`width: ${Math.max(8, progressPct)}%`}
        ></div>
      </div>
    </div>
  {/if}

  {#if error}
    <div class="text-xs text-[var(--danger)] bg-[var(--danger-soft)] px-4 py-3 rounded-xl">
      {error}
    </div>
  {/if}

  {#if toast}
    <div class="text-xs text-[var(--accent)] bg-[var(--accent-soft)] px-4 py-3 rounded-xl flex flex-wrap items-center justify-between gap-2 font-medium">
      <span class="inline-flex items-center gap-2">
        <Check class="w-4 h-4 shrink-0" />
        <span>{toast}</span>
      </span>
      {#if toastHasInvestments}
        <button
          type="button"
          class="inline-flex items-center gap-1 font-semibold underline hover:opacity-80"
          onclick={() => (vaultStore.activeModule = 'investments')}
        >
          View Investments
          <ArrowUpRight class="w-3.5 h-3.5" />
        </button>
      {/if}
    </div>
  {/if}

  <!-- Parsed Review & Confirm Studio -->
  {#if result}
    <div class="surface rounded-2xl overflow-hidden">
      <!-- Studio Header -->
      <div class="px-4 py-3.5 hairline-b flex flex-wrap items-center justify-between gap-3 bg-[var(--bg-subtle)]">
        <div class="min-w-0">
          <div class="text-sm font-semibold truncate">{result.kindLabel}</div>
          <div class="text-[11px] text-[var(--text-muted)]">
            {result.filename} · engine: <code class="font-mono">{result.engine}</code>
          </div>
        </div>

        <div class="flex flex-wrap items-center gap-2">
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
            class="btn-ghost px-2.5 py-1.5 text-xs inline-flex items-center gap-1"
            onclick={clearBatch}
          >
            <X class="w-3.5 h-3.5" />
            Clear Batch
          </button>

          <button
            type="button"
            class="btn-accent px-4 py-1.5 text-xs"
            onclick={commitImported}
          >
            Encrypt & Save ({reconciliation.totalToSave})
          </button>
        </div>
      </div>

      <!-- Pre-Save Reconciliation Summary Bar -->
      {#if drafts.length > 0 || activityDrafts.length > 0 || detectedAccounts.length > 0}
        <div class="grid grid-cols-2 lg:grid-cols-4 gap-px bg-[var(--border)] hairline-b">
          <div class="bg-[var(--bg-elevated)] px-4 py-3">
            <div class="text-[11px] font-medium text-[var(--text-muted)]">New to Save</div>
            <div class="mt-1 flex items-baseline gap-2">
              <span class="text-lg font-semibold tabular">{reconciliation.totalToSave}</span>
              {#if reconciliation.newActivityCount > 0}
                <span class="text-[11px] text-[var(--accent)] tabular font-medium">
                  {reconciliation.newActivityCount} brokerage
                </span>
              {/if}
              {#if reconciliation.holdingsToSave > 0}
                <span class="text-[11px] text-[var(--text-muted)] tabular">
                  +{reconciliation.holdingsToSave} holding{reconciliation.holdingsToSave === 1 ? '' : 's'}
                </span>
              {/if}
            </div>
            <div class="mt-0.5 text-[11px] text-[var(--text-muted)] tabular truncate">
              {#if drafts.length > 0}
                Out {formatMoney(reconciliation.newOutflow, displayCurrency)} · In {formatMoney(reconciliation.newInflow, displayCurrency)}
              {:else if activityDrafts.length > 0}
                {activitySummary.tickerCount} tickers · {activitySummary.firstDate} → {activitySummary.lastDate}
              {:else}
                Ready
              {/if}
            </div>
          </div>

          <div class="bg-[var(--bg-elevated)] px-4 py-3">
            <div class="text-[11px] font-medium text-[var(--text-muted)]">Already Saved</div>
            <div class="mt-1 text-lg font-semibold tabular {reconciliation.alreadySavedCount > 0 ? 'text-[var(--accent)]' : ''}">
              {reconciliation.alreadySavedCount}
            </div>
            <div class="mt-0.5 text-[11px] text-[var(--text-muted)]">
              {reconciliation.alreadySavedCount > 0 ? 'Skipped' : 'None'}
            </div>
          </div>

          <div class="bg-[var(--bg-elevated)] px-4 py-3">
            <div class="text-[11px] font-medium text-[var(--text-muted)]">Neutral Transfers</div>
            <div class="mt-1 text-lg font-semibold tabular">{reconciliation.neutralTransferCount}</div>
            <div class="mt-0.5 text-[11px] text-[var(--text-muted)] tabular truncate">
              {reconciliation.neutralTransferCount > 0
                ? `${formatMoney(reconciliation.neutralTransferVolume, displayCurrency)} skipped`
                : 'None'}
            </div>
          </div>

          <div class="bg-[var(--bg-elevated)] px-4 py-3">
            <div class="text-[11px] font-medium text-[var(--text-muted)]">Accounts</div>
            <div class="mt-1 text-lg font-semibold tabular">{detectedAccounts.length}</div>
            <div
              class="mt-0.5 text-[11px] text-[var(--text-muted)] truncate"
              title={detectedAccounts.map((a) => a.label).join(' · ')}
            >
              {detectedAccounts.length > 0
                ? detectedAccounts.map((a) => a.label).join(' · ')
                : `${fileBadges.length} file${fileBadges.length === 1 ? '' : 's'} parsed`}
            </div>
          </div>
        </div>
      {/if}

      {#if result.warnings.length > 0}
        <div class="px-4 py-2.5 text-xs text-[var(--warning)] hairline-b bg-[var(--warning-soft)] space-y-0.5">
          {#each result.warnings as w}
            <p>{w}</p>
          {/each}
        </div>
      {/if}

      {#if showRawText}
        <pre class="p-4 text-[11px] font-mono text-[var(--text-muted)] max-h-48 overflow-auto hairline-b whitespace-pre-wrap">{result.rawText}</pre>
      {/if}

      <!-- Transactions Draft Controls & Table -->
      {#if drafts.length > 0}
        <div class="px-4 py-2.5 hairline-b space-y-2.5 bg-[var(--bg-subtle)]/40">
          <!-- Row 1: Per-Account / Per-File Filter Pills + File Picker -->
          {#if detectedAccounts.length > 0 || fileBadges.length > 1}
            <div class="flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <div class="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  class="px-2.5 py-1 rounded-full font-medium transition-colors {sourceFilter === 'all'
                    ? 'bg-[var(--text)] text-[var(--bg)]'
                    : 'surface-subtle text-[var(--text-muted)] hover:text-[var(--text)]'}"
                  onclick={() => setSourceFilter('all')}
                >
                  All Files ({drafts.length})
                </button>

                {#each detectedAccounts as acc (acc.key)}
                  <button
                    type="button"
                    class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full font-medium transition-colors {sourceFilter === acc.key
                      ? 'bg-[var(--text)] text-[var(--bg)]'
                      : 'surface-subtle text-[var(--text-muted)] hover:text-[var(--text)]'}"
                    onclick={() => setSourceFilter(acc.key)}
                  >
                    {#if acc.color}
                      <span
                        class="w-1.5 h-1.5 rounded-full shrink-0"
                        style={`background-color: ${acc.color}`}
                      ></span>
                    {/if}
                    <span>{acc.label}</span>
                    <span class="tabular opacity-75">({acc.count})</span>
                  </button>
                {/each}

                {#each unattributedFiles as fb (fb.index)}
                  <button
                    type="button"
                    class="px-2.5 py-1 rounded-full font-medium transition-colors {sourceFilter === `file:${fb.index}`
                      ? 'bg-[var(--text)] text-[var(--bg)]'
                      : 'surface-subtle text-[var(--text-muted)] hover:text-[var(--text)]'}"
                    onclick={() => setSourceFilter(`file:${fb.index}`)}
                  >
                    {fb.filename} ({fb.count})
                  </button>
                {/each}
              </div>

              {#if fileBadges.length > 1}
                <select
                  aria-label="Filter by specific imported file"
                  class="input-clean py-1 px-2.5 text-[11px] max-w-[240px]"
                  value={sourceFilter.startsWith('file:') ? sourceFilter : 'all'}
                  onchange={(e) => setSourceFilter(e.currentTarget.value)}
                >
                  <option value="all">By file ({fileBadges.length})</option>
                  {#each fileBadges as fb (fb.index)}
                    <option value={`file:${fb.index}`}>
                      {fb.filename} ({fb.count}{fb.dupes > 0 ? `, ${fb.dupes} saved` : ''})
                    </option>
                  {/each}
                </select>
              {/if}
            </div>
          {/if}

          <!-- Row 2: Live Search Box + Status Segmented Pills -->
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="relative flex-1 min-w-[200px] max-w-md">
              <Search class="w-3.5 h-3.5 text-[var(--text-faint)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                aria-label="Search imported transactions"
                placeholder="Search merchant, category..."
                value={searchQuery}
                oninput={(e) => {
                  searchQuery = e.currentTarget.value;
                  visibleCount = PAGE_SIZE;
                }}
                class="input-clean w-full py-1.5 pl-8 pr-7 text-xs"
              />
              {#if searchQuery}
                <button
                  type="button"
                  aria-label="Clear search"
                  class="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--text-faint)] hover:text-[var(--text)]"
                  onclick={() => {
                    searchQuery = '';
                    visibleCount = PAGE_SIZE;
                  }}
                >
                  <X class="w-3.5 h-3.5" />
                </button>
              {/if}
            </div>

            <div class="flex flex-nowrap sm:flex-wrap overflow-x-auto no-scrollbar sm:overflow-visible items-center gap-1 rounded-full surface-subtle p-0.5 text-[11px] font-medium max-w-full">
              <button
                type="button"
                class="px-2.5 py-1 rounded-full shrink-0 transition-[background-color,color] duration-[120ms] ease-[var(--ease-out)] {reviewFilter === 'selected'
                  ? 'bg-[var(--bg-elevated)] text-[var(--text)] shadow-xs'
                  : 'text-[var(--text-muted)]'}"
                onclick={() => setReviewFilter('selected')}
              >
                Selected ({filterCounts.selected})
              </button>
              {#if filterCounts.review > 0}
                <button
                  type="button"
                  class="px-2.5 py-1 rounded-full shrink-0 inline-flex items-center gap-1.5 transition-[background-color,color] duration-[120ms] ease-[var(--ease-out)] {reviewFilter === 'review'
                    ? 'bg-[var(--bg-elevated)] text-[var(--text)] shadow-xs'
                    : 'text-[var(--text-muted)]'}"
                  onclick={() => setReviewFilter('review')}
                >
                  <span class="w-1.5 h-1.5 rounded-full bg-[var(--warning)] shrink-0"></span>
                  <span>Review ({filterCounts.review})</span>
                </button>
              {/if}
              <button
                type="button"
                class="px-2.5 py-1 rounded-full shrink-0 transition-[background-color,color] duration-[120ms] ease-[var(--ease-out)] {reviewFilter === 'other'
                  ? 'bg-[var(--bg-elevated)] text-[var(--text)] shadow-xs'
                  : 'text-[var(--text-muted)]'}"
                onclick={() => setReviewFilter('other')}
              >
                Other ({filterCounts.other})
              </button>
              <button
                type="button"
                class="px-2.5 py-1 rounded-full shrink-0 transition-[background-color,color] duration-[120ms] ease-[var(--ease-out)] {reviewFilter === 'saved'
                  ? 'bg-[var(--bg-elevated)] text-[var(--text)] shadow-xs'
                  : 'text-[var(--text-muted)]'}"
                onclick={() => setReviewFilter('saved')}
              >
                Saved ({filterCounts.saved})
              </button>
              <button
                type="button"
                class="px-2.5 py-1 rounded-full shrink-0 transition-[background-color,color] duration-[120ms] ease-[var(--ease-out)] {reviewFilter === 'all'
                  ? 'bg-[var(--bg-elevated)] text-[var(--text)] shadow-xs'
                  : 'text-[var(--text-muted)]'}"
                onclick={() => setReviewFilter('all')}
              >
                All ({filterCounts.all})
              </button>
            </div>
          </div>
        </div>

        <!-- Calm Inline Category Confirmation Strip -->
        {#if filterCounts.review > 0}
          <div class="px-4 py-2.5 hairline-b bg-[var(--warning-soft)] flex flex-wrap items-center justify-between gap-2 text-xs">
            <div class="flex items-center gap-2 min-w-0">
              <span class="w-2 h-2 rounded-full bg-[var(--warning)] shrink-0"></span>
              <span class="text-[var(--text)]">
                <strong class="tabular font-semibold">{filterCounts.review}</strong>
                transaction{filterCounts.review === 1 ? '' : 's'} need a quick category check
              </span>
            </div>

            <div class="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                class="surface px-3 py-1 min-h-[32px] rounded-full text-[11px] font-medium hover:border-[var(--text)] transition-colors"
                onclick={() => setReviewFilter('review')}
              >
                Review ({filterCounts.review})
              </button>
              <button
                type="button"
                class="btn-ghost px-2.5 py-1 min-h-[32px] text-[11px] font-medium"
                onclick={confirmAllSuggestions}
              >
                Confirm all suggestions
              </button>
            </div>
          </div>
        {/if}

        <!-- 1-Click Batch Merchant Propagation Inline Strip -->
        {#if batchRulePrompt}
          <div class="px-4 py-2.5 hairline-b bg-[var(--accent-soft)] flex flex-wrap items-center justify-between gap-2.5 text-xs">
            <div class="flex items-center gap-2 min-w-0">
              <Sparkles class="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
              <span class="truncate">
                Apply <strong class="font-semibold">{batchRulePrompt.bucketLabel}</strong> to
                <strong class="tabular">{batchRulePrompt.otherCount}</strong> other
                '<span class="font-medium">{batchRulePrompt.merchantLabel}</span>'?
              </span>
            </div>

            <div class="flex flex-wrap items-center gap-2 shrink-0">
              <label class="inline-flex items-center gap-1.5 text-[11px] text-[var(--text-muted)] cursor-pointer">
                <input
                  type="checkbox"
                  bind:checked={batchRulePrompt.learnRule}
                  class="accent-[var(--accent)]"
                />
                Save rule
              </label>
              <button
                type="button"
                class="btn-accent px-3 py-1 text-[11px]"
                onclick={applyBatchMerchantRule}
              >
                Apply to all
              </button>
              <button
                type="button"
                class="btn-ghost px-2.5 py-1 text-[11px]"
                onclick={() => (batchRulePrompt = null)}
              >
                Dismiss
              </button>
            </div>
          </div>
        {/if}

        <!-- Paginated Draft Rows (max 60 mounted initially for smooth desktop & iOS Safari perf) -->
        {#if visibleDrafts.length > 0}
          <div class="divide-y divide-[var(--border)]">
            {#each visibleDrafts as tx (tx._uid)}
              <div class="px-4 py-3 sm:py-2.5 {tx.alreadyImported ? 'opacity-45' : ''}">
                <div class="grid grid-cols-12 sm:flex sm:flex-nowrap items-center gap-2 text-xs">
                  <div class="col-span-12 flex items-center gap-2 sm:contents">
                    <input
                      type="checkbox"
                      bind:checked={tx.selected}
                      disabled={tx.alreadyImported}
                      title={tx.alreadyImported
                        ? 'Already in your vault — skipped to prevent duplicates'
                        : 'Include transaction'}
                      class="accent-[var(--accent)] w-4 h-4 shrink-0"
                    />
                    {#if tx.alreadyImported}
                      <span class="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-[var(--bg-subtle)] text-[var(--text-muted)] shrink-0">
                        Saved
                      </span>
                    {:else if tx._replacesPendingId}
                      <span class="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-[var(--accent-soft)] text-[var(--accent)] shrink-0">
                        Updates pending
                      </span>
                    {:else if tx._reconcilesTxId}
                      <span class="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-[var(--accent-soft)] text-[var(--accent)] shrink-0">
                        Matches UPI ref
                      </span>
                    {:else if tx.status === 'pending'}
                      <span class="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-[var(--warning-soft)] text-[var(--warning)] shrink-0">
                        Pending
                      </span>
                    {/if}
                    <input
                      type="text"
                      bind:value={tx.merchant}
                      title={tx.note ? `${tx._accountLabel} · ${tx.note}` : tx._accountLabel}
                      class="input-clean py-1.5 px-2.5 text-xs flex-1 min-w-0 sm:min-w-[160px] font-medium sm:order-3"
                    />
                  </div>
                  <div class="col-span-12 grid grid-cols-12 gap-2 sm:contents">
                    <input
                      type="date"
                      bind:value={tx.date}
                      class="input-clean py-1.5 px-2 text-xs col-span-6 sm:w-[132px] sm:shrink-0 tabular sm:order-2"
                    />
                    <select
                      bind:value={tx.bucketId}
                      onchange={() => handleDraftBucketChange(tx)}
                      class="input-clean py-1.5 px-2 text-xs col-span-6 sm:w-[148px] sm:shrink-0 sm:order-4"
                    >
                      {#each bucketOptions as opt (opt.id)}
                        <option value={opt.id}>{opt.label}</option>
                      {/each}
                    </select>
                  </div>
                  <div class="col-span-12 grid grid-cols-12 gap-2 sm:contents">
                    <select
                      bind:value={tx.currency}
                      class="input-clean py-1.5 px-1.5 text-xs col-span-3 sm:w-[54px] sm:shrink-0 sm:order-5"
                    >
                      <option value="INR">₹</option>
                      <option value="USD">$</option>
                    </select>
                    <input
                      type="number"
                      inputmode="decimal"
                      step="0.01"
                      bind:value={tx.amount}
                      class="input-clean py-1.5 px-2.5 text-xs col-span-6 sm:w-[104px] sm:shrink-0 text-right font-semibold tabular sm:order-6"
                    />
                    <select
                      bind:value={tx.direction}
                      onchange={() => {
                        if (tx.direction === 'credit') {
                          tx.reimbursement = undefined;
                          tx._owedEditorOpen = false;
                        } else {
                          tx._settlesReimbursementTxId = undefined;
                        }
                      }}
                      class="input-clean py-1.5 px-2 text-xs col-span-3 sm:w-[72px] sm:shrink-0 sm:order-7"
                    >
                      <option value="debit">Out</option>
                      <option value="credit">In</option>
                    </select>
                  </div>
                </div>

                {#if tx.needsCategoryReview && !tx.alreadyImported}
                  <div class="mt-2 sm:mt-1.5 sm:pl-6 flex flex-wrap items-center gap-1.5 text-[11px]">
                    <span class="inline-flex items-center gap-1.5 text-[var(--text-muted)] mr-1 max-w-full">
                      <span class="w-1.5 h-1.5 rounded-full bg-[var(--warning)] shrink-0"></span>
                      <span class="leading-snug">{tx.suggestionReason || 'Confirm category'}</span>
                    </span>
                    <button
                      type="button"
                      class="min-h-[32px] px-2.5 py-1 rounded-full font-medium inline-flex items-center gap-1 bg-[var(--accent-soft)] text-[var(--accent)] border border-[var(--accent)]/25 hover:border-[var(--accent)] transition-colors"
                      onclick={() => confirmSuggestedBucket(tx)}
                    >
                      <Check class="w-3 h-3 shrink-0" />
                      <span>Confirm {getShortBucketLabel(getConfirmTarget(tx))}</span>
                    </button>
                    {#each getAltBuckets(tx) as altId (altId)}
                      <button
                        type="button"
                        class="min-h-[32px] px-2.5 py-1 rounded-full font-medium surface-subtle text-[var(--text-muted)] hover:text-[var(--text)] border border-[var(--border)] transition-colors"
                        onclick={() => pickAlternativeBucket(tx, altId)}
                      >
                        {getShortBucketLabel(altId)}
                      </button>
                    {/each}
                  </div>
                {/if}

                {#if !tx.alreadyImported && tx.direction === 'credit' && tx._suggestedReimbursement}
                  <div class="mt-2 sm:mt-1.5 sm:pl-6 flex flex-wrap items-center gap-2 text-[11px]">
                    {#if tx._settlesReimbursementTxId}
                      <span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[var(--accent-soft)] text-[var(--accent)] font-medium tabular">
                        <Check class="w-3 h-3 shrink-0" />
                        Will settle {tx._suggestedReimbursement.counterparty}'s {formatMoney(tx._suggestedReimbursement.remainingOwed, tx._suggestedReimbursement.currency)}
                      </span>
                      <button
                        type="button"
                        class="btn-ghost px-2 py-1 text-[11px] text-[var(--text-muted)] hover:text-[var(--text)]"
                        onclick={() => unlinkDraftPayback(tx)}
                      >
                        Undo
                      </button>
                    {:else}
                      <span class="inline-flex items-center gap-1.5 text-[var(--text-muted)] tabular">
                        <HandCoins class="w-3.5 h-3.5 text-[var(--warning)] shrink-0" />
                        <span>
                          Looks like payback from <strong class="text-[var(--text)] font-medium">{tx._suggestedReimbursement.counterparty}</strong>
                          ({tx._suggestedReimbursement.merchant}, {formatMoney(tx._suggestedReimbursement.remainingOwed, tx._suggestedReimbursement.currency)})
                        </span>
                      </span>
                      <button
                        type="button"
                        class="min-h-[28px] px-2.5 py-1 rounded-full bg-[var(--accent-soft)] text-[var(--accent)] font-semibold hover:opacity-90 transition-opacity"
                        onclick={() => linkDraftAsPayback(tx)}
                      >
                        Settle {tx._suggestedReimbursement.counterparty}
                      </button>
                    {/if}
                  </div>
                {/if}

                {#if !tx.alreadyImported && tx.direction === 'debit'}
                  <div class="mt-1.5 sm:pl-6 flex flex-wrap items-center gap-2 text-[11px]">
                    <button
                      type="button"
                      class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full font-medium transition-colors tabular {tx.reimbursement
                        ? 'bg-[var(--warning-soft)] text-[var(--warning)]'
                        : 'text-[var(--text-faint)] hover:text-[var(--text-muted)] hover:bg-[var(--bg-subtle)]'}"
                      onclick={() => toggleDraftOwedEditor(tx)}
                    >
                      <HandCoins class="w-3 h-3 shrink-0" />
                      {#if tx.reimbursement}
                        Owed {formatMoney(tx.reimbursement.owedAmount, tx.currency)} · {tx.reimbursement.counterparty}
                      {:else}
                        Owed?
                      {/if}
                    </button>
                  </div>

                  {#if tx._owedEditorOpen}
                    <div class="mt-2 sm:ml-6 surface-subtle rounded-xl p-2.5 space-y-2 text-[11px]">
                      {#if knownCounterparties.length > 0}
                        <div class="flex flex-wrap items-center gap-1">
                          {#each knownCounterparties as person (person)}
                            <button
                              type="button"
                              class="px-2 py-0.5 rounded-full font-medium transition-colors {(tx._owedByInput ?? '').trim().toLowerCase() === person.toLowerCase()
                                ? 'bg-[var(--text)] text-[var(--bg)]'
                                : 'surface text-[var(--text-muted)] hover:text-[var(--text)]'}"
                              onclick={() => (tx._owedByInput = person)}
                            >
                              {person}
                            </button>
                          {/each}
                        </div>
                      {/if}
                      <div class="flex flex-wrap items-center gap-2">
                        <input
                          type="text"
                          class="input-clean py-1 px-2 text-xs flex-1 min-w-[120px]"
                          placeholder="Who owes you?"
                          aria-label="Who owes you"
                          bind:value={tx._owedByInput}
                        />
                        <input
                          type="number"
                          inputmode="decimal"
                          step="0.01"
                          min="0.01"
                          max={tx.amount}
                          class="input-clean py-1 px-2 text-xs w-[96px] text-right tabular font-semibold"
                          aria-label="Owed amount"
                          bind:value={tx._owedAmountInput}
                        />
                        <button
                          type="button"
                          class="btn-accent px-2.5 py-1 text-[11px]"
                          onclick={() => saveDraftReimbursement(tx)}
                        >
                          Save
                        </button>
                        {#if tx.reimbursement}
                          <button
                            type="button"
                            class="btn-ghost px-2 py-1 text-[11px] text-[var(--text-muted)] hover:text-[var(--danger)]"
                            onclick={() => clearDraftReimbursement(tx)}
                          >
                            Remove
                          </button>
                        {:else}
                          <button
                            type="button"
                            class="btn-ghost px-2 py-1 text-[11px] text-[var(--text-muted)]"
                            onclick={() => (tx._owedEditorOpen = false)}
                          >
                            Cancel
                          </button>
                        {/if}
                      </div>
                    </div>
                  {/if}
                {/if}
              </div>
            {/each}
          </div>

          <!-- Smart Batch Pagination Controls -->
          {#if filteredDrafts.length > PAGE_SIZE || remainingCount > 0}
            <div class="px-4 py-3 hairline-t bg-[var(--bg-subtle)]/50 flex flex-wrap items-center justify-between gap-2 text-xs">
              <span class="text-[var(--text-muted)] tabular">
                Showing <strong class="text-[var(--text)]">{visibleDrafts.length}</strong> of
                <strong class="text-[var(--text)]">{filteredDrafts.length}</strong>
              </span>

              <div class="flex items-center gap-2">
                {#if remainingCount > 0}
                  <button
                    type="button"
                    class="surface px-3 py-1 rounded-full text-xs font-medium hover:border-[var(--text)] transition-colors"
                    onclick={() => (visibleCount += PAGE_SIZE)}
                  >
                    Show {Math.min(PAGE_SIZE, remainingCount)} more
                  </button>
                  <button
                    type="button"
                    class="btn-ghost px-3 py-1 text-xs font-medium"
                    onclick={() => (visibleCount = filteredDrafts.length)}
                  >
                    Show all
                  </button>
                {:else}
                  <button
                    type="button"
                    class="btn-ghost px-3 py-1 text-xs font-medium"
                    onclick={() => (visibleCount = PAGE_SIZE)}
                  >
                    Show first {PAGE_SIZE}
                  </button>
                {/if}
              </div>
            </div>
          {/if}
        {:else}
          <div class="px-4 py-8 text-center text-xs text-[var(--text-muted)]">
            No matching transactions.
            {#if searchQuery || sourceFilter !== 'all' || reviewFilter !== 'all'}
              <button
                type="button"
                class="ml-1.5 underline text-[var(--text)] font-medium"
                onclick={() => {
                  searchQuery = '';
                  sourceFilter = 'all';
                  reviewFilter = 'all';
                  visibleCount = PAGE_SIZE;
                }}
              >
                Reset filters
              </button>
            {/if}
          </div>
        {/if}
      {/if}

      <!-- Brokerage / Investment Activity Draft Table -->
      {#if activityDrafts.length > 0}
        <div class="{drafts.length > 0 ? 'hairline-t' : ''}">
          <div class="px-4 py-3 hairline-b bg-[var(--bg-subtle)]/40 space-y-2.5">
            <div class="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div class="flex flex-wrap items-center gap-1.5">
                <span class="inline-flex items-center gap-1.5 font-semibold text-[var(--text)] mr-1">
                  <TrendingUp class="w-3.5 h-3.5 text-[var(--accent)]" />
                  Brokerage Activity
                </span>
                {#each [
                  ['all', `All (${activitySummary.total})`],
                  ['buy', `Buys (${activitySummary.buys})`],
                  ['sell', `Sells (${activitySummary.sells})`],
                  ['deposit', `Deposits (${activitySummary.deposits})`],
                  ['dividend', `Dividends (${activitySummary.dividends})`],
                  ['fee', `Fees (${activitySummary.fees})`],
                ] as [k, lbl] (k)}
                  <button
                    type="button"
                    class="px-2.5 py-0.5 rounded-full text-[11px] font-medium transition-colors {activityKindFilter === k
                      ? 'bg-[var(--text)] text-[var(--bg)]'
                      : 'surface-subtle text-[var(--text-muted)] hover:text-[var(--text)]'}"
                    onclick={() => {
                      activityKindFilter = k;
                      activityVisibleCount = PAGE_SIZE;
                    }}
                  >
                    {lbl}
                  </button>
                {/each}
              </div>

              <div class="flex items-center gap-1 rounded-full surface-subtle p-0.5 text-[11px] font-medium">
                <button
                  type="button"
                  class="px-2.5 py-1 rounded-full transition-[background-color,color] duration-[120ms] ease-[var(--ease-out)] {activityFilter === 'selected'
                    ? 'bg-[var(--bg-elevated)] text-[var(--text)] shadow-xs'
                    : 'text-[var(--text-muted)]'}"
                  onclick={() => {
                    activityFilter = 'selected';
                    activityVisibleCount = PAGE_SIZE;
                  }}
                >
                  New ({activitySummary.selected})
                </button>
                <button
                  type="button"
                  class="px-2.5 py-1 rounded-full transition-[background-color,color] duration-[120ms] ease-[var(--ease-out)] {activityFilter === 'saved'
                    ? 'bg-[var(--bg-elevated)] text-[var(--text)] shadow-xs'
                    : 'text-[var(--text-muted)]'}"
                  onclick={() => {
                    activityFilter = 'saved';
                    activityVisibleCount = PAGE_SIZE;
                  }}
                >
                  Saved ({activitySummary.saved})
                </button>
                <button
                  type="button"
                  class="px-2.5 py-1 rounded-full transition-[background-color,color] duration-[120ms] ease-[var(--ease-out)] {activityFilter === 'all'
                    ? 'bg-[var(--bg-elevated)] text-[var(--text)] shadow-xs'
                    : 'text-[var(--text-muted)]'}"
                  onclick={() => {
                    activityFilter = 'all';
                    activityVisibleCount = PAGE_SIZE;
                  }}
                >
                  All ({activitySummary.total})
                </button>
              </div>
            </div>

            <div class="flex flex-wrap items-center justify-between gap-2.5">
              <div class="relative flex-1 min-w-[200px] max-w-md">
                <Search class="w-3.5 h-3.5 text-[var(--text-faint)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  aria-label="Search brokerage activity rows"
                  placeholder="Search ticker, security, code, date..."
                  value={activitySearch}
                  oninput={(e) => {
                    activitySearch = e.currentTarget.value;
                    activityVisibleCount = PAGE_SIZE;
                  }}
                  class="input-clean w-full py-1.5 pl-8 pr-7 text-xs"
                />
                {#if activitySearch}
                  <button
                    type="button"
                    aria-label="Clear brokerage search"
                    class="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--text-faint)] hover:text-[var(--text)]"
                    onclick={() => {
                      activitySearch = '';
                      activityVisibleCount = PAGE_SIZE;
                    }}
                  >
                    <X class="w-3.5 h-3.5" />
                  </button>
                {/if}
              </div>

              {#if hasCustomPortfolioActivities}
                <div class="flex flex-wrap items-center gap-1.5 text-[11px]">
                  <span class="text-[var(--text-muted)] font-medium">Portfolio:</span>
                  <input
                    type="text"
                    class="input-clean py-1 px-2 text-xs w-[150px]"
                    aria-label="Portfolio name"
                    value={activityPortfolioName}
                    onchange={(e) => applyPortfolioNameToDrafts(e.currentTarget.value)}
                  />
                  {#each existingCustomPortfolios as pName (pName)}
                    <button
                      type="button"
                      class="px-2 py-0.5 rounded-full font-medium transition-colors {activityPortfolioName.toLowerCase() === pName.toLowerCase()
                        ? 'bg-[var(--text)] text-[var(--bg)]'
                        : 'surface text-[var(--text-muted)] hover:text-[var(--text)]'}"
                      onclick={() => applyPortfolioNameToDrafts(pName)}
                    >
                      {pName}
                    </button>
                  {/each}
                </div>
              {/if}
            </div>
          </div>

          {#if visibleActivities.length > 0}
            <div class="hidden sm:flex items-center gap-2.5 px-4 py-1.5 hairline-b bg-[var(--bg-subtle)]/50 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-faint)]">
              <div class="flex items-center gap-2 flex-1 min-w-0">
                <span class="w-4 shrink-0"></span>
                <span class="w-[84px] shrink-0">Date</span>
                <span class="w-[46px] shrink-0">Type</span>
                <span class="w-[64px] shrink-0">Symbol</span>
                <span class="flex-1 min-w-0">Security</span>
              </div>
              <div class="flex items-center justify-end gap-2.5 shrink-0">
                <span class="w-[90px] text-right shrink-0">Shares</span>
                <span class="w-[76px] text-right shrink-0 hidden md:inline">Avg Price</span>
                <span class="w-[96px] text-right shrink-0">Total Paid</span>
                <span class="w-6 shrink-0"></span>
              </div>
            </div>
            <div class="divide-y divide-[var(--border)]">
              {#each visibleActivities as act (act._uid)}
                <div class="px-4 py-3 sm:py-2.5 text-xs {act.alreadyImported ? 'opacity-45' : ''}">
                  <div class="flex flex-col sm:flex-row sm:items-center gap-1.5 sm:gap-2.5">
                    <div class="flex items-center justify-between gap-2 sm:flex-1 sm:min-w-0">
                      <div class="flex items-center gap-2 min-w-0">
                        <input
                          type="checkbox"
                          bind:checked={act.selected}
                          disabled={act.alreadyImported}
                          title={act.alreadyImported
                            ? 'Already in your vault — skipped to prevent duplicates'
                            : 'Include brokerage activity event'}
                          class="accent-[var(--accent)] w-4 h-4 shrink-0"
                        />
                        {#if act.alreadyImported}
                          <span class="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-[var(--bg-subtle)] text-[var(--text-muted)] shrink-0">
                            Saved
                          </span>
                        {/if}
                        <span class="hidden sm:inline tabular text-[var(--text-muted)] w-[84px] shrink-0">{act.date}</span>
                        <span
                          class="text-[10px] font-semibold uppercase tracking-wide px-2 py-0.5 rounded-full shrink-0 {act.kind === 'buy'
                            ? 'bg-[var(--info-soft)] text-[var(--info)]'
                            : act.kind === 'sell'
                              ? 'bg-[var(--warning-soft)] text-[var(--warning)]'
                              : act.kind === 'dividend'
                                ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                                : act.kind === 'deposit'
                                  ? 'bg-[var(--fixed-soft)] text-[var(--fixed)]'
                                  : act.kind === 'fee' || act.kind === 'divtax'
                                    ? 'bg-[var(--danger-soft)] text-[var(--danger)]'
                                    : 'surface-subtle text-[var(--text-muted)]'}"
                        >
                          {act.transCode}
                        </span>
                        <span class="font-semibold sm:w-[64px] shrink-0 truncate">
                          {act.ticker || '—'}
                        </span>
                        <span class="text-[var(--text-muted)] flex-1 min-w-0 truncate" title={act.name}>
                          {act.name}
                        </span>
                      </div>
                      <span
                        class="sm:hidden tabular font-semibold shrink-0 {act.amount >= 0
                          ? 'text-[var(--accent)]'
                          : 'text-[var(--text)]'}"
                      >
                        {act.amount > 0 ? '+' : ''}{formatMoney(act.amount, act.currency)}
                      </span>
                    </div>

                    <div class="flex items-center justify-between sm:justify-end gap-2.5 pl-6 sm:pl-0 shrink-0 tabular text-[11px] sm:text-xs text-[var(--text-muted)]">
                      <span class="sm:hidden">{act.date}</span>
                      <span class="sm:w-[90px] sm:text-right shrink-0">
                        {act.quantity > 0 ? `${act.quantity.toLocaleString('en-US', { maximumFractionDigits: 4 })} sh` : '—'}
                      </span>
                      <span class="sm:w-[76px] sm:text-right shrink-0 hidden md:inline">
                        {act.price !== undefined ? formatMoney(act.price, act.currency) : '—'}
                      </span>
                      <span
                        class="hidden sm:inline font-semibold w-[96px] text-right shrink-0 {act.amount >= 0
                          ? 'text-[var(--accent)]'
                          : 'text-[var(--text)]'}"
                      >
                        {act.amount > 0 ? '+' : ''}{formatMoney(act.amount, act.currency)}
                      </span>
                      {#if !act.alreadyImported}
                        <button
                          type="button"
                          class="btn-ghost p-1 text-[var(--text-faint)] hover:text-[var(--text)]"
                          onclick={() => toggleActivityEditor(act)}
                          aria-label={`Edit ${act.ticker}`}
                          title="Edit trade row"
                        >
                          <Pencil class="w-3.5 h-3.5" />
                        </button>
                      {/if}
                    </div>
                  </div>

                  {#if (act.costInr || act.needsReviewNote) && !act._editing}
                    <div class="mt-1.5 pl-6 flex flex-wrap items-center gap-2 text-[11px] tabular">
                      {#if act.costInr}
                        <span class="px-2 py-0.5 rounded-full surface-subtle text-[var(--text-muted)]">
                          {formatMoney(act.costInr, 'INR', { decimals: 0 })}{act.fxRate ? ` @ ${act.fxRate.toFixed(2)}` : ''}
                        </span>
                      {/if}
                      {#if act.needsReviewNote}
                        <span class="px-2 py-0.5 rounded-full bg-[var(--warning-soft)] text-[var(--warning)] font-medium">
                          {act.needsReviewNote}
                        </span>
                      {/if}
                    </div>
                  {/if}

                  {#if act._editing}
                    <div class="mt-2.5 ml-6 surface-subtle rounded-xl p-3 grid grid-cols-2 sm:grid-cols-6 gap-2 text-[11px]">
                      <input type="date" class="input-clean py-1 px-2 text-xs tabular" aria-label="Trade date" bind:value={act.date} />
                      <select class="input-clean py-1 px-2 text-xs" aria-label="Trade action" bind:value={act.kind}>
                        <option value="buy">Buy</option>
                        <option value="sell">Sell</option>
                      </select>
                      <input type="text" class="input-clean py-1 px-2 text-xs uppercase" aria-label="Ticker symbol" bind:value={act.ticker} />
                      <input
                        type="number"
                        inputmode="decimal"
                        step="0.01"
                        class="input-clean py-1 px-2 text-xs text-right tabular"
                        placeholder="Total paid"
                        aria-label="Total paid"
                        value={act._editPaid}
                        oninput={(e) => onEditActPaid(act, e.currentTarget.value)}
                      />
                      <input
                        type="number"
                        inputmode="decimal"
                        step="0.0001"
                        class="input-clean py-1 px-2 text-xs text-right tabular"
                        placeholder="Buy price"
                        aria-label="Buy price"
                        value={act._editPrice}
                        oninput={(e) => onEditActPrice(act, e.currentTarget.value)}
                      />
                      <input
                        type="number"
                        inputmode="decimal"
                        step="0.000001"
                        class="input-clean py-1 px-2 text-xs text-right tabular"
                        placeholder="Shares"
                        aria-label="Shares"
                        value={act._editShares}
                        oninput={(e) => onEditActShares(act, e.currentTarget.value)}
                      />
                      {#if act.currency === 'USD'}
                        <input
                          type="number"
                          inputmode="decimal"
                          step="0.0001"
                          class="input-clean py-1 px-2 text-xs text-right tabular col-span-1 sm:col-span-2"
                          placeholder="USD-INR rate (opt)"
                          aria-label="USD-INR rate"
                          value={act._editFxRate}
                          oninput={(e) => onEditActFx(act, e.currentTarget.value)}
                        />
                        <input
                          type="number"
                          inputmode="decimal"
                          step="0.01"
                          class="input-clean py-1 px-2 text-xs text-right tabular col-span-1 sm:col-span-2"
                          placeholder="INR paid (opt)"
                          aria-label="INR paid"
                          value={act._editCostInr}
                          oninput={(e) => onEditActInr(act, e.currentTarget.value)}
                        />
                      {/if}
                      <button
                        type="button"
                        class="btn-accent py-1 px-3 text-xs col-span-2 sm:col-span-2"
                        onclick={() => finishActivityEdit(act)}
                      >
                        Done
                      </button>
                    </div>
                  {/if}
                </div>
              {/each}
            </div>

            {#if filteredActivities.length > PAGE_SIZE || remainingActivities > 0}
              <div class="px-4 py-3 hairline-t bg-[var(--bg-subtle)]/50 flex flex-wrap items-center justify-between gap-2 text-xs">
                <span class="text-[var(--text-muted)] tabular">
                  Showing <strong class="text-[var(--text)]">{visibleActivities.length}</strong> of
                  <strong class="text-[var(--text)]">{filteredActivities.length}</strong> brokerage events
                </span>
                <div class="flex items-center gap-2">
                  {#if remainingActivities > 0}
                    <button
                      type="button"
                      class="surface px-3 py-1 rounded-full text-xs font-medium hover:border-[var(--text)] transition-colors"
                      onclick={() => (activityVisibleCount += PAGE_SIZE)}
                    >
                      Show {Math.min(PAGE_SIZE, remainingActivities)} more
                    </button>
                    <button
                      type="button"
                      class="btn-ghost px-3 py-1 text-xs font-medium"
                      onclick={() => (activityVisibleCount = filteredActivities.length)}
                    >
                      Show all
                    </button>
                  {:else}
                    <button
                      type="button"
                      class="btn-ghost px-3 py-1 text-xs font-medium"
                      onclick={() => (activityVisibleCount = PAGE_SIZE)}
                    >
                      Show first {PAGE_SIZE}
                    </button>
                  {/if}
                </div>
              </div>
            {/if}
          {:else}
            <div class="px-4 py-8 text-center text-xs text-[var(--text-muted)]">
              No matching brokerage rows.
            </div>
          {/if}
        </div>
      {/if}

      <!-- Investment Holdings Draft Table -->
      {#if result.holdings.length > 0}
        <div class="divide-y divide-[var(--border)] {drafts.length > 0 || activityDrafts.length > 0 ? 'hairline-t' : ''}">
          {#each result.holdings as h}
            <div class="px-4 py-3 grid grid-cols-12 gap-2 items-center text-xs">
              <div class="col-span-12 flex items-center gap-2 sm:contents">
                <div class="sm:col-span-1 shrink-0 flex items-center">
                  <input type="checkbox" bind:checked={h.selected} class="accent-[var(--accent)] w-4 h-4" />
                </div>
                <input
                  type="text"
                  bind:value={h.symbol}
                  aria-label="Symbol"
                  class="input-clean py-1.5 sm:py-1 px-2 text-xs w-24 sm:w-auto sm:col-span-2 font-semibold uppercase"
                />
                <input
                  type="text"
                  bind:value={h.name}
                  aria-label="Holding name"
                  class="input-clean py-1.5 sm:py-1 px-2 text-xs flex-1 min-w-0 sm:col-span-3"
                />
              </div>
              <select bind:value={h.assetClass} aria-label="Asset class" class="input-clean py-1.5 sm:py-1 px-2 text-xs col-span-4 sm:col-span-2">
                <option value="equity">Equity</option>
                <option value="mutual_fund">Mutual Fund</option>
                <option value="etf">ETF</option>
                <option value="bond">Bond</option>
                <option value="crypto">Crypto</option>
                <option value="cash">Cash</option>
              </select>
              <input
                type="number"
                inputmode="decimal"
                step="0.0001"
                bind:value={h.quantity}
                aria-label="Quantity"
                class="input-clean py-1.5 sm:py-1 px-2 text-xs col-span-4 sm:col-span-2 text-right tabular"
              />
              <input
                type="number"
                inputmode="decimal"
                step="0.01"
                bind:value={h.marketValue}
                aria-label="Market value"
                class="input-clean py-1.5 sm:py-1 px-2 text-xs col-span-4 sm:col-span-2 text-right font-semibold tabular"
              />
            </div>
          {/each}
        </div>
      {/if}
    </div>
  {/if}
</div>
