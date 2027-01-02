<script lang="ts">
  import { ArrowUpRight, Eye, EyeOff, Lock } from 'lucide-svelte';
  import { vaultStore } from '../lib/vault/store.svelte';

  type Mode = 'login' | 'register' | 'recover';

  const REPO_URL = 'https://github.com/irfanalimd/hisaably';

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
          throw new Error('Password must be at least 8 characters.');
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

<div class="auth-shell min-h-dvh flex flex-col justify-between px-6 pt-[max(1.75rem,calc(env(safe-area-inset-top)+0.75rem))] pb-[max(1.75rem,calc(env(safe-area-inset-bottom)+0.75rem))] sm:px-10 sm:py-9">
  <header class="w-full max-w-5xl mx-auto flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
    <span class="font-editorial text-[28px] sm:text-[32px] font-medium tracking-[-0.02em] leading-none">
      Hisaably
    </span>
    <div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] sm:text-[12.5px] font-medium auth-meta">
      <span class="inline-flex items-center gap-1.5 tracking-[-0.005em]">
        <span>End-to-end encrypted</span>
        <Lock class="w-3.5 h-3.5 opacity-80" />
      </span>
      <span class="h-3.5 w-px bg-[var(--auth-line)]" aria-hidden="true"></span>
      <a
        href={REPO_URL}
        target="_blank"
        rel="noopener noreferrer"
        class="auth-oss-link inline-flex items-center gap-1 tracking-[-0.005em]"
      >
        <span>Self-hosted, open source</span>
        <ArrowUpRight class="w-3.5 h-3.5 opacity-80" />
      </a>
    </div>
  </header>

  <main class="w-full max-w-[388px] mx-auto my-auto py-12 auth-rise">
    {#if needsUnlockOnly && vaultStore.user}
      <div class="mb-8">
        <h1 class="font-editorial text-[32px] font-medium tracking-[-0.02em] leading-tight">
          Welcome back, {vaultStore.user.displayName}
        </h1>
      </div>

      <form onsubmit={handleSubmit} class="flex flex-col">
        <div class="flex items-center justify-between pb-3 mb-2 text-xs auth-muted auth-hairline-b">
          <span class="truncate">{vaultStore.user.email}</span>
          <button
            type="button"
            class="auth-link shrink-0 ml-3"
            onclick={() => vaultStore.logout()}
          >
            Switch account
          </button>
        </div>

        <label class="relative block">
          <span class="sr-only">Password</span>
          <input
            id="unlock-pass"
            type={showPass ? 'text' : 'password'}
            class="auth-input pr-10"
            placeholder="Password"
            bind:value={password}
            required
            autocomplete="current-password"
          />
          <button
            type="button"
            class="auth-eye"
            onclick={() => (showPass = !showPass)}
            aria-label="Toggle password visibility"
          >
            {#if showPass}<EyeOff class="w-4 h-4" />{:else}<Eye class="w-4 h-4" />{/if}
          </button>
        </label>

        {#if error}
          <p class="auth-err mt-3">{error}</p>
        {/if}

        <button type="submit" disabled={busy} class="auth-submit mt-7">
          {busy ? 'Unlocking...' : 'Unlock'}
        </button>
      </form>
    {:else}
      <div class="mb-7">
        <h1 class="font-editorial text-[32px] font-medium tracking-[-0.02em] leading-tight">
          {#if !vaultStore.initialized}
            Set up Hisaably
          {:else if mode === 'login'}
            Sign in
          {:else if mode === 'register'}
            Create account
          {:else}
            Recover account
          {/if}
        </h1>
      </div>

      {#if vaultStore.initialized}
        <div class="flex items-center gap-6 mb-5 text-[14px] auth-hairline-b">
          <button
            type="button"
            class="auth-tab {mode === 'login' ? 'auth-tab-active' : ''}"
            onclick={() => { mode = 'login'; error = ''; }}
          >
            Sign in
          </button>
          <button
            type="button"
            class="auth-tab {mode === 'register' ? 'auth-tab-active' : ''}"
            onclick={() => { mode = 'register'; error = ''; }}
          >
            Invite signup
          </button>
          <button
            type="button"
            class="auth-tab {mode === 'recover' ? 'auth-tab-active' : ''}"
            onclick={() => { mode = 'recover'; error = ''; }}
          >
            Recovery
          </button>
        </div>
      {/if}

      <form action="/api/v1/auth/login" method="post" onsubmit={handleSubmit} class="flex flex-col">
        {#if mode === 'register'}
          <label class="block">
            <span class="sr-only">Name</span>
            <input
              id="reg-name"
              name="name"
              type="text"
              class="auth-input"
              placeholder="Name"
              bind:value={displayName}
              required
              autocomplete="name"
              enterkeyhint="next"
            />
          </label>
        {/if}

        <label class="block">
          <span class="sr-only">Username or email</span>
          <input
            id="auth-email"
            name="username"
            type="text"
            class="auth-input"
            placeholder="Username or email"
            bind:value={email}
            required
            autocomplete="username"
            autocapitalize="none"
            autocorrect="off"
            spellcheck="false"
            enterkeyhint="next"
          />
        </label>

        {#if mode === 'register' && vaultStore.initialized}
          <label class="block">
            <span class="sr-only">Invite code</span>
            <input
              id="reg-invite"
              name="invite"
              type="text"
              class="auth-input uppercase font-mono text-[14px] tracking-wider"
              placeholder="Invite code"
              bind:value={inviteCode}
              required
              autocomplete="one-time-code"
              autocorrect="off"
            />
          </label>
        {/if}

        {#if mode === 'recover'}
          <label class="block">
            <span class="sr-only">Recovery key</span>
            <input
              id="rec-key"
              name="recovery"
              type="text"
              class="auth-input uppercase font-mono text-[13px] tracking-wider"
              placeholder="Recovery key"
              bind:value={recoveryKey}
              required
              autocomplete="one-time-code"
              autocorrect="off"
            />
          </label>
          <label class="relative block">
            <span class="sr-only">New password</span>
            <input
              id="rec-new-pass"
              name="new-password"
              type={showPass ? 'text' : 'password'}
              class="auth-input pr-10"
              placeholder="New password"
              bind:value={newPassword}
              required
              minlength="8"
              autocomplete="new-password"
              enterkeyhint="go"
            />
            <button
              type="button"
              class="auth-eye"
              onclick={() => (showPass = !showPass)}
              aria-label="Toggle password visibility"
            >
              {#if showPass}<EyeOff class="w-4 h-4" />{:else}<Eye class="w-4 h-4" />{/if}
            </button>
          </label>
        {:else}
          <label class="relative block">
            <span class="sr-only">Password</span>
            <input
              id="auth-pass"
              name="password"
              type={showPass ? 'text' : 'password'}
              class="auth-input pr-10"
              placeholder="Password"
              bind:value={password}
              required
              minlength={mode === 'register' ? 8 : 1}
              autocomplete={mode === 'register' ? 'new-password' : 'current-password'}
              enterkeyhint={mode === 'register' ? 'done' : 'go'}
            />
            <button
              type="button"
              class="auth-eye"
              onclick={() => (showPass = !showPass)}
              aria-label="Toggle password visibility"
            >
              {#if showPass}<EyeOff class="w-4 h-4" />{:else}<Eye class="w-4 h-4" />{/if}
            </button>
          </label>

          {#if mode === 'register'}
            <div class="flex justify-end mt-2.5">
              <button
                type="button"
                class="text-[11px] auth-muted hover:opacity-100 auth-link"
                onclick={generateStrongPassword}
              >
                Generate password
              </button>
            </div>
          {/if}
        {/if}

        {#if error}
          <p class="auth-err mt-3">{error}</p>
        {/if}

        <button type="submit" disabled={busy} class="auth-submit mt-7">
          {#if busy}
            {mode === 'register' ? 'Creating...' : mode === 'recover' ? 'Restoring...' : 'Signing in...'}
          {:else if mode === 'register'}
            Create account
          {:else if mode === 'recover'}
            Reset password
          {:else}
            Sign in
          {/if}
        </button>
      </form>
    {/if}
  </main>

  <div class="h-6" aria-hidden="true"></div>
</div>

<style>
  .auth-shell {
    --auth-bg: #faf9f5;
    --auth-ink: #1a1d1b;
    --auth-meta: #65625a;
    --auth-muted: #8e897f;
    --auth-line: #dfdace;
    --auth-accent: #0f5d43;
    --auth-btn-bg: #0f5d43;
    --auth-btn-ink: #faf9f5;
    --auth-bad: #b84231;
    --auth-pill-hover: #f0ece2;
    background: var(--auth-bg);
    color: var(--auth-ink);
  }

  :global(.dark) .auth-shell {
    --auth-bg: #141517;
    --auth-ink: #eceae4;
    --auth-meta: #a3a098;
    --auth-muted: #76746d;
    --auth-line: #2a2d34;
    --auth-accent: #5fb892;
    --auth-btn-bg: #eceae4;
    --auth-btn-ink: #141517;
    --auth-bad: #df7465;
    --auth-pill-hover: #1e2126;
  }

  @media (prefers-color-scheme: dark) {
    :global(:root:not(.light)) .auth-shell {
      --auth-bg: #141517;
      --auth-ink: #eceae4;
      --auth-meta: #a3a098;
      --auth-muted: #76746d;
      --auth-line: #2a2d34;
      --auth-accent: #5fb892;
      --auth-btn-bg: #eceae4;
      --auth-btn-ink: #141517;
      --auth-bad: #df7465;
      --auth-pill-hover: #1e2126;
    }
  }

  .auth-rise {
    animation: authRise 0.55s cubic-bezier(0.2, 0.7, 0.2, 1) both;
  }

  @keyframes authRise {
    from {
      opacity: 0;
      transform: translateY(5px);
    }
    to {
      opacity: 1;
      transform: none;
    }
  }

  .auth-meta {
    color: var(--auth-meta);
  }

  .auth-muted {
    color: var(--auth-muted);
  }

  .auth-hairline-b {
    border-bottom: 1px solid var(--auth-line);
  }

  .auth-tab {
    position: relative;
    padding: 8px 0 11px;
    min-height: 40px;
    color: var(--auth-muted);
    transition: color 0.18s ease;
    cursor: pointer;
  }

  .auth-tab:hover {
    color: var(--auth-ink);
  }

  .auth-tab-active {
    color: var(--auth-ink);
    font-weight: 500;
  }

  .auth-tab-active::after {
    content: '';
    position: absolute;
    left: 0;
    right: 0;
    bottom: -1px;
    height: 1.5px;
    background: var(--auth-accent);
  }

  .auth-input {
    display: block;
    width: 100%;
    border: 0;
    border-bottom: 1px solid var(--auth-line);
    background: transparent;
    padding: 17px 0 11px;
    font-size: 16px;
    line-height: 1.45;
    color: var(--auth-ink);
    border-radius: 0;
    transition: border-color 0.2s ease;
  }

  .auth-input::placeholder {
    color: var(--auth-muted);
  }

  .auth-input:focus {
    outline: none;
    border-bottom-color: var(--auth-accent);
  }

  .auth-eye {
    position: absolute;
    right: -6px;
    top: 50%;
    transform: translateY(-40%);
    min-width: 44px;
    min-height: 44px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: var(--auth-muted);
    padding: 8px;
    cursor: pointer;
    transition: color 0.15s ease;
  }

  .auth-eye:hover {
    color: var(--auth-ink);
  }

  .auth-submit {
    height: 48px;
    width: 100%;
    border: 0;
    border-radius: 10px;
    background: var(--auth-btn-bg);
    color: var(--auth-btn-ink);
    font-size: 15px;
    font-weight: 600;
    letter-spacing: 0.01em;
    cursor: pointer;
    transition: opacity 0.2s ease;
  }

  .auth-submit:hover:not(:disabled) {
    opacity: 0.9;
  }

  .auth-submit:disabled {
    opacity: 0.5;
    cursor: default;
  }

  .auth-err {
    font-size: 13px;
    color: var(--auth-bad);
  }

  .auth-link {
    color: var(--auth-ink);
    transition: opacity 0.15s ease;
    cursor: pointer;
  }

  .auth-link:hover {
    opacity: 0.7;
  }

  .auth-oss-link {
    color: var(--auth-meta);
    text-decoration: underline;
    text-underline-offset: 4px;
    text-decoration-thickness: 1px;
    text-decoration-color: var(--auth-line);
    transition:
      color 0.18s ease,
      text-decoration-color 0.18s ease;
  }

  .auth-oss-link:hover {
    color: var(--auth-ink);
    text-decoration-color: var(--auth-ink);
  }

  @media (prefers-reduced-motion: reduce) {
    .auth-rise {
      animation: none;
    }
  }
</style>
