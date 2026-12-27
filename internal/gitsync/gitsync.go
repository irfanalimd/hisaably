package gitsync

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

const (
	settingTokenKey        = "github_sync_token"
	settingRepoKey         = "github_data_repo"
	settingBranchKey       = "github_data_branch"
	settingNightlyAtKey    = "github_last_nightly_at"
	nightlyBackupHourUTC   = 3 // 03:00 UTC daily
)

type Status struct {
	Configured          bool       `json:"configured"`
	NeedsSetup          bool       `json:"needsSetup"`
	Repo                string     `json:"repo"`
	RepoURL             string     `json:"repoUrl,omitempty"`
	Branch              string     `json:"branch"`
	IsPrivate           bool       `json:"isPrivate"`
	AutoCreated         bool       `json:"autoCreated"`
	LastSyncAt          *time.Time `json:"lastSyncAt,omitempty"`
	LastNightlyBackupAt *time.Time `json:"lastNightlyBackupAt,omitempty"`
	NightlySchedule     string     `json:"nightlySchedule"`
	LastError           string     `json:"lastError,omitempty"`
}

// KeyEnvelope stores strictly zero-knowledge public crypto parameters (salts + wrapped DEK ciphertexts)
// so any user can restore and decrypt their GitHub backup using their master password OR One-Time Recovery Key.
type KeyEnvelope struct {
	KdfSalt              string `json:"kdfSalt,omitempty"`
	KdfIterations        int    `json:"kdfIterations,omitempty"`
	WrappedDek           string `json:"wrappedDek,omitempty"`
	WrappedDekIv         string `json:"wrappedDekIv,omitempty"`
	RecoverySalt         string `json:"recoverySalt,omitempty"`
	RecoveryWrappedDek   string `json:"recoveryWrappedDek,omitempty"`
	RecoveryWrappedDekIv string `json:"recoveryWrappedDekIv,omitempty"`
}

type VaultSnapshot struct {
	Schema      string       `json:"schema"`
	UserID      string       `json:"userId"`
	Version     int64        `json:"version"`
	UpdatedAt   time.Time    `json:"updatedAt"`
	Checksum    string       `json:"checksum"`
	IV          string       `json:"iv"`
	Ciphertext  string       `json:"ciphertext"`
	KeyEnvelope *KeyEnvelope `json:"keyEnvelope,omitempty"`
}

type BackupSummary struct {
	ID   string `json:"id"`   // "latest" or "YYYY-MM-DD"
	Path string `json:"path"` // repo path
	Kind string `json:"kind"` // "live" or "nightly"
}

type Service struct {
	pool       *pgxpool.Pool
	httpClient *http.Client
	apiBase    string

	mu                  sync.RWMutex
	token               string
	repo                string // "owner/name" or "name"
	branch              string
	isPrivate           bool
	autoCreated         bool
	lastSyncAt          *time.Time
	lastNightlyBackupAt *time.Time
	lastError           string
	configured          bool
}

func NewService(pool *pgxpool.Pool, envToken, envRepo, envBranch string) *Service {
	if envBranch == "" {
		envBranch = "main"
	}
	if envRepo == "" {
		envRepo = "hisaably-data"
	}
	return &Service{
		pool:       pool,
		httpClient: &http.Client{Timeout: 25 * time.Second},
		apiBase:    "https://api.github.com",
		token:      strings.TrimSpace(envToken),
		repo:       strings.TrimSpace(envRepo),
		branch:     strings.TrimSpace(envBranch),
	}
}

// Bootstrap loads persisted settings (if env vars aren't set) and ensures the private data repo exists.
func (s *Service) Bootstrap(ctx context.Context) Status {
	s.loadPersistedConfig(ctx)

	s.mu.RLock()
	token := s.token
	repo := s.repo
	s.mu.RUnlock()

	if token == "" {
		s.mu.Lock()
		s.configured = false
		s.lastError = ""
		s.mu.Unlock()
		return s.Status()
	}

	if err := s.ensurePrivateRepo(ctx, token, repo); err != nil {
		log.Printf("[gitsync] bootstrap warning: %v", err)
		s.mu.Lock()
		s.lastError = err.Error()
		s.configured = false
		s.mu.Unlock()
	}
	return s.Status()
}

