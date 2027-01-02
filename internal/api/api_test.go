package api

import (
	"compress/gzip"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/irfanalimd/hisaably/internal/capture"
	"github.com/irfanalimd/hisaably/internal/config"
	"github.com/irfanalimd/hisaably/internal/market"
)

func newTestHandler() http.Handler {
	spa := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/assets/app.js":
			body := strings.Repeat("export const hisaably = 'zero-knowledge-finance';\n", 40)
			w.Header().Set("Content-Type", "application/javascript; charset=utf-8")
			w.Header().Set("Content-Length", "1960")
			_, _ = w.Write([]byte(body))
		case "/assets/logo.png":
			w.Header().Set("Content-Type", "image/png")
			_, _ = w.Write([]byte("\x89PNG\r\n\x1a\nfake-png-payload"))
		case "/assets/font.woff2":
			w.Header().Set("Content-Type", "font/woff2")
			_, _ = w.Write([]byte("wOF2fake-woff2-payload"))
		case "/assets/ocr.wasm":
			w.Header().Set("Content-Type", "application/wasm")
			_, _ = w.Write([]byte("\x00asm\x01\x00\x00\x00"))
		case "/manifest.webmanifest":
			w.Header().Set("Content-Type", "application/manifest+json")
			_, _ = w.Write([]byte(`{"name":"Hisaably","short_name":"Hisaably","display":"standalone"}`))
		default:
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			_, _ = w.Write([]byte("<!doctype html><html><body>Hisaably</body></html>"))
		}
	})

	srv := NewServer(config.Config{}, nil, nil, nil, nil, nil, capture.NewService(nil), spa)
	return srv.Handler()
}

func TestSecurityHeaders(t *testing.T) {
	h := newTestHandler()
	req := httptest.NewRequest(http.MethodGet, "/api/v1/health", nil)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)

	if got := rec.Header().Get("X-Content-Type-Options"); got != "nosniff" {
		t.Fatalf("expected X-Content-Type-Options=nosniff, got %q", got)
	}
	if got := rec.Header().Get("X-Frame-Options"); got != "DENY" {
		t.Fatalf("expected X-Frame-Options=DENY, got %q", got)
	}
	if got := rec.Header().Get("Referrer-Policy"); got != "no-referrer" {
		t.Fatalf("expected Referrer-Policy=no-referrer, got %q", got)
	}
}

func TestHealthEndpoint(t *testing.T) {
	h := newTestHandler()
	req := httptest.NewRequest(http.MethodGet, "/api/v1/health", nil)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected status 200, got %d", rec.Code)
	}
	if ct := rec.Header().Get("Content-Type"); !strings.HasPrefix(ct, "application/json") {
		t.Fatalf("expected JSON content type, got %q", ct)
	}

	var payload map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
		t.Fatalf("decode health JSON: %v", err)
	}
	if payload["status"] != "ok" {
		t.Fatalf("expected status=ok, got %v", payload["status"])
	}
	if payload["time"] == nil || payload["time"] == "" {
		t.Fatalf("expected non-empty time field, got %v", payload["time"])
	}
}

