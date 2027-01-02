package api

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/irfanalimd/hisaably/internal/auth"
	"github.com/irfanalimd/hisaably/internal/capture"
	"github.com/irfanalimd/hisaably/internal/config"
	"github.com/irfanalimd/hisaably/internal/gitsync"
	"github.com/irfanalimd/hisaably/internal/market"
	"github.com/irfanalimd/hisaably/internal/ocr"
	"github.com/irfanalimd/hisaably/internal/vault"
)

type ctxKey string

const userCtxKey ctxKey = "hisaably_user"

type Server struct {
	cfg     config.Config
	auth    *auth.Service
	vault   *vault.Service
	gitSync *gitsync.Service
	ocr     *ocr.Service
	market  *market.Service
	capture *capture.Service
	spa     http.Handler
}

func NewServer(
	cfg config.Config,
	authSvc *auth.Service,
	vaultSvc *vault.Service,
	gitSyncSvc *gitsync.Service,
	ocrSvc *ocr.Service,
	marketSvc *market.Service,
	captureSvc *capture.Service,
	spa http.Handler,
) *Server {
	if marketSvc == nil {
		marketSvc = market.NewService()
	}
	return &Server{
		cfg:     cfg,
		auth:    authSvc,
		vault:   vaultSvc,
		gitSync: gitSyncSvc,
		ocr:     ocrSvc,
		market:  marketSvc,
		capture: captureSvc,
		spa:     spa,
	}
}

func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()

	// Health & status
	mux.HandleFunc("GET /api/v1/health", s.handleHealth)
	mux.HandleFunc("GET /api/v1/auth/status", s.handleAuthStatus)

	// Zero-knowledge authentication
	mux.HandleFunc("POST /api/v1/auth/salt", s.handleAuthSalt)
	mux.HandleFunc("POST /api/v1/auth/register", s.handleRegister)
	mux.HandleFunc("POST /api/v1/auth/login", s.handleLogin)
	mux.HandleFunc("POST /api/v1/auth/logout", s.handleLogout)
	mux.HandleFunc("POST /api/v1/auth/recover/verify", s.handleRecoverVerify)
	mux.HandleFunc("POST /api/v1/auth/recover/complete", s.handleRecoverComplete)
	mux.Handle("GET /api/v1/auth/sessions", s.requireAuth(http.HandlerFunc(s.handleListSessions)))
	mux.Handle("DELETE /api/v1/auth/sessions/{id}", s.requireAuth(http.HandlerFunc(s.handleRevokeSession)))

	// Encrypted Vault (strictly authenticated, zero-knowledge ciphertext only)
	mux.Handle("GET /api/v1/vault", s.requireAuth(http.HandlerFunc(s.handleGetVault)))
	mux.Handle("PUT /api/v1/vault", s.requireAuth(http.HandlerFunc(s.handleUpdateVault)))
	mux.Handle("GET /api/v1/vault/backups", s.requireAuth(http.HandlerFunc(s.handleListVaultBackups)))
	mux.Handle("GET /api/v1/vault/backups/{id}", s.requireAuth(http.HandlerFunc(s.handleFetchVaultBackup)))

	// Quick Capture API (write-only Bearer token for chatbots / Meta Muse / Shortcuts)
	mux.HandleFunc("GET /api/v1/capture/categories", s.handleCaptureCategories)
	mux.HandleFunc("POST /api/v1/capture", s.handleCaptureSubmit)

	// Quick Capture management & Sealed Inbox (session-authenticated)
	mux.Handle("GET /api/v1/capture/tokens", s.requireAuth(http.HandlerFunc(s.handleListCaptureTokens)))
	mux.Handle("PUT /api/v1/capture/config", s.requireAuth(http.HandlerFunc(s.handleUpdateCaptureConfig)))
	mux.Handle("POST /api/v1/capture/tokens", s.requireAuth(http.HandlerFunc(s.handleCreateCaptureToken)))
	mux.Handle("DELETE /api/v1/capture/tokens/{id}", s.requireAuth(http.HandlerFunc(s.handleRevokeCaptureToken)))
	mux.Handle("GET /api/v1/inbox", s.requireAuth(http.HandlerFunc(s.handleListInbox)))
	mux.Handle("POST /api/v1/inbox/ack", s.requireAuth(http.HandlerFunc(s.handleAckInbox)))

	// Ephemeral heavy-batch OCR / PDF text extraction fallback
	mux.Handle("POST /api/v1/parse/extract", s.requireAuth(http.HandlerFunc(s.handleServerExtract)))

	// Public live market prices proxy (receives ONLY public ticker symbols + start date; zero portfolio data)
	mux.Handle("GET /api/v1/market/prices", s.requireAuth(http.HandlerFunc(s.handleMarketPrices)))

	// Admin endpoints (invite-only management + private encrypted GitHub data repo bootstrap/sync)
	mux.Handle("GET /api/v1/admin/invites", s.requireAdmin(http.HandlerFunc(s.handleListInvites)))
	mux.Handle("POST /api/v1/admin/invites", s.requireAdmin(http.HandlerFunc(s.handleCreateInvite)))
	mux.Handle("DELETE /api/v1/admin/invites/{code}", s.requireAdmin(http.HandlerFunc(s.handleRevokeInvite)))
	mux.Handle("GET /api/v1/admin/users", s.requireAdmin(http.HandlerFunc(s.handleListUsers)))
	mux.Handle("GET /api/v1/admin/gitsync", s.requireAdmin(http.HandlerFunc(s.handleGitSyncStatus)))
	mux.Handle("POST /api/v1/admin/gitsync/configure", s.requireAdmin(http.HandlerFunc(s.handleGitSyncConfigure)))
	mux.Handle("POST /api/v1/admin/gitsync/sync-all", s.requireAdmin(http.HandlerFunc(s.handleGitSyncAll)))
	mux.Handle("POST /api/v1/admin/gitsync/nightly-now", s.requireAdmin(http.HandlerFunc(s.handleGitSyncNightlyNow)))

	// Embedded SPA static frontend
	if s.spa != nil {
		mux.Handle("/", s.spa)
	}

	return withSecurityHeaders(withGzip(mux))
}