// StartNightlyScheduler launches a lightweight background goroutine that runs encrypted nightly
// backups of all user vaults into backups/nightly/YYYY-MM-DD/<userId>.enc.json at 03:00 UTC daily.
func (s *Service) StartNightlyScheduler(ctx context.Context) {
	go func() {
		// On boot, if configured and >24h since last nightly backup (or never run), catch up after 15s
		select {
		case <-ctx.Done():
			return
		case <-time.After(15 * time.Second):
		}

		s.mu.RLock()
		cfg := s.configured
		lastNightly := s.lastNightlyBackupAt
		s.mu.RUnlock()

		if cfg && (lastNightly == nil || time.Since(*lastNightly) > 23*time.Hour) {
			if n, err := s.RunNightlyBackup(ctx); err != nil {
				log.Printf("[gitsync] initial nightly backup warning: %v", err)
			} else if n > 0 {
				log.Printf("[gitsync] initial nightly encrypted backup completed (%d vault(s))", n)
			}
		}

		for {
			now := time.Now().UTC()
			next := time.Date(now.Year(), now.Month(), now.Day(), nightlyBackupHourUTC, 0, 0, 0, time.UTC)
			if !next.After(now) {
				next = next.Add(24 * time.Hour)
			}
			timer := time.NewTimer(time.Until(next))
			select {
			case <-ctx.Done():
				timer.Stop()
				return
			case <-timer.C:
				s.mu.RLock()
				ok := s.configured
				s.mu.RUnlock()
				if !ok {
					continue
				}
				runCtx, cancel := context.WithTimeout(ctx, 2*time.Minute)
				n, err := s.RunNightlyBackup(runCtx)
				cancel()
				if err != nil {
					log.Printf("[gitsync] nightly encrypted backup failed: %v", err)
				} else {
					log.Printf("[gitsync] nightly encrypted backup completed (%d vault(s))", n)
				}
			}
		}
	}()
}

// Configure sets a GitHub token + repo name from Admin UI, auto-creates the private repo if missing, and persists config.
func (s *Service) Configure(ctx context.Context, token, repo, branch string) (Status, error) {
	token = strings.TrimSpace(token)
	repo = strings.TrimSpace(repo)
	branch = strings.TrimSpace(branch)
	if repo == "" {
		repo = "hisaably-data"
	}
	if branch == "" {
		branch = "main"
	}
	if token == "" {
		return s.Status(), errors.New("GitHub personal access token (with repo scope) is required")
	}

	if err := s.ensurePrivateRepo(ctx, token, repo); err != nil {
		s.mu.Lock()
		s.lastError = err.Error()
		s.mu.Unlock()
		return s.Status(), err
	}

	s.mu.RLock()
	resolvedRepo := s.repo
	s.mu.RUnlock()

	s.mu.Lock()
	s.token = token
	s.branch = branch
	s.lastError = ""
	s.mu.Unlock()

	_ = s.saveSetting(ctx, settingTokenKey, token)
	_ = s.saveSetting(ctx, settingRepoKey, resolvedRepo)
	_ = s.saveSetting(ctx, settingBranchKey, branch)

	return s.Status(), nil
}

func (s *Service) Status() Status {
	s.mu.RLock()
	defer s.mu.RUnlock()

	st := Status{
		Configured:          s.configured,
		NeedsSetup:          !s.configured,
		Repo:                s.repo,
		Branch:              s.branch,
		IsPrivate:           s.isPrivate,
		AutoCreated:         s.autoCreated,
		LastSyncAt:          s.lastSyncAt,
		LastNightlyBackupAt: s.lastNightlyBackupAt,
		NightlySchedule:     "Daily 03:00 UTC",
		LastError:           s.lastError,
	}
	if strings.Contains(s.repo, "/") {
		st.RepoURL = "https://github.com/" + s.repo
	}
	return st
}

