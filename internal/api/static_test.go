package api

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/irfanalimd/hisaably/internal/config"
	webassets "github.com/irfanalimd/hisaably/internal/web"
)

func TestStaticAssetsMIMEAndETagCaching(t *testing.T) {
	srv := NewServer(config.Config{}, nil, nil, nil, nil, nil, nil, webassets.Handler())
	h := srv.Handler()

	t.Run("index.html serves ETag and honors If-None-Match 304", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/", nil)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)

		if rec.Code != http.StatusOK {
			t.Fatalf("expected 200 for /, got %d", rec.Code)
		}
		if got := rec.Header().Get("Cache-Control"); got != "no-cache" {
			t.Fatalf("expected Cache-Control=no-cache, got %q", got)
		}
		if ct := rec.Header().Get("Content-Type"); !strings.HasPrefix(ct, "text/html") {
			t.Fatalf("expected text/html content type, got %q", ct)
		}
		etag := rec.Header().Get("ETag")
		if etag == "" || !strings.HasPrefix(etag, `"`) {
			t.Fatalf("expected quoted ETag, got %q", etag)
		}

		// Conditional request with exact ETag -> 304 Not Modified
		req304 := httptest.NewRequest(http.MethodGet, "/", nil)
		req304.Header.Set("If-None-Match", etag)
		rec304 := httptest.NewRecorder()
		h.ServeHTTP(rec304, req304)
		if rec304.Code != http.StatusNotModified {
			t.Fatalf("expected 304 Not Modified, got %d", rec304.Code)
		}
		if rec304.Body.Len() != 0 {
			t.Fatalf("expected empty body on 304, got %d bytes", rec304.Body.Len())
		}

		// Conditional request with weak prefix -> 304 Not Modified
		reqWeak := httptest.NewRequest(http.MethodGet, "/unknown-spa-route", nil)
		reqWeak.Header.Set("If-None-Match", "W/"+etag)
		recWeak := httptest.NewRecorder()
		h.ServeHTTP(recWeak, reqWeak)
		if recWeak.Code != http.StatusNotModified {
			t.Fatalf("expected 304 on weak ETag SPA fallback, got %d", recWeak.Code)
		}
	})

	t.Run("manifest.webmanifest serves proper MIME, no-cache, and ETag 304", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/manifest.webmanifest", nil)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)

		if rec.Code != http.StatusOK {
			t.Fatalf("expected 200 for manifest.webmanifest, got %d", rec.Code)
		}
		if ct := rec.Header().Get("Content-Type"); ct != "application/manifest+json; charset=utf-8" {
			t.Fatalf("expected application/manifest+json; charset=utf-8, got %q", ct)
		}
		if cc := rec.Header().Get("Cache-Control"); cc != "no-cache" {
			t.Fatalf("expected Cache-Control=no-cache, got %q", cc)
		}
		etag := rec.Header().Get("ETag")
		if etag == "" {
			t.Fatal("expected non-empty ETag for manifest.webmanifest")
		}

		req304 := httptest.NewRequest(http.MethodGet, "/manifest.webmanifest", nil)
		req304.Header.Set("If-None-Match", etag)
		rec304 := httptest.NewRecorder()
		h.ServeHTTP(rec304, req304)
		if rec304.Code != http.StatusNotModified {
			t.Fatalf("expected 304 for manifest.webmanifest, got %d", rec304.Code)
		}
	})

	t.Run("icon.svg serves SVG MIME and ETag 304", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/icon.svg", nil)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)

		if rec.Code != http.StatusOK {
			t.Fatalf("expected 200 for icon.svg, got %d", rec.Code)
		}
		if ct := rec.Header().Get("Content-Type"); !strings.HasPrefix(ct, "image/svg+xml") {
			t.Fatalf("expected image/svg+xml, got %q", ct)
		}
		etag := rec.Header().Get("ETag")
		if etag == "" {
			t.Fatal("expected non-empty ETag for icon.svg")
		}

		req304 := httptest.NewRequest(http.MethodGet, "/icon.svg", nil)
		req304.Header.Set("If-None-Match", etag)
		rec304 := httptest.NewRecorder()
		h.ServeHTTP(rec304, req304)
		if rec304.Code != http.StatusNotModified {
			t.Fatalf("expected 304 for icon.svg, got %d", rec304.Code)
		}
	})

	t.Run("hashed .mjs worker asset serves text/javascript, immutable cache, and gzip", func(t *testing.T) {
		assetsDir := filepath.Join("..", "web", "dist", "assets")
		entries, err := os.ReadDir(assetsDir)
		if err != nil {
			t.Skipf("embedded dist assets not built (%v)", err)
		}
		var mjsName string
		for _, e := range entries {
			if !e.IsDir() && strings.HasSuffix(e.Name(), ".mjs") {
				mjsName = e.Name()
				break
			}
		}
		if mjsName == "" {
			t.Skip("no .mjs worker file found in internal/web/dist/assets")
		}

		req := httptest.NewRequest(http.MethodGet, "/assets/"+mjsName, nil)
		req.Header.Set("Accept-Encoding", "gzip")
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)

		if rec.Code != http.StatusOK {
			t.Fatalf("expected 200 for %s, got %d", mjsName, rec.Code)
		}
		if ct := rec.Header().Get("Content-Type"); ct != "text/javascript; charset=utf-8" {
			t.Fatalf("expected text/javascript; charset=utf-8 for .mjs, got %q", ct)
		}
		if cc := rec.Header().Get("Cache-Control"); cc != "public, max-age=31536000, immutable" {
			t.Fatalf("expected immutable Cache-Control for /assets/*, got %q", cc)
		}
		if enc := rec.Header().Get("Content-Encoding"); enc != "gzip" {
			t.Fatalf("expected gzip compression for .mjs worker, got %q", enc)
		}
	})
}
