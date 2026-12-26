<script lang="ts">
  import { ArrowUpRight, Plus, Trash2 } from 'lucide-svelte';
  import InteractiveChart, { type ChartPoint } from '../components/InteractiveChart.svelte';
  import type { Account, Currency, NetWorthAccount } from '../lib/types';
  import {
    buildInstitutionEcosystem,
    convertCurrency,
    formatMoney,
    resolveDateRange,
    summarizeNetWorth,
  } from '../lib/vault/analytics';
  import { vaultStore } from '../lib/vault/store.svelte';

  const prefs = $derived(vaultStore.vault.preferences);
  const currency = $derived(prefs.displayCurrency);
  const summary = $derived(
    summarizeNetWorth(
      vaultStore.vault.netWorthAccounts,
      vaultStore.vault.holdings,
      prefs,
      vaultStore.vault.accounts,
    ),
  );

  const ytdRange = $derived(resolveDateRange('ytd', prefs));
  const ytdTxs = $derived(
    vaultStore.vault.transactions.filter((t) => t.date >= ytdRange.start && t.date <= ytdRange.end),
  );
  const ecosystem = $derived(
    buildInstitutionEcosystem(
      vaultStore.vault.accounts,
      ytdTxs,
      vaultStore.vault.buckets,
      prefs,
    ),
  );

  function viewAccountActivity(accId: string) {
    vaultStore.selectedAccountId = accId;
    vaultStore.activeModule = 'expenses';
  }

  function updateAccountBalance(acc: Account, raw: string) {
    const val = Number(raw);
    if (!Number.isFinite(val) || val < 0) return;
    vaultStore.upsertAccount({
      ...acc,
      currentBalance: Math.round(val * 100) / 100,
      balanceAsOf: new Date().toISOString().slice(0, 10),
    });
  }

  let hovered = $state<ChartPoint | null>(null);
  let showForm = $state(false);
  let name = $state('');
  let kind = $state<'asset' | 'liability'>('asset');
  let category = $state<NetWorthAccount['category']>('bank');
  let balance = $state('');
  let accCurrency = $state<Currency>('INR');
  let institution = $state('');

  const chartPoints = $derived.by<ChartPoint[]>(() => {
    const hist = vaultStore.vault.netWorthHistory;
    if (hist.length === 0) {
      return [
        { label: 'Today', value: summary.netWorth },
        { label: 'Now', value: summary.netWorth },
      ];
    }
    const pts = hist.map((s) => ({
      label: s.date,
      value: vaultStore.snapshotValue(s.netWorthINR),
      sublabel: `Assets ${formatMoney(vaultStore.snapshotValue(s.totalAssetsINR), currency)} · Debt ${formatMoney(vaultStore.snapshotValue(s.totalLiabilitiesINR), currency)}`,
    }));
    if (pts.length === 1) {
      pts.push({ ...pts[0], label: 'Current' });
    }
    return pts;
  });

  const assets = $derived(vaultStore.vault.netWorthAccounts.filter((a) => a.kind === 'asset'));
  const liabilities = $derived(vaultStore.vault.netWorthAccounts.filter((a) => a.kind === 'liability'));

  function saveAccount(e: SubmitEvent) {
    e.preventDefault();
    const val = Number(balance);
    if (!name.trim() || !Number.isFinite(val) || val < 0) return;

    vaultStore.upsertNetWorthAccount({
      name: name.trim(),
      kind,
      category,
      balance: Math.round(val * 100) / 100,
      currency: accCurrency,
      institution: institution.trim() || undefined,
    });

    name = '';
    balance = '';
    institution = '';
    showForm = false;
  }
</script>

