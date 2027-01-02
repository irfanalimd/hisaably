package capture

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

const (
	TokenPrefix           = "hsb_cap_"
	MaxActiveTokens       = 20
	MaxCategories         = 200
	MaxItemsPerCapture    = 20
	MaxPendingInboxItems  = 500
	MaxListInboxItems     = 200
	MaxAmount             = 1_000_000_000
)

var (
	ErrInvalidToken   = errors.New("invalid or revoked capture token")
	ErrNotConfigured  = errors.New("quick capture encryption key is not configured yet")
	ErrTokenNotFound  = errors.New("capture token not found")
	ErrInvalidPayload = errors.New("invalid capture payload")
	ErrInboxFull      = errors.New("capture inbox is full — open Hisaably to sync pending items")
)

type CategorySummary struct {
	ID         string `json:"id"`
	Name       string `json:"name"`
	ParentName string `json:"parentName,omitempty"`
	Kind       string `json:"kind"`
}

type ConfigStatus struct {
	Configured      bool              `json:"configured"`
	DefaultCurrency string            `json:"defaultCurrency"`
	Categories      []CategorySummary `json:"categories"`
	UpdatedAt       *time.Time        `json:"updatedAt,omitempty"`
}

type TokenInfo struct {
	ID         string     `json:"id"`
	Label      string     `json:"label"`
	Prefix     string     `json:"prefix"`
	Revoked    bool       `json:"revoked"`
	LastUsedAt *time.Time `json:"lastUsedAt,omitempty"`
	CreatedAt  time.Time  `json:"createdAt"`
}

type CaptureItemInput struct {
	Amount       float64 `json:"amount"`
	Merchant     string  `json:"merchant"`
	Date         string  `json:"date,omitempty"`
	Currency     string  `json:"currency,omitempty"`
	Direction    string  `json:"direction,omitempty"`
	Category     string  `json:"category,omitempty"`
	UpiRef       string  `json:"upiRef,omitempty"`
	Utr          string  `json:"utr,omitempty"`
	Ref          string  `json:"ref,omitempty"`
	AccountLast4 string  `json:"accountLast4,omitempty"`
	Vpa          string  `json:"vpa,omitempty"`
	Source       string  `json:"source,omitempty"`
	Note         string  `json:"note,omitempty"`
	OwedAmount   float64 `json:"owedAmount,omitempty"`
	OwedBy       string  `json:"owedBy,omitempty"`
	Reimbursable bool    `json:"reimbursable,omitempty"`
	RawText      string  `json:"rawText,omitempty"`
	OcrText      string  `json:"ocrText,omitempty"`
	Text         string  `json:"text,omitempty"`
	Caption      string  `json:"caption,omitempty"`
}

type normalizedCapturePayload struct {
	Schema       string  `json:"schema"`
	Date         string  `json:"date"`
	Merchant     string  `json:"merchant"`
	Amount       float64 `json:"amount"`
	Currency     string  `json:"currency"`
	Direction    string  `json:"direction"`
	Category     string  `json:"category,omitempty"`
	UpiRef       string  `json:"upiRef,omitempty"`
	AccountLast4 string  `json:"accountLast4,omitempty"`
	Vpa          string  `json:"vpa,omitempty"`
	Source       string  `json:"source"`
	Note         string  `json:"note,omitempty"`
	OwedAmount   float64 `json:"owedAmount,omitempty"`
	OwedBy       string  `json:"owedBy,omitempty"`
	CapturedAt   string  `json:"capturedAt"`
}

type SealedInboxItem struct {
	ID         string    `json:"id"`
	WrappedKey string    `json:"wrappedKey"`
	IV         string    `json:"iv"`
	Ciphertext string    `json:"ciphertext"`
	Source     string    `json:"source"`
	CreatedAt  time.Time `json:"createdAt"`
}

type Service struct {
	pool *pgxpool.Pool
}

func NewService(pool *pgxpool.Pool) *Service {
	return &Service{pool: pool}
}

