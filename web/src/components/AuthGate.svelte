<script lang="ts">
  import { KeyRound, Lock, ShieldCheck, ArrowRight, Eye, EyeOff } from 'lucide-svelte';
  import { vaultStore } from '../lib/vault/store.svelte';

  type Mode = 'login' | 'register' | 'recover';

  let mode = $state<Mode>(vaultStore.initialized ? 'login' : 'register');
  let email = $state('');
  let displayName = $state('');
  let password = $state('');
  let inviteCode = $state('');
  let recoveryKey = $state('');
  let newPassword = $state('');
  let showPass = $state(false);
  let busy = $state(false);
  let error = $state('');

  function generateStrongPassword() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%&*-';
    const buf = new Uint8Array(20);
    crypto.getRandomValues(buf);
    let out = '';
    for (const b of buf) out += chars[b % chars.length];
    password = out;
    showPass = true;
  }

  // Keep mode synced if first-run bootstrap detects uninitialized instance
  $effect(() => {
    if (!vaultStore.initialized && !vaultStore.user) {
      mode = 'register';
    }
  });

  const needsUnlockOnly = $derived(Boolean(vaultStore.user && !vaultStore.unlocked));

  async function handleSubmit(e: SubmitEvent) {
    e.preventDefault();
    error = '';
    busy = true;
    try {
      if (needsUnlockOnly) {
        await vaultStore.unlockExistingSession(password);
        password = '';
        return;
      }

      if (mode === 'login') {
        await vaultStore.login(email, password);
      } else if (mode === 'register') {
        if (password.length < 8) {
          throw new Error('Use a master password of at least 8 characters.');
        }
        await vaultStore.register({
          email,
          displayName,
          password,
          inviteCode,
        });
      } else if (mode === 'recover') {
        if (newPassword.length < 8) {
          throw new Error('New password must be at least 8 characters.');
        }
        await vaultStore.recoverWithKey(email, recoveryKey, newPassword);
      }
      password = '';
      newPassword = '';
      recoveryKey = '';
    } catch (err) {
      error = err instanceof Error ? err.message : 'Authentication failed';
    } finally {
      busy = false;
    }
  }
</script>

