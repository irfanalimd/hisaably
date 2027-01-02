<script lang="ts">
  import { Check, CloudDownload, Copy, Download, GitBranch, KeyRound, Lock, LogOut, Monitor, RefreshCw, Shield, Smartphone, Sparkles, Trash2, Users } from 'lucide-svelte';
  import { onMount } from 'svelte';
  import MerchantRulesDrawer from '../components/MerchantRulesDrawer.svelte';
  import QuickCaptureSettings from '../components/QuickCaptureSettings.svelte';
  import { api } from '../lib/api';
  import { parseDeviceLabel } from '../lib/device';
  import type {
    AdminUserSummary,
    Currency,
    GitSyncStatus,
    InviteRecord,
    SessionInfo,
    VaultBackupSummary,
    WindowMode,
  } from '../lib/types';
  import { getLiveUsdInrRate } from '../lib/vault/marketPrices';
  import { vaultStore, type SettingsSection } from '../lib/vault/store.svelte';

  const prefs = $derived(vaultStore.vault.preferences);
  const isAdmin = $derived(vaultStore.user?.role === 'admin');
  const liveFxInfo = $derived(getLiveUsdInrRate(vaultStore.marketPrices, prefs.usdToInrRate));

  // Personal preferences local bindings
  let openaiKey = $state(vaultStore.vault.preferences.openaiApiKey ?? '');
  let openaiModel = $state(vaultStore.vault.preferences.openaiModel ?? 'gpt-4o-mini');
  let usdToInr = $state(vaultStore.vault.preferences.usdToInrRate);
  let cycleDay = $state(vaultStore.vault.preferences.billingCycleStartDay);
  let customDays = $state(vaultStore.vault.preferences.customRollingDays);
  let savedPrefsNotice = $state('');
  let rulesOpen = $state(false);

  $effect(() => {
    if (prefs.autoSyncUsdToInr !== false) {
      usdToInr = prefs.usdToInrRate;
    }
  });

  // Admin state
  let invites = $state<InviteRecord[]>([]);
  let adminUsers = $state<AdminUserSummary[]>([]);
  let gitSync = $state<GitSyncStatus>(vaultStore.gitSync);
  let inviteNote = $state('');
  let inviteMaxUses = $state(1);
  let copiedCode = $state('');

  type SectionTab = { id: SettingsSection; label: string; badge?: boolean };
  const sectionTabs = $derived<SectionTab[]>([
    { id: 'general', label: 'General' },
    { id: 'capture', label: 'Quick Capture' },
    { id: 'backups', label: 'Backups & Data', badge: isAdmin && gitSync.needsSetup },
    { id: 'security', label: 'Security' },
    ...(isAdmin ? [{ id: 'admin' as const, label: 'Admin' }] : []),
  ]);
  const activeSection = $derived<SettingsSection>(
    !isAdmin && vaultStore.settingsSection === 'admin' ? 'general' : vaultStore.settingsSection,
  );

  // User Encrypted Cloud Backup & Recovery-Key Restore state
  let userBackups = $state<VaultBackupSummary[]>([]);
  let restoreRecoveryKey = $state('');
  let backupBusy = $state(false);
  let backupNotice = $state('');
  let backupError = $state('');

  // Vault Reset state
  let pendingResetMode = $state<'statements' | 'full' | null>(null);
  let resetBusy = $state(false);
  let resetNotice = $state('');

  async function runVaultReset(mode: 'statements' | 'full') {
    resetBusy = true;
    resetNotice = '';
    try {
      if (mode === 'statements') {
        await vaultStore.resetVaultData({ clearStatementsAndAccounts: true });
        resetNotice = 'Cleared all imported transactions and accounts. Ready to re-import cleanly.';
      } else {
        await vaultStore.resetVaultData({
          clearStatementsAndAccounts: true,
          clearInvestments: true,
          clearSubscriptions: true,
          clearManualNetWorth: true,
          clearRulesAndCategories: true,
        });
        resetNotice = 'Vault reset to a clean slate. Previous backups remain restorable above.';
      }
      pendingResetMode = null;
    } finally {
      resetBusy = false;
    }
  }

  // Active Devices & Sessions state
  let sessions = $state<SessionInfo[]>([]);
  const sessionItems = $derived(
    sessions.map((session) => ({
      session,
      device: parseDeviceLabel(session.userAgent),
    })),
  );
  let sessionsLoading = $state(false);
  let revokingSessionId = $state('');
  let sessionError = $state('');

  // Private GitHub Data Repo setup form
  let ghToken = $state('');
  let ghRepo = $state(vaultStore.gitSync.repo || 'hisaably-data');
  let ghBusy = $state(false);
  let ghMessage = $state('');
  let ghError = $state('');

  onMount(async () => {
    const tasks: Promise<unknown>[] = [loadUserBackups(), loadSessions()];
    if (isAdmin) tasks.push(loadAdminData());
    await Promise.all(tasks);
  });

  async function loadSessions() {
    sessionsLoading = true;
    sessionError = '';
    try {
      const res = await api.listSessions();
      sessions = res.sessions ?? [];
    } catch (err) {
      sessionError = err instanceof Error ? err.message : 'Failed to load active sessions';
    } finally {
      sessionsLoading = false;
    }
  }

  async function revokeSession(id: string) {
    revokingSessionId = id;
    sessionError = '';
    try {
      await api.revokeSession(id);
      sessions = sessions.filter((s) => s.id !== id);
    } catch (err) {
      sessionError = err instanceof Error ? err.message : 'Failed to revoke session';
    } finally {
      revokingSessionId = '';
    }
  }

  function formatSessionDate(iso: string): string {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  }

  async function loadUserBackups() {
    try {
      const res = await api.listVaultBackups();
      userBackups = res.backups ?? [];
    } catch {
      // ignore if sync not configured yet
    }
  }

  async function restoreBackup(id: string) {
    backupBusy = true;
    backupError = '';
    backupNotice = '';
    try {
      const txCount = await vaultStore.restoreFromEncryptedBackup(id, restoreRecoveryKey);
      backupNotice = `Restored ${txCount} encrypted transactions from "${id}" backup and synced.`;
      restoreRecoveryKey = '';
    } catch (err) {
      backupError = err instanceof Error ? err.message : 'Failed to decrypt or restore backup';
    } finally {
      backupBusy = false;
    }
  }

  async function downloadEncryptedFile() {
    try {
      const jsonStr = await vaultStore.exportEncryptedBackup();
      const blob = new Blob([jsonStr], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `hisaably-vault-${new Date().toISOString().slice(0, 10)}.enc.json`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      backupError = err instanceof Error ? err.message : 'Export failed';
    }
  }

  async function loadAdminData() {
    try {
      const [invRes, usrRes, gsRes] = await Promise.all([
        api.adminListInvites(),
        api.adminListUsers(),
        api.adminGitSyncStatus(),
      ]);
      invites = invRes.invites;
      adminUsers = usrRes.users;
      gitSync = gsRes;
      vaultStore.gitSync = gsRes;
      if (gsRes.repo) ghRepo = gsRes.repo;
    } catch {
      // ignore
    }
  }

  function savePreferences(e: SubmitEvent) {
    e.preventDefault();
    const nextRate = Number(usdToInr) > 0 ? Number(usdToInr) : 85.5;
    const rateChanged = Math.abs(nextRate - prefs.usdToInrRate) >= 0.005;
    vaultStore.updatePreferences({
      usdToInrRate: nextRate,
      ...(rateChanged ? { autoSyncUsdToInr: false } : {}),
      billingCycleStartDay: Math.max(1, Math.min(28, Number(cycleDay) || 1)),
      customRollingDays: Math.max(2, Math.min(365, Number(customDays) || 30)),
      openaiApiKey: openaiKey.trim() || undefined,
      openaiModel: openaiModel.trim() || 'gpt-4o-mini',
    });
    savedPrefsNotice = 'Saved & encrypted in your vault.';
    setTimeout(() => (savedPrefsNotice = ''), 2500);
  }

  async function createInvite(e: SubmitEvent) {
    e.preventDefault();
    const { invite } = await api.adminCreateInvite(inviteNote, inviteMaxUses, 14);
    invites = [invite, ...invites];
    inviteNote = '';
    await copyCode(invite.code);
  }

  async function revokeInvite(code: string) {
    await api.adminRevokeInvite(code);
    invites = invites.map((i) => (i.code === code ? { ...i, revoked: true } : i));
  }

  async function copyCode(code: string) {
    try {
      await navigator.clipboard.writeText(code);
      copiedCode = code;
      setTimeout(() => (copiedCode = ''), 1800);
    } catch {
      // ignore
    }
  }

  async function configureGitSync(e: SubmitEvent) {
    e.preventDefault();
    ghBusy = true;
    ghError = '';
    ghMessage = '';
    try {
      const st = await api.adminGitSyncConfigure(ghToken, ghRepo, 'main');
      gitSync = st;
      vaultStore.gitSync = st;
      ghToken = '';
      ghMessage = st.autoCreated
        ? `Auto-created private repo ${st.repo} and synced encrypted vaults.`
        : `Connected to ${st.repo} and synced encrypted vaults.`;
    } catch (err) {
      ghError = err instanceof Error ? err.message : 'Failed to configure GitHub sync';
    } finally {
      ghBusy = false;
    }
  }

  async function syncAllNow() {
    ghBusy = true;
    ghError = '';
    ghMessage = '';
    try {
      const res = await api.adminGitSyncAll();
      gitSync = res.status;
      vaultStore.gitSync = res.status;
      ghMessage = `Pushed ${res.synced} encrypted vault snapshot${res.synced === 1 ? '' : 's'} to ${res.status.repo}.`;
      await loadUserBackups();
    } catch (err) {
      ghError = err instanceof Error ? err.message : 'Sync failed';
    } finally {
      ghBusy = false;
    }
  }

  async function runNightlyBackupNow() {
    ghBusy = true;
    ghError = '';
    ghMessage = '';
    try {
      const res = await api.adminGitSyncNightlyNow();
      gitSync = res.status;
      vaultStore.gitSync = res.status;
      ghMessage = `Nightly encrypted backup saved (${res.backedUp} user vault${res.backedUp === 1 ? '' : 's'}) to ${res.status.repo}.`;
      await loadUserBackups();
    } catch (err) {
      ghError = err instanceof Error ? err.message : 'Nightly backup failed';
    } finally {
      ghBusy = false;
    }
  }
</script>

<div class="space-y-6 max-w-3xl">
  <div>
    <h1 class="text-3xl font-semibold tracking-tight">Settings</h1>
    <p class="text-xs text-[var(--text-muted)] mt-1">
      Encrypted in your personal vault.
    </p>
  </div>

  <!-- Settings Subsection Tabs (inside page, keeps sidebar clean) -->
  <div class="overflow-x-auto no-scrollbar -mx-1 px-1">
    <div
      class="inline-flex h-10 items-center rounded-lg seg-track p-1 text-xs font-medium min-w-max gap-0.5"
      role="tablist"
      aria-label="Settings sections"
    >
      {#each sectionTabs as tab (tab.id)}
        <button
          type="button"
          role="tab"
          aria-selected={activeSection === tab.id}
          class="h-full px-3.5 rounded-md whitespace-nowrap inline-flex items-center gap-1.5 seg-tab {activeSection === tab.id
            ? 'seg-tab-active'
            : ''}"
          onclick={() => (vaultStore.settingsSection = tab.id)}
        >
          <span>{tab.label}</span>
          {#if tab.badge}
            <span
              class="w-1.5 h-1.5 rounded-full bg-[var(--warning)]"
              title="Backup repository needs setup"
            ></span>
          {/if}
        </button>
      {/each}
    </div>
  </div>

  {#if activeSection === 'general'}
    <div class="space-y-5">
      <!-- Personal Finance Preferences -->
      <form onsubmit={savePreferences} class="surface rounded-xl p-4 sm:p-5 space-y-5">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <h2 class="text-sm font-semibold">Preferences</h2>
          {#if savedPrefsNotice}
            <span class="text-xs text-[var(--accent)] font-medium">{savedPrefsNotice}</span>
          {/if}
        </div>

        <div class="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
          <div>
            <span class="block text-[var(--text-muted)] mb-1.5">Display Currency</span>
            <div class="grid grid-cols-2 p-1 rounded-full seg-track font-semibold">
              {#each ['INR', 'USD'] as cur}
                <button
                  type="button"
                  class="min-h-[40px] sm:min-h-0 py-2 sm:py-1.5 rounded-full seg-tab {prefs.displayCurrency === cur ? 'seg-tab-active' : ''}"
                  onclick={() => vaultStore.updatePreferences({ displayCurrency: cur as Currency })}
                >
                  {cur === 'INR' ? '₹ INR' : '$ USD'}
                </button>
              {/each}
            </div>
          </div>

          <div>
            <span class="block text-[var(--text-muted)] mb-1.5">Theme</span>
            <div class="grid grid-cols-3 p-1 rounded-full seg-track font-medium">
              {#each ['system', 'light', 'dark'] as t}
                <button
                  type="button"
                  class="min-h-[40px] sm:min-h-0 py-2 sm:py-1.5 rounded-full capitalize seg-tab {prefs.theme === t ? 'seg-tab-active' : ''}"
                  onclick={() => vaultStore.updatePreferences({ theme: t as 'system' | 'light' | 'dark' })}
                >
                  {t}
                </button>
              {/each}
            </div>
          </div>

          <div class="space-y-1.5">
            <label class="block">
              <span class="block text-[var(--text-muted)] mb-1.5">USD → INR Conversion Rate</span>
              <input type="number" inputmode="decimal" step="0.01" class="input-clean w-full tabular" bind:value={usdToInr} />
            </label>
            <div class="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--text-muted)]">
              <label class="inline-flex items-center gap-1.5 cursor-pointer select-none">
                <input
                  type="checkbox"
                  class="rounded border-[var(--border)] accent-[var(--accent)]"
                  checked={prefs.autoSyncUsdToInr !== false}
                  onchange={(e) => {
                    const enabled = e.currentTarget.checked;
                    vaultStore.updatePreferences({ autoSyncUsdToInr: enabled });
                  }}
                />
                <span>Auto-update daily (live <code>INR=X</code>)</span>
              </label>
              {#if prefs.autoSyncUsdToInr !== false && liveFxInfo.isLive}
                <span class="tabular text-[var(--accent)] font-medium">
                  Live · ₹{liveFxInfo.rate.toFixed(2)}/$
                </span>
              {/if}
            </div>
          </div>

          <label class="block">
            <span class="block text-[var(--text-muted)] mb-1.5">Default Time Window</span>
            <select
              class="input-clean w-full"
              value={prefs.defaultWindowMode}
              onchange={(e) => vaultStore.updatePreferences({ defaultWindowMode: e.currentTarget.value as WindowMode })}
            >
              <option value="7d">Rolling 7 Days</option>
              <option value="14d">Rolling 14 Days</option>
              <option value="30d">Rolling 30 Days</option>
              <option value="90d">Rolling 90 Days</option>
              <option value="custom_days">Custom Rolling Window</option>
              <option value="cycle">Custom Monthly Billing Cycle</option>
              <option value="ytd">Year-to-Date (YTD)</option>
              <option value="fy">Financial Year (Apr–Mar)</option>
            </select>
          </label>

          <label class="block">
            <span class="block text-[var(--text-muted)] mb-1.5">Billing Cycle Start Day (1–28)</span>
            <input type="number" inputmode="numeric" min="1" max="28" class="input-clean w-full tabular" bind:value={cycleDay} />
          </label>

          <label class="block">
            <span class="block text-[var(--text-muted)] mb-1.5">Custom Rolling Window (Days)</span>
            <input type="number" inputmode="numeric" min="2" max="365" class="input-clean w-full tabular" bind:value={customDays} />
          </label>
        </div>

        <div class="pt-4 hairline-t space-y-3">
          <div>
            <h3 class="text-xs font-semibold">OpenAI Fallback</h3>
            <p class="text-[11px] text-[var(--text-muted)] mt-0.5">
              Optional key for messy PDFs or receipts. Local parsing works offline.
            </p>
          </div>

          <div class="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
            <input
              type="password"
              class="input-clean sm:col-span-2 font-mono text-xs"
              placeholder="sk-... (optional)"
              bind:value={openaiKey}
            />
            <input
              type="text"
              class="input-clean font-mono text-xs"
              placeholder="gpt-4o-mini"
              bind:value={openaiModel}
            />
          </div>
        </div>

        <div class="flex justify-end">
          <button type="submit" class="btn-primary w-full sm:w-auto min-h-[42px] sm:min-h-0 px-5 py-2 text-xs">Save Preferences</button>
        </div>
      </form>

      <!-- Merchant Auto-Rules -->
      <div class="surface rounded-xl p-4 sm:p-5 flex flex-wrap items-center justify-between gap-4">
        <div class="min-w-0">
          <div class="text-sm font-semibold flex items-center gap-2">
            <Sparkles class="w-4 h-4 text-[var(--accent)] shrink-0" />
            Merchant Auto-Rules
          </div>
          <p class="text-xs text-[var(--text-muted)] mt-0.5 tabular">
            {vaultStore.vault.merchantRules.length} {vaultStore.vault.merchantRules.length === 1 ? 'rule' : 'rules'} · auto-categorizes imports.
          </p>
        </div>
        <button
          type="button"
          class="bg-[var(--bg-elevated)] border border-[var(--border)] min-h-[40px] sm:min-h-0 px-4 sm:px-3.5 py-2 rounded-full text-xs font-medium inline-flex items-center gap-1.5 hover:border-[var(--border-strong)] transition-[border-color,transform] duration-[120ms] ease-[var(--ease-out)] active:scale-[0.97] shrink-0"
          onclick={() => (rulesOpen = true)}
        >
          Manage Rules
        </button>
      </div>
    </div>
  {:else if activeSection === 'capture'}
    <!-- Opt-in Quick Capture API (iPhone Shortcut / AI) & Own UPI Handles -->
    <QuickCaptureSettings />
  {:else if activeSection === 'security'}

  <!-- Vault Security Controls -->
  <div class="surface rounded-xl p-4 sm:p-5 space-y-4">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div class="min-w-0 flex-1">
        <div class="text-sm font-semibold flex items-start sm:items-center gap-2 min-w-0">
          <KeyRound class="w-4 h-4 text-[var(--accent)] shrink-0 mt-0.5 sm:mt-0" />
          <span class="min-w-0 break-words">Vault Session ({vaultStore.user?.email})</span>
        </div>
        <p class="text-xs text-[var(--text-muted)] mt-0.5">
          Keys stay in memory only; Lock clears them.
        </p>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <button
          type="button"
          class="surface min-h-[40px] sm:min-h-0 px-4 sm:px-3.5 py-2 rounded-full text-xs font-medium inline-flex items-center gap-1.5 hover:border-[var(--text)]"
          onclick={() => vaultStore.lockVault()}
        >
          <Lock class="w-3.5 h-3.5" />
          Lock Vault
        </button>
        <button
          type="button"
          class="btn-ghost min-h-[40px] sm:min-h-0 px-3.5 py-2 text-xs font-medium inline-flex items-center gap-1.5 text-[var(--danger)]"
          onclick={() => vaultStore.logout()}
        >
          <LogOut class="w-3.5 h-3.5" />
          Sign Out
        </button>
      </div>
    </div>

    <!-- Active Devices & Sessions -->
    <div class="pt-4 hairline-t space-y-2.5">
      <div class="flex items-center justify-between gap-2">
        <div class="flex items-center gap-2">
          <h3 class="text-xs font-semibold">Active Devices & Sessions</h3>
          {#if sessions.length > 0}
            <span class="text-[10px] font-medium px-1.5 py-0.5 rounded-full surface-subtle text-[var(--text-muted)] tabular">
              {sessions.length}
            </span>
          {/if}
        </div>
        <button
          type="button"
          disabled={sessionsLoading}
          class="btn-ghost min-h-[36px] sm:min-h-0 px-2.5 py-1 text-[11px] inline-flex items-center gap-1 text-[var(--text-muted)] shrink-0"
          onclick={loadSessions}
        >
          <RefreshCw class="w-3 h-3 {sessionsLoading ? 'animate-spin' : ''}" />
          Refresh
        </button>
      </div>

      {#if sessionItems.length > 0}
        <div class="divide-y divide-[var(--border)] surface-subtle rounded-xl">
          {#each sessionItems as { session, device } (session.id)}
            <div class="px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs">
              <div class="flex items-center gap-2.5 min-w-0">
                {#if device.kind === 'mobile'}
                  <Smartphone class="w-4 h-4 shrink-0 text-[var(--text-muted)]" />
                {:else}
                  <Monitor class="w-4 h-4 shrink-0 text-[var(--text-muted)]" />
                {/if}
                <div class="min-w-0">
                  <div class="flex flex-wrap items-center gap-1.5">
                    <span class="font-medium truncate max-w-full" title={session.userAgent || device.label}>
                      {device.label}
                    </span>
                    {#if session.isCurrent}
                      <span class="text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-[var(--accent-soft)] text-[var(--accent)] shrink-0">
                        Current device
                      </span>
                    {/if}
                  </div>
                  <div class="text-[11px] text-[var(--text-faint)] tabular mt-0.5 break-words">
                    Signed in {formatSessionDate(session.createdAt)} · Expires {formatSessionDate(session.expiresAt)}
                  </div>
                </div>
              </div>
              {#if !session.isCurrent}
                <button
                  type="button"
                  disabled={revokingSessionId === session.id}
                  class="btn-ghost min-h-[40px] sm:min-h-0 px-3 sm:px-2.5 py-1 text-[11px] text-[var(--danger)] surface shrink-0"
                  onclick={() => revokeSession(session.id)}
                >
                  {revokingSessionId === session.id ? 'Revoking...' : 'Revoke'}
                </button>
              {/if}
            </div>
          {/each}
        </div>
      {:else if !sessionsLoading}
        <div class="text-xs text-[var(--text-faint)] surface-subtle rounded-xl px-3.5 py-2.5">
          No active device sessions found.
        </div>
      {/if}

      {#if sessionError}
        <p class="text-xs text-[var(--danger)]">{sessionError}</p>
      {/if}
    </div>
  </div>
  {:else if activeSection === 'backups'}
    <div class="space-y-5">
      <!-- Encrypted Backups & Recovery-Key Restore (Available to Every User) -->
      <div class="surface rounded-xl p-4 sm:p-5 space-y-4">
        <div class="flex flex-wrap items-start justify-between gap-3">
          <div class="min-w-0">
            <div class="text-sm font-semibold flex items-center gap-2">
              <CloudDownload class="w-4 h-4 text-[var(--accent)] shrink-0" />
              Encrypted Backups
            </div>
            <p class="text-xs text-[var(--text-muted)] mt-0.5">
              Nightly zero-knowledge backups, restorable with your password or recovery key.
            </p>
          </div>
          <button
            type="button"
            class="surface min-h-[40px] sm:min-h-0 px-3.5 sm:px-3 py-1.5 rounded-full text-xs font-medium inline-flex items-center gap-1.5 hover:border-[var(--text)] shrink-0"
            onclick={downloadEncryptedFile}
          >
            <Download class="w-3.5 h-3.5" />
            Download .enc.json
          </button>
        </div>

        {#if userBackups.length > 0}
          <div class="space-y-2">
            <input
              type="text"
              class="input-clean w-full font-mono text-xs"
              placeholder="Recovery key (optional, only if rotated)"
              bind:value={restoreRecoveryKey}
            />
            <div class="divide-y divide-[var(--border)] surface-subtle rounded-xl">
              {#each userBackups as bk (bk.id)}
                <div class="px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs">
                  <div class="min-w-0 flex-1">
                    <span class="font-medium block truncate sm:inline">
                      {bk.kind === 'live' ? 'Latest Live Encrypted Snapshot' : `Nightly Backup · ${bk.id}`}
                    </span>
                    <span class="text-[11px] text-[var(--text-faint)] font-mono ml-2 hidden sm:inline">
                      {bk.path}
                    </span>
                  </div>
                  <button
                    type="button"
                    disabled={backupBusy}
                    class="btn-ghost min-h-[40px] sm:min-h-0 px-3 sm:px-2.5 py-1 text-[11px] surface shrink-0"
                    onclick={() => restoreBackup(bk.id)}
                  >
                    {backupBusy ? 'Restoring...' : 'Restore'}
                  </button>
                </div>
              {/each}
            </div>
          </div>
        {:else}
          <div class="text-xs text-[var(--text-faint)] surface-subtle rounded-xl px-3.5 py-2.5">
            {vaultStore.gitSync.configured
              ? 'No snapshots yet — created on your next edit or nightly at 03:00 UTC.'
              : 'Backup repository not connected.'}
          </div>
        {/if}

        {#if backupNotice}
          <p class="text-xs text-[var(--accent)]">{backupNotice}</p>
        {/if}
        {#if backupError}
          <p class="text-xs text-[var(--danger)]">{backupError}</p>
        {/if}
      </div>

      {#if isAdmin}
        <!-- Private Encrypted GitHub Vault Repo -->
        <div class="surface rounded-xl p-4 sm:p-5 space-y-4">
          <div class="flex flex-wrap items-start justify-between gap-3">
            <div class="min-w-0">
              <div class="text-sm font-semibold flex items-center gap-2">
                <GitBranch class="w-4 h-4 shrink-0" />
                Backup Repository
              </div>
              <p class="text-xs text-[var(--text-muted)] mt-0.5">
                Syncs encrypted vaults to a private GitHub repo (auto-created if missing).
              </p>
            </div>
            <span
              class="text-[11px] font-semibold px-2.5 py-1 rounded-full shrink-0 {gitSync.configured
                ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                : 'bg-[var(--danger-soft)] text-[var(--danger)]'}"
            >
              {gitSync.configured ? (gitSync.isPrivate ? 'Private · Connected' : 'Connected (Public Warning)') : 'Needs Setup'}
            </span>
          </div>

          {#if gitSync.configured}
            <div class="surface-subtle rounded-xl p-3.5 flex flex-wrap items-center justify-between gap-3 text-xs">
              <div class="min-w-0 flex-1">
                <div class="font-mono font-medium break-all sm:break-normal">{gitSync.repo}</div>
                <div class="text-[var(--text-muted)] mt-0.5 break-words">
                  Branch: {gitSync.branch || 'main'} · Schedule: {gitSync.nightlySchedule || 'Daily 03:00 UTC'}
                  {#if gitSync.lastSyncAt} · Last sync: {new Date(gitSync.lastSyncAt).toLocaleString()}{/if}
                  {#if gitSync.lastNightlyBackupAt} · Last nightly: {new Date(gitSync.lastNightlyBackupAt).toLocaleString()}{/if}
                </div>
              </div>
              <div class="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={ghBusy}
                  class="surface min-h-[40px] sm:min-h-0 px-3.5 sm:px-3 py-1.5 rounded-full text-xs font-medium inline-flex items-center gap-1.5 hover:border-[var(--text)]"
                  onclick={syncAllNow}
                >
                  <RefreshCw class="w-3.5 h-3.5 {ghBusy ? 'animate-spin' : ''}" />
                  Sync Live
                </button>
                <button
                  type="button"
                  disabled={ghBusy}
                  class="btn-primary min-h-[40px] sm:min-h-0 px-4 sm:px-3.5 py-1.5 text-xs inline-flex items-center gap-1.5"
                  onclick={runNightlyBackupNow}
                >
                  Run Backup Now
                </button>
              </div>
            </div>
          {/if}

          <form onsubmit={configureGitSync} class="grid grid-cols-1 sm:grid-cols-12 gap-2.5 text-xs">
            <input
              type="password"
              class="input-clean sm:col-span-5 font-mono text-xs"
              placeholder="GitHub PAT (repo scope)"
              bind:value={ghToken}
              required
            />
            <input
              type="text"
              class="input-clean sm:col-span-4 font-mono text-xs"
              placeholder="hisaably-data or owner/hisaably-data"
              bind:value={ghRepo}
              required
            />
            <button type="submit" disabled={ghBusy} class="btn-primary sm:col-span-3 min-h-[42px] sm:min-h-0 py-2 text-xs">
              {ghBusy ? 'Connecting...' : gitSync.configured ? 'Update Repo' : 'Create / Connect Repo'}
            </button>
          </form>

          {#if ghMessage}
            <p class="text-xs text-[var(--accent)]">{ghMessage}</p>
          {/if}
          {#if ghError || gitSync.lastError}
            <p class="text-xs text-[var(--danger)]">{ghError || gitSync.lastError}</p>
          {/if}
        </div>
      {/if}

      <!-- Reset Vault Data -->
      <div class="surface rounded-xl p-4 sm:p-5 space-y-3.5">
        <div>
          <h2 class="text-sm font-semibold">Reset Data</h2>
          <p class="text-xs text-[var(--text-muted)] mt-0.5">
            Clear stale imports and start fresh. Your login, keys, and encrypted GitHub backups stay intact.
          </p>
        </div>

        {#if pendingResetMode}
          <div class="bg-[var(--danger-soft)] rounded-xl p-3.5 border border-[var(--danger)]/30 space-y-2.5 text-xs">
            <div class="font-medium text-[var(--text)]">
              {#if pendingResetMode === 'statements'}
                Clear {vaultStore.vault.transactions.length} transactions and {vaultStore.vault.accounts.length} accounts?
              {:else}
                Reset your entire vault (transactions, accounts, investments, subscriptions, rules)?
              {/if}
            </div>
            <p class="text-[11px] text-[var(--text-muted)]">
              {#if pendingResetMode === 'statements'}
                Keeps your investments, subscriptions, categories, and rules.
              {:else}
                Resets everything to an empty vault. You can restore any earlier encrypted backup above.
              {/if}
            </p>
            <div class="flex flex-wrap items-center gap-2 pt-0.5">
              <button
                type="button"
                disabled={resetBusy}
                class="min-h-[40px] sm:min-h-0 px-4 sm:px-3.5 py-1.5 rounded-full text-xs font-semibold bg-[var(--danger)] text-[#FCFBF8] dark:text-[#160D0B] hover:opacity-90 disabled:opacity-50 transition-[opacity,transform] duration-[120ms] ease-[var(--ease-out)] active:scale-[0.97]"
                onclick={() => pendingResetMode && runVaultReset(pendingResetMode)}
              >
                {resetBusy ? 'Clearing...' : pendingResetMode === 'statements' ? 'Confirm Clear' : 'Confirm Full Reset'}
              </button>
              <button
                type="button"
                disabled={resetBusy}
                class="btn-ghost min-h-[40px] sm:min-h-0 px-3.5 sm:px-3 py-1.5 text-xs"
                onclick={() => (pendingResetMode = null)}
              >
                Cancel
              </button>
            </div>
          </div>
        {:else}
          <div class="flex flex-wrap items-center gap-2">
            <button
              type="button"
              class="btn-ghost surface min-h-[40px] sm:min-h-0 px-4 sm:px-3.5 py-2 text-xs font-medium inline-flex items-center gap-1.5 text-[var(--danger)]"
              onclick={() => (pendingResetMode = 'statements')}
            >
              <Trash2 class="w-3.5 h-3.5" />
              Clear Transactions & Accounts
            </button>
            <button
              type="button"
              class="btn-ghost min-h-[40px] sm:min-h-0 px-3.5 py-2 text-xs font-medium text-[var(--text-muted)] hover:text-[var(--danger)]"
              onclick={() => (pendingResetMode = 'full')}
            >
              Reset Entire Vault
            </button>
          </div>
        {/if}

        {#if resetNotice}
          <p class="text-xs text-[var(--accent)]">{resetNotice}</p>
        {/if}
      </div>
    </div>
  {:else if activeSection === 'admin' && isAdmin}
    <!-- Admin Console (Invite-Only + Users List) -->
    <div class="space-y-5">
      <div class="flex items-center gap-2">
        <Shield class="w-4 h-4 text-[var(--accent)]" />
        <h2 class="text-sm font-semibold tracking-tight">Instance Admin</h2>
      </div>

      <!-- Invite-Only Codes -->
      <div class="surface rounded-xl p-4 sm:p-5 space-y-4">
        <div>
          <div class="text-sm font-semibold">Invite Codes</div>
          <p class="text-xs text-[var(--text-muted)] mt-0.5">
            Generate invite codes for new accounts.
          </p>
        </div>

        <form onsubmit={createInvite} class="flex flex-wrap gap-2 text-xs">
          <input
            type="text"
            class="input-clean flex-1 min-w-[160px]"
            placeholder="Note (e.g., For Mom, Friend)"
            bind:value={inviteNote}
          />
          <input
            type="number"
            inputmode="numeric"
            min="1"
            max="50"
            class="input-clean w-20 text-center tabular"
            bind:value={inviteMaxUses}
            title="Max uses"
          />
          <button type="submit" class="btn-primary w-full sm:w-auto min-h-[42px] sm:min-h-0 px-4 py-2 text-xs">Generate Code</button>
        </form>

        {#if invites.length > 0}
          <div class="divide-y divide-[var(--border)] surface-subtle rounded-xl">
            {#each invites as inv}
              <div class="px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs {inv.revoked ? 'opacity-45' : ''}">
                <div class="min-w-0 flex-1 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                  <span class="font-mono font-semibold tracking-wider truncate max-w-full">{inv.code}</span>
                  {#if inv.note}
                    <span class="text-[var(--text-muted)] truncate max-w-full">{inv.note}</span>
                  {/if}
                  <span class="text-[var(--text-faint)] tabular shrink-0">
                    ({inv.uses}/{inv.maxUses} used)
                  </span>
                </div>
                <div class="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    class="btn-ghost min-h-[40px] sm:min-h-0 px-2.5 sm:px-2 py-1 text-[11px] inline-flex items-center gap-1"
                    onclick={() => copyCode(inv.code)}
                  >
                    {#if copiedCode === inv.code}
                      <Check class="w-3 h-3 text-[var(--accent)]" /> Copied
                    {:else}
                      <Copy class="w-3 h-3" /> Copy
                    {/if}
                  </button>
                  {#if !inv.revoked}
                    <button
                      type="button"
                      class="btn-ghost min-w-[40px] min-h-[40px] sm:min-w-0 sm:min-h-0 p-1 inline-flex items-center justify-center hover:text-[var(--danger)]"
                      onclick={() => revokeInvite(inv.code)}
                      aria-label="Revoke invite"
                    >
                      <Trash2 class="w-3.5 h-3.5" />
                    </button>
                  {/if}
                </div>
              </div>
            {/each}
          </div>
        {/if}
      </div>

      <!-- Users List (Zero-Knowledge Metadata Only) -->
      <div class="surface rounded-xl p-4 sm:p-5 space-y-3">
        <div class="flex items-center justify-between">
          <div class="text-sm font-semibold flex items-center gap-2">
            <Users class="w-4 h-4" />
            Vault Accounts ({adminUsers.length})
          </div>
          <span class="text-[11px] text-[var(--text-faint)]">Encrypted only</span>
        </div>
        <div class="divide-y divide-[var(--border)] text-xs">
          {#each adminUsers as u}
            <div class="py-2.5 flex items-center justify-between gap-2">
              <div class="min-w-0 flex-1">
                <div class="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 min-w-0">
                  <span class="font-medium truncate max-w-full">{u.displayName}</span>
                  {#if u.role === 'admin'}
                    <span class="text-[10px] font-semibold uppercase px-1.5 py-0.5 rounded bg-[var(--accent-soft)] text-[var(--accent)] shrink-0">Admin</span>
                  {/if}
                </div>
                <div class="text-[var(--text-muted)] truncate text-[11px]">{u.email}</div>
              </div>
              <div class="text-[var(--text-faint)] tabular shrink-0">
                v{u.vaultVersion}
              </div>
            </div>
          {/each}
        </div>
      </div>
    </div>
  {/if}
</div>

<MerchantRulesDrawer bind:open={rulesOpen} />