func NormalizeCurrency(raw string, fallback string) string {
	switch strings.ToUpper(strings.TrimSpace(raw)) {
	case "USD", "$":
		return "USD"
	case "INR", "RS", "RS.", "₹":
		return "INR"
	default:
		if strings.ToUpper(strings.TrimSpace(fallback)) == "USD" {
			return "USD"
		}
		return "INR"
	}
}

func sanitizeCategories(categories []CategorySummary) []CategorySummary {
	out := make([]CategorySummary, 0, len(categories))
	for _, c := range categories {
		id := truncateRunes(strings.TrimSpace(c.ID), 64)
		name := truncateRunes(strings.TrimSpace(c.Name), 80)
		if id == "" || name == "" {
			continue
		}
		out = append(out, CategorySummary{
			ID:         id,
			Name:       name,
			ParentName: truncateRunes(strings.TrimSpace(c.ParentName), 80),
			Kind:       truncateRunes(strings.TrimSpace(c.Kind), 24),
		})
		if len(out) >= MaxCategories {
			break
		}
	}
	return out
}

func NormalizeCaptureItems(
	items []CaptureItemInput,
	defaultCurrency string,
	defaultSource string,
	now time.Time,
) ([]normalizedCapturePayload, error) {
	if len(items) == 0 {
		return nil, fmt.Errorf("%w: at least one item is required", ErrInvalidPayload)
	}
	if len(items) > MaxItemsPerCapture {
		return nil, fmt.Errorf("%w: maximum %d items per request", ErrInvalidPayload, MaxItemsPerCapture)
	}

	fallbackCur := NormalizeCurrency(defaultCurrency, "INR")
	fallbackSrc := truncateRunes(strings.TrimSpace(defaultSource), 48)
	if fallbackSrc == "" {
		fallbackSrc = "Capture API"
	}
	today := now.UTC().Format("2006-01-02")
	capturedAt := now.UTC().Format(time.RFC3339)

	out := make([]normalizedCapturePayload, 0, len(items))
	for idx, it := range items {
		if raw := firstNonEmpty(it.RawText, it.OcrText, it.Text); raw != "" {
			if it.Amount <= 0 || strings.TrimSpace(it.Merchant) == "" {
				parsed, err := ParseRawCaptureText(raw, it.Caption, fallbackCur, now)
				if err != nil {
					return nil, fmt.Errorf("%w: item %d %s", ErrInvalidPayload, idx+1, strings.TrimPrefix(err.Error(), ErrInvalidPayload.Error()+": "))
				}
				if it.Amount <= 0 {
					it.Amount = parsed.Amount
				}
				if strings.TrimSpace(it.Merchant) == "" {
					it.Merchant = parsed.Merchant
				}
				if strings.TrimSpace(it.Date) == "" {
					it.Date = parsed.Date
				}
				if strings.TrimSpace(it.Currency) == "" {
					it.Currency = parsed.Currency
				}
				if strings.TrimSpace(it.Direction) == "" {
					it.Direction = parsed.Direction
				}
				if strings.TrimSpace(it.Category) == "" {
					it.Category = parsed.Category
				}
				if strings.TrimSpace(it.UpiRef) == "" && strings.TrimSpace(it.Utr) == "" && strings.TrimSpace(it.Ref) == "" {
					it.UpiRef = parsed.UpiRef
				}
				if strings.TrimSpace(it.AccountLast4) == "" {
					it.AccountLast4 = parsed.AccountLast4
				}
				if strings.TrimSpace(it.Vpa) == "" {
					it.Vpa = parsed.Vpa
				}
				if parsed.Source != "" &&
					(strings.TrimSpace(it.Source) == "" ||
						(strings.EqualFold(strings.TrimSpace(it.Source), "iOS Shortcut") && parsed.Source != "iOS Shortcut")) {
					it.Source = parsed.Source
				}
				if strings.TrimSpace(it.Note) == "" {
					it.Note = parsed.Note
				}
				if it.OwedAmount == 0 && strings.TrimSpace(it.OwedBy) == "" && !it.Reimbursable {
					it.OwedAmount = parsed.OwedAmount
					it.OwedBy = parsed.OwedBy
					it.Reimbursable = parsed.Reimbursable
				}
			} else if strings.TrimSpace(it.Caption) != "" {
				ApplyCaptureCaption(&it, it.Caption)
			}
		} else if strings.TrimSpace(it.Caption) != "" {
			ApplyCaptureCaption(&it, it.Caption)
		}

		if math.IsNaN(it.Amount) || math.IsInf(it.Amount, 0) || it.Amount <= 0 || it.Amount > MaxAmount {
			return nil, fmt.Errorf("%w: item %d amount must be greater than 0 and <= %d", ErrInvalidPayload, idx+1, MaxAmount)
		}
		amount := math.Round(it.Amount*100) / 100

		merchant := truncateRunes(strings.TrimSpace(it.Merchant), 120)
		if merchant == "" {
			return nil, fmt.Errorf("%w: item %d merchant is required", ErrInvalidPayload, idx+1)
		}

		date := strings.TrimSpace(it.Date)
		if date == "" {
			date = today
		} else {
			if _, err := time.Parse("2006-01-02", date); err != nil {
				return nil, fmt.Errorf("%w: item %d date must be YYYY-MM-DD", ErrInvalidPayload, idx+1)
			}
		}

		curRaw := strings.TrimSpace(it.Currency)
		currency := fallbackCur
		if curRaw != "" {
			switch strings.ToUpper(curRaw) {
			case "INR", "RS", "RS.", "₹":
				currency = "INR"
			case "USD", "$":
				currency = "USD"
			default:
				return nil, fmt.Errorf("%w: item %d currency must be INR or USD", ErrInvalidPayload, idx+1)
			}
		}

		direction := strings.ToLower(strings.TrimSpace(it.Direction))
		switch direction {
		case "", "debit", "expense", "spent", "out":
			direction = "debit"
		case "credit", "income", "refund", "received", "in":
			direction = "credit"
		default:
			return nil, fmt.Errorf("%w: item %d direction must be debit or credit", ErrInvalidPayload, idx+1)
		}

		rawUpiRef := strings.TrimSpace(it.UpiRef)
		if rawUpiRef == "" {
			rawUpiRef = strings.TrimSpace(it.Utr)
		}
		if rawUpiRef == "" {
			rawUpiRef = strings.TrimSpace(it.Ref)
		}
		upiRef := extractTwelveDigitRef(rawUpiRef)

		last4 := extractLast4Digits(it.AccountLast4)
		vpa := truncateRunes(strings.ToLower(strings.TrimSpace(it.Vpa)), 80)
		category := truncateRunes(strings.TrimSpace(it.Category), 64)
		source := truncateRunes(strings.TrimSpace(it.Source), 48)
		if source == "" {
			source = fallbackSrc
		}
		note := truncateRunes(strings.TrimSpace(it.Note), 240)

		if math.IsNaN(it.OwedAmount) || math.IsInf(it.OwedAmount, 0) || it.OwedAmount < 0 || math.Round(it.OwedAmount*100)/100 > amount {
			return nil, fmt.Errorf("%w: item %d owedAmount must be between 0 and amount", ErrInvalidPayload, idx+1)
		}

		var owedAmount float64
		var owedBy string
		if direction == "debit" {
			owedAmount = math.Round(it.OwedAmount*100) / 100
			owedBy = truncateRunes(strings.TrimSpace(it.OwedBy), 64)
			if owedAmount == 0 && (it.Reimbursable || owedBy != "") {
				owedAmount = amount
			}
			if owedAmount > 0 && owedBy == "" {
				owedBy = "Someone"
			}
		}

		out = append(out, normalizedCapturePayload{
			Schema:       "hisaably-capture-v1",
			Date:         date,
			Merchant:     merchant,
			Amount:       amount,
			Currency:     currency,
			Direction:    direction,
			Category:     category,
			UpiRef:       upiRef,
			AccountLast4: last4,
			Vpa:          vpa,
			Source:       source,
			Note:         note,
			OwedAmount:   owedAmount,
			OwedBy:       owedBy,
			CapturedAt:   capturedAt,
		})
	}
	return out, nil
}

