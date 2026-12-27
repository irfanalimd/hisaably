package auth

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"golang.org/x/crypto/bcrypt"
)

const (
	SessionCookieName = "hisaably_session"
	SessionTTL        = 30 * 24 * time.Hour
	RecoveryTokenTTL  = 15 * time.Minute
)

var (
	ErrInvalidCredentials = errors.New("invalid email or password")
	ErrInviteRequired     = errors.New("a valid invite code is required")
	ErrEmailExists        = errors.New("an account with this email already exists")
	ErrInvalidRecovery    = errors.New("invalid recovery key or token")
	ErrUnauthorized       = errors.New("unauthorized")
	ErrSessionNotFound    = errors.New("session not found")
)

type User struct {
	ID                   string    `json:"id"`
	Email                string    `json:"email"`
	DisplayName          string    `json:"displayName"`
	Role                 string    `json:"role"`
	KdfSalt              string    `json:"kdfSalt"`
	KdfIterations        int       `json:"kdfIterations"`
	WrappedDek           string    `json:"wrappedDek"`
	WrappedDekIv         string    `json:"wrappedDekIv"`
	RecoverySalt         string    `json:"recoverySalt"`
	RecoveryWrappedDek   string    `json:"-"`
	RecoveryWrappedDekIv string    `json:"-"`
	CreatedAt            time.Time `json:"createdAt"`
}

type Invite struct {
	Code      string     `json:"code"`
	Note      string     `json:"note"`
	MaxUses   int        `json:"maxUses"`
	Uses      int        `json:"uses"`
	ExpiresAt *time.Time `json:"expiresAt,omitempty"`
	Revoked   bool       `json:"revoked"`
	CreatedAt time.Time  `json:"createdAt"`
}

type RegisterInput struct {
	Email                string `json:"email"`
	DisplayName          string `json:"displayName"`
	InviteCode           string `json:"inviteCode"`
	AuthVerifier         string `json:"authVerifier"`
	RecoveryAuthVerifier string `json:"recoveryAuthVerifier"`
	KdfSalt              string `json:"kdfSalt"`
	KdfIterations        int    `json:"kdfIterations"`
	WrappedDek           string `json:"wrappedDek"`
	WrappedDekIv         string `json:"wrappedDekIv"`
	RecoverySalt         string `json:"recoverySalt"`
	RecoveryWrappedDek   string `json:"recoveryWrappedDek"`
	RecoveryWrappedDekIv string `json:"recoveryWrappedDekIv"`
	InitialCiphertext    string `json:"initialCiphertext"`
	InitialIv            string `json:"initialIv"`
	InitialChecksum      string `json:"initialChecksum"`
}

type Service struct {
	pool          *pgxpool.Pool
	sessionSecret []byte
}

func NewService(pool *pgxpool.Pool, sessionSecret string) *Service {
	return &Service{
		pool:          pool,
		sessionSecret: []byte(sessionSecret),
	}
}

func (s *Service) IsInitialized(ctx context.Context) (bool, error) {
	var count int
	if err := s.pool.QueryRow(ctx, `SELECT COUNT(*) FROM users`).Scan(&count); err != nil {
		return false, err
	}
	return count > 0, nil
}

// GetSaltBundle returns the user's real salts or deterministic pseudo-salts so email existence isn't leaked trivially.
func (s *Service) GetSaltBundle(ctx context.Context, rawEmail string) (kdfSalt string, iterations int, recoverySalt string, err error) {
	email := normalizeEmail(rawEmail)
	err = s.pool.QueryRow(ctx,
		`SELECT kdf_salt, kdf_iterations, recovery_salt FROM users WHERE email = $1`,
		email,
	).Scan(&kdfSalt, &iterations, &recoverySalt)
	if err == nil {
		return kdfSalt, iterations, recoverySalt, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return "", 0, "", err
	}
	return s.pseudoSalt("kdf", email), 310000, s.pseudoSalt("rec", email), nil
}

