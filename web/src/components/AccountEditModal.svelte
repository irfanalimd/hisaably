<script lang="ts">
  import { AlertTriangle, Archive, GitMerge, Trash2, X } from 'lucide-svelte';
  import { swipeToDismiss } from '../lib/ui/sheetSwipe';
  import type { Account, AccountType, Currency } from '../lib/types';
  import { calculateLoanAmortization, formatMoney, parseISODate } from '../lib/vault/analytics';
  import { vaultStore } from '../lib/vault/store.svelte';

  const COLOR_SWATCHES = [
    '#10B981',
    '#0284C7',
    '#3B82F6',
    '#6366F1',
    '#8B5CF6',
    '#F59E0B',
    '#F97316',
    '#E31837',
    '#14B8A6',
    '#71717A',
  ];

  let {
    open = $bindable(false),
    account = null,
    presetType = 'checking',
  }: {
    open: boolean;
    account: Account | null;
    presetType?: AccountType;
  } = $props();

  let name = $state('');
  let institution = $state('');
  let type = $state<AccountType>('checking');
  let currency = $state<Currency>('USD');
  let last4 = $state('');
  let color = $state(COLOR_SWATCHES[0]);
  let currentBalance = $state('');
  let creditLimit = $state('');
  let statementCloseDay = $state('');
  let apr = $state('');
  let monthlyPayment = $state('');
  let originalPrincipal = $state('');
  let includeInNetWorth = $state(true);

  // Merge & danger-zone states
  let mergeTargetId = $state('');
  let confirmMerge = $state(false);
  let confirmDelete = $state(false);
  let formError = $state('');

  const isEditing = $derived(account !== null);

  const otherAccounts = $derived(
    account
      ? vaultStore.vault.accounts.filter((a) => a.id !== account.id && !a.archived)
      : [],
  );

  const linkedTxCount = $derived(
    account
      ? vaultStore.vault.transactions.filter((t) => t.accountId === account.id).length
      : 0,
  );

  const mergeTarget = $derived(
    otherAccounts.find((a) => a.id === mergeTargetId) ?? null,
  );

  const loanPreview = $derived.by(() => {
    if (type !== 'loan') return null;
    const bal = Number(currentBalance);
    const pmt = Number(monthlyPayment);
    const rate = Number(apr) || 0;
    const orig = Number(originalPrincipal);
    if (!Number.isFinite(bal) || bal <= 0 || !Number.isFinite(pmt) || pmt <= 0) return null;
    return calculateLoanAmortization(
      bal,
      rate,
      pmt,
      new Date(),
      Number.isFinite(orig) && orig > 0 ? orig : undefined,
    );
  });

  function formatPayoffMonth(iso: string): string {
    if (!iso) return '';
    return parseISODate(iso).toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
  }

  $effect(() => {
    if (open) {
      formError = '';
      confirmMerge = false;
      confirmDelete = false;
      mergeTargetId = '';

      if (account) {
        name = account.name;
        institution = account.institution;
        type = account.type;
        currency = account.currency;
        last4 = account.last4 ?? '';
        color = account.color || COLOR_SWATCHES[0];
        currentBalance =
          typeof account.currentBalance === 'number' ? String(account.currentBalance) : '';
        creditLimit = typeof account.creditLimit === 'number' ? String(account.creditLimit) : '';
        statementCloseDay =
          typeof account.statementCloseDay === 'number' ? String(account.statementCloseDay) : '';
        apr = typeof account.apr === 'number' ? String(account.apr) : '';
        monthlyPayment =
          typeof account.monthlyPayment === 'number' ? String(account.monthlyPayment) : '';
        originalPrincipal =
          typeof account.originalPrincipal === 'number' ? String(account.originalPrincipal) : '';
        includeInNetWorth = account.includeInNetWorth !== false;
      } else {
        const isLoanPreset = presetType === 'loan';
        name = isLoanPreset ? 'Car Loan / EMI' : '';
        institution = '';
        type = presetType;
        currency = vaultStore.vault.preferences.displayCurrency;
        last4 = '';
        color = isLoanPreset ? '#F59E0B' : COLOR_SWATCHES[0];
        currentBalance = '';
        creditLimit = '';
        statementCloseDay = '';
        apr = '';
        monthlyPayment = '';
        originalPrincipal = '';
        includeInNetWorth = true;
      }
    }
  });

  function parseOptionalNumber(raw: string): number | undefined {
    const trimmed = raw.trim();
    if (!trimmed) return undefined;
    const num = Number(trimmed);
    return Number.isFinite(num) && num >= 0 ? Math.round(num * 100) / 100 : undefined;
  }

  function handleSave(e: SubmitEvent) {
    e.preventDefault();
    const trimmedName = name.trim();
    const trimmedInst = institution.trim();
    if (!trimmedName) {
      formError = 'Account name is required.';
      return;
    }

    const balNum = parseOptionalNumber(currentBalance);
    const limitNum = parseOptionalNumber(creditLimit);
    const aprNum = parseOptionalNumber(apr);
    const pmtNum = parseOptionalNumber(monthlyPayment);
    const origNum = parseOptionalNumber(originalPrincipal);

    const closeRaw = statementCloseDay.trim();
    let closeDayNum: number | undefined;
    if (closeRaw) {
      const parsed = Math.round(Number(closeRaw));
      if (Number.isFinite(parsed) && parsed >= 1 && parsed <= 28) {
        closeDayNum = parsed;
      }
    }

    const cleanedLast4 = last4.replace(/\D/g, '').slice(-4) || undefined;

    vaultStore.upsertAccount({
      ...(account ?? {}),
      id: account?.id,
      name: trimmedName,
      institution: trimmedInst || 'Personal',
      type,
      currency,
      last4: cleanedLast4,
      color,
      currentBalance: balNum,
      balanceAsOf: balNum !== undefined ? new Date().toISOString().slice(0, 10) : account?.balanceAsOf,
      creditLimit: type === 'credit_card' ? limitNum : undefined,
      statementCloseDay: type === 'credit_card' || type === 'loan' ? closeDayNum : undefined,
      apr: type === 'credit_card' || type === 'loan' ? aprNum : undefined,
      monthlyPayment: type === 'loan' ? pmtNum : undefined,
      originalPrincipal: type === 'loan' ? origNum : undefined,
      includeInNetWorth,
      archived: account?.archived ?? false,
    });

    open = false;
  }

  function handleMerge() {
    if (!account || !mergeTargetId) return;
    if (!confirmMerge) {
      confirmMerge = true;
      return;
    }
    vaultStore.mergeAccounts(account.id, mergeTargetId);
    open = false;
  }

  function handleToggleArchive() {
    if (!account) return;
    vaultStore.upsertAccount({
      ...account,
      archived: !account.archived,
    });
    open = false;
  }

  function handleDelete() {
    if (!account) return;
    if (!confirmDelete) {
      confirmDelete = true;
      return;
    }
    vaultStore.deleteAccount(account.id);
    open = false;
  }