func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"status": "ok",
		"time":   time.Now().UTC(),
	})
}

func (s *Server) handleAuthStatus(w http.ResponseWriter, r *http.Request) {
	initialized, err := s.auth.IsInitialized(r.Context())
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "failed to read instance status")
		return
	}

	var currentUser *auth.User
	if cookie, err := r.Cookie(auth.SessionCookieName); err == nil && cookie.Value != "" {
		if u, err := s.auth.AuthenticateSession(r.Context(), cookie.Value); err == nil {
			currentUser = u
		}
	}

	resp := map[string]any{
		"initialized": initialized,
		"user":        currentUser,
		"serverOcr":   s.ocr.Capabilities(),
	}
	if currentUser != nil && currentUser.Role == "admin" {
		resp["gitSync"] = s.gitSync.Status()
	} else {
		st := s.gitSync.Status()
		resp["gitSync"] = map[string]any{
			"configured":          st.Configured,
			"needsSetup":          st.NeedsSetup,
			"lastSyncAt":          st.LastSyncAt,
			"lastNightlyBackupAt": st.LastNightlyBackupAt,
			"nightlySchedule":     st.NightlySchedule,
		}
	}

	writeJSON(w, http.StatusOK, resp)
}

func (s *Server) handleAuthSalt(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Email string `json:"email"`
	}
	if err := decodeJSON(r, &body); err != nil || strings.TrimSpace(body.Email) == "" {
		writeErr(w, http.StatusBadRequest, "email is required")
		return
	}
	kdfSalt, iterations, recSalt, err := s.auth.GetSaltBundle(r.Context(), body.Email)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "failed to look up salt bundle")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"kdfSalt":       kdfSalt,
		"kdfIterations": iterations,
		"recoverySalt":  recSalt,
	})
}