func (s *Service) pseudoSalt(prefix, email string) string {
	mac := hmac.New(sha256.New, s.sessionSecret)
	mac.Write([]byte(prefix + ":" + email))
	return base64.StdEncoding.EncodeToString(mac.Sum(nil)[:16])
}

func (s *Service) Register(ctx context.Context, in RegisterInput, userAgent string) (*User, string, error) {
	email := normalizeEmail(in.Email)
	if len(email) < 2 || strings.ContainsAny(email, " \t\r\n") {
		return nil, "", errors.New("a valid username or email (min 2 chars, no spaces) is required")
	}
	displayName := strings.TrimSpace(in.DisplayName)
	if displayName == "" {
		displayName = strings.Split(email, "@")[0]
	}
	if in.AuthVerifier == "" || in.RecoveryAuthVerifier == "" || in.WrappedDek == "" || in.RecoveryWrappedDek == "" {
		return nil, "", errors.New("missing cryptographic registration bundle")
	}
	if in.KdfIterations < 100000 {
		in.KdfIterations = 310000
	}

	authHash, err := bcrypt.GenerateFromPassword([]byte(in.AuthVerifier), 11)
	if err != nil {
		return nil, "", fmt.Errorf("hash auth verifier: %w", err)
	}
	recoveryHash, err := bcrypt.GenerateFromPassword([]byte(in.RecoveryAuthVerifier), 11)
	if err != nil {
		return nil, "", fmt.Errorf("hash recovery verifier: %w", err)
	}

	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return nil, "", err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	// Serialize first-admin bootstrap cleanly
	if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(7742091)`); err != nil {
		return nil, "", err
	}

	var existingCount int
	if err := tx.QueryRow(ctx, `SELECT COUNT(*) FROM users`).Scan(&existingCount); err != nil {
		return nil, "", err
	}

	role := "user"
	if existingCount == 0 {
		// First user bootstraps the instance as admin without needing an invite code.
		role = "admin"
	} else {
		code := strings.ToUpper(strings.TrimSpace(in.InviteCode))
		if code == "" {
			return nil, "", ErrInviteRequired
		}
		var maxUses, uses int
		var revoked bool
		var expiresAt *time.Time
		err := tx.QueryRow(ctx,
			`SELECT max_uses, uses, revoked, expires_at FROM invites WHERE code = $1 FOR UPDATE`,
			code,
		).Scan(&maxUses, &uses, &revoked, &expiresAt)
		if errors.Is(err, pgx.ErrNoRows) || revoked || uses >= maxUses || (expiresAt != nil && time.Now().After(*expiresAt)) {
			return nil, "", ErrInviteRequired
		}
		if err != nil {
			return nil, "", err
		}
		if _, err := tx.Exec(ctx, `UPDATE invites SET uses = uses + 1 WHERE code = $1`, code); err != nil {
			return nil, "", err
		}
	}

	var emailTaken bool
	if err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM users WHERE email = $1)`, email).Scan(&emailTaken); err != nil {
		return nil, "", err
	}
	if emailTaken {
		return nil, "", ErrEmailExists
	}

	userID := uuid.NewString()
	now := time.Now().UTC()
	_, err = tx.Exec(ctx, `
		INSERT INTO users (
			id, email, display_name, role,
			auth_hash, recovery_auth_hash,
			kdf_salt, kdf_iterations,
			wrapped_dek, wrapped_dek_iv,
			recovery_salt, recovery_wrapped_dek, recovery_wrapped_dek_iv,
			created_at, updated_at
		) VALUES (
			$1, $2, $3, $4,
			$5, $6,
			$7, $8,
			$9, $10,
			$11, $12, $13,
			$14, $14
		)
	`, userID, email, displayName, role,
		string(authHash), string(recoveryHash),
		in.KdfSalt, in.KdfIterations,
		in.WrappedDek, in.WrappedDekIv,
		in.RecoverySalt, in.RecoveryWrappedDek, in.RecoveryWrappedDekIv,
		now,
	)
	if err != nil {
		return nil, "", fmt.Errorf("insert user: %w", err)
	}

	_, err = tx.Exec(ctx, `
		INSERT INTO vaults (user_id, version, ciphertext, iv, checksum, updated_at)
		VALUES ($1, 1, $2, $3, $4, $5)
	`, userID, in.InitialCiphertext, in.InitialIv, in.InitialChecksum, now)
	if err != nil {
		return nil, "", fmt.Errorf("insert initial vault: %w", err)
	}

	rawToken, err := s.createSessionTx(ctx, tx, userID, userAgent)
	if err != nil {
		return nil, "", err
	}

	if err := tx.Commit(ctx); err != nil {
		return nil, "", err
	}

	user := &User{
		ID:            userID,
		Email:         email,
		DisplayName:   displayName,
		Role:          role,
		KdfSalt:       in.KdfSalt,
		KdfIterations: in.KdfIterations,
		WrappedDek:    in.WrappedDek,
		WrappedDekIv:  in.WrappedDekIv,
		RecoverySalt:  in.RecoverySalt,
		CreatedAt:     now,
	}
	return user, rawToken, nil
}

