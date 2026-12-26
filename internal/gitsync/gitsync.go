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
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

const (
	settingTokenKey  = "github_sync_token"
	settingRepoKey   = "github_data_repo"
	settingBranchKey = "github_data_branch"
)

type Status struct {
	Configured  bool       `json:"configured"`
	NeedsSetup  bool       `json:"needsSetup"`
	Repo        string     `json:"repo"`
	RepoURL     string     `json:"repoUrl,omitempty"`
	Branch      string     `json:"branch"`
	IsPrivate   bool       `json:"isPrivate"`
	AutoCreated bool       `json:"autoCreated"`
	LastSyncAt  *time.Time `json:"lastSyncAt,omitempty"`
	LastError   string     `json:"lastError,omitempty"`
}

type VaultSnapshot struct {
	Schema     string    `json:"schema"`
	UserID     string    `json:"userId"`
	Version    int64     `json:"version"`
	UpdatedAt  time.Time `json:"updatedAt"`
	Checksum   string    `json:"checksum"`
	IV         string    `json:"iv"`
	Ciphertext string    `json:"ciphertext"`
}

type Service struct {
	pool       *pgxpool.Pool
	httpClient *http.Client
	apiBase    string

	mu          sync.RWMutex
	token       string
	repo        string // "owner/name" or "name"
	branch      string
	isPrivate   bool
	autoCreated bool
	lastSyncAt  *time.Time
	lastError   string
	configured  bool
}

func NewService(pool *pgxpool.Pool, envToken, envRepo, envBranch string) *Service {
	if envBranch == "" {
		envBranch = "main"
	}
	if envRepo == "" {
		envRepo = "hisably-data"
	}
	return &Service{
		pool:       pool,
		httpClient: &http.Client{Timeout: 20 * time.Second},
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

// Configure sets a GitHub token + repo name from Admin UI, auto-creates the private repo if missing, and persists config.
func (s *Service) Configure(ctx context.Context, token, repo, branch string) (Status, error) {
	token = strings.TrimSpace(token)
	repo = strings.TrimSpace(repo)
	branch = strings.TrimSpace(branch)
	if repo == "" {
		repo = "hisably-data"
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
		Configured:  s.configured,
		NeedsSetup:  !s.configured,
		Repo:        s.repo,
		Branch:      s.branch,
		IsPrivate:   s.isPrivate,
		AutoCreated: s.autoCreated,
		LastSyncAt:  s.lastSyncAt,
		LastError:   s.lastError,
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
		if err := s.PushVault(ctx, snap); err != nil {
			log.Printf("[gitsync] vault push failed for user %s: %v", snap.UserID, err)
			s.mu.Lock()
			s.lastError = err.Error()
			s.mu.Unlock()
		}
	}()
}

// PushVault writes vaults/<userId>.enc.json (strictly ciphertext) to the private GitHub repo.
func (s *Service) PushVault(ctx context.Context, snap VaultSnapshot) error {
	s.mu.RLock()
	token := s.token
	repo := s.repo
	branch := s.branch
	configured := s.configured
	s.mu.RUnlock()

	if !configured || token == "" || !strings.Contains(repo, "/") {
		return errors.New("encrypted GitHub data repo is not configured")
	}

	snap.Schema = "hisably-vault-v1"
	payloadBytes, err := json.MarshalIndent(snap, "", "  ")
	if err != nil {
		return err
	}

	filePath := fmt.Sprintf("vaults/%s.enc.json", snap.UserID)
	existingSHA, err := s.getFileSHA(ctx, token, repo, filePath, branch)
	if err != nil {
		return err
	}

	bodyMap := map[string]any{
		"message": fmt.Sprintf("sync encrypted vault %s (v%d)", snap.UserID[:8], snap.Version),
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
		return err
	}
	if statusCode != http.StatusOK && statusCode != http.StatusCreated {
		return fmt.Errorf("github contents PUT failed (%d): %s", statusCode, compactErr(respBytes))
	}

	var putResp struct {
		Content struct {
			SHA string `json:"sha"`
		} `json:"content"`
	}
	_ = json.Unmarshal(respBytes, &putResp)

	now := time.Now().UTC()
	if s.pool != nil {
		_, _ = s.pool.Exec(ctx,
			`UPDATE vaults SET last_synced_sha = $1, last_synced_at = $2 WHERE user_id = $3`,
			putResp.Content.SHA, now, snap.UserID,
		)
	}

	s.mu.Lock()
	s.lastSyncAt = &now
	s.lastError = ""
	s.mu.Unlock()
	return nil
}

// SyncAll pushes every user's current encrypted vault blob to the private GitHub data repo.
func (s *Service) SyncAll(ctx context.Context) (int, error) {
	rows, err := s.pool.Query(ctx, `
		SELECT user_id, version, ciphertext, iv, checksum, updated_at
		FROM vaults
		WHERE ciphertext <> ''
	`)
	if err != nil {
		return 0, err
	}
	defer rows.Close()

	synced := 0
	for rows.Next() {
		var snap VaultSnapshot
		if err := rows.Scan(&snap.UserID, &snap.Version, &snap.Ciphertext, &snap.IV, &snap.Checksum, &snap.UpdatedAt); err != nil {
			return synced, err
		}
		if err := s.PushVault(ctx, snap); err != nil {
			return synced, err
		}
		synced++
	}
	return synced, rows.Err()
}

func (s *Service) ensurePrivateRepo(ctx context.Context, token, repoInput string) error {
	owner, name := "", strings.TrimSpace(repoInput)
	if strings.Contains(name, "/") {
		parts := strings.SplitN(name, "/", 2)
		owner, name = strings.TrimSpace(parts[0]), strings.TrimSpace(parts[1])
	}
	if name == "" {
		name = "hisably-data"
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
		"description": "Hisably encrypted user vault snapshots (zero-knowledge ciphertext)",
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
	req.Header.Set("User-Agent", "Hisably-VaultSync/0.1")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}

	resp, err := s.httpClient.Do(req)
	if err != nil {
		return nil, 0, err
	}
	defer resp.Body.Close()

	respBytes, err := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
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