func (s *Server) handleRegister(w http.ResponseWriter, r *http.Request) {
	var in auth.RegisterInput
	if err := decodeJSON(r, &in); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid registration payload")
		return
	}
	user, rawToken, err := s.auth.Register(r.Context(), in, r.UserAgent())
	if err != nil {
		switch {
		case errors.Is(err, auth.ErrInviteRequired):
			writeErr(w, http.StatusForbidden, err.Error())
		case errors.Is(err, auth.ErrEmailExists):
			writeErr(w, http.StatusConflict, err.Error())
		default:
			writeErr(w, http.StatusBadRequest, err.Error())
		}
		return
	}

	// Push initial encrypted vault snapshot to private data repo if configured
	if in.InitialCiphertext != "" && s.gitSync != nil {
		s.gitSync.PushVaultAsync(gitsync.VaultSnapshot{
			UserID:     user.ID,
			Version:    1,
			UpdatedAt:  user.CreatedAt,
			Checksum:   in.InitialChecksum,
			IV:         in.InitialIv,
			Ciphertext: in.InitialCiphertext,
		})
	}

	s.setSessionCookie(w, rawToken)
	writeJSON(w, http.StatusCreated, map[string]any{"user": user})
}

func (s *Server) handleLogin(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Email        string `json:"email"`
		AuthVerifier string `json:"authVerifier"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid login payload")
		return
	}
	user, rawToken, err := s.auth.Login(r.Context(), body.Email, body.AuthVerifier, r.UserAgent())
	if err != nil {
		if errors.Is(err, auth.ErrInvalidCredentials) {
			writeErr(w, http.StatusUnauthorized, err.Error())
			return
		}
		writeErr(w, http.StatusInternalServerError, "login failed")
		return
	}
	s.setSessionCookie(w, rawToken)
	writeJSON(w, http.StatusOK, map[string]any{"user": user})
}

func (s *Server) handleLogout(w http.ResponseWriter, r *http.Request) {
	if cookie, err := r.Cookie(auth.SessionCookieName); err == nil {
		_ = s.auth.Logout(r.Context(), cookie.Value)
	}
	http.SetCookie(w, &http.Cookie{
		Name:     auth.SessionCookieName,
		Value:    "",
		Path:     "/",
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
		Secure:   s.cfg.CookieSecure,
		MaxAge:   -1,
	})
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleListSessions(w http.ResponseWriter, r *http.Request) {
	user := currentUser(r.Context())
	rawToken := ""
	if cookie, err := r.Cookie(auth.SessionCookieName); err == nil {
		rawToken = cookie.Value
	}
	sessions, err := s.auth.ListUserSessions(r.Context(), user.ID, rawToken)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "failed to list active sessions")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"sessions": sessions})
}

func (s *Server) handleRevokeSession(w http.ResponseWriter, r *http.Request) {
	user := currentUser(r.Context())
	sessionID := strings.TrimSpace(r.PathValue("id"))
	if sessionID == "" {
		writeErr(w, http.StatusBadRequest, "session id is required")
		return
	}
	if err := s.auth.RevokeUserSession(r.Context(), user.ID, sessionID); err != nil {
		if errors.Is(err, auth.ErrSessionNotFound) {
			writeErr(w, http.StatusNotFound, err.Error())
			return
		}
		writeErr(w, http.StatusInternalServerError, "failed to revoke session")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleRecoverVerify(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Email                string `json:"email"`
		RecoveryAuthVerifier string `json:"recoveryAuthVerifier"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid recovery request")
		return
	}
	token, wrappedDek, wrappedDekIv, err := s.auth.VerifyRecoveryKey(r.Context(), body.Email, body.RecoveryAuthVerifier)
	if err != nil {
		writeErr(w, http.StatusUnauthorized, "invalid email or recovery key")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"recoveryToken":        token,
		"recoveryWrappedDek":   wrappedDek,
		"recoveryWrappedDekIv": wrappedDekIv,
	})
}