func TestGzipMiddlewareCompressesJSONAndJS(t *testing.T) {
	h := newTestHandler()

	t.Run("compresses JSON when Accept-Encoding includes gzip", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/api/v1/health", nil)
		req.Header.Set("Accept-Encoding", "gzip, deflate, br")
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)

		if rec.Code != http.StatusOK {
			t.Fatalf("expected 200, got %d", rec.Code)
		}
		if got := rec.Header().Get("Content-Encoding"); got != "gzip" {
			t.Fatalf("expected Content-Encoding=gzip, got %q", got)
		}
		if vary := rec.Header().Get("Vary"); !strings.Contains(vary, "Accept-Encoding") {
			t.Fatalf("expected Vary to include Accept-Encoding, got %q", vary)
		}

		gr, err := gzip.NewReader(rec.Body)
		if err != nil {
			t.Fatalf("open gzip reader: %v", err)
		}
		defer gr.Close()

		raw, err := io.ReadAll(gr)
		if err != nil {
			t.Fatalf("read gzip body: %v", err)
		}
		var payload map[string]any
		if err := json.Unmarshal(raw, &payload); err != nil || payload["status"] != "ok" {
			t.Fatalf("unexpected decompressed health payload: %s (err=%v)", string(raw), err)
		}
	})

	t.Run("compresses JS bundle and removes stale Content-Length", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/assets/app.js", nil)
		req.Header.Set("Accept-Encoding", "gzip")
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)

		if rec.Code != http.StatusOK {
			t.Fatalf("expected 200, got %d", rec.Code)
		}
		if got := rec.Header().Get("Content-Encoding"); got != "gzip" {
			t.Fatalf("expected Content-Encoding=gzip, got %q", got)
		}
		if cl := rec.Header().Get("Content-Length"); cl != "" {
			t.Fatalf("expected stale Content-Length to be removed, got %q", cl)
		}
		if vary := rec.Header().Get("Vary"); !strings.Contains(vary, "Accept-Encoding") {
			t.Fatalf("expected Vary to include Accept-Encoding, got %q", vary)
		}

		compressedLen := rec.Body.Len()
		gr, err := gzip.NewReader(rec.Body)
		if err != nil {
			t.Fatalf("open gzip reader: %v", err)
		}
		defer gr.Close()

		raw, err := io.ReadAll(gr)
		if err != nil {
			t.Fatalf("read gzip body: %v", err)
		}
		if !strings.Contains(string(raw), "zero-knowledge-finance") {
			t.Fatalf("unexpected decompressed JS content: %q", string(raw))
		}
		if compressedLen >= len(raw) {
			t.Fatalf("expected compressed size (%d) < raw size (%d)", compressedLen, len(raw))
		}
	})

	t.Run("leaves response uncompressed when Accept-Encoding is omitted", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/assets/app.js", nil)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)

		if rec.Code != http.StatusOK {
			t.Fatalf("expected 200, got %d", rec.Code)
		}
		if got := rec.Header().Get("Content-Encoding"); got != "" {
			t.Fatalf("expected empty Content-Encoding, got %q", got)
		}
		if !strings.Contains(rec.Body.String(), "zero-knowledge-finance") {
			t.Fatalf("expected raw JS body, got %q", rec.Body.String())
		}
	})

	t.Run("skips already-compressed binary files", func(t *testing.T) {
		for _, p := range []string{"/assets/logo.png", "/assets/font.woff2", "/assets/ocr.wasm"} {
			req := httptest.NewRequest(http.MethodGet, p, nil)
			req.Header.Set("Accept-Encoding", "gzip")
			rec := httptest.NewRecorder()
			h.ServeHTTP(rec, req)

			if got := rec.Header().Get("Content-Encoding"); got != "" {
				t.Fatalf("expected %s not to be gzipped, got Content-Encoding=%q", p, got)
			}
		}
	})

	t.Run("respects gzip;q=0 opt-out", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/api/v1/health", nil)
		req.Header.Set("Accept-Encoding", "gzip;q=0, identity")
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)

		if got := rec.Header().Get("Content-Encoding"); got != "" {
			t.Fatalf("expected no compression when gzip;q=0, got %q", got)
		}
	})
}

func TestProtectedEndpointsRequireAuth(t *testing.T) {
	h := newTestHandler()

	cases := []struct {
		method string
		path   string
	}{
		{http.MethodGet, "/api/v1/vault"},
		{http.MethodPut, "/api/v1/vault"},
		{http.MethodGet, "/api/v1/vault/backups"},
		{http.MethodGet, "/api/v1/vault/backups/latest"},
		{http.MethodGet, "/api/v1/auth/sessions"},
		{http.MethodDelete, "/api/v1/auth/sessions/11111111-1111-1111-1111-111111111111"},
		{http.MethodGet, "/api/v1/capture/tokens"},
		{http.MethodPut, "/api/v1/capture/config"},
		{http.MethodPost, "/api/v1/capture/tokens"},
		{http.MethodDelete, "/api/v1/capture/tokens/11111111-1111-1111-1111-111111111111"},
		{http.MethodGet, "/api/v1/inbox"},
		{http.MethodPost, "/api/v1/inbox/ack"},
		{http.MethodGet, "/api/v1/admin/users"},
		{http.MethodGet, "/api/v1/admin/invites"},
		{http.MethodGet, "/api/v1/market/prices?symbols=AAPL,SPY"},
	}

	for _, tc := range cases {
		t.Run(tc.method+" "+tc.path, func(t *testing.T) {
			req := httptest.NewRequest(tc.method, tc.path, nil)
			rec := httptest.NewRecorder()
			h.ServeHTTP(rec, req)

			if rec.Code != http.StatusUnauthorized {
				t.Fatalf("expected 401 Unauthorized for %s %s, got %d (body=%s)", tc.method, tc.path, rec.Code, rec.Body.String())
			}
		})
	}
}

func TestCaptureTokenEndpointsRequireBearerToken(t *testing.T) {
	h := newTestHandler()

	cases := []struct {
		name   string
		method string
		path   string
		body   string
		authz  string
	}{
		{"categories missing token", http.MethodGet, "/api/v1/capture/categories", "", ""},
		{"categories wrong scheme", http.MethodGet, "/api/v1/capture/categories", "", "Basic abc"},
		{"categories wrong prefix", http.MethodGet, "/api/v1/capture/categories", "", "Bearer not_a_capture_token"},
		{"submit missing token", http.MethodPost, "/api/v1/capture", `{"amount":100,"merchant":"Shop"}`, ""},
		{"submit wrong prefix", http.MethodPost, "/api/v1/capture", `{"amount":100,"merchant":"Shop"}`, "Bearer invalid"},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(tc.method, tc.path, strings.NewReader(tc.body))
			if tc.authz != "" {
				req.Header.Set("Authorization", tc.authz)
			}
			rec := httptest.NewRecorder()
			h.ServeHTTP(rec, req)

			if rec.Code != http.StatusUnauthorized {
				t.Fatalf("expected 401 for %s, got %d (body=%s)", tc.name, rec.Code, rec.Body.String())
			}
		})
	}
}