func (s *Service) Login(ctx context.Context, rawEmail, authVerifier, userAgent string) (*User, string, error) {
	email := normalizeEmail(rawEmail)
	var u User
	var authHash string
	err := s.pool.QueryRow(ctx, `
		SELECT id, email, display_name, role, auth_hash,
		       kdf_salt, kdf_iterations, wrapped_dek, wrapped_dek_iv, recovery_salt, created_at
		FROM users
		WHERE email = $1
	`, email).Scan(
		&u.ID, &u.Email, &u.DisplayName, &u.Role, &authHash,
		&u.KdfSalt, &u.KdfIterations, &u.WrappedDek, &u.WrappedDekIv, &u.RecoverySalt, &u.CreatedAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, "", ErrInvalidCredentials
	}
	if err != nil {
		return nil, "", err
	}

	if err := bcrypt.CompareHashAndPassword([]byte(authHash), []byte(authVerifier)); err != nil {
		return nil, "", ErrInvalidCredentials
	}

	rawToken, err := s.createSession(ctx, u.ID, userAgent)
	if err != nil {
		return nil, "", err
	}
	return &u, rawToken, nil
}

func (s *Service) VerifyRecoveryKey(ctx context.Context, rawEmail, recoveryAuthVerifier string) (recoveryToken, wrappedDek, wrappedDekIv string, err error) {
	email := normalizeEmail(rawEmail)
	var userID, recHash string
	err = s.pool.QueryRow(ctx, `
		SELECT id, recovery_auth_hash, recovery_wrapped_dek, recovery_wrapped_dek_iv
		FROM users
		WHERE email = $1
	`, email).Scan(&userID, &recHash, &wrappedDek, &wrappedDekIv)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", "", "", ErrInvalidRecovery
	}
	if err != nil {
		return "", "", "", err
	}

	if err := bcrypt.CompareHashAndPassword([]byte(recHash), []byte(recoveryAuthVerifier)); err != nil {
		return "", "", "", ErrInvalidRecovery
	}

	rawTok := randomToken(32)
	tokHash := hashToken(rawTok)
	_, err = s.pool.Exec(ctx, `
		INSERT INTO recovery_tokens (token_hash, user_id, expires_at)
		VALUES ($1, $2, $3)
	`, tokHash, userID, time.Now().UTC().Add(RecoveryTokenTTL))
	if err != nil {
		return "", "", "", err
	}

	return rawTok, wrappedDek, wrappedDekIv, nil
}

type CompleteRecoveryInput struct {
	RecoveryToken        string `json:"recoveryToken"`
	NewAuthVerifier      string `json:"newAuthVerifier"`
	NewKdfSalt           string `json:"newKdfSalt"`
	NewKdfIterations     int    `json:"newKdfIterations"`
	NewWrappedDek        string `json:"newWrappedDek"`
	NewWrappedDekIv      string `json:"newWrappedDekIv"`
	NewRecoveryAuth      string `json:"newRecoveryAuthVerifier"`
	NewRecoverySalt      string `json:"newRecoverySalt"`
	NewRecoveryWrapped   string `json:"newRecoveryWrappedDek"`
	NewRecoveryWrappedIv string `json:"newRecoveryWrappedDekIv"`
}

