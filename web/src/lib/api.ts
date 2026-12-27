import type {
  AdminUserSummary,
  AuthStatusResponse,
  EncryptedBackupSnapshot,
  GitSyncStatus,
  InviteRecord,
  ServerUser,
  SessionInfo,
  VaultBackupSummary,
  VaultRecordResponse,
} from './types';

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !(init.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const resp = await fetch(path, {
    ...init,
    headers,
    credentials: 'include',
  });

  const text = await resp.text();
  let data: Record<string, unknown> = {};
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { error: text };
    }
  }

  if (!resp.ok) {
    throw new ApiError(resp.status, String(data.error || resp.statusText || 'Request failed'));
  }
  return data as T;
}

export const api = {
  authStatus: () => request<AuthStatusResponse>('/api/v1/auth/status'),

  authSalt: (email: string) =>
    request<{ kdfSalt: string; kdfIterations: number; recoverySalt: string }>('/api/v1/auth/salt', {
      method: 'POST',
      body: JSON.stringify({ email }),
    }),

  register: (payload: {
    email: string;
    displayName: string;
    inviteCode: string;
    authVerifier: string;
    recoveryAuthVerifier: string;
    kdfSalt: string;
    kdfIterations: number;
    wrappedDek: string;
    wrappedDekIv: string;
    recoverySalt: string;
    recoveryWrappedDek: string;
    recoveryWrappedDekIv: string;
    initialCiphertext: string;
    initialIv: string;
    initialChecksum: string;
  }) =>
    request<{ user: ServerUser }>('/api/v1/auth/register', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  login: (email: string, authVerifier: string) =>
    request<{ user: ServerUser }>('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, authVerifier }),
    }),

  logout: () => request<{ ok: boolean }>('/api/v1/auth/logout', { method: 'POST' }),

  listSessions: () => request<{ sessions: SessionInfo[] }>('/api/v1/auth/sessions'),

  revokeSession: (id: string) =>
    request<{ ok: boolean }>(`/api/v1/auth/sessions/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  recoverVerify: (email: string, recoveryAuthVerifier: string) =>
    request<{
      recoveryToken: string;
      recoveryWrappedDek: string;
      recoveryWrappedDekIv: string;
    }>('/api/v1/auth/recover/verify', {
      method: 'POST',
      body: JSON.stringify({ email, recoveryAuthVerifier }),
    }),

  recoverComplete: (payload: {
    recoveryToken: string;
    newAuthVerifier: string;
    newKdfSalt: string;
    newKdfIterations: number;
    newWrappedDek: string;
    newWrappedDekIv: string;
    newRecoveryAuthVerifier?: string;
    newRecoverySalt?: string;
    newRecoveryWrappedDek?: string;
    newRecoveryWrappedDekIv?: string;
  }) =>
    request<{ user: ServerUser }>('/api/v1/auth/recover/complete', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getVault: () => request<VaultRecordResponse>('/api/v1/vault'),

  listVaultBackups: () => request<{ backups: VaultBackupSummary[] }>('/api/v1/vault/backups'),

  fetchVaultBackup: (id: string) =>
    request<EncryptedBackupSnapshot>(`/api/v1/vault/backups/${encodeURIComponent(id)}`),

  updateVault: (payload: {
    expectedVersion: number;
    ciphertext: string;
    iv: string;
    checksum: string;
  }) =>
    request<VaultRecordResponse>('/api/v1/vault', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  serverExtract: (file: File) => {
    const fd = new FormData();
    fd.append('file', file);
    return request<{ text: string; engine: string }>('/api/v1/parse/extract', {
      method: 'POST',
      body: fd,
    });
  },

  adminListInvites: () => request<{ invites: InviteRecord[] }>('/api/v1/admin/invites'),

  adminCreateInvite: (note: string, maxUses: number, expiresInDays: number) =>
    request<{ invite: InviteRecord }>('/api/v1/admin/invites', {
      method: 'POST',
      body: JSON.stringify({ note, maxUses, expiresInDays }),
    }),

  adminRevokeInvite: (code: string) =>
    request<{ ok: boolean }>(`/api/v1/admin/invites/${encodeURIComponent(code)}`, {
      method: 'DELETE',
    }),

  adminListUsers: () => request<{ users: AdminUserSummary[] }>('/api/v1/admin/users'),

  adminGitSyncStatus: () => request<GitSyncStatus>('/api/v1/admin/gitsync'),

  adminGitSyncConfigure: (token: string, repo: string, branch = 'main') =>
    request<GitSyncStatus>('/api/v1/admin/gitsync/configure', {
      method: 'POST',
      body: JSON.stringify({ token, repo, branch }),
    }),

  adminGitSyncAll: () =>
    request<{ synced: number; status: GitSyncStatus }>('/api/v1/admin/gitsync/sync-all', {
      method: 'POST',
    }),

  adminGitSyncNightlyNow: () =>
    request<{ backedUp: number; status: GitSyncStatus }>('/api/v1/admin/gitsync/nightly-now', {
      method: 'POST',
    }),
};
