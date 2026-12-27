package vault

import (
	"context"
	"errors"
	"time"

	"github.com/irfanalimd/hisaably/internal/gitsync"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

var (
	ErrVersionConflict = errors.New("vault version conflict — reload latest encrypted state")
	ErrNotFound        = errors.New("vault not found")
)

type Record struct {
	Version       int64      `json:"version"`
	Ciphertext    string     `json:"ciphertext"`
	IV            string     `json:"iv"`
	Checksum      string     `json:"checksum"`
	UpdatedAt     time.Time  `json:"updatedAt"`
	LastSyncedSHA string     `json:"lastSyncedSha,omitempty"`
	LastSyncedAt  *time.Time `json:"lastSyncedAt,omitempty"`
}

type UpdateInput struct {
	ExpectedVersion int64  `json:"expectedVersion"`
	Ciphertext      string `json:"ciphertext"`
	IV              string `json:"iv"`
	Checksum        string `json:"checksum"`
}

type Service struct {
	pool    *pgxpool.Pool
	gitSync *gitsync.Service
}

func NewService(pool *pgxpool.Pool, gitSync *gitsync.Service) *Service {
	return &Service{pool: pool, gitSync: gitSync}
}

func (s *Service) Get(ctx context.Context, userID string) (*Record, error) {
	var r Record
	err := s.pool.QueryRow(ctx, `
		SELECT version, ciphertext, iv, checksum, updated_at, last_synced_sha, last_synced_at
		FROM vaults
		WHERE user_id = $1
	`, userID).Scan(&r.Version, &r.Ciphertext, &r.IV, &r.Checksum, &r.UpdatedAt, &r.LastSyncedSHA, &r.LastSyncedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return &r, nil
}

func (s *Service) Update(ctx context.Context, userID string, in UpdateInput) (*Record, error) {
	if in.Ciphertext == "" || in.IV == "" {
		return nil, errors.New("encrypted payload and iv are required")
	}

	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var currentVersion int64
	err = tx.QueryRow(ctx, `SELECT version FROM vaults WHERE user_id = $1 FOR UPDATE`, userID).Scan(&currentVersion)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}

	if in.ExpectedVersion > 0 && in.ExpectedVersion != currentVersion {
		return nil, ErrVersionConflict
	}

	nextVersion := currentVersion + 1
	now := time.Now().UTC()
	_, err = tx.Exec(ctx, `
		UPDATE vaults
		SET version = $1, ciphertext = $2, iv = $3, checksum = $4, updated_at = $5
		WHERE user_id = $6
	`, nextVersion, in.Ciphertext, in.IV, in.Checksum, now, userID)
	if err != nil {
		return nil, err
	}

	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}

	rec := &Record{
		Version:    nextVersion,
		Ciphertext: in.Ciphertext,
		IV:         in.IV,
		Checksum:   in.Checksum,
		UpdatedAt:  now,
	}

	if s.gitSync != nil {
		s.gitSync.PushVaultAsync(gitsync.VaultSnapshot{
			UserID:     userID,
			Version:    nextVersion,
			UpdatedAt:  now,
			Checksum:   in.Checksum,
			IV:         in.IV,
			Ciphertext: in.Ciphertext,
		})
	}

	return rec, nil
}