// PushVaultAsync triggers a non-blocking encrypted snapshot push to the private GitHub data repo.
func (s *Service) PushVaultAsync(snap VaultSnapshot) {
	s.mu.RLock()
	ok := s.configured && s.token != "" && strings.Contains(s.repo, "/")
	s.mu.RUnlock()
	if !ok {
		return
	}

	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 25*time.Second)
		defer cancel()
		if snap.KeyEnvelope == nil && s.pool != nil {
			if env, err := s.loadKeyEnvelope(ctx, snap.UserID); err == nil {
				snap.KeyEnvelope = env
			}
		}
		if err := s.PushVault(ctx, snap); err != nil {
			log.Printf("[gitsync] vault push failed for user %s: %v", snap.UserID, err)
			s.mu.Lock()
			s.lastError = err.Error()
			s.mu.Unlock()
		}
	}()
}

// PushVault writes vaults/<userId>.enc.json (strictly ciphertext + public crypto envelope) to the private GitHub repo.
func (s *Service) PushVault(ctx context.Context, snap VaultSnapshot) error {
	filePath := fmt.Sprintf("vaults/%s.enc.json", snap.UserID)
	shortID := snap.UserID
	if len(shortID) > 8 {
		shortID = shortID[:8]
	}
	msg := fmt.Sprintf("sync encrypted vault %s (v%d)", shortID, snap.Version)
	sha, err := s.putSnapshotAtPath(ctx, snap, filePath, msg)
	if err != nil {
		return err
	}

	now := time.Now().UTC()
	if s.pool != nil {
		_, _ = s.pool.Exec(ctx,
			`UPDATE vaults SET last_synced_sha = $1, last_synced_at = $2 WHERE user_id = $3`,
			sha, now, snap.UserID,
		)
	}

	s.mu.Lock()
	s.lastSyncAt = &now
	s.lastError = ""
	s.mu.Unlock()
	return nil
}

func (s *Service) putSnapshotAtPath(ctx context.Context, snap VaultSnapshot, filePath, commitMsg string) (string, error) {
	s.mu.RLock()
	token := s.token
	repo := s.repo
	branch := s.branch
	configured := s.configured
	s.mu.RUnlock()

	if !configured || token == "" || !strings.Contains(repo, "/") {
		return "", errors.New("encrypted GitHub data repo is not configured")
	}

	snap.Schema = "hisaably-vault-v1"
	payloadBytes, err := json.MarshalIndent(snap, "", "  ")
	if err != nil {
		return "", err
	}

	existingSHA, err := s.getFileSHA(ctx, token, repo, filePath, branch)
	if err != nil {
		return "", err
	}

	bodyMap := map[string]any{
		"message": commitMsg,
		"content": base64.StdEncoding.EncodeToString(payloadBytes),
		"branch":  branch,
	}
	if existingSHA != "" {
		bodyMap["sha"] = existingSHA
	}

	reqBytes, _ := json.Marshal(bodyMap)
	endpoint := fmt.Sprintf("%s/repos/%s/contents/%s", s.apiBase, repo, filePath)
	respBytes, statusCode, err := s.doGitHubRequest(ctx, http.MethodPut, endpoint, token, reqBytes)
	if err != nil {
		return "", err
	}
	if statusCode != http.StatusOK && statusCode != http.StatusCreated {
		return "", fmt.Errorf("github contents PUT failed (%d): %s", statusCode, compactErr(respBytes))
	}

	var putResp struct {
		Content struct {
			SHA string `json:"sha"`
		} `json:"content"`
	}
	_ = json.Unmarshal(respBytes, &putResp)
	return putResp.Content.SHA, nil
}