func (s *Service) UpsertConfig(
	ctx context.Context,
	userID string,
	publicKeySPKI string,
	categories []CategorySummary,
	defaultCurrency string,
) error {
	if _, err := ValidatePublicKeySPKI(publicKeySPKI); err != nil {
		return fmt.Errorf("%w: %v", ErrInvalidPayload, err)
	}
	cleanCats := sanitizeCategories(categories)
	catBytes, err := json.Marshal(cleanCats)
	if err != nil {
		return err
	}
	cur := NormalizeCurrency(defaultCurrency, "INR")

	_, err = s.pool.Exec(ctx, `
		INSERT INTO capture_configs (user_id, public_key_spki, categories_json, default_currency, updated_at)
		VALUES ($1, $2, $3, $4, NOW())
		ON CONFLICT (user_id) DO UPDATE
		SET public_key_spki = EXCLUDED.public_key_spki,
		    categories_json = EXCLUDED.categories_json,
		    default_currency = EXCLUDED.default_currency,
		    updated_at = NOW()
	`, userID, strings.TrimSpace(publicKeySPKI), string(catBytes), cur)
	return err
}

func (s *Service) GetConfigStatus(ctx context.Context, userID string) (*ConfigStatus, error) {
	var (
		catsJSON string
		cur      string
		updated  time.Time
	)
	err := s.pool.QueryRow(ctx, `
		SELECT categories_json, default_currency, updated_at
		FROM capture_configs
		WHERE user_id = $1
	`, userID).Scan(&catsJSON, &cur, &updated)
	if errors.Is(err, pgx.ErrNoRows) {
		return &ConfigStatus{
			Configured:      false,
			DefaultCurrency: "INR",
			Categories:      []CategorySummary{},
		}, nil
	}
	if err != nil {
		return nil, err
	}

	var cats []CategorySummary
	if err := json.Unmarshal([]byte(catsJSON), &cats); err != nil {
		cats = []CategorySummary{}
	}
	return &ConfigStatus{
		Configured:      true,
		DefaultCurrency: NormalizeCurrency(cur, "INR"),
		Categories:      cats,
		UpdatedAt:       &updated,
	}, nil
}

