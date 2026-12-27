package gitsync

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestAutoCreatePrivateRepoAndPushVault(t *testing.T) {
	repoCreated := false
	pushedPath := ""
	var pushedSnapshot VaultSnapshot

	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/user":
			_ = json.NewEncoder(w).Encode(map[string]any{"login": "irfanalimd"})
		case r.Method == http.MethodGet && r.URL.Path == "/repos/irfanalimd/hisaably-data":
			if !repoCreated {
				w.WriteHeader(http.StatusNotFound)
				_ = json.NewEncoder(w).Encode(map[string]any{"message": "Not Found"})
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"full_name":      "irfanalimd/hisaably-data",
				"private":        true,
				"default_branch": "main",
			})
		case r.Method == http.MethodPost && r.URL.Path == "/user/repos":
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			if body["private"] != true {
				t.Fatalf("expected private=true, got %v", body["private"])
			}
			repoCreated = true
			w.WriteHeader(http.StatusCreated)
			_ = json.NewEncoder(w).Encode(map[string]any{
				"full_name":      "irfanalimd/hisaably-data",
				"private":        true,
				"default_branch": "main",
			})
		case r.Method == http.MethodGet && strings.HasPrefix(r.URL.Path, "/repos/irfanalimd/hisaably-data/contents/"):
			w.WriteHeader(http.StatusNotFound)
		case r.Method == http.MethodPut && strings.HasPrefix(r.URL.Path, "/repos/irfanalimd/hisaably-data/contents/"):
			pushedPath = r.URL.Path
			var body struct {
				Content string `json:"content"`
			}
			_ = json.NewDecoder(r.Body).Decode(&body)
			decoded, err := base64.StdEncoding.DecodeString(body.Content)
			if err != nil {
				t.Fatalf("decode pushed content: %v", err)
			}
			if err := json.Unmarshal(decoded, &pushedSnapshot); err != nil {
				t.Fatalf("unmarshal pushed snapshot: %v", err)
			}
			w.WriteHeader(http.StatusCreated)
			_ = json.NewEncoder(w).Encode(map[string]any{
				"content": map[string]any{"sha": "abc123sha"},
			})
		default:
			t.Fatalf("unexpected request: %s %s", r.Method, r.URL.Path)
		}
	}))
	defer ts.Close()

	svc := NewService(nil, "ghp_test_token", "hisaably-data", "main")
	svc.apiBase = ts.URL

	st := svc.Bootstrap(context.Background())
	if !st.Configured || !st.AutoCreated || !st.IsPrivate || st.Repo != "irfanalimd/hisaably-data" {
		t.Fatalf("unexpected bootstrap status: %+v", st)
	}

	err := svc.PushVault(context.Background(), VaultSnapshot{
		UserID:     "12345678-1234-1234-1234-1234567890ab",
		Version:    3,
		UpdatedAt:  time.Now().UTC(),
		Checksum:   "deadbeef",
		IV:         "base64iv==",
		Ciphertext: "base64ciphertext==",
	})
	if err != nil {
		t.Fatalf("push vault failed: %v", err)
	}
	if !strings.HasSuffix(pushedPath, "/vaults/12345678-1234-1234-1234-1234567890ab.enc.json") {
		t.Fatalf("unexpected pushed path: %s", pushedPath)
	}
	if pushedSnapshot.Ciphertext != "base64ciphertext==" || pushedSnapshot.Schema != "hisaably-vault-v1" {
		t.Fatalf("unexpected snapshot pushed: %+v", pushedSnapshot)
	}
}

func TestListAndFetchUserBackup(t *testing.T) {
	uid := "12345678-1234-1234-1234-1234567890ab"
	snap := VaultSnapshot{
		// Intentional backward-compat check: legacy hisably-vault-v1 snapshots must still restore cleanly.
		Schema:     "hisably-vault-v1",
		UserID:     uid,
		Version:    7,
		UpdatedAt:  time.Now().UTC(),
		Checksum:   "abc",
		IV:         "iv123==",
		Ciphertext: "cipher123==",
		KeyEnvelope: &KeyEnvelope{
			KdfSalt:              "salt1",
			KdfIterations:        310000,
			RecoverySalt:         "recsalt1",
			RecoveryWrappedDek:   "recdek",
			RecoveryWrappedDekIv: "reciv",
		},
	}
	snapBytes, _ := json.Marshal(snap)
	encoded := base64.StdEncoding.EncodeToString(snapBytes)

	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/repos/irfanalimd/hisaably-data":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"full_name": "irfanalimd/hisaably-data", "private": true, "default_branch": "main",
			})
		case "/repos/irfanalimd/hisaably-data/contents/vaults/" + uid + ".enc.json":
			_ = json.NewEncoder(w).Encode(map[string]any{"sha": "sha1", "content": encoded, "encoding": "base64"})
		case "/repos/irfanalimd/hisaably-data/contents/backups/nightly":
			_ = json.NewEncoder(w).Encode([]map[string]any{{"name": "2026-12-26", "type": "dir"}})
		case "/repos/irfanalimd/hisaably-data/contents/backups/nightly/2026-12-26/" + uid + ".enc.json":
			_ = json.NewEncoder(w).Encode(map[string]any{"sha": "sha2", "content": encoded, "encoding": "base64"})
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer ts.Close()

	svc := NewService(nil, "ghp_test", "irfanalimd/hisaably-data", "main")
	svc.apiBase = ts.URL
	svc.Bootstrap(context.Background())

	list, err := svc.ListUserBackups(context.Background(), uid)
	if err != nil || len(list) != 2 {
		t.Fatalf("expected 2 backups (live + nightly), got %+v err=%v", list, err)
	}
	fetched, err := svc.FetchUserBackup(context.Background(), uid, "2026-12-26")
	if err != nil {
		t.Fatalf("fetch backup failed: %v", err)
	}
	if fetched.Version != 7 || fetched.Schema != "hisably-vault-v1" || fetched.KeyEnvelope == nil || fetched.KeyEnvelope.RecoverySalt != "recsalt1" {
		t.Fatalf("unexpected fetched backup: %+v", fetched)
	}
}