// SyncAll pushes every user's current encrypted vault blob (with key envelope) to vaults/<userId>.enc.json.
func (s *Service) SyncAll(ctx context.Context) (int, error) {
	snaps, err := s.listAllVaultSnapshots(ctx)
	if err != nil {
		return 0, err
	}
	synced := 0
	for _, snap := range snaps {
		if err := s.PushVault(ctx, snap); err != nil {
			return synced, err
		}
		synced++
	}
	return synced, nil
}

// RunNightlyBackup writes both the live encrypted pointer AND a dated nightly snapshot
// (backups/nightly/YYYY-MM-DD/<userId>.enc.json) for every user in the instance.
func (s *Service) RunNightlyBackup(ctx context.Context) (int, error) {
	snaps, err := s.listAllVaultSnapshots(ctx)
	if err != nil {
		return 0, err
	}
	today := time.Now().UTC().Format("2006-01-02")
	backedUp := 0
	for _, snap := range snaps {
		if err := s.PushVault(ctx, snap); err != nil {
			return backedUp, err
		}
		shortID := snap.UserID
		if len(shortID) > 8 {
			shortID = shortID[:8]
		}
		nightlyPath := fmt.Sprintf("backups/nightly/%s/%s.enc.json", today, snap.UserID)
		msg := fmt.Sprintf("nightly encrypted backup %s (%s v%d)", today, shortID, snap.Version)
		if _, err := s.putSnapshotAtPath(ctx, snap, nightlyPath, msg); err != nil {
			return backedUp, err
		}
		backedUp++
	}

	now := time.Now().UTC()
	s.mu.Lock()
	s.lastNightlyBackupAt = &now
	s.lastSyncAt = &now
	s.lastError = ""
	s.mu.Unlock()
	_ = s.saveSetting(ctx, settingNightlyAtKey, now.Format(time.RFC3339))
	return backedUp, nil
}

// ListUserBackups returns the live backup plus available nightly dated snapshots for a specific user.
func (s *Service) ListUserBackups(ctx context.Context, userID string) ([]BackupSummary, error) {
	s.mu.RLock()
	token := s.token
	repo := s.repo
	branch := s.branch
	configured := s.configured
	s.mu.RUnlock()

	if !configured || token == "" || !strings.Contains(repo, "/") {
		return []BackupSummary{}, nil
	}

	out := []BackupSummary{}
	livePath := fmt.Sprintf("vaults/%s.enc.json", userID)
	if sha, err := s.getFileSHA(ctx, token, repo, livePath, branch); err == nil && sha != "" {
		out = append(out, BackupSummary{ID: "latest", Path: livePath, Kind: "live"})
	}

	// List backups/nightly date folders (most recent first, max 14 checked to stay light on GitHub API)
	dirEndpoint := fmt.Sprintf("%s/repos/%s/contents/backups/nightly?ref=%s", s.apiBase, repo, branch)
	respBytes, statusCode, err := s.doGitHubRequest(ctx, http.MethodGet, dirEndpoint, token, nil)
	if err == nil && statusCode == http.StatusOK {
		var entries []struct {
			Name string `json:"name"`
			Type string `json:"type"`
		}
		if json.Unmarshal(respBytes, &entries) == nil {
			dates := []string{}
			for _, e := range entries {
				if e.Type == "dir" && len(e.Name) == 10 {
					dates = append(dates, e.Name)
				}
			}
			sort.Sort(sort.Reverse(sort.StringSlice(dates)))
			if len(dates) > 14 {
				dates = dates[:14]
			}
			for _, d := range dates {
				p := fmt.Sprintf("backups/nightly/%s/%s.enc.json", d, userID)
				if sha, err := s.getFileSHA(ctx, token, repo, p, branch); err == nil && sha != "" {
					out = append(out, BackupSummary{ID: d, Path: p, Kind: "nightly"})
				}
			}
		}
	}

	return out, nil
}