func (s *Service) CompleteRecovery(ctx context.Context, in CompleteRecoveryInput, userAgent string) (*User, string, error) {
	if in.RecoveryToken == "" || in.NewAuthVerifier == "" || in.NewWrappedDek == "" {
		return nil, "", ErrInvalidRecovery
	}
	tokHash := hashToken(in.RecoveryToken)

	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return nil, "", err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var userID string
	var expiresAt time.Time
	err = tx.QueryRow(ctx, `SELECT user_id, expires_at FROM recovery_tokens WHERE token_hash = $1 FOR UPDATE`, tokHash).Scan(&userID, &expiresAt)
	if errors.Is(err, pgx.ErrNoRows) || time.Now().UTC().After(expiresAt) {
		return nil, "", ErrInvalidRecovery
	}
	if err != nil {
		return nil, "", err
	}

	authHash, err := bcrypt.GenerateFromPassword([]byte(in.NewAuthVerifier), 11)
	if err != nil {
		return nil, "", err
	}
	if in.NewKdfIterations < 100000 {
		in.NewKdfIterations = 310000
	}

	if in.NewRecoveryAuth != "" && in.NewRecoveryWrapped != "" {
		recHash, err := bcrypt.GenerateFromPassword([]byte(in.NewRecoveryAuth), 11)
		if err != nil {
			return nil, "", err
		}
		_, err = tx.Exec(ctx, `
			UPDATE users
			SET auth_hash = $1, kdf_salt = $2, kdf_iterations = $3,
			    wrapped_dek = $4, wrapped_dek_iv = $5,
			    recovery_auth_hash = $6, recovery_salt = $7,
			    recovery_wrapped_dek = $8, recovery_wrapped_dek_iv = $9,
			    updated_at = NOW()
			WHERE id = $10
		`, string(authHash), in.NewKdfSalt, in.NewKdfIterations,
			in.NewWrappedDek, in.NewWrappedDekIv,
			string(recHash), in.NewRecoverySalt,
			in.NewRecoveryWrapped, in.NewRecoveryWrappedIv,
			userID,
		)
		if err != nil {
			return nil, "", err
		}
	} else {
		_, err = tx.Exec(ctx, `
			UPDATE users
			SET auth_hash = $1, kdf_salt = $2, kdf_iterations = $3,
			    wrapped_dek = $4, wrapped_dek_iv = $5,
			    updated_at = NOW()
			WHERE id = $6
		`, string(authHash), in.NewKdfSalt, in.NewKdfIterations,
			in.NewWrappedDek, in.NewWrappedDekIv, userID,
		)
		if err != nil {
			return nil, "", err
		}
	}

	// Consume token and invalidate prior sessions
	_, _ = tx.Exec(ctx, `DELETE FROM recovery_tokens WHERE user_id = $1`, userID)
	_, _ = tx.Exec(ctx, `DELETE FROM sessions WHERE user_id = $1`, userID)

	rawToken, err := s.createSessionTx(ctx, tx, userID, userAgent)
	if err != nil {
		return nil, "", err
	}

	var u User
	err = tx.QueryRow(ctx, `
		SELECT id, email, display_name, role, kdf_salt, kdf_iterations,
		       wrapped_dek, wrapped_dek_iv, recovery_salt, created_at
		FROM users WHERE id = $1
	`, userID).Scan(
		&u.ID, &u.Email, &u.DisplayName, &u.Role, &u.KdfSalt, &u.KdfIterations,
		&u.WrappedDek, &u.WrappedDekIv, &u.RecoverySalt, &u.CreatedAt,
	)
	if err != nil {
		return nil, "", err
	}

	if err := tx.Commit(ctx); err != nil {
		return nil, "", err
	}
	return &u, rawToken, nil
}