func (s *Server) handleRecoverComplete(w http.ResponseWriter, r *http.Request) {
	var in auth.CompleteRecoveryInput
	if err := decodeJSON(r, &in); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid recovery completion payload")
		return
	}
	user, rawToken, err := s.auth.CompleteRecovery(r.Context(), in, r.UserAgent())
	if err != nil {
		writeErr(w, http.StatusUnauthorized, err.Error())
		return
	}
	s.setSessionCookie(w, rawToken)
	writeJSON(w, http.StatusOK, map[string]any{"user": user})
}

func (s *Server) handleGetVault(w http.ResponseWriter, r *http.Request) {
	user := currentUser(r.Context())
	rec, err := s.vault.Get(r.Context(), user.ID)
	if err != nil {
		if errors.Is(err, vault.ErrNotFound) {
			writeErr(w, http.StatusNotFound, err.Error())
			return
		}
		writeErr(w, http.StatusInternalServerError, "failed to load vault")
		return
	}
	writeJSON(w, http.StatusOK, rec)
}

func (s *Server) handleUpdateVault(w http.ResponseWriter, r *http.Request) {
	user := currentUser(r.Context())
	var in vault.UpdateInput
	if err := decodeJSON(r, &in); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid vault payload")
		return
	}
	rec, err := s.vault.Update(r.Context(), user.ID, in)
	if err != nil {
		if errors.Is(err, vault.ErrVersionConflict) {
			writeErr(w, http.StatusConflict, err.Error())
			return
		}
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, rec)
}

func (s *Server) handleServerExtract(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, s.cfg.MaxUploadBytes)
	if err := r.ParseMultipartForm(s.cfg.MaxUploadBytes); err != nil {
		writeErr(w, http.StatusBadRequest, "upload exceeds limit or invalid multipart form")
		return
	}
	file, header, err := r.FormFile("file")
	if err != nil {
		writeErr(w, http.StatusBadRequest, "missing file upload")
		return
	}
	defer file.Close()

	data, err := io.ReadAll(io.LimitReader(file, s.cfg.MaxUploadBytes))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "failed reading uploaded file")
		return
	}

	res, err := s.ocr.Extract(r.Context(), header.Filename, data)
	if err != nil {
		writeErr(w, http.StatusUnprocessableEntity, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleMarketPrices(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	rawSymbols := q["symbols"]
	start := strings.TrimSpace(q.Get("start"))
	forceVal := strings.ToLower(strings.TrimSpace(q.Get("force")))
	force := forceVal == "1" || forceVal == "true"

	resp, err := s.market.FetchPrices(r.Context(), rawSymbols, start, force)
	if err != nil {
		switch {
		case errors.Is(err, market.ErrNoValidSymbols),
			errors.Is(err, market.ErrTooManySymbols),
			errors.Is(err, market.ErrInvalidStartDate):
			writeErr(w, http.StatusBadRequest, err.Error())
		default:
			writeErr(w, http.StatusBadGateway, "failed to fetch market prices")
		}
		return
	}
	writeJSON(w, http.StatusOK, resp)
}

func (s *Server) handleListInvites(w http.ResponseWriter, r *http.Request) {
	invites, err := s.auth.ListInvites(r.Context())
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "failed to list invites")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"invites": invites})
}

func (s *Server) handleCreateInvite(w http.ResponseWriter, r *http.Request) {
	admin := currentUser(r.Context())
	var body struct {
		Note          string `json:"note"`
		MaxUses       int    `json:"maxUses"`
		ExpiresInDays int    `json:"expiresInDays"`
	}
	_ = decodeJSON(r, &body)

	inv, err := s.auth.CreateInvite(r.Context(), &admin.ID, body.Note, body.MaxUses, body.ExpiresInDays)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "failed to create invite")
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"invite": inv})
}