// FetchUserBackup pulls a user's encrypted vault snapshot from the private GitHub data repository.
func (s *Service) FetchUserBackup(ctx context.Context, userID, backupID string) (*VaultSnapshot, error) {
	s.mu.RLock()
	token := s.token
	repo := s.repo
	branch := s.branch
	configured := s.configured
	s.mu.RUnlock()

	if !configured || token == "" || !strings.Contains(repo, "/") {
		return nil, errors.New("encrypted GitHub backup repository is not configured")
	}

	var filePath string
	if backupID == "" || backupID == "latest" {
		filePath = fmt.Sprintf("vaults/%s.enc.json", userID)
	} else {
		// Validate YYYY-MM-DD strictly to prevent path traversal
		if _, err := time.Parse("2006-01-02", backupID); err != nil {
			return nil, errors.New("invalid backup date format")
		}
		filePath = fmt.Sprintf("backups/nightly/%s/%s.enc.json", backupID, userID)
	}

	endpoint := fmt.Sprintf("%s/repos/%s/contents/%s?ref=%s", s.apiBase, repo, filePath, branch)
	respBytes, statusCode, err := s.doGitHubRequest(ctx, http.MethodGet, endpoint, token, nil)
	if err != nil {
		return nil, err
	}
	if statusCode == http.StatusNotFound {
		return nil, errors.New("encrypted backup snapshot not found for this account")
	}
	if statusCode != http.StatusOK {
		return nil, fmt.Errorf("github contents GET failed (%d): %s", statusCode, compactErr(respBytes))
	}

	var fileResp struct {
		Content  string `json:"content"`
		Encoding string `json:"encoding"`
	}
	if err := json.Unmarshal(respBytes, &fileResp); err != nil {
		return nil, err
	}
	cleanedB64 := strings.ReplaceAll(fileResp.Content, "\n", "")
	decoded, err := base64.StdEncoding.DecodeString(cleanedB64)
	if err != nil {
		return nil, fmt.Errorf("decode backup file: %w", err)
	}

	var snap VaultSnapshot
	if err := json.Unmarshal(decoded, &snap); err != nil {
		return nil, fmt.Errorf("parse encrypted backup snapshot: %w", err)
	}
	if snap.UserID != userID {
		return nil, errors.New("backup user mismatch")
	}
	return &snap, nil
}