func (s *Service) AuthenticateSession(ctx context.Context, rawToken string) (*User, error) {
	if rawToken == "" {
		return nil, ErrUnauthorized
	}
	tokHash := hashToken(rawToken)
	var u User
	err := s.pool.QueryRow(ctx, `
		SELECT u.id, u.email, u.display_name, u.role,
		       u.kdf_salt, u.kdf_iterations, u.wrapped_dek, u.wrapped_dek_iv, u.recovery_salt, u.created_at
		FROM sessions s
		JOIN users u ON u.id = s.user_id
		WHERE s.token_hash = $1 AND s.expires_at > NOW()
	`, tokHash).Scan(
		&u.ID, &u.Email, &u.DisplayName, &u.Role,
		&u.KdfSalt, &u.KdfIterations, &u.WrappedDek, &u.WrappedDekIv, &u.RecoverySalt, &u.CreatedAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrUnauthorized
	}
	if err != nil {
		return nil, err
	}
	return &u, nil
}

type SessionInfo struct {
	ID        string    `json:"id"`
	UserAgent string    `json:"userAgent"`
	CreatedAt time.Time `json:"createdAt"`
	ExpiresAt time.Time `json:"expiresAt"`
	IsCurrent bool      `json:"isCurrent"`
}

func (s *Service) ListUserSessions(ctx context.Context, userID, currentRawToken string) ([]SessionInfo, error) {
	currentHash := ""
	if currentRawToken != "" {
		currentHash = hashToken(currentRawToken)
	}

	rows, err := s.pool.Query(ctx, `
		SELECT id, token_hash, user_agent, created_at, expires_at
		FROM sessions
		WHERE user_id = $1 AND expires_at > NOW()
		ORDER BY created_at DESC
	`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	sessions := make([]SessionInfo, 0)
	for rows.Next() {
		var item SessionInfo
		var tokHash string
		if err := rows.Scan(&item.ID, &tokHash, &item.UserAgent, &item.CreatedAt, &item.ExpiresAt); err != nil {
			return nil, err
		}
		item.IsCurrent = currentHash != "" && tokHash == currentHash
		sessions = append(sessions, item)
	}
	return sessions, rows.Err()
}

func (s *Service) RevokeUserSession(ctx context.Context, userID, sessionID string) error {
	sessionID = strings.TrimSpace(sessionID)
	if _, err := uuid.Parse(sessionID); err != nil {
		return ErrSessionNotFound
	}
	tag, err := s.pool.Exec(ctx, `DELETE FROM sessions WHERE id = $1 AND user_id = $2`, sessionID, userID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrSessionNotFound
	}
	return nil
}

func (s *Service) Logout(ctx context.Context, rawToken string) error {
	if rawToken == "" {
		return nil
	}
	_, err := s.pool.Exec(ctx, `DELETE FROM sessions WHERE token_hash = $1`, hashToken(rawToken))
	return err
}

func (s *Service) CreateInvite(ctx context.Context, createdBy *string, note string, maxUses int, expiresInDays int) (*Invite, error) {
	if maxUses < 1 {
		maxUses = 1
	}
	code := generateInviteCode()
	var expiresAt *time.Time
	if expiresInDays > 0 {
		t := time.Now().UTC().Add(time.Duration(expiresInDays) * 24 * time.Hour)
		expiresAt = &t
	}
	now := time.Now().UTC()
	_, err := s.pool.Exec(ctx, `
		INSERT INTO invites (code, created_by, note, max_uses, uses, expires_at, revoked, created_at)
		VALUES ($1, $2, $3, $4, 0, $5, FALSE, $6)
	`, code, createdBy, strings.TrimSpace(note), maxUses, expiresAt, now)
	if err != nil {
		return nil, err
	}
	return &Invite{
		Code:      code,
		Note:      strings.TrimSpace(note),
		MaxUses:   maxUses,
		Uses:      0,
		ExpiresAt: expiresAt,
		Revoked:   false,
		CreatedAt: now,
	}, nil
}

func (s *Service) ListInvites(ctx context.Context) ([]Invite, error) {
	rows, err := s.pool.Query(ctx, `
		SELECT code, note, max_uses, uses, expires_at, revoked, created_at
		FROM invites
		ORDER BY created_at DESC
		LIMIT 100
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	invites := make([]Invite, 0)
	for rows.Next() {
		var inv Invite
		if err := rows.Scan(&inv.Code, &inv.Note, &inv.MaxUses, &inv.Uses, &inv.ExpiresAt, &inv.Revoked, &inv.CreatedAt); err != nil {
			return nil, err
		}
		invites = append(invites, inv)
	}
	return invites, rows.Err()
}

func (s *Service) RevokeInvite(ctx context.Context, code string) error {
	_, err := s.pool.Exec(ctx, `UPDATE invites SET revoked = TRUE WHERE code = $1`, strings.ToUpper(strings.TrimSpace(code)))
	return err
}

type AdminUserSummary struct {
	ID           string     `json:"id"`
	Email        string     `json:"email"`
	DisplayName  string     `json:"displayName"`
	Role         string     `json:"role"`
	VaultVersion int64      `json:"vaultVersion"`
	LastSyncedAt *time.Time `json:"lastSyncedAt,omitempty"`
	CreatedAt    time.Time  `json:"createdAt"`
}

func (s *Service) ListUsersAdmin(ctx context.Context) ([]AdminUserSummary, error) {
	rows, err := s.pool.Query(ctx, `
		SELECT u.id, u.email, u.display_name, u.role, COALESCE(v.version, 0), v.last_synced_at, u.created_at
		FROM users u
		LEFT JOIN vaults v ON v.user_id = u.id
		ORDER BY u.created_at ASC
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]AdminUserSummary, 0)
	for rows.Next() {
		var item AdminUserSummary
		if err := rows.Scan(&item.ID, &item.Email, &item.DisplayName, &item.Role, &item.VaultVersion, &item.LastSyncedAt, &item.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, item)
	}
	return out, rows.Err()
}