</script>

{#if open}
  <div
    class="fixed inset-0 z-50 bg-black/45 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4 animate-backdrop"
    role="dialog"
    aria-modal="true"
    aria-label={isEditing ? 'Edit account' : 'Add account'}
  >
    <button
      type="button"
      class="fixed inset-0 cursor-default"
      aria-label="Close account editor"
      onclick={() => (open = false)}
    ></button>

    <div
      {@attach swipeToDismiss(() => (open = false))}
      class="relative z-10 surface animate-sheet w-full sm:max-w-lg rounded-t-[20px] sm:rounded-2xl overflow-hidden flex flex-col max-h-[88dvh]"
    >
      <div class="sheet-grab sm:hidden" aria-hidden="true"></div>
      <!-- Header -->
      <div class="px-5 pt-2 pb-4 sm:py-4 hairline-b flex items-center justify-between gap-3">
        <div class="min-w-0">
          <h2 class="text-base font-semibold tracking-tight truncate">
            {isEditing ? `Edit ${account?.name}` : type === 'loan' ? 'Add Loan / Car EMI' : 'Add Account'}
          </h2>
          <p class="text-xs text-[var(--text-muted)] mt-0.5">
            {isEditing
              ? 'Update metadata, balances, loan terms, or merge duplicate accounts'
              : 'Track balances, credit utilization, or loan amortization directly in Net Worth'}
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

      <form onsubmit={handleSave} class="flex-1 flex flex-col min-h-0">
        <div class="flex-1 overflow-y-auto overscroll-contain px-5 py-4 space-y-4 text-xs">
          <!-- Name & Institution -->
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label class="block space-y-1">
              <span class="text-[11px] font-medium text-[var(--text-muted)]">Account Name</span>
              <input
                type="text"
                class="input-clean w-full text-xs"
                placeholder="e.g., Honda Auto Loan, Sapphire Preferred"
                bind:value={name}
                required
              />
            </label>
            <label class="block space-y-1">
              <span class="text-[11px] font-medium text-[var(--text-muted)]">Institution</span>
              <input
                type="text"
                class="input-clean w-full text-xs"
                placeholder="e.g., Bank of America, Chase, Honda Financial"
                bind:value={institution}
              />
            </label>
          </div>

          <!-- Type, Currency, Last 4 -->
          <div class="grid grid-cols-12 gap-3">
            <label class="col-span-6 block space-y-1">
              <span class="text-[11px] font-medium text-[var(--text-muted)]">Type</span>
              <select class="input-clean w-full text-xs" bind:value={type}>
                <option value="checking">Checking</option>
                <option value="savings">Savings</option>
                <option value="credit_card">Credit Card</option>
                <option value="loan">Loan / EMI</option>
                <option value="brokerage">Brokerage</option>
                <option value="wallet">Wallet / UPI</option>
              </select>
            </label>

            <label class="col-span-3 block space-y-1">
              <span class="text-[11px] font-medium text-[var(--text-muted)]">Currency</span>
              <select class="input-clean w-full text-xs" bind:value={currency}>
                <option value="USD">$ USD</option>
                <option value="INR">₹ INR</option>
              </select>
            </label>

            <label class="col-span-3 block space-y-1">
              <span class="text-[11px] font-medium text-[var(--text-muted)]">Last 4</span>
              <input
                type="text"
                inputmode="numeric"
                maxlength="4"
                class="input-clean w-full text-xs font-mono tabular"
                placeholder="1234"
                bind:value={last4}
              />
            </label>
          </div>

          <!-- Color Swatches -->
          <div class="space-y-1.5">
            <span class="block text-[11px] font-medium text-[var(--text-muted)]">Accent Color</span>
            <div class="flex flex-wrap items-center gap-2">
              {#each COLOR_SWATCHES as sw}
                <button
                  type="button"
                  class="w-5 h-5 rounded-full transition-transform {color === sw
                    ? 'scale-115 ring-2 ring-[var(--text)] ring-offset-2 ring-offset-[var(--bg)]'
                    : 'hover:scale-110'}"
                  style={`background:${sw}`}
                  aria-label={`Color ${sw}`}
                  onclick={() => (color = sw)}
                ></button>
              {/each}
            </div>
          </div>

          <!-- Balance & Optional Limits / Terms -->
          <div class="grid grid-cols-2 gap-3">
            <label class="block space-y-1">
              <span class="text-[11px] font-medium text-[var(--text-muted)]">
                {type === 'credit_card' || type === 'loan' ? 'Current Balance Owed' : 'Current Balance'}
              </span>
              <input
                type="number"
                inputmode="decimal"
                step="0.01"
                min="0"
                class="input-clean w-full text-xs text-right font-semibold tabular"
                placeholder="0.00"
                bind:value={currentBalance}
              />
            </label>

            {#if type === 'credit_card'}
              <label class="block space-y-1">
                <span class="text-[11px] font-medium text-[var(--text-muted)]">Credit Limit</span>
                <input
                  type="number"
                  inputmode="decimal"
                  step="0.01"
                  min="0"
                  class="input-clean w-full text-xs text-right tabular"
                  placeholder="10000"
                  bind:value={creditLimit}
                />
              </label>
            {:else if type === 'loan'}
              <label class="block space-y-1">
                <span class="text-[11px] font-medium text-[var(--text-muted)]">Original Principal</span>
                <input
                  type="number"
                  inputmode="decimal"
                  step="0.01"
                  min="0"
                  class="input-clean w-full text-xs text-right tabular"
                  placeholder="25000"
                  bind:value={originalPrincipal}
                />
              </label>
            {/if}
          </div>

          {#if type === 'credit_card' || type === 'loan'}
            <div class="grid grid-cols-2 sm:grid-cols-3 gap-3">
              <label class="block space-y-1">
                <span class="text-[11px] font-medium text-[var(--text-muted)]">APR (%)</span>
                <input
                  type="number"
                  inputmode="decimal"
                  step="0.01"
                  min="0"
                  max="100"
                  class="input-clean w-full text-xs text-right tabular"
                  placeholder="5.99"
                  bind:value={apr}
                />
              </label>

              {#if type === 'loan'}
                <label class="block space-y-1">
                  <span class="text-[11px] font-medium text-[var(--text-muted)]">Monthly Payment</span>
                  <input
                    type="number"
                    inputmode="decimal"
                    step="0.01"
                    min="0"
                    class="input-clean w-full text-xs text-right tabular"
                    placeholder="450"
                    bind:value={monthlyPayment}
                  />
                </label>
              {/if}

              <label class="block space-y-1">
                <span class="text-[11px] font-medium text-[var(--text-muted)]">Close / Due Day</span>
                <input
                  type="number"
                  min="1"
                  max="28"
                  class="input-clean w-full text-xs text-right tabular"
                  placeholder="15"
                  bind:value={statementCloseDay}
                />
              </label>
            </div>
          {/if}

          <!-- Live Loan Payoff Preview -->
          {#if loanPreview}
            <div class="surface-subtle rounded-xl px-3.5 py-2.5 space-y-1.5">
              {#if loanPreview.negativeAmortization}
                <div class="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--danger)]">
                  <AlertTriangle class="w-3.5 h-3.5 shrink-0" />
                  Monthly payment does not cover accrued interest at this APR.
                </div>
              {:else}
                <div class="flex items-center justify-between gap-2 text-[11px] tabular">
                  <span class="font-semibold text-[var(--text)]">
                    Payoff in {loanPreview.monthsRemaining} mos ({formatPayoffMonth(loanPreview.payoffDate)})
                  </span>
                  <span class="text-[var(--text-muted)]">
                    {formatMoney(loanPreview.totalInterestRemaining, currency)} interest left
                  </span>
                </div>
                {#if loanPreview.progressPct !== undefined}
                  <div class="h-1.5 w-full rounded-full bg-[var(--bg)] overflow-hidden">
                    <div
                      class="h-full rounded-full bg-[var(--accent)]"
                      style={`width:${Math.max(3, loanPreview.progressPct)}%`}
                    ></div>
                  </div>
                {/if}
              {/if}
            </div>
          {/if}

          <!-- Net Worth Inclusion Toggle -->
          <label class="surface-subtle rounded-xl px-3.5 py-2.5 flex items-center justify-between gap-3 cursor-pointer">
            <div>
              <div class="text-xs font-medium">Include in Net Worth</div>
              <div class="text-[10px] text-[var(--text-faint)]">
                Uncheck to track transactions without affecting total Net Worth
              </div>
            </div>
            <input
              type="checkbox"
              class="w-4 h-4 accent-[var(--accent)] cursor-pointer"
              bind:checked={includeInNetWorth}
            />
          </label>

          <!-- Merge into another account (only when editing and >1 account exists) -->
          {#if isEditing && otherAccounts.length > 0}
            <div class="surface-subtle rounded-xl p-3.5 space-y-2.5">
              <div class="flex items-center gap-1.5 text-xs font-semibold">
                <GitMerge class="w-3.5 h-3.5 text-[var(--accent)]" />
                Merge Into Another Account
              </div>
              <p class="text-[11px] text-[var(--text-muted)] leading-relaxed">
                Reassigns all {linkedTxCount} linked {linkedTxCount === 1 ? 'transaction' : 'transactions'} and statement aliases to the target account, then removes this duplicate entry.
              </p>

              <div class="flex flex-wrap items-center gap-2">
                <select
                  class="input-clean flex-1 py-1.5 text-xs min-w-[180px]"
                  bind:value={mergeTargetId}
                  onchange={() => (confirmMerge = false)}
                >
                  <option value="">Select target account...</option>
                  {#each otherAccounts as target (target.id)}
                    <option value={target.id}>
                      {target.name} ({target.institution})
                    </option>
                  {/each}
                </select>
                <button
                  type="button"
                  class="px-3.5 py-1.5 rounded-full text-xs font-semibold transition-colors disabled:opacity-40 {confirmMerge
                    ? 'bg-[var(--danger)] text-white'
                    : 'surface hover:border-[var(--text)]'}"
                  disabled={!mergeTargetId}
                  onclick={handleMerge}
                >
                  {confirmMerge ? 'Confirm Merge' : 'Merge'}
                </button>
              </div>

              {#if confirmMerge && mergeTarget}
                <div class="text-[11px] text-[var(--danger)] font-medium">
                  Click "Confirm Merge" to move {linkedTxCount} {linkedTxCount === 1 ? 'transaction' : 'transactions'} into {mergeTarget.name} and delete {account?.name}.
                </div>
              {/if}
            </div>
          {/if}

          {#if formError}
            <p class="text-xs text-[var(--danger)]">{formError}</p>
          {/if}
        </div>

        <!-- Footer -->
        <div class="px-5 py-3.5 safe-bottom sm:pb-3.5 hairline-t bg-[var(--bg-subtle)] flex flex-wrap items-center justify-between gap-2">
          {#if isEditing}
            <div class="flex items-center gap-1">
              <button
                type="button"
                class="btn-ghost px-2.5 py-1.5 text-xs font-medium inline-flex items-center gap-1"
                onclick={handleToggleArchive}
                title="Hide from active financial stack"
              >
                <Archive class="w-3.5 h-3.5" />
                {account?.archived ? 'Unarchive' : 'Archive'}
              </button>
              <button
                type="button"
                class="btn-ghost px-2.5 py-1.5 text-xs font-medium inline-flex items-center gap-1 {confirmDelete
                  ? 'bg-[var(--danger-soft)] text-[var(--danger)]'
                  : 'text-[var(--danger)]'}"
                onclick={handleDelete}
              >
                <Trash2 class="w-3.5 h-3.5" />
                {confirmDelete ? 'Confirm Delete' : 'Delete'}
              </button>
            </div>
          {:else}
            <span></span>
          {/if}

          <div class="flex items-center gap-2">
            <button
              type="button"
              class="btn-ghost px-3.5 py-2 text-xs font-medium"
              onclick={() => (open = false)}
            >
              Cancel
            </button>
            <button type="submit" class="btn-primary px-5 py-2 text-xs">
              {isEditing ? 'Save Changes' : 'Add Account'}
            </button>
          </div>
        </div>
      </form>
    </div>
  </div>
{/if}