<div class="space-y-7">
  <section>
    <div class="flex flex-wrap items-end justify-between gap-4">
      <div>
        <div class="text-xs font-medium text-[var(--text-muted)]">
          {hovered ? hovered.label : 'Total Net Worth'}
        </div>
        <h1 class="text-4xl sm:text-[44px] font-semibold hero-num mt-1">
          {formatMoney(hovered ? hovered.value : summary.netWorth, currency)}
        </h1>
        <div class="mt-1.5 flex flex-wrap items-center gap-x-3 text-xs text-[var(--text-muted)] tabular">
          {#if hovered?.sublabel}
            <span class="text-[var(--text)] font-medium">{hovered.sublabel}</span>
          {:else}
            <span>Assets <strong class="text-[var(--text)]">{formatMoney(summary.assets, currency)}</strong></span>
            <span>·</span>
            <span>Liabilities <strong class="text-[var(--danger)]">{formatMoney(summary.liabilities, currency)}</strong></span>
          {/if}
        </div>
      </div>

      <button
        type="button"
        class="btn-primary px-3.5 py-2 text-xs inline-flex items-center gap-1.5"
        onclick={() => (showForm = !showForm)}
      >
        <Plus class="w-3.5 h-3.5" />
        Add Account
      </button>
    </div>

    <div class="mt-5">
      <InteractiveChart
        points={chartPoints}
        color="var(--accent)"
        height={150}
        onHover={(p) => (hovered = p)}
      />
    </div>
  </section>

  {#if showForm}
    <form onsubmit={saveAccount} class="surface rounded-2xl p-4 grid grid-cols-2 sm:grid-cols-6 gap-3">
      <input
        type="text"
        class="input-clean text-xs col-span-2"
        placeholder="Account name (SBI Savings, Chase Checking, Home Loan...)"
        bind:value={name}
        required
      />
      <select class="input-clean text-xs" bind:value={kind}>
        <option value="asset">Asset</option>
        <option value="liability">Liability</option>
      </select>
      <select class="input-clean text-xs" bind:value={category}>
        <option value="bank">Bank</option>
        <option value="cash">Cash</option>
        <option value="investment">Investment</option>
        <option value="property">Property</option>
        <option value="credit_card">Credit Card</option>
        <option value="loan">Loan</option>
        <option value="other">Other</option>
      </select>
      <select class="input-clean text-xs" bind:value={accCurrency}>
        <option value="INR">₹ INR</option>
        <option value="USD">$ USD</option>
      </select>
      <input
        type="number"
        step="0.01"
        min="0"
        class="input-clean text-xs tabular text-right"
        placeholder="Balance"
        bind:value={balance}
        required
      />
      <input
        type="text"
        class="input-clean text-xs col-span-2 sm:col-span-4"
        placeholder="Institution (optional)"
        bind:value={institution}
      />
      <button type="submit" class="btn-primary text-xs py-2 col-span-2">Save Account</button>
    </form>
  {/if}

  <!-- Institution Ecosystem Subsections (BofA · Chase · Robinhood) -->
  {#if ecosystem.length > 0}
    <section class="space-y-4">
      <div class="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 class="text-sm font-semibold tracking-tight">Your Financial Stack by Institution</h2>
          <p class="text-[11px] text-[var(--text-faint)] mt-0.5">
            Checking & Savings add to Assets · Credit Cards count as Liabilities · Internal transfers across institutions are neutral
          </p>
        </div>
        <span class="text-[11px] text-[var(--text-faint)]">Auto-synced from PDFs & CSVs</span>
      </div>

      <!-- Concise Net Worth Flow Legend -->
      <div class="grid grid-cols-2 lg:grid-cols-4 gap-2.5 text-[11px]">
        <div class="surface-subtle rounded-xl px-3 py-2.5">
          <div class="font-semibold text-[var(--accent)]">+ Net Worth Inflow</div>
          <div class="text-[var(--text-muted)] mt-0.5">Payroll, Expensify, Tax Refunds, Bank Interest</div>
        </div>
        <div class="surface-subtle rounded-xl px-3 py-2.5">
          <div class="font-semibold text-[var(--danger)]">− Net Worth Outflow</div>
          <div class="text-[var(--text-muted)] mt-0.5">Card & debit purchases, Car EMI, Rent, Outgoing Zelle</div>
        </div>
        <div class="surface-subtle rounded-xl px-3 py-2.5">
          <div class="font-semibold text-[#14B8A6]">→ Asset Reallocation</div>
          <div class="text-[var(--text-muted)] mt-0.5">Robinhood Brokerage deposits move Cash into Investments</div>
        </div>
        <div class="surface-subtle rounded-xl px-3 py-2.5">
          <div class="font-semibold text-[var(--text)]">⇄ Ecosystem Neutral</div>
          <div class="text-[var(--text-muted)] mt-0.5">BofA ↔ Chase transfers & Card bill payoffs (0 double-count)</div>
        </div>
      </div>

      <div class="space-y-4">
        {#each ecosystem as inst (inst.id)}
          <div class="surface rounded-2xl overflow-hidden">
            <div class="px-4 py-3 hairline-b bg-[var(--bg-subtle)] flex flex-wrap items-center justify-between gap-3">
              <div>
                <div class="flex items-center gap-2">
                  <span class="w-2.5 h-2.5 rounded-full shrink-0" style={`background:${inst.color}`}></span>
                  <h3 class="text-sm font-semibold tracking-tight">{inst.institution}</h3>
                  <span class="text-[10px] font-medium px-2 py-0.5 rounded-full surface text-[var(--text-muted)]">
                    {inst.accounts.length} {inst.accounts.length === 1 ? 'account' : 'accounts'}
                  </span>
                </div>
                <p class="text-[11px] text-[var(--text-muted)] mt-0.5">{inst.roleSummary}</p>
              </div>

              <div class="flex items-center gap-4 text-xs tabular">
                {#if inst.cashAssets > 0}
                  <div class="text-right">
                    <div class="text-[10px] text-[var(--text-faint)]">Cash</div>
                    <div class="font-semibold text-[var(--accent)]">{formatMoney(inst.cashAssets, currency)}</div>
                  </div>
                {/if}
                {#if inst.cardLiabilities > 0}
                  <div class="text-right">
                    <div class="text-[10px] text-[var(--text-faint)]">Card Owed</div>
                    <div class="font-semibold text-[var(--danger)]">-{formatMoney(inst.cardLiabilities, currency)}</div>
                  </div>
                {/if}
                <button
                  type="button"
                  class="btn-ghost px-2.5 py-1 text-[11px] inline-flex items-center gap-1 surface"
                  onclick={() => viewAccountActivity(inst.id)}
                >
                  Activity
                  <ArrowUpRight class="w-3 h-3" />
                </button>
              </div>
            </div>

            <div class="divide-y divide-[var(--border)]">
              {#each inst.accounts as acc (acc.id)}
                {@const isCard = acc.type === 'credit_card'}
                {@const util =
                  isCard && acc.creditLimit && typeof acc.currentBalance === 'number'
                    ? Math.min(100, (acc.currentBalance / acc.creditLimit) * 100)
                    : null}
                <div class="px-4 py-3 space-y-2">
                  <div class="flex items-center justify-between gap-3">
                    <div class="min-w-0">
                      <div class="flex items-center gap-2">
                        <span class="w-2 h-2 rounded-full shrink-0" style={`background:${acc.color}`}></span>
                        <span class="text-sm font-medium truncate">{acc.name}</span>
                        <span class="text-[10px] px-1.5 py-0.5 rounded surface-subtle text-[var(--text-muted)] capitalize">
                          {acc.type.replace('_', ' ')}
                        </span>
                      </div>
                      <div class="text-[11px] text-[var(--text-faint)] mt-0.5">
                        {#if isCard}
                          Liability · counts negatively toward net worth
                          {#if acc.statementCloseDay} · Closes {acc.statementCloseDay}th{/if}
                          {#if acc.creditLimit} · Limit {formatMoney(acc.creditLimit, acc.currency)}{/if}
                        {:else}
                          Liquid Cash Asset · counts positively toward net worth
                          {#if acc.balanceAsOf} · as of {acc.balanceAsOf}{/if}
                        {/if}
                      </div>
                    </div>
                    <div class="flex items-center gap-2 shrink-0">
                      <input
                        type="number"
                        step="0.01"
                        placeholder={isCard ? 'Owed' : 'Balance'}
                        class="input-clean w-24 py-1 px-2 text-xs text-right font-semibold tabular"
                        value={acc.currentBalance ?? ''}
                        onchange={(e) => updateAccountBalance(acc, e.currentTarget.value)}
                      />
                      <button
                        type="button"
                        class="btn-ghost p-1.5"
                        title="View transactions for this account"
                        onclick={() => viewAccountActivity(acc.id)}
                      >
                        <ArrowUpRight class="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                  {#if util !== null}
                    <div class="flex items-center gap-2">
                      <div class="flex-1 h-1.5 rounded-full bg-[var(--bg-subtle)] overflow-hidden">
                        <div
                          class="h-full rounded-full"
                          style={`width:${Math.max(2, util)}%; background:${util > 30 ? 'var(--danger)' : 'var(--accent)'}`}
                        ></div>
                      </div>
                      <span class="text-[10px] text-[var(--text-faint)] tabular">{util.toFixed(0)}% used</span>
                    </div>
                  {/if}
                </div>
              {/each}
            </div>
          </div>
        {/each}
      </div>
    </section>
  {/if}

  <div class="grid grid-cols-1 lg:grid-cols-2 gap-6">
    <!-- Assets -->
    <div class="space-y-3">
      <div class="flex items-center justify-between">
        <h2 class="text-sm font-semibold">Assets</h2>
        <span class="text-xs font-semibold tabular text-[var(--accent)]">
          {formatMoney(summary.assets, currency)}
        </span>
      </div>
      <div class="surface rounded-2xl divide-y divide-[var(--border)]">
        <!-- Live synced investments line -->
        <button
          type="button"
          class="w-full px-4 py-3.5 flex items-center justify-between text-left hover:bg-[var(--bg-subtle)] transition-colors rounded-t-2xl"
          onclick={() => (vaultStore.activeModule = 'investments')}
        >
          <div>
            <div class="text-sm font-medium">Investments Portfolio</div>
            <div class="text-[11px] text-[var(--text-muted)]">
              Auto-synced · {vaultStore.vault.holdings.length} holdings
            </div>
          </div>
          <div class="text-sm font-semibold tabular">
            {formatMoney(summary.investmentsValue, currency)}
          </div>
        </button>

        {#each assets as acc (acc.id)}
          <div class="px-4 py-3 flex items-center justify-between gap-3">
            <div class="min-w-0">
              <div class="text-sm font-medium truncate">{acc.name}</div>
              <div class="text-[11px] text-[var(--text-muted)] capitalize">
                {acc.category.replace('_', ' ')}{acc.institution ? ` · ${acc.institution}` : ''}
              </div>
            </div>
            <div class="flex items-center gap-2 shrink-0">
              <div class="text-right tabular">
                <div class="text-sm font-semibold">{formatMoney(acc.balance, acc.currency)}</div>
                {#if acc.currency !== currency}
                  <div class="text-[10px] text-[var(--text-faint)]">
                    ≈ {formatMoney(convertCurrency(acc.balance, acc.currency, currency, prefs.usdToInrRate), currency)}
                  </div>
                {/if}
              </div>
              <button
                type="button"
                class="btn-ghost p-1.5 hover:text-[var(--danger)]"
                onclick={() => vaultStore.deleteNetWorthAccount(acc.id)}
                aria-label="Delete asset"
              >
                <Trash2 class="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        {/each}
      </div>
    </div>

    <!-- Liabilities -->
    <div class="space-y-3">
      <div class="flex items-center justify-between">
        <h2 class="text-sm font-semibold">Liabilities</h2>
        <span class="text-xs font-semibold tabular text-[var(--danger)]">
          {formatMoney(summary.liabilities, currency)}
        </span>
      </div>
      {#if liabilities.length === 0}
        <div class="surface-subtle rounded-2xl p-6 text-center text-xs text-[var(--text-muted)]">
          No liabilities recorded. Add credit card balances or loans above to track net worth accurately.
        </div>
      {:else}
        <div class="surface rounded-2xl divide-y divide-[var(--border)]">
          {#each liabilities as acc (acc.id)}
            <div class="px-4 py-3 flex items-center justify-between gap-3">
              <div class="min-w-0">
                <div class="text-sm font-medium truncate">{acc.name}</div>
                <div class="text-[11px] text-[var(--text-muted)] capitalize">
                  {acc.category.replace('_', ' ')}{acc.institution ? ` · ${acc.institution}` : ''}
                </div>
              </div>
              <div class="flex items-center gap-2 shrink-0">
                <div class="text-right tabular">
                  <div class="text-sm font-semibold text-[var(--danger)]">
                    -{formatMoney(acc.balance, acc.currency)}
                  </div>
                </div>
                <button
                  type="button"
                  class="btn-ghost p-1.5 hover:text-[var(--danger)]"
                  onclick={() => vaultStore.deleteNetWorthAccount(acc.id)}
                  aria-label="Delete liability"
                >
                  <Trash2 class="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          {/each}
        </div>
      {/if}
    </div>
  </div>
</div>