<div class="min-h-dvh flex flex-col justify-between px-5 py-8 sm:py-12">
  <header class="max-w-md w-full mx-auto flex items-center justify-between">
    <div class="flex items-center gap-2.5">
      <div class="w-8 h-8 rounded-xl bg-[var(--text)] text-[var(--bg)] flex items-center justify-center font-bold text-sm tracking-tight">
        H<span class="w-1.5 h-1.5 rounded-full bg-[var(--accent)] ml-0.5 mt-1.5"></span>
      </div>
      <span class="font-semibold tracking-tight text-[15px]">Hisably</span>
    </div>
    <span class="inline-flex items-center gap-1.5 text-xs text-[var(--text-muted)] px-2.5 py-1 rounded-full surface-subtle">
      <ShieldCheck class="w-3.5 h-3.5 text-[var(--accent)]" />
      Zero-Knowledge E2EE
    </span>
  </header>

  <main class="max-w-md w-full mx-auto my-auto py-8">
    {#if needsUnlockOnly && vaultStore.user}
      <div class="mb-7">
        <div class="inline-flex items-center gap-2 text-xs font-medium text-[var(--text-muted)] mb-2">
          <Lock class="w-3.5 h-3.5" />
          Vault Locked
        </div>
        <h1 class="text-3xl font-semibold tracking-tight">Welcome back, {vaultStore.user.displayName}</h1>
        <p class="text-sm text-[var(--text-muted)] mt-1.5">
          Enter your master password to decrypt your vault locally in memory.
        </p>
      </div>

      <form onsubmit={handleSubmit} class="space-y-4">
        <div class="surface-subtle rounded-xl px-3.5 py-2.5 text-xs text-[var(--text-muted)] flex items-center justify-between">
          <span>{vaultStore.user.email}</span>
          <button
            type="button"
            class="text-[var(--text)] font-medium hover:underline"
            onclick={() => vaultStore.logout()}
          >
            Switch account
          </button>
        </div>

        <div>
          <label class="block text-xs font-medium text-[var(--text-muted)] mb-1.5" for="unlock-pass">
            Master Password
          </label>
          <div class="relative">
            <input
              id="unlock-pass"
              type={showPass ? 'text' : 'password'}
              class="input-clean w-full pr-10"
              placeholder="Enter password to decrypt"
              bind:value={password}
              required
              autocomplete="current-password"
            />
            <button
              type="button"
              class="absolute right-3 top-1/2 -translate-y-1/2 text-[var(--text-faint)] hover:text-[var(--text)]"
              onclick={() => (showPass = !showPass)}
              aria-label="Toggle password visibility"
            >
              {#if showPass}<EyeOff class="w-4 h-4" />{:else}<Eye class="w-4 h-4" />{/if}
            </button>
          </div>
        </div>

        {#if error}
          <p class="text-xs text-[var(--danger)] bg-[var(--danger-soft)] px-3 py-2 rounded-lg">{error}</p>
        {/if}

        <button type="submit" disabled={busy} class="btn-primary w-full py-3 text-sm flex items-center justify-center gap-2">
          {busy ? 'Decrypting locally...' : 'Unlock Vault'}
          <ArrowRight class="w-4 h-4" />
        </button>
      </form>
    {:else}
      <div class="mb-7">
        {#if !vaultStore.initialized}
          <span class="inline-block text-[11px] font-semibold uppercase tracking-wider text-[var(--accent)] mb-2">
            First-Run Admin Setup
          </span>
          <h1 class="text-3xl font-semibold tracking-tight">Initialize Hisably</h1>
          <p class="text-sm text-[var(--text-muted)] mt-1.5">
            Create the first admin account. Future users will require an invite code you generate.
          </p>
        {:else if mode === 'login'}
          <h1 class="text-3xl font-semibold tracking-tight">Sign in to Hisably</h1>
          <p class="text-sm text-[var(--text-muted)] mt-1.5">
            Your password decrypts your financial vault locally—the server never sees your plaintext.
          </p>
        {:else if mode === 'register'}
          <h1 class="text-3xl font-semibold tracking-tight">Create private vault</h1>
          <p class="text-sm text-[var(--text-muted)] mt-1.5">
            Invite-only access. You'll receive a one-time Recovery Key on completion.
          </p>
        {:else}
          <div class="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--text-muted)] mb-2">
            <KeyRound class="w-3.5 h-3.5" />
            Zero-Knowledge Recovery
          </div>
          <h1 class="text-3xl font-semibold tracking-tight">Restore vault access</h1>
          <p class="text-sm text-[var(--text-muted)] mt-1.5">
            Use your one-time Recovery Key to unwrap your vault and set a new master password.
          </p>
        {/if}
      </div>

      {#if vaultStore.initialized}
        <div class="grid grid-cols-3 p-1 rounded-full surface-subtle mb-6 text-xs font-medium">
          <button
            type="button"
            class="py-1.5 rounded-full transition-colors {mode === 'login' ? 'bg-[var(--bg)] text-[var(--text)] shadow-xs' : 'text-[var(--text-muted)]'}"
            onclick={() => { mode = 'login'; error = ''; }}
          >
            Sign In
          </button>
          <button
            type="button"
            class="py-1.5 rounded-full transition-colors {mode === 'register' ? 'bg-[var(--bg)] text-[var(--text)] shadow-xs' : 'text-[var(--text-muted)]'}"
            onclick={() => { mode = 'register'; error = ''; }}
          >
            Invite Signup
          </button>
          <button
            type="button"
            class="py-1.5 rounded-full transition-colors {mode === 'recover' ? 'bg-[var(--bg)] text-[var(--text)] shadow-xs' : 'text-[var(--text-muted)]'}"
            onclick={() => { mode = 'recover'; error = ''; }}
          >
            Recovery
          </button>
        </div>
      {/if}

      <form onsubmit={handleSubmit} class="space-y-4">
        {#if mode === 'register'}
          <div>
            <label class="block text-xs font-medium text-[var(--text-muted)] mb-1.5" for="reg-name">Name</label>
            <input
              id="reg-name"
              type="text"
              class="input-clean w-full"
              placeholder="Irfan"
              bind:value={displayName}
              required
            />
          </div>
        {/if}

        <div>
          <label class="block text-xs font-medium text-[var(--text-muted)] mb-1.5" for="auth-email">Username or Email</label>
          <input
            id="auth-email"
            type="text"
            class="input-clean w-full"
            placeholder="irfan or you@domain.com"
            bind:value={email}
            required
            autocomplete="username"
          />
        </div>

        {#if mode === 'register' && vaultStore.initialized}
          <div>
            <label class="block text-xs font-medium text-[var(--text-muted)] mb-1.5" for="reg-invite">
              Invite Code
            </label>
            <input
              id="reg-invite"
              type="text"
              class="input-clean w-full uppercase font-mono tracking-wider"
              placeholder="HSB-XXXX-XXXX"
              bind:value={inviteCode}
              required
            />
          </div>
        {/if}

        {#if mode === 'recover'}
          <div>
            <label class="block text-xs font-medium text-[var(--text-muted)] mb-1.5" for="rec-key">
              One-Time Recovery Key
            </label>
            <input
              id="rec-key"
              type="text"
              class="input-clean w-full uppercase font-mono text-xs tracking-wider"
              placeholder="HSBR-XXXX-XXXX-XXXX-XXXX-XXXX"
              bind:value={recoveryKey}
              required
            />
          </div>
          <div>
            <label class="block text-xs font-medium text-[var(--text-muted)] mb-1.5" for="rec-new-pass">
              New Master Password
            </label>
            <input
              id="rec-new-pass"
              type={showPass ? 'text' : 'password'}
              class="input-clean w-full"
              placeholder="Minimum 8 characters"
              bind:value={newPassword}
              required
              minlength="8"
            />
          </div>
        {:else}
          <div>
            <div class="flex items-center justify-between mb-1.5">
              <label class="block text-xs font-medium text-[var(--text-muted)]" for="auth-pass">
                Master Password
              </label>
              {#if mode === 'register'}
                <button
                  type="button"
                  class="text-[11px] font-medium text-[var(--accent)] hover:underline"
                  onclick={generateStrongPassword}
                >
                  Generate strong password
                </button>
              {/if}
            </div>
            <div class="relative">
              <input
                id="auth-pass"
                type={showPass ? 'text' : 'password'}
                class="input-clean w-full pr-10"
                placeholder={mode === 'register' ? 'Minimum 8 characters' : 'Enter your master password'}
                bind:value={password}
                required
                minlength={mode === 'register' ? 8 : 1}
                autocomplete={mode === 'register' ? 'new-password' : 'current-password'}
              />
              <button
                type="button"
                class="absolute right-3 top-1/2 -translate-y-1/2 text-[var(--text-faint)] hover:text-[var(--text)]"
                onclick={() => (showPass = !showPass)}
                aria-label="Toggle password visibility"
              >
                {#if showPass}<EyeOff class="w-4 h-4" />{:else}<Eye class="w-4 h-4" />{/if}
              </button>
            </div>
          </div>
        {/if}

        {#if error}
          <p class="text-xs text-[var(--danger)] bg-[var(--danger-soft)] px-3 py-2.5 rounded-lg">{error}</p>
        {/if}

        <button type="submit" disabled={busy} class="btn-primary w-full py-3 text-sm flex items-center justify-center gap-2">
          {#if busy}
            Deriving AES-256 keys...
          {:else if mode === 'register'}
            {vaultStore.initialized ? 'Create Encrypted Vault' : 'Create Admin Vault'}
          {:else if mode === 'recover'}
            Restore & Reset Password
          {:else}
            Sign In & Decrypt
          {/if}
          <ArrowRight class="w-4 h-4" />
        </button>
      </form>
    {/if}
  </main>

  <footer class="max-w-md w-full mx-auto text-center text-[11px] text-[var(--text-faint)]">
    AES-256-GCM client-side encryption · PBKDF2-SHA256 · Self-hosted open source
  </footer>
</div>