func (s *Server) handleRevokeInvite(w http.ResponseWriter, r *http.Request) {
	code := r.PathValue("code")
	if err := s.auth.RevokeInvite(r.Context(), code); err != nil {
		writeErr(w, http.StatusInternalServerError, "failed to revoke invite")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleListUsers(w http.ResponseWriter, r *http.Request) {
	users, err := s.auth.ListUsersAdmin(r.Context())
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "failed to list users")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"users": users})
}

func (s *Server) handleGitSyncStatus(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, s.gitSync.Status())
}

func (s *Server) handleGitSyncConfigure(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Token  string `json:"token"`
		Repo   string `json:"repo"`
		Branch string `json:"branch"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid sync configuration")
		return
	}
	st, err := s.gitSync.Configure(r.Context(), body.Token, body.Repo, body.Branch)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{
			"error":  err.Error(),
			"status": st,
		})
		return
	}
	_, _ = s.gitSync.SyncAll(r.Context())
	writeJSON(w, http.StatusOK, s.gitSync.Status())
}

func (s *Server) handleListVaultBackups(w http.ResponseWriter, r *http.Request) {
	user := currentUser(r.Context())
	backups, err := s.gitSync.ListUserBackups(r.Context(), user.ID)
	if err != nil {
		writeErr(w, http.StatusBadGateway, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"backups": backups})
}

func (s *Server) handleFetchVaultBackup(w http.ResponseWriter, r *http.Request) {
	user := currentUser(r.Context())
	backupID := r.PathValue("id")
	snap, err := s.gitSync.FetchUserBackup(r.Context(), user.ID, backupID)
	if err != nil {
		writeErr(w, http.StatusNotFound, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, snap)
}

func extractCaptureToken(r *http.Request) string {
	authz := strings.TrimSpace(r.Header.Get("Authorization"))
	if len(authz) > 7 && strings.EqualFold(authz[:7], "Bearer ") {
		return strings.TrimSpace(authz[7:])
	}
	if alt := strings.TrimSpace(r.Header.Get("X-Hisaably-Capture-Key")); alt != "" {
		return alt
	}
	return ""
}

func (s *Server) handleCaptureCategories(w http.ResponseWriter, r *http.Request) {
	if s.capture == nil {
		writeErr(w, http.StatusServiceUnavailable, "quick capture service unavailable")
		return
	}
	token := extractCaptureToken(r)
	if token == "" {
		writeErr(w, http.StatusUnauthorized, "capture token required")
		return
	}
	cats, defaultCurrency, err := s.capture.GetCategoriesForToken(r.Context(), token)
	if err != nil {
		switch {
		case errors.Is(err, capture.ErrInvalidToken):
			writeErr(w, http.StatusUnauthorized, err.Error())
		case errors.Is(err, capture.ErrNotConfigured):
			writeErr(w, http.StatusPreconditionFailed, err.Error())
		default:
			writeErr(w, http.StatusInternalServerError, "failed to load categories")
		}
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"defaultCurrency": defaultCurrency,
		"categories":      cats,
	})
}

func (s *Server) handleCaptureSubmit(w http.ResponseWriter, r *http.Request) {
	if s.capture == nil {
		writeErr(w, http.StatusServiceUnavailable, "quick capture service unavailable")
		return
	}
	token := extractCaptureToken(r)
	if token == "" {
		writeErr(w, http.StatusUnauthorized, "capture token required")
		return
	}
	if !strings.HasPrefix(token, capture.TokenPrefix) {
		writeErr(w, http.StatusUnauthorized, capture.ErrInvalidToken.Error())
		return
	}

	contentType := strings.ToLower(strings.TrimSpace(r.Header.Get("Content-Type")))
	var items []capture.CaptureItemInput

	switch {
	case strings.HasPrefix(contentType, "text/plain"):
		rawBody, err := io.ReadAll(io.LimitReader(r.Body, 64<<10))
		if err != nil || len(strings.TrimSpace(string(rawBody))) == 0 {
			writeErr(w, http.StatusBadRequest, "screenshot text body is empty")
			return
		}
		items = []capture.CaptureItemInput{{
			RawText: string(rawBody),
			Caption: strings.TrimSpace(r.Header.Get("X-Hisaably-Caption")),
			Source:  strings.TrimSpace(r.Header.Get("X-Hisaably-Source")),
		}}
	case strings.HasPrefix(contentType, "multipart/form-data"):
		if s.ocr == nil || !s.ocr.Capabilities().Image {
			writeErr(w, http.StatusBadRequest, "server-side image OCR is disabled — use Apple Shortcuts' built-in \"Extract Text from Image\" action and POST JSON {\"rawText\": ...}")
			return
		}
		// Authenticate before parsing an 8 MB upload or running server-side OCR.
		if _, _, _, err := s.capture.AuthenticateToken(r.Context(), token); err != nil {
			if errors.Is(err, capture.ErrInvalidToken) {
				writeErr(w, http.StatusUnauthorized, err.Error())
			} else {
				writeErr(w, http.StatusInternalServerError, "failed to authenticate capture token")
			}
			return
		}
		if err := r.ParseMultipartForm(8 << 20); err != nil {
			writeErr(w, http.StatusBadRequest, "invalid multipart upload")
			return
		}
		file, header, err := r.FormFile("image")
		if err != nil {
			file, header, err = r.FormFile("file")
		}
		if err != nil {
			writeErr(w, http.StatusBadRequest, "missing image file field (expected \"image\" or \"file\")")
			return
		}
		defer func() { _ = file.Close() }()
		imgBytes, err := io.ReadAll(io.LimitReader(file, 8<<20))
		if err != nil || len(imgBytes) == 0 {
			writeErr(w, http.StatusBadRequest, "failed to read image file")
			return
		}
		extracted, err := s.ocr.Extract(r.Context(), header.Filename, imgBytes)
		if err != nil {
			writeErr(w, http.StatusBadRequest, err.Error())
			return
		}
		src := strings.TrimSpace(r.FormValue("source"))
		if src == "" {
			src = "iOS Shortcut"
		}
		items = []capture.CaptureItemInput{{
			RawText:  extracted.Text,
			Caption:  strings.TrimSpace(r.FormValue("caption")),
			Category: strings.TrimSpace(r.FormValue("category")),
			Source:   src,
		}}
	default:
		rawBody, err := io.ReadAll(io.LimitReader(r.Body, 64<<10))
		if err != nil || len(rawBody) == 0 {
			writeErr(w, http.StatusBadRequest, "invalid request body")
			return
		}
		var batch struct {
			Items []capture.CaptureItemInput `json:"items"`
		}
		if err := json.Unmarshal(rawBody, &batch); err == nil && batch.Items != nil {
			items = batch.Items
		} else {
			var single capture.CaptureItemInput
			if err := json.Unmarshal(rawBody, &single); err != nil {
				writeErr(w, http.StatusBadRequest, "invalid capture JSON payload")
				return
			}
			items = []capture.CaptureItemInput{single}
		}
	}

	ids, summaries, err := s.capture.CaptureForToken(r.Context(), token, items)
	if err != nil {
		switch {
		case errors.Is(err, capture.ErrInvalidToken):
			writeErr(w, http.StatusUnauthorized, err.Error())
		case errors.Is(err, capture.ErrNotConfigured):
			writeErr(w, http.StatusPreconditionFailed, err.Error())
		case errors.Is(err, capture.ErrInvalidPayload):
			writeErr(w, http.StatusBadRequest, err.Error())
		case errors.Is(err, capture.ErrInboxFull):
			writeErr(w, http.StatusTooManyRequests, err.Error())
		default:
			writeErr(w, http.StatusInternalServerError, "failed to seal captured payment")
		}
		return
	}

	summary := ""
	if len(summaries) == 1 {
		summary = summaries[0]
	} else if len(summaries) > 1 {
		summary = strings.Join(summaries, "; ")
	}
	writeJSON(w, http.StatusCreated, map[string]any{
		"ok":      true,
		"id":      ids[0],
		"ids":     ids,
		"queued":  len(ids),
		"summary": summary,
	})
}

func (s *Server) handleListCaptureTokens(w http.ResponseWriter, r *http.Request) {
	if s.capture == nil {
		writeErr(w, http.StatusServiceUnavailable, "quick capture service unavailable")
		return
	}
	user := currentUser(r.Context())
	cfg, err := s.capture.GetConfigStatus(r.Context(), user.ID)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "failed to load capture config")
		return
	}
	tokens, err := s.capture.ListTokens(r.Context(), user.ID)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "failed to list capture tokens")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"config": cfg,
		"tokens": tokens,
	})
}

func (s *Server) handleUpdateCaptureConfig(w http.ResponseWriter, r *http.Request) {
	if s.capture == nil {
		writeErr(w, http.StatusServiceUnavailable, "quick capture service unavailable")
		return
	}
	user := currentUser(r.Context())
	var body struct {
		PublicKeySPKI   string                    `json:"publicKeySpki"`
		Categories      []capture.CategorySummary `json:"categories"`
		DefaultCurrency string                    `json:"defaultCurrency"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid capture config payload")
		return
	}
	if err := s.capture.UpsertConfig(r.Context(), user.ID, body.PublicKeySPKI, body.Categories, body.DefaultCurrency); err != nil {
		if errors.Is(err, capture.ErrInvalidPayload) {
			writeErr(w, http.StatusBadRequest, err.Error())
			return
		}
		writeErr(w, http.StatusInternalServerError, "failed to save capture config")
		return
	}
	cfg, err := s.capture.GetConfigStatus(r.Context(), user.ID)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "failed to read saved capture config")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"config": cfg})
}