func (s *Service) ListTokens(ctx context.Context, userID string) ([]TokenInfo, error) {
	rows, err := s.pool.Query(ctx, `
		SELECT id, label, token_prefix, revoked, last_used_at, created_at
		FROM capture_tokens
		WHERE user_id = $1 AND revoked = FALSE
		ORDER BY created_at DESC
		LIMIT 100
	`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	tokens := make([]TokenInfo, 0)
	for rows.Next() {
		var t TokenInfo
		if err := rows.Scan(&t.ID, &t.Label, &t.Prefix, &t.Revoked, &t.LastUsedAt, &t.CreatedAt); err != nil {
			return nil, err
		}
		tokens = append(tokens, t)
	}
	return tokens, rows.Err()
}

func (s *Service) CreateToken(ctx context.Context, userID, rawLabel string) (*TokenInfo, string, error) {
	var exists bool
	if err := s.pool.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM capture_configs WHERE user_id = $1)`, userID).Scan(&exists); err != nil {
		return nil, "", err
	}
	if !exists {
		return nil, "", ErrNotConfigured
	}

	var activeCount int
	if err := s.pool.QueryRow(ctx, `SELECT COUNT(*) FROM capture_tokens WHERE user_id = $1 AND revoked = FALSE`, userID).Scan(&activeCount); err != nil {
		return nil, "", err
	}
	if activeCount >= MaxActiveTokens {
		return nil, "", fmt.Errorf("%w: maximum %d active capture tokens reached", ErrInvalidPayload, MaxActiveTokens)
	}

	label := truncateRunes(strings.TrimSpace(rawLabel), 48)
	if label == "" {
		label = "Capture API"
	}

	rawToken := TokenPrefix + randomHex(32)
	prefix := rawToken
	if len(prefix) > 14 {
		prefix = prefix[:14]
	}
	tokHash := hashToken(rawToken)
	id := uuid.NewString()
	now := time.Now().UTC()

	_, err := s.pool.Exec(ctx, `
		INSERT INTO capture_tokens (id, user_id, label, token_prefix, token_hash, revoked, created_at)
		VALUES ($1, $2, $3, $4, $5, FALSE, $6)
	`, id, userID, label, prefix, tokHash, now)
	if err != nil {
		return nil, "", err
	}

	info := &TokenInfo{
		ID:        id,
		Label:     label,
		Prefix:    prefix,
		Revoked:   false,
		CreatedAt: now,
	}
	return info, rawToken, nil
}

func (s *Service) RevokeToken(ctx context.Context, userID, tokenID string) error {
	tokenID = strings.TrimSpace(tokenID)
	if _, err := uuid.Parse(tokenID); err != nil {
		return ErrTokenNotFound
	}
	tag, err := s.pool.Exec(ctx, `
		UPDATE capture_tokens
		SET revoked = TRUE
		WHERE id = $1 AND user_id = $2 AND revoked = FALSE
	`, tokenID, userID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrTokenNotFound
	}
	return nil
}

func (s *Service) AuthenticateToken(ctx context.Context, rawToken string) (userID, tokenID, label string, err error) {
	trimmed := strings.TrimSpace(rawToken)
	if !strings.HasPrefix(trimmed, TokenPrefix) {
		return "", "", "", ErrInvalidToken
	}
	tokHash := hashToken(trimmed)
	err = s.pool.QueryRow(ctx, `
		SELECT id, user_id, label
		FROM capture_tokens
		WHERE token_hash = $1 AND revoked = FALSE
	`, tokHash).Scan(&tokenID, &userID, &label)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", "", "", ErrInvalidToken
	}
	if err != nil {
		return "", "", "", err
	}

	_, _ = s.pool.Exec(ctx, `UPDATE capture_tokens SET last_used_at = NOW() WHERE id = $1`, tokenID)
	return userID, tokenID, label, nil
}

func (s *Service) GetCategoriesForToken(ctx context.Context, rawToken string) ([]CategorySummary, string, error) {
	userID, _, _, err := s.AuthenticateToken(ctx, rawToken)
	if err != nil {
		return nil, "", err
	}
	cfg, err := s.GetConfigStatus(ctx, userID)
	if err != nil {
		return nil, "", err
	}
	if !cfg.Configured {
		return nil, "", ErrNotConfigured
	}
	return cfg.Categories, cfg.DefaultCurrency, nil
}

func (s *Service) CaptureForToken(
	ctx context.Context,
	rawToken string,
	items []CaptureItemInput,
) ([]string, []string, error) {
	userID, _, tokenLabel, err := s.AuthenticateToken(ctx, rawToken)
	if err != nil {
		return nil, nil, err
	}

	var pubKeySPKI, defaultCurrency string
	err = s.pool.QueryRow(ctx, `
		SELECT public_key_spki, default_currency
		FROM capture_configs
		WHERE user_id = $1
	`, userID).Scan(&pubKeySPKI, &defaultCurrency)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil, ErrNotConfigured
	}
	if err != nil {
		return nil, nil, err
	}

	normalized, err := NormalizeCaptureItems(items, defaultCurrency, tokenLabel, time.Now().UTC())
	if err != nil {
		return nil, nil, err
	}

	var pendingCount int
	if err := s.pool.QueryRow(ctx, `SELECT COUNT(*) FROM capture_inbox WHERE user_id = $1`, userID).Scan(&pendingCount); err != nil {
		return nil, nil, err
	}
	if pendingCount+len(normalized) > MaxPendingInboxItems {
		return nil, nil, ErrInboxFull
	}

	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return nil, nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	ids := make([]string, 0, len(normalized))
	summaries := make([]string, 0, len(normalized))
	for _, payload := range normalized {
		plainBytes, err := json.Marshal(payload)
		if err != nil {
			return nil, nil, err
		}
		wrappedKey, iv, ciphertext, err := SealPayload(pubKeySPKI, userID, plainBytes)
		if err != nil {
			return nil, nil, err
		}
		id := uuid.NewString()
		_, err = tx.Exec(ctx, `
			INSERT INTO capture_inbox (id, user_id, wrapped_key, iv, ciphertext, source, created_at)
			VALUES ($1, $2, $3, $4, $5, $6, NOW())
		`, id, userID, wrappedKey, iv, ciphertext, payload.Source)
		if err != nil {
			return nil, nil, err
		}
		ids = append(ids, id)
		summaries = append(summaries, formatSummary(payload))
	}

	if err := tx.Commit(ctx); err != nil {
		return nil, nil, err
	}
	return ids, summaries, nil
}

func (s *Service) ListInbox(ctx context.Context, userID string) ([]SealedInboxItem, error) {
	rows, err := s.pool.Query(ctx, `
		SELECT id, wrapped_key, iv, ciphertext, source, created_at
		FROM capture_inbox
		WHERE user_id = $1
		ORDER BY created_at ASC
		LIMIT $2
	`, userID, MaxListInboxItems)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	items := make([]SealedInboxItem, 0)
	for rows.Next() {
		var it SealedInboxItem
		if err := rows.Scan(&it.ID, &it.WrappedKey, &it.IV, &it.Ciphertext, &it.Source, &it.CreatedAt); err != nil {
			return nil, err
		}
		items = append(items, it)
	}
	return items, rows.Err()
}

func (s *Service) AckInbox(ctx context.Context, userID string, ids []string) (int64, error) {
	validIDs := make([]string, 0, len(ids))
	for _, raw := range ids {
		id := strings.TrimSpace(raw)
		if _, err := uuid.Parse(id); err != nil {
			continue
		}
		validIDs = append(validIDs, id)
	}
	if len(validIDs) == 0 {
		return 0, nil
	}
	tag, err := s.pool.Exec(ctx, `
		DELETE FROM capture_inbox
		WHERE user_id = $1 AND id = ANY($2::uuid[])
	`, userID, validIDs)
	if err != nil {
		return 0, err
	}
	return tag.RowsAffected(), nil
}

func formatSummary(p normalizedCapturePayload) string {
	sym := "₹"
	if p.Currency == "USD" {
		sym = "$"
	}
	base := fmt.Sprintf("%s%.2f · %s", sym, p.Amount, p.Merchant)
	if p.Category != "" {
		base += fmt.Sprintf(" (%s)", p.Category)
	}
	if p.OwedBy != "" {
		base += fmt.Sprintf(" · Owed by %s", p.OwedBy)
	}
	return base
}

func extractTwelveDigitRef(raw string) string {
	if raw == "" {
		return ""
	}
	var digits strings.Builder
	for _, r := range raw {
		if r >= '0' && r <= '9' {
			digits.WriteRune(r)
		}
	}
	s := digits.String()
	if len(s) == 12 {
		return s
	}
	return ""
}

func extractLast4Digits(raw string) string {
	if raw == "" {
		return ""
	}
	var digits strings.Builder
	for _, r := range raw {
		if r >= '0' && r <= '9' {
			digits.WriteRune(r)
		}
	}
	s := digits.String()
	if len(s) >= 4 {
		return s[len(s)-4:]
	}
	return ""
}

func randomHex(numBytes int) string {
	buf := make([]byte, numBytes)
	_, _ = rand.Read(buf)
	return hex.EncodeToString(buf)
}

func hashToken(raw string) string {
	sum := sha256.Sum256([]byte(raw))
	return hex.EncodeToString(sum[:])
}

func truncateRunes(s string, max int) string {
	if utf8.RuneCountInString(s) <= max {
		return s
	}
	runes := []rune(s)
	return string(runes[:max])
}