func (s *Service) createSession(ctx context.Context, userID, userAgent string) (string, error) {
	rawToken := randomToken(32)
	_, err := s.pool.Exec(ctx, `
		INSERT INTO sessions (id, user_id, token_hash, user_agent, expires_at)
		VALUES ($1, $2, $3, $4, $5)
	`, uuid.NewString(), userID, hashToken(rawToken), truncate(userAgent, 200), time.Now().UTC().Add(SessionTTL))
	if err != nil {
		return "", err
	}
	return rawToken, nil
}

func (s *Service) createSessionTx(ctx context.Context, tx pgx.Tx, userID, userAgent string) (string, error) {
	rawToken := randomToken(32)
	_, err := tx.Exec(ctx, `
		INSERT INTO sessions (id, user_id, token_hash, user_agent, expires_at)
		VALUES ($1, $2, $3, $4, $5)
	`, uuid.NewString(), userID, hashToken(rawToken), truncate(userAgent, 200), time.Now().UTC().Add(SessionTTL))
	if err != nil {
		return "", err
	}
	return rawToken, nil
}

func normalizeEmail(email string) string {
	return strings.ToLower(strings.TrimSpace(email))
}

func randomToken(bytesLen int) string {
	buf := make([]byte, bytesLen)
	_, _ = rand.Read(buf)
	return hex.EncodeToString(buf)
}

func hashToken(raw string) string {
	sum := sha256.Sum256([]byte(raw))
	return hex.EncodeToString(sum[:])
}

func generateInviteCode() string {
	const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
	buf := make([]byte, 8)
	_, _ = rand.Read(buf)
	chars := make([]byte, 8)
	for i, b := range buf {
		chars[i] = alphabet[int(b)%len(alphabet)]
	}
	return fmt.Sprintf("HSB-%s-%s", string(chars[:4]), string(chars[4:]))
}

func truncate(s string, max int) string {
	if len(s) <= max {
		return s
	}
	return s[:max]
}
