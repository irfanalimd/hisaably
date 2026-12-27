package config

import (
	"crypto/rand"
	"encoding/hex"
	"os"
	"strconv"
	"strings"
)

type Config struct {
	Port                 string
	DatabaseURL          string
	SessionSecret        string
	CookieSecure         bool
	GitHubSyncToken      string
	GitHubDataRepo       string
	GitHubDataRepoBranch string
	ServerOCREnabled     bool
	MaxUploadBytes       int64
}

func Load() Config {
	port := strings.TrimSpace(os.Getenv("PORT"))
	if port == "" {
		port = "8080"
	}

	dbURL := strings.TrimSpace(os.Getenv("DATABASE_URL"))
	if dbURL == "" {
		dbURL = "postgres://hisaably:hisaably@localhost:5432/hisaably?sslmode=disable"
	}

	secret := strings.TrimSpace(os.Getenv("SESSION_SECRET"))
	if secret == "" {
		buf := make([]byte, 32)
		_, _ = rand.Read(buf)
		secret = hex.EncodeToString(buf)
	}

	branch := strings.TrimSpace(os.Getenv("GITHUB_DATA_REPO_BRANCH"))
	if branch == "" {
		branch = "main"
	}

	dataRepo := strings.TrimSpace(os.Getenv("GITHUB_DATA_REPO"))
	if dataRepo == "" {
		dataRepo = "hisaably-data"
	}

	cookieSecure := parseBoolEnv("COOKIE_SECURE", false)
	serverOCR := parseBoolEnv("SERVER_OCR_ENABLED", true)

	return Config{
		Port:                 port,
		DatabaseURL:          dbURL,
		SessionSecret:        secret,
		CookieSecure:         cookieSecure,
		GitHubSyncToken:      strings.TrimSpace(os.Getenv("GITHUB_SYNC_TOKEN")),
		GitHubDataRepo:       dataRepo,
		GitHubDataRepoBranch: branch,
		ServerOCREnabled:     serverOCR,
		MaxUploadBytes:       25 << 20, // 25 MiB
	}
}

func parseBoolEnv(key string, fallback bool) bool {
	val := strings.TrimSpace(os.Getenv(key))
	if val == "" {
		return fallback
	}
	b, err := strconv.ParseBool(val)
	if err != nil {
		return fallback
	}
	return b
}