func (s *Server) handleCreateCaptureToken(w http.ResponseWriter, r *http.Request) {
	if s.capture == nil {
		writeErr(w, http.StatusServiceUnavailable, "quick capture service unavailable")
		return
	}
	user := currentUser(r.Context())
	var body struct {
		Label           string                    `json:"label"`
		PublicKeySPKI   string                    `json:"publicKeySpki"`
		Categories      []capture.CategorySummary `json:"categories"`
		DefaultCurrency string                    `json:"defaultCurrency"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid capture token payload")
		return
	}
	if strings.TrimSpace(body.PublicKeySPKI) != "" {
		if err := s.capture.UpsertConfig(r.Context(), user.ID, body.PublicKeySPKI, body.Categories, body.DefaultCurrency); err != nil {
			if errors.Is(err, capture.ErrInvalidPayload) {
				writeErr(w, http.StatusBadRequest, err.Error())
				return
			}
			writeErr(w, http.StatusInternalServerError, "failed to save capture encryption key")
			return
		}
	}
	info, rawToken, err := s.capture.CreateToken(r.Context(), user.ID, body.Label)
	if err != nil {
		switch {
		case errors.Is(err, capture.ErrNotConfigured):
			writeErr(w, http.StatusPreconditionFailed, err.Error())
		case errors.Is(err, capture.ErrInvalidPayload):
			writeErr(w, http.StatusBadRequest, err.Error())
		default:
			writeErr(w, http.StatusInternalServerError, "failed to create capture token")
		}
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{
		"token":    info,
		"rawToken": rawToken,
	})
}

func (s *Server) handleRevokeCaptureToken(w http.ResponseWriter, r *http.Request) {
	if s.capture == nil {
		writeErr(w, http.StatusServiceUnavailable, "quick capture service unavailable")
		return
	}
	user := currentUser(r.Context())
	tokenID := strings.TrimSpace(r.PathValue("id"))
	if tokenID == "" {
		writeErr(w, http.StatusBadRequest, "token id is required")
		return
	}
	if err := s.capture.RevokeToken(r.Context(), user.ID, tokenID); err != nil {
		if errors.Is(err, capture.ErrTokenNotFound) {
			writeErr(w, http.StatusNotFound, err.Error())
			return
		}
		writeErr(w, http.StatusInternalServerError, "failed to revoke capture token")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleListInbox(w http.ResponseWriter, r *http.Request) {
	if s.capture == nil {
		writeErr(w, http.StatusServiceUnavailable, "quick capture service unavailable")
		return
	}
	user := currentUser(r.Context())
	items, err := s.capture.ListInbox(r.Context(), user.ID)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "failed to load encrypted inbox")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (s *Server) handleAckInbox(w http.ResponseWriter, r *http.Request) {
	if s.capture == nil {
		writeErr(w, http.StatusServiceUnavailable, "quick capture service unavailable")
		return
	}
	user := currentUser(r.Context())
	var body struct {
		IDs []string `json:"ids"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid inbox ack payload")
		return
	}
	acked, err := s.capture.AckInbox(r.Context(), user.ID, body.IDs)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "failed to acknowledge inbox items")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"acked": acked})
}

