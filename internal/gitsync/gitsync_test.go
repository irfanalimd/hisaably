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
		case r.Method == http.MethodGet && r.URL.Path == "/repos/irfanalimd/hisably-data":
			if !repoCreated {
				w.WriteHeader(http.StatusNotFound)
				_ = json.NewEncoder(w).Encode(map[string]any{"message": "Not Found"})
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"full_name":      "irfanalimd/hisably-data",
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
				"full_name":      "irfanalimd/hisably-data",
				"private":        true,
				"default_branch": "main",
			})
		case r.Method == http.MethodGet && strings.HasPrefix(r.URL.Path, "/repos/irfanalimd/hisably-data/contents/"):
			w.WriteHeader(http.StatusNotFound)
		case r.Method == http.MethodPut && strings.HasPrefix(r.URL.Path, "/repos/irfanalimd/hisably-data/contents/"):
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

	svc := NewService(nil, "ghp_test_token", "hisably-data", "main")
	svc.apiBase = ts.URL

	st := svc.Bootstrap(context.Background())
	if !st.Configured || !st.AutoCreated || !st.IsPrivate || st.Repo != "irfanalimd/hisably-data" {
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
	if pushedSnapshot.Ciphertext != "base64ciphertext==" || pushedSnapshot.Schema != "hisably-vault-v1" {
		t.Fatalf("unexpected snapshot pushed: %+v", pushedSnapshot)
	}
}