func (s *Service) listAllVaultSnapshots(ctx context.Context) ([]VaultSnapshot, error) {
	if s.pool == nil {
		return nil, errors.New("database pool unavailable")
	}
	rows, err := s.pool.Query(ctx, `
		SELECT v.user_id, v.version, v.ciphertext, v.iv, v.checksum, v.updated_at,
		       u.kdf_salt, u.kdf_iterations, u.wrapped_dek, u.wrapped_dek_iv,
		       u.recovery_salt, u.recovery_wrapped_dek, u.recovery_wrapped_dek_iv
		FROM vaults v
		JOIN users u ON u.id = v.user_id
		WHERE v.ciphertext <> ''
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []VaultSnapshot
	for rows.Next() {
		var snap VaultSnapshot
		var env KeyEnvelope
		if err := rows.Scan(
			&snap.UserID, &snap.Version, &snap.Ciphertext, &snap.IV, &snap.Checksum, &snap.UpdatedAt,
			&env.KdfSalt, &env.KdfIterations, &env.WrappedDek, &env.WrappedDekIv,
			&env.RecoverySalt, &env.RecoveryWrappedDek, &env.RecoveryWrappedDekIv,
		); err != nil {
			return out, err
		}
		snap.KeyEnvelope = &env
		out = append(out, snap)
	}
	return out, rows.Err()
}

func (s *Service) loadKeyEnvelope(ctx context.Context, userID string) (*KeyEnvelope, error) {
	if s.pool == nil {
		return nil, errors.New("no db pool")
	}
	var env KeyEnvelope
	err := s.pool.QueryRow(ctx, `
		SELECT kdf_salt, kdf_iterations, wrapped_dek, wrapped_dek_iv,
		       recovery_salt, recovery_wrapped_dek, recovery_wrapped_dek_iv
		FROM users
		WHERE id = $1
	`, userID).Scan(
		&env.KdfSalt, &env.KdfIterations, &env.WrappedDek, &env.WrappedDekIv,
		&env.RecoverySalt, &env.RecoveryWrappedDek, &env.RecoveryWrappedDekIv,
	)
	if err != nil {
		return nil, err
	}
	return &env, nil
}

func (s *Service) ensurePrivateRepo(ctx context.Context, token, repoInput string) error {
	owner, name := "", strings.TrimSpace(repoInput)
	if strings.Contains(name, "/") {
		parts := strings.SplitN(name, "/", 2)
		owner, name = strings.TrimSpace(parts[0]), strings.TrimSpace(parts[1])
	}
	if name == "" {
		name = "hisaably-data"
	}
	if owner == "" {
		login, err := s.getAuthenticatedLogin(ctx, token)
		if err != nil {
			return fmt.Errorf("verify GitHub token: %w", err)
		}
		owner = login
	}

	fullRepo := owner + "/" + name
	endpoint := fmt.Sprintf("%s/repos/%s", s.apiBase, fullRepo)
	respBytes, statusCode, err := s.doGitHubRequest(ctx, http.MethodGet, endpoint, token, nil)
	if err != nil {
		return err
	}

	if statusCode == http.StatusOK {
		var repoInfo struct {
			FullName      string `json:"full_name"`
			Private       bool   `json:"private"`
			DefaultBranch string `json:"default_branch"`
		}
		_ = json.Unmarshal(respBytes, &repoInfo)
		s.mu.Lock()
		s.repo = repoInfo.FullName
		if repoInfo.DefaultBranch != "" {
			s.branch = repoInfo.DefaultBranch
		}
		s.isPrivate = repoInfo.Private
		s.configured = true
		s.autoCreated = false
		if !repoInfo.Private {
			s.lastError = "warning: data repository is currently public — switch it to private on GitHub"
		} else {
			s.lastError = ""
		}
		s.mu.Unlock()
		return nil
	}

	if statusCode != http.StatusNotFound {
		return fmt.Errorf("check data repo %s failed (%d): %s", fullRepo, statusCode, compactErr(respBytes))
	}

	// Auto-create a private GitHub repository when it doesn't exist yet!
	createBody, _ := json.Marshal(map[string]any{
		"name":        name,
		"description": "Hisaably encrypted user vault snapshots (zero-knowledge ciphertext)",
		"private":     true,
		"auto_init":   true,
	})
	createResp, createStatus, err := s.doGitHubRequest(ctx, http.MethodPost, s.apiBase+"/user/repos", token, createBody)
	if err != nil {
		return err
	}
	if createStatus != http.StatusCreated && createStatus != http.StatusOK {
		return fmt.Errorf("auto-create private repo %s failed (%d): %s", name, createStatus, compactErr(createResp))
	}

	var created struct {
		FullName      string `json:"full_name"`
		Private       bool   `json:"private"`
		DefaultBranch string `json:"default_branch"`
	}
	_ = json.Unmarshal(createResp, &created)

	s.mu.Lock()
	if created.FullName != "" {
		s.repo = created.FullName
	} else {
		s.repo = fullRepo
	}
	if created.DefaultBranch != "" {
		s.branch = created.DefaultBranch
	}
	s.isPrivate = created.Private
	s.autoCreated = true
	s.configured = true
	s.lastError = ""
	s.mu.Unlock()

	log.Printf("[gitsync] auto-created private encrypted data repo: %s", s.repo)
	return nil
}

func (s *Service) getAuthenticatedLogin(ctx context.Context, token string) (string, error) {
	respBytes, statusCode, err := s.doGitHubRequest(ctx, http.MethodGet, s.apiBase+"/user", token, nil)
	if err != nil {
		return "", err
	}
	if statusCode != http.StatusOK {
		return "", fmt.Errorf("github /user returned %d: %s", statusCode, compactErr(respBytes))
	}
	var u struct {
		Login string `json:"login"`
	}
	if err := json.Unmarshal(respBytes, &u); err != nil || u.Login == "" {
		return "", errors.New("could not determine GitHub login from token")
	}
	return u.Login, nil
}

func (s *Service) getFileSHA(ctx context.Context, token, repo, filePath, branch string) (string, error) {
	endpoint := fmt.Sprintf("%s/repos/%s/contents/%s?ref=%s", s.apiBase, repo, filePath, branch)
	respBytes, statusCode, err := s.doGitHubRequest(ctx, http.MethodGet, endpoint, token, nil)
	if err != nil {
		return "", err
	}
	if statusCode == http.StatusNotFound {
		return "", nil
	}
	if statusCode != http.StatusOK {
		return "", fmt.Errorf("github contents GET failed (%d): %s", statusCode, compactErr(respBytes))
	}
	var fileInfo struct {
		SHA string `json:"sha"`
	}
	_ = json.Unmarshal(respBytes, &fileInfo)
	return fileInfo.SHA, nil
}

func (s *Service) doGitHubRequest(ctx context.Context, method, url, token string, body []byte) ([]byte, int, error) {
	var bodyReader io.Reader
	if body != nil {
		bodyReader = bytes.NewReader(body)
	}
	req, err := http.NewRequestWithContext(ctx, method, url, bodyReader)
	if err != nil {
		return nil, 0, err
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("X-GitHub-Api-Version", "2022-11-28")
	req.Header.Set("User-Agent", "Hisaably-VaultSync/0.2")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}

	resp, err := s.httpClient.Do(req)
	if err != nil {
		return nil, 0, err
	}
	defer resp.Body.Close()

	respBytes, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		return nil, resp.StatusCode, err
	}
	return respBytes, resp.StatusCode, nil
}

func (s *Service) loadPersistedConfig(ctx context.Context) {
	if s.pool == nil {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()

	if s.token == "" {
		if val, err := s.getSetting(ctx, settingTokenKey); err == nil && val != "" {
			s.token = val
		}
	}
	if val, err := s.getSetting(ctx, settingRepoKey); err == nil && val != "" && !strings.Contains(s.repo, "/") {
		s.repo = val
	}
	if val, err := s.getSetting(ctx, settingBranchKey); err == nil && val != "" {
		s.branch = val
	}
	if val, err := s.getSetting(ctx, settingNightlyAtKey); err == nil && val != "" {
		if t, err := time.Parse(time.RFC3339, val); err == nil {
			s.lastNightlyBackupAt = &t
		}
	}
}

func (s *Service) getSetting(ctx context.Context, key string) (string, error) {
	var val string
	err := s.pool.QueryRow(ctx, `SELECT value FROM app_settings WHERE key = $1`, key).Scan(&val)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", nil
	}
	return val, err
}

func (s *Service) saveSetting(ctx context.Context, key, val string) error {
	if s.pool == nil {
		return nil
	}
	_, err := s.pool.Exec(ctx, `
		INSERT INTO app_settings (key, value, updated_at)
		VALUES ($1, $2, NOW())
		ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()
	`, key, val)
	return err
}

func compactErr(b []byte) string {
	var e struct {
		Message string `json:"message"`
	}
	if json.Unmarshal(b, &e) == nil && e.Message != "" {
		return e.Message
	}
	s := strings.TrimSpace(string(b))
	if len(s) > 160 {
		return s[:160]
	}
	return s
}