func TestHandleMarketPricesValidationAndSuccess(t *testing.T) {
	yahooMock := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{
			"chart": {
				"result": [{
					"meta": {
						"longName": "SPDR S&P 500 ETF Trust",
						"instrumentType": "ETF",
						"currency": "USD",
						"gmtoffset": -18000,
						"regularMarketPrice": 592.5,
						"regularMarketTime": 1735837200
					},
					"timestamp": [1735750800, 1735837200],
					"indicators": {"quote": [{"close": [588.0, 591.2]}]}
				}]
			}
		}`))
	}))
	defer yahooMock.Close()

	srv := NewServer(config.Config{}, nil, nil, nil, nil, market.NewService(market.WithBaseURL(yahooMock.URL)), nil, nil)

	t.Run("rejects empty symbols", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/api/v1/market/prices", nil)
		rec := httptest.NewRecorder()
		srv.handleMarketPrices(rec, req)
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("expected 400, got %d", rec.Code)
		}
	})

	t.Run("rejects malformed start date", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/api/v1/market/prices?symbols=SPY&start=2025/01/01", nil)
		rec := httptest.NewRecorder()
		srv.handleMarketPrices(rec, req)
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("expected 400, got %d", rec.Code)
		}
	})

	t.Run("returns parsed market quotes", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/api/v1/market/prices?symbols=SPY&start=2025-01-01&force=0", nil)
		rec := httptest.NewRecorder()
		srv.handleMarketPrices(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("expected 200, got %d (body=%s)", rec.Code, rec.Body.String())
		}
		var resp market.Response
		if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
			t.Fatalf("decode market response: %v", err)
		}
		q, ok := resp.Quotes["SPY"]
		if !ok || q.Price != 592.5 || q.PreviousClose != 588.0 {
			t.Fatalf("unexpected SPY quote: %+v", q)
		}
	})
}

func TestCaptureSubmitContentTypesAndValidation(t *testing.T) {
	h := newTestHandler()

	t.Run("rejects text/plain without bearer token", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodPost, "/api/v1/capture", strings.NewReader("Paid to Shop\n₹100"))
		req.Header.Set("Content-Type", "text/plain")
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("expected 401 for unauthenticated text/plain, got %d (body=%s)", rec.Code, rec.Body.String())
		}
	})

	t.Run("rejects multipart/form-data without valid bearer token", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodPost, "/api/v1/capture", strings.NewReader("--b--\r\n"))
		req.Header.Set("Content-Type", "multipart/form-data; boundary=b")
		req.Header.Set("Authorization", "Bearer invalid_prefix")
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("expected 401 for invalid bearer multipart, got %d (body=%s)", rec.Code, rec.Body.String())
		}
	})

	srv := NewServer(config.Config{}, nil, nil, nil, nil, nil, capture.NewService(nil), nil)
	dummyAuth := "Bearer hsb_cap_00000000000000000000000000000000"

	t.Run("rejects empty text/plain body with 400", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodPost, "/api/v1/capture", strings.NewReader("   \n\t "))
		req.Header.Set("Content-Type", "text/plain; charset=utf-8")
		req.Header.Set("Authorization", dummyAuth)
		rec := httptest.NewRecorder()
		srv.handleCaptureSubmit(rec, req)
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("expected 400 for empty text/plain, got %d (body=%s)", rec.Code, rec.Body.String())
		}
	})

	t.Run("rejects multipart when server image OCR is disabled", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodPost, "/api/v1/capture", strings.NewReader("--b--\r\n"))
		req.Header.Set("Content-Type", "multipart/form-data; boundary=b")
		req.Header.Set("Authorization", dummyAuth)
		rec := httptest.NewRecorder()
		srv.handleCaptureSubmit(rec, req)
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("expected 400 when image OCR disabled, got %d (body=%s)", rec.Code, rec.Body.String())
		}
		if !strings.Contains(rec.Body.String(), "Extract Text from Image") {
			t.Fatalf("expected guidance mentioning Extract Text from Image, got %q", rec.Body.String())
		}
	})

	t.Run("rejects malformed JSON body with 400", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodPost, "/api/v1/capture", strings.NewReader(`{"rawText":`))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", dummyAuth)
		rec := httptest.NewRecorder()
		srv.handleCaptureSubmit(rec, req)
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("expected 400 for malformed JSON, got %d (body=%s)", rec.Code, rec.Body.String())
		}
	})
}