func (s *Server) handleGitSyncAll(w http.ResponseWriter, r *http.Request) {
	count, err := s.gitSync.SyncAll(r.Context())
	if err != nil {
		writeErr(w, http.StatusBadGateway, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"synced": count,
		"status": s.gitSync.Status(),
	})
}

func (s *Server) handleGitSyncNightlyNow(w http.ResponseWriter, r *http.Request) {
	count, err := s.gitSync.RunNightlyBackup(r.Context())
	if err != nil {
		writeErr(w, http.StatusBadGateway, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"backedUp": count,
		"status":   s.gitSync.Status(),
	})
}

func (s *Server) requireAuth(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		cookie, err := r.Cookie(auth.SessionCookieName)
		if err != nil || cookie.Value == "" {
			writeErr(w, http.StatusUnauthorized, "authentication required")
			return
		}
		user, err := s.auth.AuthenticateSession(r.Context(), cookie.Value)
		if err != nil {
			writeErr(w, http.StatusUnauthorized, "session expired or invalid")
			return
		}
		ctx := context.WithValue(r.Context(), userCtxKey, user)
		next.ServeHTTP(w, r.WithContext(ctx))
	})
}

func (s *Server) requireAdmin(next http.Handler) http.Handler {
	return s.requireAuth(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		u := currentUser(r.Context())
		if u == nil || u.Role != "admin" {
			writeErr(w, http.StatusForbidden, "admin access required")
			return
		}
		next.ServeHTTP(w, r)
	}))
}

func currentUser(ctx context.Context) *auth.User {
	u, _ := ctx.Value(userCtxKey).(*auth.User)
	return u
}

func (s *Server) setSessionCookie(w http.ResponseWriter, rawToken string) {
	http.SetCookie(w, &http.Cookie{
		Name:     auth.SessionCookieName,
		Value:    rawToken,
		Path:     "/",
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
		Secure:   s.cfg.CookieSecure,
		MaxAge:   int(auth.SessionTTL.Seconds()),
	})
}

func decodeJSON(r *http.Request, dst any) error {
	dec := json.NewDecoder(io.LimitReader(r.Body, 16<<20))
	return dec.Decode(dst)
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func writeErr(w http.ResponseWriter, status int, message string) {
	writeJSON(w, status, map[string]string{"error": message})
}

func withSecurityHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("X-Frame-Options", "DENY")
		w.Header().Set("Referrer-Policy", "no-referrer")
		next.ServeHTTP(w, r)
	})
}
